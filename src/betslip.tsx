import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Layers3, X } from 'lucide-react';
import { encodeFunctionData } from 'viem';
import { useQuery } from './hooks';
import { BOOKING_LIMIT, bookingCode, combinationCount, combinedOdds, decimalOdds, exactReturn, groupByFixture, legFrom, MAX_FIXTURE_ID, MAX_GROUP_PICKS, MAX_LEGS, MAX_SINGLES, MAX_STAKE, MAX_SYSTEM_LEGS, MIN_STAKE, parseBooking, selectionKey, selectionMarket, sportsbook, systemReturn, verifySlip, type Selection, type SlipMode } from './book-data';
import { stakeAmount, token } from './network';
import { Amount, BrandMark, ErrorBox, WalletGate, type Session } from './ui';

const storeKey = 'zmarket-odds-slip-v1';
type SlipState = {
  picks: Selection[];
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: (pick: Selection) => void;
  remove: (key: string) => void;
  change: (picks: Selection[]) => void;
  booking: { revision: number; mode?: SlipMode; size?: number };
  loadBooking: (picks: Selection[], mode: SlipMode, size?: number) => void;
};
const context = createContext<SlipState | undefined>(undefined);

function storedPicks(): Selection[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storeKey) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const picks = raw.filter(pick =>
      pick && typeof pick.fixtureId === 'string' && /^[1-9]\d{0,19}$/.test(pick.fixtureId) && BigInt(pick.fixtureId) <= MAX_FIXTURE_ID &&
      Number.isSafeInteger(pick.selection) && pick.selection > 0 && pick.selection < 1000 &&
      Number.isSafeInteger(pick.price) && pick.price >= 1_010_000 && pick.price <= 100_000_000 &&
      typeof pick.label === 'string' && pick.label.length <= 160 && typeof pick.match === 'string' &&
      pick.match.length <= 160 && Number.isSafeInteger(pick.kickoff),
    ) as Selection[];
    return [...new Map(picks.map(pick => [selectionMarket(pick), pick])).values()].slice(0, MAX_LEGS);
  } catch { return []; }
}

export function SlipProvider({ children }: { children: ReactNode }) {
  const [picks, setPicks] = useState<Selection[]>(storedPicks);
  const [open, setOpen] = useState(false);
  const [booking, setBooking] = useState<SlipState['booking']>({ revision: 0 });
  function change(values: Selection[]) {
    setPicks(values);
    try { localStorage.setItem(storeKey, JSON.stringify(values)); }
    catch { /* Storage can be disabled by the browser. */ }
  }
  function remove(key: string) {
    change(picks.filter(pick => selectionKey(pick) !== key));
  }
  function toggle(pick: Selection) {
    const key = selectionKey(pick);
    if (picks.some(old => selectionKey(old) === key)) {
      remove(key);
      return;
    }
    const group = selectionMarket(pick);
    const replacement = picks.findIndex(old => selectionMarket(old) === group);
    if (replacement >= 0) {
      change(picks.map((old, i) => i === replacement ? pick : old));
    } else {
      if (picks.length >= MAX_LEGS) {
        setOpen(true);
        return;
      }
      change([...picks, pick]);
    }
    if (window.matchMedia('(min-width: 1000px)').matches) setOpen(true);
  }
  function loadBooking(values: Selection[], mode: SlipMode, size?: number) {
    change(values);
    setBooking(previous => ({ revision: previous.revision + 1, mode, size }));
    setOpen(true);
  }
  return <context.Provider value={{ picks, open, setOpen, toggle, remove, change, booking, loadBooking }}>{children}</context.Provider>;
}

export function useSlip() {
  const slip = useContext(context);
  if (!slip) throw new Error('Bet slip is unavailable.');
  return slip;
}

export function SlipButton() {
  const slip = useSlip();
  return <button className="wallet-button slip-button" aria-label={`Bet slip (${slip.picks.length})`} aria-expanded={slip.open} aria-controls="site-slip" onClick={() => slip.setOpen(!slip.open)}>
    <Layers3 size={15} /><span>Bet slip</span><b aria-label={`${slip.picks.length} selections`}>{slip.picks.length}</b>
  </button>;
}

function BookingTools({ code, close }: { code?: string; close: () => void }) {
  const [entry, setEntry] = useState('');
  const [share, setShare] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const link = code ? new URL(`/#/booking/${code}`, window.location.origin).href : '';

  async function copyBooking() {
    setShare(true);
    try {
      await navigator.clipboard.writeText(link);
      setStatus('Booking link copied.');
    } catch {
      setStatus('Select and copy the link below.');
    }
  }

  return <div className="booking-tools">
    {code && <><button className="secondary full" type="button" onClick={copyBooking}>Book bet</button>
      {share && <div className="booking-fields"><span role="status">{status}</span>
        <label htmlFor="booking-link">Booking link</label><input id="booking-link" readOnly value={link} onFocus={event => event.target.select()} />
        <span>This draft shares your selections and ticket type. Each bettor enters their own stake.</span>
      </div>}</>}
    <details>
      <summary>Load booking</summary>
      <form className="booking-fields" onSubmit={event => {
        event.preventDefault();
        const value = entry.trim();
        const prefix = `${window.location.origin}/#/booking/`;
        const input = value.startsWith(prefix) ? value.slice(prefix.length) : value;
        const booking = parseBooking(input);
        if (!booking) {
          setError('Enter a valid Z-Market booking code or link.');
          return;
        }
        setError('');
        close();
        window.location.hash = `/booking/${bookingCode(booking.picks, booking.mode, booking.size)}`;
      }}>
        <label htmlFor="load-booking">Booking code or link</label>
        <div className="booking-input"><input id="load-booking" value={entry} maxLength={BOOKING_LIMIT + 120} autoComplete="off" spellCheck={false} onChange={event => setEntry(event.target.value)} /><button className="secondary" type="submit">Review</button></div>
        {error && <span role="alert">{error}</span>}
      </form>
    </details>
  </div>;
}

export function BookSlip({ session }: { session: Session }) {
  const { booking } = useSlip();
  return <SlipPanel key={booking.revision} session={session} initialMode={booking.mode} initialSize={booking.size} />;
}

function SlipPanel({ session, initialMode, initialSize = 2 }: { session: Session; initialMode?: SlipMode; initialSize?: number }) {
  const { open, setOpen, picks, remove, change } = useSlip();
  const [modeOverride, setMode] = useState(initialMode);
  const [systemChoice, setSystemChoice] = useState(initialSize);
  const [stakeInput, setStake] = useState('');
  const [stakeStyle, setStakeStyle] = useState<'total' | 'each'>('total');
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  const ordered = useMemo(() => [...picks].sort((a, b) => BigInt(a.fixtureId) < BigInt(b.fixtureId) ? -1 : BigInt(a.fixtureId) > BigInt(b.fixtureId) ? 1 : 0), [picks]);
  const matchGroups = useMemo(() => [...groupByFixture(ordered).values()], [ordered]);
  const duplicates = matchGroups.length !== picks.length;
  const canMultiple = picks.length >= 2;
  const canSystem = !duplicates && picks.length >= 3 && picks.length <= MAX_SYSTEM_LEGS;
  const mode: SlipMode = modeOverride === 'multiple' && canMultiple ? 'multiple' : modeOverride === 'system' && canSystem ? 'system' : 'singles';
  const systemSize = Math.min(systemChoice, picks.length - 1);
  const systems = mode === 'system' ? combinationCount(picks.length, systemSize) : 0;
  const stake = stakeAmount(stakeInput);
  const keys = picks.map(selectionKey).join(',');
  const needsJointQuote = mode === 'multiple' && duplicates;
  const priceCheck = useQuery(`slip-${open}-${keys}-${needsJointQuote}`, () => open && picks.length ? verifySlip(picks, needsJointQuote) : Promise.resolve(undefined), session.refresh + retry, open && picks.length ? 30000 : 0);
  const current = priceCheck.data;
  const groups = matchGroups.map(group => ({ fixtureId: BigInt(group[0].fixtureId), selections: group.map(pick => pick.selection),
    price: group.length === 1 ? group[0].price : current?.quotes.get(group[0].fixtureId) ?? 0,
  }));
  const oversizedGroup = needsJointQuote && groups.some(group => group.selections.length > MAX_GROUP_PICKS);
  const noJointQuote = needsJointQuote && groups.some(group => group.price === 0);
  const changed = Boolean(current && picks.some(pick => {
    const listed = current.prices.get(selectionKey(pick));
    return listed && listed !== pick.price;
  }));
  const unavailable = Boolean(current && picks.some(pick => !current.prices.get(selectionKey(pick)))) ||
    picks.some(pick => session.now >= pick.kickoff - 300);
  const validMode = mode === 'multiple' ? canMultiple : mode === 'system' ? canSystem : picks.length > 0 && picks.length <= MAX_SINGLES;
  const singleCount = BigInt(picks.length);
  const singleStakes = picks.map((_, i) => {
    if (stakeStyle === 'each') return stake;
    return stake / singleCount + (BigInt(i) < stake % singleCount ? 1n : 0n);
  });
  const committed = mode !== 'singles' || stakeStyle === 'total' ? stake : stake * singleCount;
  const perTicketValid = mode !== 'singles'
    ? stake >= MIN_STAKE && stake <= MAX_STAKE
    : singleStakes.length > 0 && singleStakes.every(value => value >= MIN_STAKE && value <= MAX_STAKE);
  const singleReturns = picks.map((pick, index) => exactReturn(singleStakes[index], [pick]));
  const systemWin = useMemo(() => mode === 'system' ? systemReturn(stake, ordered, systemSize) : 0n, [mode, stake, ordered, systemSize]);
  const expected = mode === 'system' ? systemWin : mode === 'multiple' ? exactReturn(stake, groups) : singleReturns.reduce((sum, amount) => sum + amount, 0n);
  const lowestSingle = singleReturns.reduce((lowest, amount) => amount < lowest ? amount : lowest, expected);
  const available = session.balance?.balance;
  const authorize = session.balance ? session.balance.bookAllowance < committed : false;
  const solvent = current && expected <= current.reserve + committed;
  const valid = validMode && perTicketValid && available !== undefined &&
    committed <= available && Boolean(solvent) && !unavailable && !changed && !noJointQuote && !priceCheck.error && !session.busy;

  function acceptPrices() {
    if (!current) return;
    change(picks.map(pick => {
      const latest = current.prices.get(selectionKey(pick));
      return latest ? { ...pick, price: latest } : pick;
    }));
  }

  async function place() {
    if (!valid) return;
    setNotice('');
    if (authorize) {
      await session.send('Approve zUSDC', token.address,
        encodeFunctionData({ abi: token.abi, functionName: 'approve', args: [sportsbook.address, committed] }));
      return;
    }
    const legs = (mode !== 'singles' ? ordered : picks).map(legFrom);
    const data = needsJointQuote
      ? encodeFunctionData({ abi: sportsbook.abi, functionName: 'placeGroupedMultiple', args: [groups, stake] })
      : mode === 'system'
      ? encodeFunctionData({ abi: sportsbook.abi, functionName: 'placeSystem', args: [legs, systemSize, stake] })
      : mode === 'multiple'
      ? encodeFunctionData({ abi: sportsbook.abi, functionName: 'placeMultiple', args: [legs, stake] })
      : encodeFunctionData({ abi: sportsbook.abi, functionName: 'placeSingles', args: [legs, stake, stakeStyle === 'total'] });
    const ok = await session.send(`Place ${mode === 'system' ? 'System' : mode === 'multiple' ? 'Multiple' : 'Singles'}`, sportsbook.address, data);
    if (ok) {
      change([]);
      setStake('');
      setMode(undefined);
      setSystemChoice(2);
      setStakeStyle('total');
      setNotice('Your bet is booked. View its status in My bets.');
    }
  }

  if (!open) {
    return picks.length > 0 ? <button className="primary mobile-slip-launcher" aria-label="Open bet slip from bottom" onClick={() => setOpen(true)}>
      <Layers3 size={16} /> Bet slip <b>{picks.length}</b>
    </button> : null;
  }
  return <aside className="panel site-slip" id="site-slip" aria-label="Bet slip">
    <div className="ticket-top"><div className="section-label"><BrandMark /> Bet slip</div><button className="icon-button" type="button" aria-label="Close bet slip" onClick={() => setOpen(false)}><X size={19} /></button></div>
    {notice && <p className="slip-notice" role="status">{notice} <a href="#/portfolio">My bets</a></p>}
    {!picks.length ? <><p>Tap an available price to add a selection.</p><BookingTools close={() => setOpen(false)} /></> : <>
      <div className="filter-tabs slip-mode" role="group" aria-label="Ticket type">
        <button aria-pressed={mode === 'singles'} className={mode === 'singles' ? 'selected' : ''} onClick={() => setMode('singles')}>Singles</button>
        <button aria-pressed={mode === 'multiple'} className={mode === 'multiple' ? 'selected' : ''} onClick={() => setMode('multiple')} disabled={!canMultiple} aria-describedby={!canMultiple ? 'multiple-availability' : undefined}>Multiple</button>
        <button aria-pressed={mode === 'system'} className={mode === 'system' ? 'selected' : ''} onClick={() => setMode('system')} disabled={!canSystem} title="System bets use picks from 3 to 15 different matches">System</button>
      </div>
      {!canMultiple && <p className="slip-note" id="multiple-availability">Add a second selection to build a Multiple.</p>}
      <div className="slip-selection-tools"><span>{picks.length} {picks.length === 1 ? 'selection' : 'selections'}</span><button className="link-button" onClick={() => change([])}>Remove all</button></div>
      <div className="slip-picks">{picks.map((pick, index) => {
        const key = selectionKey(pick);
        const live = current?.prices.get(key);
        const closed = session.now >= pick.kickoff - 300 || live === 0;
        return <div className="slip-pick" key={key}>
          <div><strong>{pick.label}</strong><small>{pick.match}</small>{mode === 'singles' && stake > 0n ? <small>Stake <Amount value={singleStakes[index]} /></small> : null}</div>
          <div><strong>{closed ? 'Closed' : decimalOdds(pick.price)}</strong>
            {live && live !== pick.price ? <small>Now {decimalOdds(live)}</small> : null}</div>
          <button className="icon-button" type="button" aria-label={`Remove ${pick.label}`} onClick={() => remove(key)}><X size={15} /></button>
        </div>;
      })}</div>
      {mode === 'singles' && picks.length > MAX_SINGLES && <ErrorBox>Place up to {MAX_SINGLES} Singles in one transaction.</ErrorBox>}
      {priceCheck.error ? <ErrorBox>Couldn’t refresh prices. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {oversizedGroup ? <ErrorBox>Use up to {MAX_GROUP_PICKS} selections from one match in a Multiple.</ErrorBox>
        : current && noJointQuote ? <ErrorBox>Some same-match picks can’t be priced together. Remove conflicting selections or switch to Singles.</ErrorBox> : null}
      {needsJointQuote && !oversizedGroup && <dl className="data-list joint-odds">{matchGroups.map((group, index) => group.length > 1 && <div key={group[0].fixtureId}>
        <dt>{group[0].match} · {group.length} picks</dt><dd>{groups[index].price ? decimalOdds(groups[index].price) : '—'}</dd>
      </div>)}</dl>}
      {changed && <button className="secondary full" onClick={acceptPrices}>Accept updated odds</button>}
      {unavailable && <p>Remove selections that have closed or lost their price.</p>}
      {mode === 'system' && <label className="system-options">System size <select value={systemSize} onChange={event => setSystemChoice(Number(event.target.value))}>
        {Array.from({ length: picks.length - 2 }, (_, index) => index + 2).map(size => <option key={size} value={size}>
          {size} of {picks.length} · {combinationCount(picks.length, size)} combinations
        </option>)}
      </select></label>}
      {mode === 'singles' && picks.length > 1 && <div className="filter-tabs slip-stake-options" role="group" aria-label="Apply the stake">
        <button className={stakeStyle === 'total' ? 'selected' : ''} aria-pressed={stakeStyle === 'total'} onClick={() => setStakeStyle('total')}>Total stake</button>
        <button className={stakeStyle === 'each' ? 'selected' : ''} aria-pressed={stakeStyle === 'each'} onClick={() => setStakeStyle('each')}>Per selection</button>
      </div>}
      <div className="slip-stake-table">
        <span>Type</span><span>Tickets</span><label htmlFor="book-stake">{mode === 'singles' && picks.length > 1 && stakeStyle === 'each' ? 'Stake per bet' : 'Total stake'}</label>
        <strong>{mode === 'system' ? `${systemSize} of ${picks.length}` : mode === 'singles' ? 'Single' : 'Multiple'}</strong><strong>{mode === 'system' ? systems : mode === 'singles' ? picks.length : 1}</strong>
        <input id="book-stake" className="amount-input" inputMode="decimal" placeholder="0.00" value={stakeInput} onChange={event => setStake(event.target.value)} />
      </div>
      <div className="quick-amounts">{[5, 10, 25, 50].map(amount => <button key={amount} onClick={() => setStake(String(amount))}>{amount}</button>)}</div>
      <dl className="data-list">
        {mode === 'multiple' && <div><dt>Combined odds</dt><dd>{noJointQuote ? '—' : decimalOdds(combinedOdds(groups))}</dd></div>}
        <div><dt>Total stake</dt><dd><Amount value={committed} /></dd></div>
        <div><dt>Potential win</dt><dd>{mode === 'singles' && picks.length > 1 && stake > 0n ? <>{decimalOdds(lowestSingle)} – </> : null}<Amount value={expected} /></dd></div>
      </dl>
      {stakeInput && !perTicketValid && <p>Each ticket needs a stake from 1 to 100 zUSDC.</p>}
      {available !== undefined && committed > available && <p>Insufficient zUSDC. <a href="#/faucet">Get test funds</a></p>}
      {current && !solvent && <p>The available testnet reserve cannot cover this return. Reduce the stake or selections.</p>}
      {!session.ready ? <WalletGate session={session} /> : <button className="primary full" disabled={!valid} onClick={place}>{authorize ? 'Approve zUSDC' : 'Place bet'} <ArrowRight size={16} /></button>}
      <p className="slip-note">{mode === 'system' ? 'Your total stake is split across all combinations. Successful combinations contribute to one payout. ' : mode === 'singles' && picks.length > 1 ? 'The range shows the smallest payout from one winning ticket up to all tickets winning. ' : ''}The LitVM reserve backs accepted returns. Each ticket pays at most 500 zUSDC.</p>
      {current && <p className="slip-note">Available sportsbook reserve <strong><Amount value={current.reserve} /></strong></p>}
      <BookingTools key={`${mode}-${keys}-${systemSize}`} code={oversizedGroup ? undefined : bookingCode(picks, mode, systemSize)} close={() => setOpen(false)} />
    </>}
  </aside>;
}
