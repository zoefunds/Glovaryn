import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { activeBook, decimalOdds, groupByFixture, parseBooking, parseTicketBooking, readMarketOffers, readTicketBooking, selectionKey, type BookKind, type PickId, type Selection } from './book-data';
import { useSlip } from './betslip';
import { useQuery } from './hooks';
import { rpcClient } from './network';
import { navigate } from './routes';
import { legLabel, readFixture, sportsHub } from './sports-data';
import { Empty, ErrorBox, Loading, type Session } from './ui';

export async function readBookedSelections(picks: PickId[], book: BookKind, editTime?: number) {
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount' });
  const groups = [...groupByFixture(picks)].filter(([id]) => BigInt(id) <= count);
  const listed = new Map<string, Selection & { until: number }>();
  for (let i = 0; i < groups.length; i += 8) {
    await Promise.all(groups.slice(i, i + 8).map(async ([id, group]) => {
      const fixture = await readFixture(BigInt(id));
      if (fixture.result) return;
      const kickoff = Number(fixture.kickoff);
      const live = book === 'live' && (group[0].live || (editTime !== undefined && editTime >= kickoff));
      const market = await readMarketOffers(fixture.id, book, live);
      const until = live ? Math.min(market.live?.until ?? 0, kickoff + 7200) : kickoff - 300;
      for (const pick of group) {
        const price = market.offers.find(offer => offer.selection === pick.selection)?.price;
        if (price) listed.set(selectionKey(pick), { ...pick, live: live ? true : undefined, price, kickoff, until,
          label: legLabel(pick.selection, fixture), match: `${fixture.home} vs ${fixture.away}` });
      }
    }));
  }
  return picks.map(pick => listed.get(selectionKey(pick))).filter(pick => pick !== undefined);
}

export function BookingPage({ code, session }: { code: string; session: Session }) {
  const slip = useSlip();
  const [retry, setRetry] = useState(0);
  const reference = parseTicketBooking(code);
  const ticket = useQuery(`booking-ticket-${code}`, async () => reference ? await readTicketBooking(reference) ?? null : null, retry);
  const draft = parseBooking(code) ?? ticket.data;
  const booking = useQuery(`booking-${code}-${Boolean(draft)}`, async () => {
    if (!draft) return [];
    const block = reference && activeBook === 'live' ? await rpcClient.getBlock() : undefined;
    return readBookedSelections(draft.picks, activeBook, block && Number(block.timestamp));
  }, retry, draft && (reference && activeBook === 'live' || draft.picks.some(pick => pick.live)) ? 8000 : 0);
  const picks = booking.data?.filter(pick => session.now < pick.until) ?? [];
  const unavailable = (draft?.picks.length ?? 0) - picks.length;
  const size = draft?.size;
  const mode = size && picks.length > size ? 'system' : draft?.mode === 'multiple' && picks.length >= 2 ? 'multiple' : 'singles';

  return <section className="utility">
    <div className="page-intro"><h1>Booked slip</h1><p>Review current odds before adding these selections to your slip.</p></div>
    {ticket.error || booking.error ? <ErrorBox>Couldn’t load this booking. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : reference && ticket.data === undefined ? <Loading count={1} />
      : !draft ? <Empty title="Invalid booking code"><a href="/">Browse fixtures</a></Empty>
      : !booking.data ? <Loading count={1} />
      : picks.length === 0 ? <Empty title="These selections are closed"><a href="/">Browse open fixtures</a></Empty>
      : <div className="panel form-panel">
        <strong>{mode === 'system' ? `System ${size} of ${picks.length}` : mode === 'multiple' ? 'Multiple' : 'Singles'} · {picks.length} {picks.length === 1 ? 'selection' : 'selections'}</strong>
        <div className="slip-picks">{picks.map(pick => <div className="slip-pick booking-pick" key={selectionKey(pick)}>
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
