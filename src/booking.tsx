import { useState } from 'react';
import { ArrowRight, Layers3 } from 'lucide-react';
import { activeBook, decimalOdds, parseBooking, parseTicketBooking, readSelectionPrices, readTicketBooking, selectionKey, supportsInPlay, type BookKind, type PickId } from './book-data';
import { useSlip } from './betslip';
import { useQuery } from './hooks';
import { rpcClient } from './network';
import { navigate } from './routes';
import { legLabel, readFixtureGroup, sportsHub } from './sports-data';
import { Empty, ErrorBox, Loading, type Session } from './ui';

export async function readBookedSelections(picks: PickId[], book: BookKind, useCurrentPhase = false) {
  const block = await rpcClient.getBlock();
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount', blockNumber: block.number });
  const ids = [...new Set(picks.map(pick => BigInt(pick.fixtureId)))].filter(id => id <= count);
  const batches = [];
  for (let i = 0; i < ids.length; i += 24) batches.push(readFixtureGroup(ids.slice(i, i + 24), sportsHub.address, block.number));
  const fixtures = new Map((await Promise.all(batches)).flat().map(fixture => [String(fixture.id), fixture]));
  const requested = picks.flatMap(pick => {
    const fixture = fixtures.get(pick.fixtureId);
    if (!fixture || fixture.result) return [];
    const live = supportsInPlay(book) && (pick.live || (useCurrentPhase && block.timestamp >= fixture.kickoff));
    const quoted: PickId = { ...pick, live: live ? true : undefined };
    return [{ fixture, quoted }];
  });
  const { prices, live } = await readSelectionPrices(requested.map(({ quoted }) => quoted), book, block.number);
  return requested.flatMap(({ fixture, quoted }) => {
    const price = prices.get(selectionKey(quoted));
    if (!price) return [];
    const kickoff = Number(fixture.kickoff);
    const until = quoted.live ? Math.min(live.get(fixture.id)?.until ?? 0, kickoff + 7200) : kickoff - 300;
    return [{ ...quoted, price, kickoff, until, label: legLabel(quoted.selection, fixture), match: `${fixture.home} vs ${fixture.away}` }];
  });
}

export function BookingPage({ code, session }: { code: string; session: Session }) {
  const slip = useSlip();
  const [retry, setRetry] = useState(0);
  const reference = parseTicketBooking(code);
  const ticket = useQuery(`booking-ticket-${code}`, async () => reference ? await readTicketBooking(reference) ?? null : null, retry);
  const draft = parseBooking(code) ?? ticket.data;
  const booking = useQuery(`booking-${code}-${Boolean(draft)}`, async () => {
    if (!draft) return [];
    return readBookedSelections(draft.picks, activeBook, Boolean(reference));
  }, retry, draft && (reference && activeBook === 'live' || draft.picks.some(pick => pick.live)) ? 8000 : 0);
  const picks = booking.data?.filter(pick => session.now < pick.until) ?? [];
  const unavailable = (draft?.picks.length ?? 0) - picks.length;
  const size = draft?.size;
  const mode = size && picks.length > size ? 'system' : draft?.mode === 'multiple' && picks.length >= 2 ? 'multiple' : 'singles';

  return <section className="utility">
    <div className="page-intro"><span className="section-label"><Layers3 size={17} /> Booking</span><h1>Booked slip</h1><p>Review current odds before adding these selections to your slip.</p></div>
    {ticket.error || booking.error ? <ErrorBox>Couldn’t load this booking. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : reference && ticket.data === undefined ? <Loading count={1} />
      : !draft ? <Empty title="Invalid booking code"><a href="/">Browse fixtures</a></Empty>
      : !booking.data ? <Loading count={1} />
      : picks.length === 0 ? <Empty title="These selections are closed"><a href="/">Browse open fixtures</a></Empty>
      : <div className="panel form-panel booking-panel">
        <div className="booking-header"><h2>{mode === 'system' ? `System ${size} of ${picks.length}` : mode === 'multiple' ? 'Multiple' : 'Singles'}</h2>
          <span>{picks.length} {picks.length === 1 ? 'selection' : 'selections'}</span></div>
        <div className="booking-picks">{picks.map(pick => <div className="slip-pick booking-pick" key={selectionKey(pick)}>
          <div><strong>{pick.label}</strong><small>{pick.match}{pick.live ? ' · In-play' : ''}</small></div><strong>{decimalOdds(pick.price)}</strong>
        </div>)}</div>
        {unavailable > 0 && <p>{unavailable} {unavailable === 1 ? 'selection is' : 'selections are'} closed or unavailable.</p>}
        <button type="button" className="primary full" disabled={session.busy} onClick={() => {
          slip.loadBooking(picks, mode, size);
          navigate('/');
        }}>{slip.picks.length ? 'Replace current slip' : 'Load into bet slip'} <ArrowRight size={16} /></button>
      </div>}
  </section>;
}
