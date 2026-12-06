import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { encodeFunctionData } from 'viem';
import { decimalOdds, gradeNames, readMyTickets, sportsbook, TICKET_UNITS } from './book-data';
import { CashoutPanel } from './cashout';
import { useQuery } from './hooks';
import { readFixture, legLabel } from './sports-data';
import { Amount, ClubCrest, Empty, ErrorBox, Loading, State, type Session } from './ui';
import { dateLabel, errorMessage } from './network';

export function BookPortfolio({ session }: { session: Session }) {
  const [page, setPage] = useState(0);
  const [cashoutId, setCashoutId] = useState<bigint>();
  const query = useQuery(`fixed-tickets-${session.account}-${page}`, async () => {
    const result = await readMyTickets(session.account, page);
    const ids = [...new Set(result.tickets.flatMap(ticket => ticket.legs.map(leg => leg.fixtureId)))];
    const fixtures = new Map<bigint, Awaited<ReturnType<typeof readFixture>>>();
    for (let i = 0; i < ids.length; i += 24) {
      const rows = await Promise.all(ids.slice(i, i + 24).map(id => readFixture(id)));
      for (const fixture of rows) fixtures.set(fixture.id, fixture);
    }
    return { ...result, fixtures };
  }, session.refresh, 30000);
  const settle = (id: bigint) => session.send('Settle ticket', sportsbook.address,
    encodeFunctionData({ abi: sportsbook.abi, functionName: 'settle', args: [id] }));
  const data = query.data;
  const groups = new Map<string, NonNullable<typeof data>['tickets']>();
  for (const ticket of data?.tickets ?? []) {
    const key = ticket.legs.length === 1 && !ticket.groups.some(group => group.length > 1) ? `fixture-${ticket.legs[0].fixtureId}` : `ticket-${ticket.id}`;
    const existing = groups.get(key);
    if (existing) existing.push(ticket);
    else groups.set(key, [ticket]);
  }
  const claimable = (data?.tickets ?? []).reduce((total, bet) => total + (bet.grade ? 0n : bet.amount), 0n);

  return <section className="book-history"><div className="section-heading"><h2>Bet history</h2>
    {claimable > 0n && <span className="claimable-total">Claimable on this page <strong><Amount value={claimable} /></strong></span>}
  </div>
    {query.error ? <ErrorBox>{errorMessage(query.error)}</ErrorBox> : null}
    {!query.data && !query.error ? <Loading count={1} /> : null}
    {query.data && !query.data.tickets.length && <Empty title="No fixed-odds bets yet"><a className="text-link" href="#/">Browse fixtures <ArrowUpRight size={15} /></a></Empty>}
    {[...groups].map(([key, tickets]) => {
      const first = tickets[0];
      const fixture = key.startsWith('fixture-') ? data?.fixtures.get(first.legs[0].fixtureId) : undefined;
      const singleMatchGroup = first.legs.length === 1 && first.groups[0]?.length > 1;
      return <article key={key} className="panel history-group">
        <header className="history-group-header">{fixture && <div className="history-crests">
          <ClubCrest id={fixture.homeId} name={fixture.home} /><ClubCrest id={fixture.awayId} name={fixture.away} away />
        </div>}<div><h3>{fixture ? <a href={`#/sports/${fixture.id}`}>{fixture.home} vs {fixture.away}</a> : first.size ? `System · ${first.size} of ${first.legs.length}` : singleMatchGroup ? 'Multiple · Same match' : `Multiple · ${first.legs.length} matches`}</h3>
          <span>{fixture ? `${dateLabel(fixture.kickoff)} · ${tickets.length} ${tickets.length === 1 ? 'Single' : 'Singles'}` : `Ticket #${first.id}`}</span></div>
        </header>
        {tickets.map(ticket => <div className="book-history-entry" key={ticket.id}>
          <div className="history-legs">{ticket.legs.map((leg, index) => {
            const match = data?.fixtures.get(leg.fixtureId);
            const selections = ticket.groups[index]?.length ? ticket.groups[index] : [leg.selection];
            return <div className="history-leg" key={String(leg.fixtureId)}><div>
              <strong>{selections.map(selection => match ? legLabel(selection, match) : `Selection ${selection}`).join(' + ')}</strong>
              {fixture ? <small>#{String(ticket.id)}</small> : <a className="text-link" href={`#/sports/${leg.fixtureId}`}>{match ? `${match.home} vs ${match.away}` : 'Match markets'}</a>}
            </div><span className="history-price">{decimalOdds(leg.price)}</span></div>;
          })}</div>
          <dl className="history-amounts"><div><dt>Stake</dt><dd><Amount value={ticket.stake} /></dd></div>
            <div><dt>{ticket.cashout.replacement ? 'Applied to edit' : ticket.grade ? 'Paid' : ticket.result ? 'Payout' : 'Potential return'}</dt>
              <dd><Amount value={ticket.result ? ticket.amount : ticket.potentialReturn * BigInt(TICKET_UNITS - ticket.cashout.retired) / BigInt(TICKET_UNITS)} /></dd></div>
            {ticket.cashout.credited > 0n && ticket.cashout.retired < TICKET_UNITS && <div><dt>Already cashed out</dt><dd><Amount value={ticket.cashout.credited} /></dd></div>}
          </dl>
          <div className="history-status"><State status={ticket.cashout.replacement ? `Edited · #${ticket.cashout.replacement}` : gradeNames[ticket.result]} />
            {ticket.amount > 0n && !ticket.grade && <button className="primary" onClick={() => settle(ticket.id)} disabled={!session.ready || session.busy}>
              Receive payout <ArrowUpRight size={15} /></button>}
            {!ticket.result && !ticket.size && !ticket.groups.some(group => group.length > 1) && <button className="secondary" type="button" aria-expanded={cashoutId === ticket.id}
              onClick={() => setCashoutId(cashoutId === ticket.id ? undefined : ticket.id)}>{cashoutId === ticket.id ? 'Close cashout' : 'Cashout'}</button>}
          </div>
          {cashoutId === ticket.id && !ticket.result && <CashoutPanel
            key={`${session.account}-${ticket.id}-${ticket.cashout.retired}`} id={ticket.id} legs={ticket.legs} stake={ticket.stake} potentialReturn={ticket.potentialReturn}
            retired={ticket.cashout.retired} partials={ticket.cashout.partials} session={session} />}
        </div>)}
      </article>;
    })}
    {query.data && (page > 0 || query.data.count > 8n) && <div className="pagination"><button className="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page + 1}</span><button className="secondary" disabled={query.data.count <= BigInt(page + 1) * 8n} onClick={() => setPage(page + 1)}>Next</button></div>}
  </section>;
}
