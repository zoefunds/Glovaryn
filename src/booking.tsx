import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { decimalOdds, parseBooking, readOffers, selectionKey, type PickId } from './book-data';
import { useSlip } from './betslip';
import { useQuery } from './hooks';
import { rpcClient } from './network';
import { legLabel, readFixture, sportsHub } from './sports-data';
import { Empty, ErrorBox, Loading, type Session } from './ui';

export async function readBookedSelections(picks: PickId[]) {
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount' });
  const ids = [...new Set(picks.map(pick => pick.fixtureId))].filter(id => BigInt(id) <= count);
  const fixtures = new Map<string, { fixture: Awaited<ReturnType<typeof readFixture>>; offers: Awaited<ReturnType<typeof readOffers>> }>();
  for (let i = 0; i < ids.length; i += 8) {
    const chunk = await Promise.all(ids.slice(i, i + 8).map(async id => {
      const [fixture, offers] = await Promise.all([readFixture(BigInt(id)), readOffers(BigInt(id))]);
      return [id, { fixture, offers }] as const;
    }));
    for (const [id, fixture] of chunk) fixtures.set(id, fixture);
  }
  return picks.flatMap(pick => {
    const entry = fixtures.get(pick.fixtureId);
    if (!entry || entry.fixture.result) return [];
    const { fixture, offers } = entry;
    const price = offers.find(offer => offer.selection === pick.selection)?.price;
    if (!price) return [];
    return [{ ...pick, price, kickoff: Number(fixture.kickoff), label: legLabel(pick.selection, fixture), match: `${fixture.home} vs ${fixture.away}` }];
  });
}

export function BookingPage({ code, session }: { code: string; session: Session }) {
  const slip = useSlip();
  const draft = parseBooking(code);
  const [retry, setRetry] = useState(0);
  const booking = useQuery(`booking-${code}`, () => draft ? readBookedSelections(draft.picks) : Promise.resolve([]), retry);
  const picks = booking.data?.filter(pick => session.now < pick.kickoff - 300) ?? [];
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
        <strong>{mode === 'system' ? `System ${size} of ${picks.length}` : mode === 'multiple' ? 'Multiple' : 'Singles'} · {picks.length} {picks.length === 1 ? 'selection' : 'selections'}</strong>
        <div className="slip-picks">{picks.map(pick => <div className="slip-pick booking-pick" key={selectionKey(pick)}>
          <div><strong>{pick.label}</strong><small>{pick.match}</small></div><strong>{decimalOdds(pick.price)}</strong>
        </div>)}</div>
        {unavailable > 0 && <p>{unavailable} {unavailable === 1 ? 'selection is' : 'selections are'} closed or unavailable.</p>}
        <button type="button" className="primary full" disabled={session.busy} onClick={() => {
          slip.loadBooking(picks, mode, size);
          window.location.hash = '/';
        }}>{slip.picks.length ? 'Replace current slip' : 'Load into bet slip'} <ArrowRight size={16} /></button>
      </div>}
  </section>;
}
