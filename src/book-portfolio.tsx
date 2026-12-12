import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Copy } from 'lucide-react';
import { encodeFunctionData, isAddressEqual, type Address } from 'viem';
import { bookFor, bookHistoryPath, bookKinds, bookLabel, canClaimTicket, decimalOdds, gradeNames, isBanker, readBookRegistry, readMyTickets, readWinningBooks, supportsInPlay, ticketBookingCode, ticketViews, TICKET_UNITS, winClaims, type BookKind, type TicketCursor, type TicketView } from './book-data';
import { CashoutPanel } from './cashout';
import { useQuery } from './hooks';
import { readFixtureGroup, legLabel, matchPath, matchRoute, sportSourceLink, sportsHub, type Fixture } from './sports-data';
import { Amount, ClubCrest, Empty, ErrorBox, Loading, State, type Session } from './ui';
import { dateLabel, errorMessage } from './network';
import { navigate as navigateRoute } from './routes';

const firstPage = { offset: 0n };
const emptyText: Record<TicketView, string> = {
  All: 'No tickets on this page',
  Open: 'No open bets on this page',
  Cashout: 'No cashout offers on this page',
  Claimable: 'No claimable payouts on this page',
  Settled: 'No settled bets on this page',
};

type Props = { session: Session; account: NonNullable<Session['account']> };

async function loadFixtures(ids: readonly bigint[], registry: Address, blockNumber: bigint) {
  const fixtures = new Map<bigint, Fixture>();
  for (let offset = 0; offset < ids.length; offset += 24) {
    const rows = await readFixtureGroup(ids.slice(offset, offset + 24), registry, blockNumber);
    for (const fixture of rows) fixtures.set(fixture.id, fixture);
  }
  return fixtures;
}

function CopyTicketBooking({ code }: { code: string }) {
  const [status, setStatus] = useState<'copied' | 'manual'>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }

  return <>
    <button className="secondary" type="button" onClick={copy}><Copy size={13} /> Copy booking code</button>
    {status === 'copied' && <small role="status">Booking code copied.</small>}
    {status === 'manual' && <input className="ticket-booking-code" aria-label="Booking code" readOnly value={code} onFocus={event => event.target.select()} />}
  </>;
}

export function BookPortfolio({ initialBook: book, ...props }: Props & { initialBook: BookKind }) {
  const [findingWins, setFindingWins] = useState(false);
  const [claimMessage, setClaimMessage] = useState('');
  const { session, account } = props;

  async function claimWins() {
    setClaimMessage('');
    setFindingWins(true);
    try {
      const books = await readWinningBooks(account);
      if (!books.length) {
        setClaimMessage('No wins are ready to claim.');
        return;
      }
      await session.send('Claim all wins', winClaims.address, encodeFunctionData({ abi: winClaims.abi,
        functionName: 'claimAcrossBooks', args: [books] }));
    } catch (error) {
      setClaimMessage(errorMessage(error));
    } finally {
      setFindingWins(false);
    }
  }

  return <section className="book-history">
    <div className="section-heading history-heading"><h2>Bet history</h2>
      <button className="primary" type="button" disabled={!session.ready || session.busy || findingWins} onClick={claimWins}>
        {findingWins && !session.busy ? 'Checking wins' : 'Claim all wins'} <ArrowUpRight size={15} />
      </button>
    </div>
    {claimMessage && <p role="status" className="history-feedback">{claimMessage}</p>}
    {bookKinds.length > 1 && <div className="filter-tabs ticket-views" role="group" aria-label="Bet history markets">
      {bookKinds.map(kind => <button type="button" className={kind === book ? 'selected' : ''} key={kind} aria-pressed={kind === book}
        onClick={() => navigateRoute(bookHistoryPath(kind))}>{bookLabel[kind]}</button>)}
    </div>}
    <BookHistory key={book} {...props} book={book} />
  </section>;
}

function BookHistory({ session, account, book }: Props & { book: BookKind }) {
  const contract = bookFor(book);
  const [view, setView] = useState<TicketView>('All');
  const [cursors, setCursors] = useState<TicketCursor[]>([firstPage]);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set<string>());
  const [cashoutId, setCashoutId] = useState<bigint>();
  const [retry, setRetry] = useState(0);
  const cursor = cursors[cursors.length - 1];
  const query = useQuery(`fixed-tickets-${book}-${account}-${view}-${cursor.offset}-${cursor.total}`, async () => {
    const result = await readMyTickets(account, cursor, view, book);
    const ids = [...new Set(result.tickets.filter(ticket => ticket.groupKey.startsWith('fixture-')).map(ticket => ticket.legs[0].fixtureId))];
    const registry = result.tickets.length ? await readBookRegistry(book) : sportsHub.address;
    const fixtures = await loadFixtures(ids, registry, result.blockNumber);
    return { ...result, fixtures, registry, sameRegistry: isAddressEqual(registry, sportsHub.address) };
  }, session.refresh + retry, 30000);
  const refund = (id: bigint) => session.send('Claim refund', contract.address,
    encodeFunctionData({ abi: contract.abi, functionName: 'settle', args: [id] }));

  const data = query.data;
  const expandedFixtureIds = new Set<bigint>();
  const groups = new Map<string, NonNullable<typeof data>['tickets']>();
  let wins = 0n;
  let refunds = 0n;
  for (const ticket of data?.tickets ?? []) {
    const existing = groups.get(ticket.groupKey);
    if (existing) existing.push(ticket);
    else groups.set(ticket.groupKey, [ticket]);
    if (expandedGroups.has(ticket.groupKey)) {
      for (const leg of ticket.legs) {
        if (!data?.fixtures.has(leg.fixtureId)) expandedFixtureIds.add(leg.fixtureId);
      }
    }
    if (canClaimTicket(ticket)) {
      if (ticket.result === 1) wins += ticket.amount;
      else refunds += ticket.amount;
    }
  }
  const detailIds = [...expandedFixtureIds];
  const details = useQuery(`bet-fixtures-${data?.registry}-${detailIds.join(',')}`,
    () => data ? loadFixtures(detailIds, data.registry, data.blockNumber) : Promise.resolve(undefined), retry);
  const fixtureLink = (fixture: Fixture) => {
    const path = matchPath(fixture.id, data?.registry);
    const route = matchRoute(path);
    return route && (!data || isAddressEqual(route.registry, data.registry)) ? { href: path }
      : { href: sportSourceLink(fixture), target: '_blank', rel: 'noreferrer' };
  };

  function navigate(pages: TicketCursor[]) {
    setCashoutId(undefined);
    setCursors(pages);
  }

  return <>
    <div className="history-toolbar">
      <div className="filter-tabs history-filters" role="group" aria-label="Bet history status">
        {ticketViews.map(item => <button type="button" key={item} className={view === item ? 'selected' : ''} aria-pressed={view === item}
          onClick={() => { setView(item); navigate([firstPage]); }}>{item}</button>)}
      </div>
      {(wins > 0n || refunds > 0n) && <dl className="claimable-total">
        {wins > 0n && <div><dt>Wins on this page</dt><dd><Amount value={wins} /></dd></div>}
        {refunds > 0n && <div><dt>Refunds on this page</dt><dd><Amount value={refunds} /></dd></div>}
      </dl>}
    </div>
    {query.error ? <ErrorBox>{errorMessage(query.error)} <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
    {details.error ? <ErrorBox>Couldn’t load match details. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
    {!query.data && !query.error ? <Loading count={1} /> : null}
    {data?.count === 0n && <Empty title="No fixed-odds bets yet"><a className="text-link" href="/">Browse fixtures <ArrowUpRight size={15} /></a></Empty>}
    {data && data.count > 0n && !data.tickets.length && <Empty title={emptyText[view]} />}
    {[...groups].map(([key, tickets]) => {
      const first = tickets[0];
      const fixture = key.startsWith('fixture-') ? data?.fixtures.get(first.legs[0].fixtureId) : undefined;
      const singleMatchGroup = first.legs.length === 1 && first.groups[0]?.length > 1;
      const title = fixture ? `${fixture.home} vs ${fixture.away}` : first.flexi ? `Flexi · At least ${first.flexi} of ${first.legs.length}`
        : first.size ? `System · ${first.size} of ${first.legs.length}`
        : singleMatchGroup ? 'Multiple · Same match' : `Multiple · ${first.legs.length} matches`;
      const collapsible = tickets.length > 1 || first.legs.length > 1 || singleMatchGroup;
      const expanded = !collapsible || expandedGroups.has(key);
      const detailsId = `bet-history-${book}-${key}`;
      const stake = tickets.reduce((total, ticket) => total + ticket.stake, 0n);
      const toClaim = tickets.reduce((total, ticket) => total + (canClaimTicket(ticket) ? ticket.amount : 0n), 0n);
      const cashoutOffer = tickets.length === 1 ? first.cashoutOffer : 0n;
      const toggleLabel = expanded ? 'Collapse' : 'Expand';
      return <article key={key} className="panel history-group">
        <header className="history-group-header">
          <div className="history-group-name">{fixture && <div className="history-crests">
            <ClubCrest id={fixture.homeId} name={fixture.home} /><ClubCrest id={fixture.awayId} name={fixture.away} away />
          </div>}<div><h3>{fixture ? <a {...fixtureLink(fixture)}>{title}</a> : title}</h3>
            <span>{fixture ? `${dateLabel(fixture.kickoff)} · ${tickets.length} ${tickets.length === 1 ? 'Single' : 'Singles'}` : `Ticket #${first.id}`}</span></div></div>
          {(collapsible || cashoutOffer > 0n) && <dl className="history-group-summary">
            {collapsible && <div><dt>{tickets.length === 1 ? 'Stake' : 'Total stake'}</dt><dd><Amount value={stake} /></dd></div>}
            {toClaim > 0n && <div><dt>To claim</dt><dd><Amount value={toClaim} /></dd></div>}
            {cashoutOffer > 0n && <div><dt>Cashout offer</dt><dd><Amount value={cashoutOffer} /></dd></div>}
          </dl>}
          {collapsible &&
            <button type="button" className="secondary history-group-toggle" aria-label={`${toggleLabel} ${title}`} aria-expanded={expanded}
              aria-controls={detailsId} onClick={() => {
                setExpandedGroups(previous => {
                  const next = new Set(previous);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                });
                if (expanded && tickets.some(ticket => ticket.id === cashoutId)) setCashoutId(undefined);
              }}>{toggleLabel} <ChevronDown size={16} aria-hidden="true" /></button>}
        </header>
        <div id={detailsId} hidden={!expanded}>
          {expanded && tickets.map(ticket => <div className="book-history-entry" key={ticket.id}>
            <div className="history-legs">{ticket.legs.map((leg, index) => {
              const match = data?.fixtures.get(leg.fixtureId) ?? details.data?.get(leg.fixtureId);
              const selections = ticket.groups[index]?.length ? ticket.groups[index] : [leg.selection];
              return <div className="history-leg" key={String(leg.fixtureId)}><div>
                <strong>{selections.map(selection => match ? legLabel(selection, match) : `Selection ${selection}`).join(' + ')}</strong>
                {isBanker(ticket.bankers, index) && <small>Banker</small>}
                {fixture ? <small>#{String(ticket.id)}</small> : match ? <a className="text-link" {...fixtureLink(match)}>{match.home} vs {match.away}</a> : null}
              </div><span className="history-price">{decimalOdds(leg.price)}</span></div>;
            })}</div>
            <dl className="history-amounts"><div><dt>Stake</dt><dd><Amount value={ticket.stake} /></dd></div>
              <div><dt>{ticket.cashout.replacement ? 'Applied to edit' : ticket.result === 3 ? ticket.grade ? 'Refunded' : 'Refund' :
                ticket.grade === 1 || ticket.grade === 4 ? 'Paid' : ticket.result ? 'Payout' : 'Potential return'}</dt>
                <dd><Amount value={ticket.result ? ticket.amount : ticket.potentialReturn * BigInt(TICKET_UNITS - ticket.cashout.retired) / BigInt(TICKET_UNITS)} /></dd></div>
              {ticket.cashout.credited > 0n && ticket.cashout.retired < TICKET_UNITS && <div><dt>Already cashed out</dt><dd><Amount value={ticket.cashout.credited} /></dd></div>}
              {tickets.length > 1 && ticket.cashoutOffer > 0n && <div><dt>Cashout offer</dt><dd><Amount value={ticket.cashoutOffer} /></dd></div>}
            </dl>
            <div className="history-status" data-result={ticket.result}><State status={ticket.cashout.replacement ? `Edited · #${ticket.cashout.replacement}` : gradeNames[ticket.result]} />
              <div className="history-actions">
                {ticket.result === 3 && canClaimTicket(ticket) && <button className="primary" onClick={() => refund(ticket.id)} disabled={!session.ready || session.busy}>
                  Claim refund <ArrowUpRight size={15} /></button>}
                {!ticket.result && !ticket.size && !ticket.groups.some(group => group.length > 1) && <button className="secondary" type="button" aria-expanded={cashoutId === ticket.id}
                  onClick={() => setCashoutId(cashoutId === ticket.id ? undefined : ticket.id)}>{cashoutId === ticket.id ? 'Close cashout' : 'Cashout'}</button>}
                <CopyTicketBooking code={ticketBookingCode(ticket.id, book)} />
              </div>
            </div>
            {cashoutId === ticket.id && !ticket.result && <CashoutPanel
              key={`${session.account}-${ticket.id}-${ticket.cashout.retired}`} id={ticket.id} legs={ticket.legs} stake={ticket.stake} potentialReturn={ticket.potentialReturn}
              retired={ticket.cashout.retired} partials={ticket.cashout.partials} session={session} book={book} canEdit={!ticket.flexi && (book === 'prematch' || supportsInPlay(book)) && Boolean(data?.sameRegistry)} />}
          </div>)}
        </div>
      </article>;
    })}
    {data && (cursors.length > 1 || data.next) && <div className="pagination">
      <button className="secondary" disabled={cursors.length === 1} onClick={() => navigate(cursors.slice(0, -1))}>Previous</button>
      <span>Page {cursors.length}</span>
      <button className="secondary" disabled={!data.next} onClick={() => { if (data.next) navigate([...cursors, data.next]); }}>
        {data.tickets.length ? 'Next' : 'Continue search'}
      </button>
    </div>}
  </>;
}
