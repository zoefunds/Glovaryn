import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { bookLabel, decimalOdds, parseBooking, readMarketOffers, selectionKey, type BookKind, type PickId } from './book-data';
import { useSlip } from './betslip';
import { useQuery } from './hooks';
import { rpcClient } from './network';
import { legLabel, readFixture, sportsHub } from './sports-data';
import { Empty, ErrorBox, Loading, type Session } from './ui';

export async function readBookedSelections(picks: PickId[], book: BookKind) {
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount' });
  const ids = [...new Set(picks.map(pick => pick.fixtureId))].filter(id => BigInt(id) <= count);
  const fixtures = new Map<string, { fixture: Awaited<ReturnType<typeof readFixture>>; market: Awaited<ReturnType<typeof readMarketOffers>> }>();
  for (let i = 0; i < ids.length; i += 8) {
    const chunk = await Promise.all(ids.slice(i, i + 8).map(async id => {
      const [fixture, market] = await Promise.all([readFixture(BigInt(id)), readMarketOffers(BigInt(id), book)]);
      return [id, { fixture, market }] as const;
    }));
    for (const [id, fixture] of chunk) fixtures.set(id, fixture);
  }
  return picks.flatMap(pick => {
    const entry = fixtures.get(pick.fixtureId);
    if (!entry || entry.fixture.result) return [];
    const { fixture, market } = entry;
    const price = market.offers.find(offer => offer.selection === pick.selection)?.price;
    if (!price) return [];
    const kickoff = Number(fixture.kickoff);
    const until = book === 'live' ? Math.min(market.live?.until ?? 0, kickoff + 7200) : kickoff - 300;
    return [{ ...pick, price, kickoff, until, label: legLabel(pick.selection, fixture), match: `${fixture.home} vs ${fixture.away}` }];
  });
}

export function BookingPage({ code, session }: { code: string; session: Session }) {
  const slip = useSlip();
  const draft = parseBooking(code);
  const [retry, setRetry] = useState(0);
  const booking = useQuery(`booking-${code}`, () => draft ? readBookedSelections(draft.picks, draft.book) : Promise.resolve([]), retry, draft?.book === 'live' ? 8000 : 0);
  const picks = booking.data?.filter(pick => session.now < pick.until) ?? [];
  const unavailable = (draft?.picks.length ?? 0) - picks.length;
  const size = draft?.size;
  const mode = size && picks.length > size ? 'system' : draft?.mode === 'multiple' && picks.length >= 2 ? 'multiple' : 'singles';

  return <section className="utility">
    <div className="page-intro"><h1>Booked slip</h1><p>Review current odds before adding these selections to your slip.</p></div>
    {!draft ? <Empty title="Invalid booking code"><a href="#/">Browse fixtures</a></Empty>
      : booking.error ? <ErrorBox>Couldn’t load this booking. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : !booking.data ? <Loading count={1} />
      : picks.length === 0 ? <Empty title="These selections are closed"><a href="#/">Browse open fixtures</a></Empty>
      : <div className="panel form-panel">
        <strong>{draft.book === 'live' ? `${bookLabel.live} · ` : ''}{mode === 'system' ? `System ${size} of ${picks.length}` : mode === 'multiple' ? 'Multiple' : 'Singles'} · {picks.length} {picks.length === 1 ? 'selection' : 'selections'}</strong>
        <div className="slip-picks">{picks.map(pick => <div className="slip-pick booking-pick" key={selectionKey(pick)}>
          <div><strong>{pick.label}</strong><small>{pick.match}</small></div><strong>{decimalOdds(pick.price)}</strong>
        </div>)}</div>
        {unavailable > 0 && <p>{unavailable} {unavailable === 1 ? 'selection is' : 'selections are'} closed or unavailable.</p>}
        <button type="button" className="primary full" disabled={session.busy} onClick={() => {
          slip.loadBooking(picks, draft.book, mode, size);
          window.location.hash = '/';
        }}>{slip.picksFor(draft.book).length ? 'Replace current slip' : 'Load into bet slip'} <ArrowRight size={16} /></button>
      </div>}
  </section>;
}
