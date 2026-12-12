import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Layers3, X } from 'lucide-react';
import { encodeFunctionData, formatUnits, type Address } from 'viem';
import { useQuery } from './hooks';
import { activeBook, bankerSystemsAvailable, BOOKING_LIMIT, bookFor, bookHistoryPath, bookingCode, combinationCount, combinedOdds, decimalOdds, exactReturn, findScoreConflict, fixtureNamespace, flexiBookAbi, flexiReturn, flexiTicketsAvailable, groupByFixture, legFrom, MAX_FIXTURE_ID, MAX_GROUP_PICKS, MAX_LEGS, MAX_SINGLES, MAX_STAKE, MAX_SYSTEM_LEGS, MIN_STAKE, parseBooking, parseTicketBooking, readCashoutQuote, selectionKey, selectionMarket, supportsInPlay, systemReturn, ticketBookingCode, TICKET_UNITS, verifySlip, type BookKind, type Selection, type SlipMode } from './book-data';
import { readSportsbookAllowance } from './data';
import { MAX_FOOTBALL_SELECTION, selectionPeriod } from './football-periods';
import { stakeAmount, token } from './network';
import { navigate } from './routes';
import { Amount, BrandMark, ErrorBox, WalletGate, type Session } from './ui';

const storeKey = `glovaryn-odds-slip-v2-${fixtureNamespace}`;
type OriginalTicket = { id: bigint; book: BookKind; account: Address; stake: bigint; potentialReturn: bigint };
type SlipState = {
  picks: Selection[];
  kind: BookKind;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: (pick: Selection) => void;
  remove: (key: string) => void;
  change: (picks: Selection[]) => void;
  booking: { revision: number; mode?: SlipMode; size?: number };
  loadBooking: (picks: Selection[], mode: SlipMode, size?: number) => void;
  edit?: OriginalTicket;
  startEdit: (ticket: OriginalTicket, picks: Selection[]) => void;
  finishEdit: () => void;
};
const context = createContext<SlipState | undefined>(undefined);

function storedPicks(): Selection[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storeKey) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const picks = raw.filter(pick =>
      pick && typeof pick.fixtureId === 'string' && /^[1-9]\d{0,19}$/.test(pick.fixtureId) && BigInt(pick.fixtureId) <= MAX_FIXTURE_ID &&
      Number.isSafeInteger(pick.selection) && pick.selection >= 100 && pick.selection <= MAX_FOOTBALL_SELECTION &&
      Number.isSafeInteger(pick.price) && pick.price >= 1_010_000 && pick.price <= 100_000_000 &&
      typeof pick.label === 'string' && pick.label.length <= 160 && typeof pick.match === 'string' &&
      pick.match.length <= 160 && Number.isSafeInteger(pick.kickoff) &&
      (pick.banker === undefined || pick.banker === true) &&
      (pick.live === undefined || (pick.live === true && activeBook === 'live' && selectionPeriod(pick.selection) === 0)),
    ) as Selection[];
    return [...new Map(picks.map(pick => [selectionMarket(pick), pick])).values()].slice(0, MAX_LEGS);
  } catch { return []; }
}

export function SlipProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState(storedPicks);
  const [editing, setEditing] = useState<{ ticket: OriginalTicket; picks: Selection[] }>();
  const kind = editing?.ticket.book ?? activeBook;
  const picks = editing?.picks ?? draft;
  const [open, setOpen] = useState(false);
  const [booking, setBooking] = useState<SlipState['booking']>({ revision: 0 });
  function saveDraft(values: Selection[]) {
    setDraft(values);
    try { localStorage.setItem(storeKey, JSON.stringify(values)); }
    catch { /* Storage can be disabled by the browser. */ }
  }
  function change(values: Selection[]) {
    if (editing) setEditing({ ...editing, picks: values });
    else saveDraft(values);
  }
  function remove(key: string) {
    change(picks.filter(pick => selectionKey(pick) !== key));
  }
  function toggle(pick: Selection) {
    if (pick.live && !supportsInPlay(kind)) return;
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
    setEditing(undefined);
    saveDraft(values);
    setBooking(previous => ({ revision: previous.revision + 1, mode, size }));
    setOpen(true);
  }
  function startEdit(ticket: OriginalTicket, values: Selection[]) {
    setEditing({ ticket, picks: values });
    setBooking(previous => ({ revision: previous.revision + 1 }));
    setOpen(true);
  }
  function finishEdit() {
    setEditing(undefined);
    setBooking(previous => ({ revision: previous.revision + 1 }));
  }
  return <context.Provider value={{ picks, kind, open, setOpen, toggle, remove, change, booking, loadBooking, edit: editing?.ticket, startEdit, finishEdit }}>{children}</context.Provider>;
}

export function useSlip() {
  const slip = useContext(context);
  if (!slip) throw new Error('Bet slip is unavailable.');
  return slip;
}

export function SlipButton() {
  const slip = useSlip();
  const count = slip.picks.length;
  return <button className="wallet-button slip-button" aria-label={`Bet slip (${count})`} aria-expanded={slip.open} aria-controls="site-slip" onClick={() => slip.setOpen(!slip.open)}>
    <Layers3 size={15} /><span>Bet slip</span><b aria-label={`${count} selections`}>{count}</b>
  </button>;
}

function BookingTools({ code, close }: { code?: string; close: () => void }) {
  const [entry, setEntry] = useState('');
  const [share, setShare] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const link = code ? new URL(`/booking/${code}`, window.location.origin).href : '';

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
        const input = /^(?:https?:\/\/[^\s/#?]+)?\/(?:#\/)?booking\/([^\s/?#]+)\/?(?:[?#].*)?$/i.exec(value)?.[1] ?? value;
        const booking = parseBooking(input);
        const ticket = parseTicketBooking(input);
        const code = booking ? bookingCode(booking.picks, booking.mode, booking.size) : ticket && ticketBookingCode(ticket.id, ticket.kind);
        if (!code) {
          setError('Enter a valid Glovaryn booking code or link.');
          return;
        }
        setError('');
        close();
        navigate(`/booking/${code}`);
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
    initialMode={booking.mode} initialSize={booking.size} />;
}

function SlipPanel({ session, initialMode, initialSize = 2 }: { session: Session; initialMode?: SlipMode; initialSize?: number }) {
  const { open, setOpen, kind, picks, remove, change, edit, finishEdit } = useSlip();
  const contract = bookFor(kind);
  const [modeOverride, setMode] = useState(initialMode);
  const [systemChoice, setSystemChoice] = useState(initialSize);
  const [flexiChoice, setFlexiChoice] = useState(initialSize);
  const [stakeInput, setStake] = useState(edit ? formatUnits(edit.stake, 6) : '');
  const [stakeStyle, setStakeStyle] = useState<'total' | 'each'>('total');
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  const ordered = useMemo(() => [...picks].sort((a, b) => BigInt(a.fixtureId) < BigInt(b.fixtureId) ? -1 : BigInt(a.fixtureId) > BigInt(b.fixtureId) ? 1 : 0), [picks]);
  const matchGroups = useMemo(() => [...groupByFixture(ordered).values()], [ordered]);
  const duplicates = matchGroups.length !== picks.length;
  const canMultiple = picks.length >= 2;
  const canSystem = !duplicates && picks.length >= 3 && picks.length <= MAX_SYSTEM_LEGS;
  const showFlexi = !edit && flexiTicketsAvailable && kind === activeBook;
  const mode: SlipMode = (modeOverride === 'multiple' || edit) && canMultiple ? 'multiple' : modeOverride === 'system' && canSystem ? 'system' :
    modeOverride === 'flexi' && showFlexi && canSystem ? 'flexi' : 'singles';
  const flexiRequired = Math.min(Math.max(flexiChoice, 1), picks.length - 1);
  const canChooseBankers = mode === 'system' && bankerSystemsAvailable && kind === activeBook;
  const bankerCount = canChooseBankers ? picks.filter(pick => pick.banker).length : 0;
  const minSystemSize = Math.max(2, bankerCount + 1);
  const systemSize = Math.min(Math.max(systemChoice, minSystemSize), picks.length - 1);
  const validBankers = bankerCount < systemSize;
  const systems = mode === 'system' && validBankers ? combinationCount(picks.length - bankerCount, systemSize - bankerCount) : 0;
  const stake = stakeAmount(stakeInput);
  const keys = picks.map(selectionKey).join(',');
  const needsJointQuote = !edit && mode === 'multiple' && duplicates;
  const { scoreConflicts, fixturesToQuote } = useMemo(() => {
    const scoreConflicts = new Map<string, Selection[]>();
    const fixturesToQuote = new Set<string>();
    if (needsJointQuote) {
      for (const group of matchGroups) {
        if (group.length < 2 || group.length > MAX_GROUP_PICKS) continue;
        const { fixtureId } = group[0];
        const conflict = findScoreConflict(group);
        if (conflict.length) scoreConflicts.set(fixtureId, conflict);
        else fixturesToQuote.add(fixtureId);
      }
    }
    return { scoreConflicts, fixturesToQuote };
  }, [needsJointQuote, matchGroups]);
  const hasLivePicks = picks.some(pick => pick.live);
  const priceCheck = useQuery(`slip-${kind}-${open}-${keys}-${needsJointQuote}`, () => open && picks.length ? verifySlip(picks, fixturesToQuote, kind) : Promise.resolve(undefined), session.refresh + retry, open && picks.length ? hasLivePicks ? 8000 : 30000 : 0);
  const editQuote = useQuery(`edit-quote-${kind}-${open}-${edit?.id}-${session.account}`,
    () => open && edit && edit.account === session.account ? readCashoutQuote(edit.id, TICKET_UNITS, kind) : Promise.resolve(undefined),
    session.refresh + retry, open && edit ? supportsInPlay(kind) ? 8000 : 20000 : 0);
  const [credit, units] = editQuote.data ?? [0n, 0];
  const current = priceCheck.data;
  const checkingPrices = !current && !priceCheck.error;
  const deadlineFor = (pick: Selection) => pick.live ? current?.deadlines.get(pick.fixtureId) ?? pick.kickoff + 7200 : pick.kickoff - 300;
  const groups = matchGroups.map(group => ({ fixtureId: BigInt(group[0].fixtureId), selections: group.map(pick => pick.selection),
    price: group.length === 1 ? group[0].price : current?.quotes.get(group[0].fixtureId) ?? 0,
  }));
  const oversizedGroup = needsJointQuote && groups.some(group => group.selections.length > MAX_GROUP_PICKS);
  const noJointQuote = needsJointQuote && groups.some(group => group.price === 0);
  const openQuoteIssues = needsJointQuote ? matchGroups.flatMap(group => {
    const first = group[0];
    const conflict = scoreConflicts.get(first.fixtureId);
    if (conflict && (first.live || session.now < deadlineFor(first))) return [{ first, conflict }];
    if (!fixturesToQuote.has(first.fixtureId) || !current || priceCheck.error || session.now >= deadlineFor(first) ||
        current.quotes.get(first.fixtureId) || group.some(pick => !current.prices.get(selectionKey(pick)))) return [];
    return [{ first, conflict: [] }];
  }) : [];
  const conflictingPicks = new Set(openQuoteIssues.flatMap(({ conflict }) => conflict.map(selectionKey)));
  const history = bookHistoryPath(kind);
  const changed = Boolean(current && picks.some(pick => {
    const listed = current.prices.get(selectionKey(pick));
    return listed && listed !== pick.price;
  }));
  const isUnavailable = (pick: Selection) => session.now >= deadlineFor(pick) || current?.prices.get(selectionKey(pick)) === 0;
  const unavailable = picks.some(isUnavailable);
  const validMode = edit ? !duplicates && picks.length > 0 : mode === 'multiple' ? canMultiple : mode === 'system' ? canSystem && validBankers : picks.length > 0 && picks.length <= MAX_SINGLES;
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
  const systemWin = useMemo(() => !systems ? 0n : systemReturn(stake,
    canChooseBankers ? ordered : ordered.map(({ price }) => ({ price })), systemSize), [canChooseBankers, systems, stake, ordered, systemSize]);
  const expected = mode === 'flexi' ? flexiReturn(stake, ordered, flexiRequired) : mode === 'system' ? systemWin :
    mode === 'multiple' ? exactReturn(stake, groups) : singleReturns.reduce((sum, amount) => sum + amount, 0n);
  const lowestSingle = singleReturns.reduce((lowest, amount) => amount < lowest ? amount : lowest, expected);
  const available = session.balance?.balance;
  const requiredFunds = committed > credit ? committed - credit : 0n;
  const account = session.account;
  const needsEarlierAllowance = (kind === 'earlier' || kind === 'original') && open && edit?.account === account && requiredFunds > 0n;
  const earlierAllowance = useQuery(`allowance-${contract.address}-${account}-${needsEarlierAllowance}`,
    () => needsEarlierAllowance && account ? readSportsbookAllowance(account, contract.address) : Promise.resolve(undefined), session.refresh + retry);
  const allowance = kind === 'live' ? session.balance?.liveAllowance : kind === 'prematch' ? session.balance?.bookAllowance : earlierAllowance.data;
  const authorize = allowance !== undefined && allowance < requiredFunds;
  const releasedReserve = edit ? edit.potentialReturn * BigInt(units) / BigInt(TICKET_UNITS) : 0n;
  const solvent = current && expected <= current.reserve + releasedReserve + committed - credit;
  const editAllowed = Boolean(!edit || (credit > 0n && !editQuote.error && session.confirmed !== undefined &&
    edit.account === session.account && stake >= edit.stake * BigInt(units) / BigInt(TICKET_UNITS)));
  const valid = validMode && perTicketValid && available !== undefined &&
    requiredFunds <= available && (requiredFunds === 0n || allowance !== undefined && !earlierAllowance.error) &&
    Boolean(solvent) && !unavailable && !changed && !noJointQuote && !priceCheck.error && !session.busy && editAllowed;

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
        navigate(history);
      }
      return;
    }
    const bankers = bankerCount ? ordered.reduce((mask, pick, index) => pick.banker ? mask | 1 << index : mask, 0) : 0;
    const data = mode === 'flexi'
      ? encodeFunctionData({ abi: flexiBookAbi, functionName: 'placeFlexi', args: [legs, flexiRequired, stake, expected] })
      : needsJointQuote
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeGroupedMultiple', args: [groups, stake] })
      : bankers
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeSystemWithBankers', args: [legs, systemSize, bankers, stake] })
      : mode === 'system'
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeSystem', args: [legs, systemSize, stake] })
      : mode === 'multiple'
      ? encodeFunctionData({ abi: contract.abi, functionName: 'placeMultiple', args: [legs, stake] })
      : encodeFunctionData({ abi: contract.abi, functionName: 'placeSingles', args: [legs, stake, stakeStyle === 'total'] });
    const label = { flexi: 'Flexi', system: 'System', multiple: 'Multiple', singles: 'Singles' }[mode];
    const ok = await session.send(`Place ${label}`, contract.address, data);
    if (ok) {
      change([]);
      setStake('');
      setMode(undefined);
      setSystemChoice(2);
      setFlexiChoice(2);
      setStakeStyle('total');
      setNotice('Your bet is booked. View its status in My bets.');
    }
  }

  if (!open) {
    const count = picks.length;
    return count > 0 || edit ? <button className="primary mobile-slip-launcher" aria-label="Open bet slip from bottom" onClick={() => setOpen(true)}>
      <Layers3 size={16} /> Bet slip <b>{count}</b>
    </button> : null;
  }
  return <aside className="panel site-slip" id="site-slip" aria-label="Bet slip">
    <div className="ticket-top"><div className="section-label"><BrandMark /> {edit ? `Edit ticket #${edit.id}` : 'Bet slip'}</div><button className="icon-button" type="button" aria-label="Close bet slip" onClick={() => setOpen(false)}><X size={19} /></button></div>
    <div className="site-slip-body">
      {edit && <p className="slip-note">Select the replacement picks and stake. A successful edit applies the original ticket’s Cashout offer. <button className="link-button" type="button" onClick={finishEdit}>Cancel edit</button></p>}
      {Boolean(earlierAllowance.error) && <ErrorBox>Couldn’t check the earlier sportsbook’s zUSDC approval. <button className="link-button" type="button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>}
      {notice && <p className="slip-notice" role="status">{notice} <a href={history}>My bets</a></p>}
      {!picks.length ? <><p>Tap an available price to add a selection.</p>{!edit && <BookingTools close={() => setOpen(false)} />}</> : <>
        {!edit && <div className="filter-tabs slip-mode" role="group" aria-label="Ticket type">
          <button aria-pressed={mode === 'singles'} className={mode === 'singles' ? 'selected' : ''} onClick={() => setMode('singles')}>Singles</button>
          <button aria-pressed={mode === 'multiple'} className={mode === 'multiple' ? 'selected' : ''} onClick={() => setMode('multiple')} disabled={!canMultiple} aria-describedby={!canMultiple ? 'multiple-availability' : undefined}>Multiple</button>
          <button aria-pressed={mode === 'system'} className={mode === 'system' ? 'selected' : ''} onClick={() => setMode('system')} disabled={!canSystem} title="System bets use picks from 3 to 15 different matches">System</button>
          {showFlexi && <button aria-pressed={mode === 'flexi'} className={mode === 'flexi' ? 'selected' : ''}
            onClick={() => setMode('flexi')} disabled={!canSystem} title="Flexi bets use picks from 3 to 15 different matches">Flexi</button>}
        </div>}
        {!edit && !canMultiple && <p className="slip-note" id="multiple-availability">Add a second selection to build a Multiple.</p>}
        {edit && duplicates && <ErrorBox>Choose one selection per fixture when editing a ticket.</ErrorBox>}
        {openQuoteIssues.length > 0 && <ErrorBox>
          {openQuoteIssues.map(({ first, conflict }) => <span className="joint-quote-issue" key={first.fixtureId}>
            <strong>{first.match}</strong>
            {conflict.length ? <>These picks can’t all win together. {conflict.map(pick => pick.label).join(' + ')}.</> : 'Combined odds are unavailable for these picks. Individual odds are available.'}
          </span>)}
          Change the picks or <button className="link-button" onClick={() => setMode('singles')}>switch to Singles</button>.
        </ErrorBox>}
        <div className="slip-selection-tools"><span>{picks.length} {picks.length === 1 ? 'selection' : 'selections'}</span><button className="link-button" onClick={() => change([])}>Remove all</button></div>
        <div className="slip-picks">{picks.map((pick, index) => {
          const key = selectionKey(pick);
          const live = current?.prices.get(key);
          const closed = isUnavailable(pick);
          const priceLabel = pick.live && !current ? (checkingPrices ? 'Checking…' : 'Unverified') : decimalOdds(pick.price);
          return <div className="slip-pick" key={key}>
            <div><strong>{pick.label}</strong><small>{pick.match}{pick.live ? ' · In-play' : ''}</small>
              {conflictingPicks.has(key) && <small className="slip-conflict">Conflicts in this Multiple</small>}
              {canChooseBankers && <button type="button" className="slip-banker" aria-label={`Banker for ${pick.label} in ${pick.match}`}
                aria-pressed={Boolean(pick.banker)} disabled={!pick.banker && bankerCount >= picks.length - 2}
                onClick={() => change(picks.map(old => selectionKey(old) === key ? { ...old, banker: pick.banker ? undefined : true } : old))}>Banker</button>}
              {mode === 'singles' && stake > 0n ? <small>Stake <Amount value={singleStakes[index]} /></small> : null}</div>
            <div><strong>{closed ? 'Closed' : priceLabel}</strong>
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
        {changed && !priceCheck.error && <button className="secondary full" onClick={acceptPrices}>Accept updated odds</button>}
        {picks.some(pick => pick.live && isUnavailable(pick)) && <p>Waiting for fresh odds on one or more selections.</p>}
        {picks.some(pick => !pick.live && isUnavailable(pick)) && <p>Remove selections that have closed or lost their price.</p>}
        {mode === 'system' && (validBankers ? <label className="system-options">System size <select value={systemSize} onChange={event => setSystemChoice(Number(event.target.value))}>
          {Array.from({ length: picks.length - minSystemSize }, (_, index) => index + minSystemSize).map(size => <option key={size} value={size}>
            {size} of {picks.length} · {combinationCount(picks.length - bankerCount, size - bankerCount)} combinations
          </option>)}
        </select></label> : <ErrorBox>Leave at least two selections unmarked as Bankers.</ErrorBox>)}
        {mode === 'flexi' && <label className="system-options">Correct picks needed <select value={flexiRequired} onChange={event => setFlexiChoice(Number(event.target.value))}>
          {Array.from({ length: picks.length - 1 }, (_, index) => index + 1).map(required => <option key={required} value={required}>
            At least {required} of {picks.length}
          </option>)}
        </select></label>}
        {mode === 'singles' && picks.length > 1 && <div className="filter-tabs slip-stake-options" role="group" aria-label="Apply the stake">
          <button className={stakeStyle === 'total' ? 'selected' : ''} aria-pressed={stakeStyle === 'total'} onClick={() => setStakeStyle('total')}>Total stake</button>
          <button className={stakeStyle === 'each' ? 'selected' : ''} aria-pressed={stakeStyle === 'each'} onClick={() => setStakeStyle('each')}>Per selection</button>
        </div>}
        <div className="slip-stake-table">
          <span>Type</span><span>Tickets</span><label htmlFor="book-stake">{mode === 'singles' && picks.length > 1 && stakeStyle === 'each' ? 'Stake per bet' : 'Total stake'}</label>
          <strong>{mode === 'system' ? `${systemSize} of ${picks.length}` : mode === 'singles' ? 'Single' : mode === 'flexi' ? 'Flexi' : 'Multiple'}</strong><strong>{mode === 'system' ? systems : mode === 'singles' ? picks.length : 1}</strong>
          <input id="book-stake" className="amount-input" inputMode="decimal" placeholder="0.00" value={stakeInput} onChange={event => setStake(event.target.value)} />
        </div>
        <div className="quick-amounts">{[5, 10, 25, 50].map(amount => <button key={amount} onClick={() => setStake(String(amount))}>{amount}</button>)}</div>
        <dl className="data-list">
          {mode === 'multiple' && <div><dt>Combined odds</dt><dd>{checkingPrices ? 'Checking…' : noJointQuote ? 'Unavailable' : decimalOdds(combinedOdds(groups))}</dd></div>}
          <div><dt>Total stake</dt><dd><Amount value={committed} /></dd></div>
          {edit && <><div><dt>Cashout credit</dt><dd>{credit ? <Amount value={credit} /> : 'Unavailable'}</dd></div>
            <div><dt>{credit > committed ? 'Returned to wallet' : 'From your wallet'}</dt><dd><Amount value={credit > committed ? credit - committed : requiredFunds} /></dd></div></>}
          <div><dt>Potential win</dt><dd>{checkingPrices ? 'Checking…' : noJointQuote ? 'Unavailable' : <>{mode === 'singles' && picks.length > 1 && stake > 0n ? <>{decimalOdds(lowestSingle)} to </> : null}<Amount value={expected} /></>}</dd></div>
        </dl>
        {stakeInput && !perTicketValid && <p>Each ticket needs a stake from 1 to 100 zUSDC.</p>}
        {edit && !editAllowed && <p>{credit ? 'The replacement stake must cover your remaining stake, and the original wallet must be connected.' : 'The original ticket currently has no Cashout offer.'}</p>}
        {available !== undefined && requiredFunds > available && <p>Insufficient zUSDC. <a href="/faucet">Get test funds</a></p>}
        {current && !solvent && <p>The available testnet reserve cannot cover this return. Reduce the stake or selections.</p>}
        {!session.ready ? <WalletGate session={session} /> : <button className="primary full" disabled={!valid} onClick={place}>{authorize ? 'Approve zUSDC' : edit ? 'Confirm edit' : 'Place bet'} <ArrowRight size={16} /></button>}
        <p className="slip-note">{mode === 'flexi' ? 'Reaching the threshold pays the full quoted return. Void picks can qualify the ticket for a recalculated return. ' : mode === 'system' ? 'Your total stake is split across all combinations. Successful combinations contribute to one payout. ' : mode === 'singles' && picks.length > 1 ? 'The range shows the smallest payout from one winning ticket up to all tickets winning. ' : ''}{canChooseBankers && 'A Banker is included in every combination. '}The LitVM reserve backs the full quoted return of every accepted ticket.</p>
        {current && <p className="slip-note">Available sportsbook reserve <strong><Amount value={current.reserve} /></strong></p>}
        {!edit && <BookingTools key={`${mode}-${keys}-${mode === 'flexi' ? flexiRequired : systemSize}-${picks.map(pick => pick.banker ? '1' : '0').join('')}`}
          code={!current || priceCheck.error || noJointQuote || unavailable || mode === 'system' && !validBankers ? undefined :
            bookingCode(canChooseBankers ? picks : picks.map(pick => ({ ...pick, banker: undefined })), mode, mode === 'flexi' ? flexiRequired : systemSize)} close={() => setOpen(false)} />}
      </>}
    </div>
  </aside>;
}
