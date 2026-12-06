import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { encodeFunctionData } from 'viem';
import { decimalOdds, gradeNames, readMyTickets, sportsbook } from './book-data';
import { useQuery } from './hooks';
import { readFixture, legLabel } from './sports-data';
import { Amount, Empty, ErrorBox, Loading, State, type Session } from './ui';
import { errorMessage } from './network';

export function BookPortfolio({ session }: { session: Session }) {
  const [page, setPage] = useState(0);
  const query = useQuery(`fixed-tickets-${session.account}-${page}`, async () => {
    const result = await readMyTickets(session.account, page);
    const ids = [...new Set(result.tickets.flatMap(ticket => ticket.legs.map(leg => leg.fixtureId)))];
    const fixtures = new Map(await Promise.all(ids.map(async id => [id, await readFixture(id)] as const)));
    return { ...result, fixtures };
  }, session.refresh, 30000);
  const settle = (id: bigint) => session.send('Settle ticket', sportsbook.address,
    encodeFunctionData({ abi: sportsbook.abi, functionName: 'settle', args: [id] }));

  return <section className="book-history"><div className="section-heading"><h2>Bet history</h2></div>
    {query.error ? <ErrorBox>{errorMessage(query.error)}</ErrorBox> : null}
    {!query.data && !query.error ? <Loading count={1} /> : null}
    {query.data && !query.data.tickets.length && <Empty title="No fixed-odds bets yet"><a className="text-link" href="#/">Browse fixtures <ArrowUpRight size={15} /></a></Empty>}
    {query.data?.tickets.map(ticket => <article key={ticket.id} className="panel book-history-entry">
      <div className="ticket-top"><strong>#{String(ticket.id)} · {ticket.legs.length > 1 ? `Multiple · ${ticket.legs.length} legs` : 'Single'}</strong><State status={gradeNames[ticket.result]} /></div>
      <div className="history-legs">{ticket.legs.map(leg => {
        const fixture = query.data?.fixtures.get(leg.fixtureId);
        return <div key={String(leg.fixtureId)}><div><strong>{fixture ? legLabel(leg.selection, fixture) : `Selection ${leg.selection}`}</strong>
          <a className="text-link" href={`#/sports/${leg.fixtureId}`}>{fixture ? `${fixture.home} vs ${fixture.away}` : 'Match markets'}</a></div>
          <strong>{decimalOdds(leg.price)}</strong></div>;
      })}</div>
      <dl className="data-list"><div><dt>Stake</dt><dd><Amount value={ticket.stake} /></dd></div>
        <div><dt>{ticket.grade ? 'Paid' : ticket.result ? 'Return' : 'Potential return'}</dt><dd><Amount value={ticket.result ? ticket.amount : ticket.potentialReturn} /></dd></div></dl>
      {!!ticket.result && !ticket.grade && <button className="primary" onClick={() => settle(ticket.id)} disabled={!session.ready || session.busy}>
        {ticket.amount ? 'Receive payout' : 'Close settled ticket'} <ArrowUpRight size={15} /></button>}
    </article>)}
    {query.data && (page > 0 || query.data.count > 8n) && <div className="pagination"><button className="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page + 1}</span><button className="secondary" disabled={query.data.count <= BigInt(page + 1) * 8n} onClick={() => setPage(page + 1)}>Next</button></div>}
  </section>;
}
