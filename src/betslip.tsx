import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Layers3, X } from 'lucide-react';
import { encodeFunctionData, formatUnits, type Address } from 'viem';
import { useQuery } from './hooks';
import { BOOKING_LIMIT, bookFor, bookKinds, bookLabel, bookingCode, combinationCount, combinedOdds, decimalOdds, exactReturn, findScoreConflict, fixtureNamespace, groupByFixture, inPlaySportsbook, legFrom, MAX_FIXTURE_ID, MAX_GROUP_PICKS, MAX_LEGS, MAX_SINGLES, MAX_STAKE, MAX_SYSTEM_LEGS, MIN_STAKE, parseBooking, readCashoutQuote, selectionKey, selectionMarket, systemReturn, TICKET_UNITS, verifySlip, type BookKind, type Selection, type SlipMode } from './book-data';
import { stakeAmount, token } from './network';
import { Amount, BrandMark, ErrorBox, WalletGate, type Session } from './ui';

const storeKey = `zmarket-odds-slip-v2-${fixtureNamespace}`;
const liveStoreKey = inPlaySportsbook ? `${storeKey}-live-${inPlaySportsbook.address.toLowerCase()}` : undefined;
type OriginalTicket = { id: bigint; book: BookKind; account: Address; stake: bigint; potentialReturn: bigint };
type SlipState = {
  picks: Selection[];
  picksFor: (book: BookKind) => Selection[];
  kind: BookKind;
  setKind: (book: BookKind) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: (pick: Selection, book?: BookKind) => void;
  remove: (key: string) => void;
  change: (picks: Selection[]) => void;
  booking: { revision: number; mode?: SlipMode; size?: number; book?: BookKind };
  loadBooking: (picks: Selection[], book: BookKind, mode: SlipMode, size?: number) => void;
  edit?: OriginalTicket;
  startEdit: (ticket: OriginalTicket, picks: Selection[]) => void;
  finishEdit: () => void;
};
const context = createContext<SlipState | undefined>(undefined);

function storedPicks(storageKey?: string): Selection[] {
  if (!storageKey) return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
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
  const [drafts, setDrafts] = useState<Record<BookKind, Selection[]>>(() => ({ prematch: storedPicks(storeKey), live: storedPicks(liveStoreKey) }));
  const [kind, setKind] = useState<BookKind>(drafts.prematch.length === 0 && drafts.live.length ? 'live' : 'prematch');
  const [editing, setEditing] = useState<{ ticket: OriginalTicket; picks: Selection[] }>();
  const picksFor = (book: BookKind) => editing?.ticket.book === book ? editing.picks : drafts[book];
  const picks = picksFor(kind);
  const [open, setOpen] = useState(false);
  const [booking, setBooking] = useState<SlipState['booking']>({ revision: 0 });
  function saveDraft(book: BookKind, values: Selection[]) {
    setDrafts(previous => ({ ...previous, [book]: values }));
    const storageKey = book === 'live' ? liveStoreKey : storeKey;
    try { if (storageKey) localStorage.setItem(storageKey, JSON.stringify(values)); }
    catch { /* Storage can be disabled by the browser. */ }
  }
  function change(values: Selection[]) {
    if (editing) setEditing({ ...editing, picks: values });
    else saveDraft(kind, values);
  }
  function remove(key: string) {
    change(picks.filter(pick => selectionKey(pick) !== key));
  }
  function toggle(pick: Selection, book: BookKind = 'prematch') {
    if ((book === 'live' && !liveStoreKey) || (editing && editing.ticket.book !== book)) return;
    const current = picksFor(book);
    setKind(book);
    const update = (values: Selection[]) => {
      if (editing) setEditing({ ...editing, picks: values });
      else saveDraft(book, values);
    };
    const key = selectionKey(pick);
    if (current.some(old => selectionKey(old) === key)) {
      update(current.filter(old => selectionKey(old) !== key));
      return;
    }
    const group = selectionMarket(pick);
    const replacement = current.findIndex(old => selectionMarket(old) === group);
    if (replacement >= 0) {
      update(current.map((old, i) => i === replacement ? pick : old));
    } else {
      if (current.length >= MAX_LEGS) {
        setOpen(true);
        return;
      }
      update([...current, pick]);
    }
    if (window.matchMedia('(min-width: 1000px)').matches) setOpen(true);
  }
  function loadBooking(values: Selection[], book: BookKind, mode: SlipMode, size?: number) {
    setEditing(undefined);
    setKind(book);
    saveDraft(book, values);
    setBooking(previous => ({ revision: previous.revision + 1, mode, size, book }));
    setOpen(true);
  }
  function startEdit(ticket: OriginalTicket, values: Selection[]) {
    setKind(ticket.book);
    setEditing({ ticket, picks: values });
    setBooking(previous => ({ revision: previous.revision + 1 }));
    setOpen(true);
  }
  function finishEdit() {
    setEditing(undefined);
    setBooking(previous => ({ revision: previous.revision + 1 }));
  }
  return <context.Provider value={{ picks, picksFor, kind, setKind, open, setOpen, toggle, remove, change, booking, loadBooking, edit: editing?.ticket, startEdit, finishEdit }}>{children}</context.Provider>;
}

export function useSlip() {
  const slip = useContext(context);
  if (!slip) throw new Error('Bet slip is unavailable.');
  return slip;
}

export function SlipButton() {
  const slip = useSlip();
  const count = slip.picksFor('prematch').length + slip.picksFor('live').length;
  return <button className="wallet-button slip-button" aria-label={`Bet slip (${count})`} aria-expanded={slip.open} aria-controls="site-slip" onClick={() => slip.setOpen(!slip.open)}>
    <Layers3 size={15} /><span>Bet slip</span><b aria-label={`${count} selections`}>{count}</b>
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
        window.location.hash = `/booking/${bookingCode(booking.picks, booking.mode, booking.size, booking.book)}`;
      }}>
        <label htmlFor="load-booking">Booking code or link</label>
        <div className="booking-input"><input id="load-booking" value={entry} maxLength={BOOKING_LIMIT + 120} autoComplete="off" spellCheck={false} onChange={event => setEntry(event.target.value)} /><button className="secondary" type="submit">Review</button></div>
        {error && <span role="alert">{error}</span>}
      </form>
    </details>
  </div>;
}

export function BookSlip({ session }: { session: Session }) {
  const { booking, kind } = useSlip();
  return <SlipPanel key={`${kind}-${booking.revision}`} session={session}
    initialMode={booking.book === kind ? booking.mode : undefined} initialSize={booking.book === kind ? booking.size : undefined} />;
}

function SlipPanel({ session, initialMode, initialSize = 2 }: { session: Session; initialMode?: SlipMode; initialSize?: number }) {
  const { open, setOpen, kind, setKind, picks, picksFor, remove, change, edit, finishEdit } = useSlip();
  const contract = bookFor(kind);
  const [modeOverride, setMode] = useState(initialMode);
  const [systemChoice, setSystemChoice] = useState(initialSize);
  const [stakeInput, setStake] = useState(edit ? formatUnits(edit.stake, 6) : '');
  const [stakeStyle, setStakeStyle] = useState<'total' | 'each'>('total');
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  const ordered = useMemo(() => [...picks].sort((a, b) => BigInt(a.fixtureId) < BigInt(b.fixtureId) ? -1 : BigInt(a.fixtureId) > BigInt(b.fixtureId) ? 1 : 0), [picks]);
  const matchGroups = useMemo(() => [...groupByFixture(ordered).values()], [ordered]);
  const duplicates = matchGroups.length !== picks.length;
  const canMultiple = picks.length >= 2;
  const canSystem = !duplicates && picks.length >= 3 && picks.length <= MAX_SYSTEM_LEGS;
  const mode: SlipMode = (modeOverride === 'multiple' || edit) && canMultiple ? 'multiple' : modeOverride === 'system' && canSystem ? 'system' : 'singles';
  const systemSize = Math.min(systemChoice, picks.length - 1);
  const systems = mode === 'system' ? combinationCount(picks.length, systemSize) : 0;
  const stake = stakeAmount(stakeInput);
  const keys = picks.map(selectionKey).join(',');
  const needsJointQuote = !edit && mode === 'multiple' && duplicates;
  const priceCheck = useQuery(`slip-${kind}-${open}-${keys}-${needsJointQuote}`, () => open && picks.length ? verifySlip(picks, needsJointQuote, kind) : Promise.resolve(undefined), session.refresh + retry, open && picks.length ? kind === 'live' ? 8000 : 30000 : 0);
  const editQuote = useQuery(`edit-quote-${kind}-${open}-${edit?.id}-${session.account}`,
    () => open && edit && edit.account === session.account ? readCashoutQuote(edit.id, TICKET_UNITS, kind) : Promise.resolve(undefined),
    session.refresh + retry, open && edit ? kind === 'live' ? 8000 : 20000 : 0);
  const [credit, units] = editQuote.data ?? [0n, 0];
  const current = priceCheck.data;
  const deadlineFor = (pick: Selection) => current?.deadlines.get(pick.fixtureId) ?? (kind === 'live' ? 0 : pick.kickoff - 300);
  const groups = matchGroups.map(group => ({ fixtureId: BigInt(group[0].fixtureId), selections: group.map(pick => pick.selection),
    price: group.length === 1 ? group[0].price : current?.quotes.get(group[0].fixtureId) ?? 0,
  }));
  const oversizedGroup = needsJointQuote && groups.some(group => group.selections.length > MAX_GROUP_PICKS);
  const noJointQuote = needsJointQuote && groups.some(group => group.price === 0);
  const quoteIssues = useMemo(() => {
    if (!needsJointQuote || !current || priceCheck.error) return [];
    return matchGroups.flatMap(group => {
      const first = group[0];
      if (group.length < 2 || group.length > MAX_GROUP_PICKS || current.quotes.get(first.fixtureId) ||
          group.some(pick => !current.prices.get(selectionKey(pick)))) return [];
      return [{ first, conflict: findScoreConflict(group) }];
    });
  }, [needsJointQuote, current, priceCheck.error, matchGroups]);
  const openQuoteIssues = quoteIssues.filter(({ first }) => session.now < deadlineFor(first));
  const conflictingPicks = new Set(openQuoteIssues.flatMap(({ conflict }) => conflict.map(selectionKey)));
  const history = kind === 'live' ? '/portfolio/live' : '/portfolio';
  const changed = Boolean(current && picks.some(pick => {
    const listed = current.prices.get(selectionKey(pick));
    return listed && listed !== pick.price;
  }));
  const unavailable = Boolean(current && picks.some(pick => !current.prices.get(selectionKey(pick)))) ||
    picks.some(pick => session.now >= deadlineFor(pick));
  const validMode = edit ? !duplicates && picks.length > 0 : mode === 'multiple' ? canMultiple : mode === 'system' ? canSystem : picks.length > 0 && picks.length <= MAX_SINGLES;
  const singleCount = BigInt(picks.length);
  const singleStakes = picks.map((_, i) => {
    if (stakeStyle === 'each') return stake;
    return stake / singleCount + (BigInt(i) < stake % singleCount ? 1n : 0n);
  });
  const committed = edit || mode !== 'singles' || stakeStyle === 'total' ? stake : stake * singleCount;
  const perTicketValid = mode !== 'singles'
    ? stake >= MIN_STAKE && stake <= MAX_STAKE
    : singleStakes.length > 0 && singleStakes.every(value => value >= MIN_STAKE && value <= MAX_STAKE);
  const singleReturns = picks.map((pick, index) => exactReturn(singleStakes[index], [pick]));
  const systemWin = useMemo(() => mode === 'system' ? systemReturn(stake, ordered, systemSize) : 0n, [mode, stake, ordered, systemSize]);
  const expected = mode === 'system' ? systemWin : mode === 'multiple' ? exactReturn(stake, groups) : singleReturns.reduce((sum, amount) => sum + amount, 0n);
  const lowestSingle = singleReturns.reduce((lowest, amount) => amount < lowest ? amount : lowest, expected);
  const available = session.balance?.balance;
  const requiredFunds = committed > credit ? committed - credit : 0n;
  const allowance = kind === 'live' ? session.balance?.liveAllowance : session.balance?.bookAllowance;
  const authorize = allowance !== undefined && allowance < requiredFunds;
  const releasedReserve = edit ? edit.potentialReturn * BigInt(units) / BigInt(TICKET_UNITS) : 0n;
  const solvent = current && expected <= current.reserve + releasedReserve + committed - credit;
  const editAllowed = Boolean(!edit || (credit > 0n && !editQuote.error && session.confirmed !== undefined &&
    edit.account === session.account && stake >= edit.stake * BigInt(units) / BigInt(TICKET_UNITS)));
  const valid = validMode && perTicketValid && available !== undefined &&
    requiredFunds <= available && Boolean(solvent) && !unavailable && !changed && !noJointQuote && !priceCheck.error && !session.busy && editAllowed;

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
        encodeFunctionData({ abi: token.abi, functionName: 'approve', args: [contract.address, requiredFunds] }));
      return;
    }
    const legs = (mode !== 'singles' ? ordered : picks).map(legFrom);
    if (edit) {
      const data = encodeFunctionData({ abi: contract.abi, functionName: 'editBet', args: [edit.id, legs, stake, units, credit, BigInt(session.now + 120)] });
      if (await session.send('Replace ticket', contract.address, data)) {
        finishEdit();
        window.location.hash = history;
      }
      return;
    }
    const data = needsJointQuote
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeGroupedMultiple', args: [groups, stake] })
      : mode === 'system'
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeSystem', args: [legs, systemSize, stake] })
      : mode === 'multiple'
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeMultiple', args: [legs, stake] })
      : encodeFunctionData({ abi: contract.abi, functionName: 'placeSingles', args: [legs, stake, stakeStyle === 'total'] });
    const ok = await session.send(`Place ${mode === 'system' ? 'System' : mode === 'multiple' ? 'Multiple' : 'Singles'}`, contract.address, data);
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
    const count = picksFor('prematch').length + picksFor('live').length;
    return count > 0 || edit ? <button className="primary mobile-slip-launcher" aria-label="Open bet slip from bottom" onClick={() => setOpen(true)}>
      <Layers3 size={16} /> Bet slip <b>{count}</b>
    </button> : null;
  }
  return <aside className="panel site-slip" id="site-slip" aria-label="Bet slip">
    <div className="ticket-top"><div className="section-label"><BrandMark /> {edit ? `Edit ticket #${edit.id}` : 'Bet slip'}</div><button className="icon-button" type="button" aria-label="Close bet slip" onClick={() => setOpen(false)}><X size={19} /></button></div>
    {inPlaySportsbook && !edit && <div className="filter-tabs slip-mode" role="group" aria-label="Bet slip markets">
      {bookKinds.map(book => <button type="button" className={book === kind ? 'selected' : ''} key={book} aria-pressed={book === kind}
        onClick={() => setKind(book)}>{bookLabel[book]} ({picksFor(book).length})</button>)}
    </div>}
    {edit && <p className="slip-note">Select the replacement picks and stake. A successful edit applies the original ticket’s Cashout offer. <button className="link-button" type="button" onClick={finishEdit}>Cancel edit</button></p>}
    {notice && <p className="slip-notice" role="status">{notice} <a href={`#${history}`}>My bets</a></p>}
    {!picks.length ? <><p>Tap an available price to add a selection.</p>{!edit && <BookingTools close={() => setOpen(false)} />}</> : <>
      {!edit && <div className="filter-tabs slip-mode" role="group" aria-label="Ticket type">
        <button aria-pressed={mode === 'singles'} className={mode === 'singles' ? 'selected' : ''} onClick={() => setMode('singles')}>Singles</button>
        <button aria-pressed={mode === 'multiple'} className={mode === 'multiple' ? 'selected' : ''} onClick={() => setMode('multiple')} disabled={!canMultiple} aria-describedby={!canMultiple ? 'multiple-availability' : undefined}>Multiple</button>
        <button aria-pressed={mode === 'system'} className={mode === 'system' ? 'selected' : ''} onClick={() => setMode('system')} disabled={!canSystem} title="System bets use picks from 3 to 15 different matches">System</button>
      </div>}
      {!edit && !canMultiple && <p className="slip-note" id="multiple-availability">Add a second selection to build a Multiple.</p>}
      {edit && duplicates && <ErrorBox>Choose one selection per fixture when editing a ticket.</ErrorBox>}
      {openQuoteIssues.length > 0 && <ErrorBox>
        {openQuoteIssues.map(({ first, conflict }) => <span className="joint-quote-issue" key={first.fixtureId}>
          <strong>{first.match}</strong>
          {conflict.length ? <>These picks can’t all win together. {conflict.map(pick => pick.label).join(' + ')}.</> : 'Combined odds are unavailable for this match. Its selections are still priced individually.'}
        </span>)}
        Change the picks or <button className="link-button" onClick={() => setMode('singles')}>switch to Singles</button>.
      </ErrorBox>}
      <div className="slip-selection-tools"><span>{picks.length} {picks.length === 1 ? 'selection' : 'selections'}</span><button className="link-button" onClick={() => change([])}>Remove all</button></div>
      <div className="slip-picks">{picks.map((pick, index) => {
        const key = selectionKey(pick);
        const live = current?.prices.get(key);
        const closed = session.now >= deadlineFor(pick) || live === 0;
        return <div className="slip-pick" key={key}>
          <div><strong>{pick.label}</strong><small>{pick.match}</small>
            {conflictingPicks.has(key) && <small className="slip-conflict">Conflicts in this Multiple</small>}
            {mode === 'singles' && stake > 0n ? <small>Stake <Amount value={singleStakes[index]} /></small> : null}</div>
          <div><strong>{closed ? 'Closed' : decimalOdds(pick.price)}</strong>
            {live && live !== pick.price ? <small>Now {decimalOdds(live)}</small> : null}</div>
          <button className="icon-button" type="button" aria-label={`Remove ${pick.label}`} onClick={() => remove(key)}><X size={15} /></button>
        </div>;
      })}</div>
      {mode === 'singles' && picks.length > MAX_SINGLES && <ErrorBox>Place up to {MAX_SINGLES} Singles in one transaction.</ErrorBox>}
      {priceCheck.error ? <ErrorBox>Couldn’t refresh prices. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {oversizedGroup && <ErrorBox>Use up to {MAX_GROUP_PICKS} selections from one match in a Multiple.</ErrorBox>}
      {needsJointQuote && matchGroups.some((group, index) => group.length > 1 && groups[index].price > 0) && <dl className="data-list joint-odds">{matchGroups.map((group, index) => group.length > 1 && groups[index].price > 0 && <div key={group[0].fixtureId}>
        <dt>{group[0].match} · {group.length} picks</dt><dd>{decimalOdds(groups[index].price)}</dd>
      </div>)}</dl>}
      {changed && <button className="secondary full" onClick={acceptPrices}>Accept updated odds</button>}
      {unavailable && <p>{kind === 'live' ? 'Waiting for fresh odds on one or more selections.' : 'Remove selections that have closed or lost their price.'}</p>}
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
        {edit && <><div><dt>Cashout credit</dt><dd>{credit ? <Amount value={credit} /> : '—'}</dd></div>
          <div><dt>{credit > committed ? 'Returned to wallet' : 'From your wallet'}</dt><dd><Amount value={credit > committed ? credit - committed : requiredFunds} /></dd></div></>}
        <div><dt>Potential win</dt><dd>{noJointQuote ? '—' : <>{mode === 'singles' && picks.length > 1 && stake > 0n ? <>{decimalOdds(lowestSingle)} – </> : null}<Amount value={expected} /></>}</dd></div>
      </dl>
      {stakeInput && !perTicketValid && <p>Each ticket needs a stake from 1 to 100 zUSDC.</p>}
      {edit && !editAllowed && <p>{credit ? 'The replacement stake must cover your remaining stake, and the original wallet must be connected.' : 'The original ticket currently has no Cashout offer.'}</p>}
      {available !== undefined && requiredFunds > available && <p>Insufficient zUSDC. <a href="#/faucet">Get test funds</a></p>}
      {current && !solvent && <p>The available testnet reserve cannot cover this return. Reduce the stake or selections.</p>}
      {!session.ready ? <WalletGate session={session} /> : <button className="primary full" disabled={!valid} onClick={place}>{authorize ? 'Approve zUSDC' : edit ? 'Confirm edit' : 'Place bet'} <ArrowRight size={16} /></button>}
      <p className="slip-note">{mode === 'system' ? 'Your total stake is split across all combinations. Successful combinations contribute to one payout. ' : mode === 'singles' && picks.length > 1 ? 'The range shows the smallest payout from one winning ticket up to all tickets winning. ' : ''}The LitVM reserve backs the full quoted return of every accepted ticket.</p>
      {current && <p className="slip-note">Available sportsbook reserve <strong><Amount value={current.reserve} /></strong></p>}
      {!edit && <BookingTools key={`${mode}-${keys}-${systemSize}`} code={noJointQuote || (kind === 'live' && unavailable) ? undefined : bookingCode(picks, mode, systemSize, kind)} close={() => setOpen(false)} />}
    </>}
  </aside>;
}
