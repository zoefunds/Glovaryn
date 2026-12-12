import { useState } from 'react';
import { ArrowRight, Layers3 } from 'lucide-react';
import { encodeAbiParameters, isAddressEqual, keccak256, type Address } from 'viem';
import { activeBook, bankerSystemsAvailable, decimalOdds, flexiTicketsAvailable, parseBooking, parseTicketBooking, readSelectionPrices, readTicketBooking, selectionKey, supportsInPlay, type BookKind, type PickId } from './book-data';
import { useSlip } from './betslip';
import { useQuery } from './hooks';
import { rpcClient } from './network';
import { navigate } from './routes';
import { legLabel, readFixtureGroup, sportsHub } from './sports-data';
import { Empty, ErrorBox, Loading, type Session } from './ui';

async function loadBookingFixtures(ids: readonly bigint[], registry: Address, blockNumber: bigint) {
  const batches = [];
  for (let i = 0; i < ids.length; i += 24) batches.push(readFixtureGroup(ids.slice(i, i + 24), registry, blockNumber));
  return (await Promise.all(batches)).flat();
}

async function remapBooking(picks: PickId[], registry: Address) {
  if (isAddressEqual(registry, sportsHub.address)) return picks;
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const oldIds = [...new Set(picks.map(pick => BigInt(pick.fixtureId)))];
  const oldFixtures = await loadBookingFixtures(oldIds, registry, blockNumber);
  const currentIds = await rpcClient.multicall({ deployless: true, allowFailure: false, batchSize: 1536, blockNumber,
    contracts: oldFixtures.map(fixture => ({ ...sportsHub, functionName: 'existingFixture', args: [
      keccak256(encodeAbiParameters([{ type: 'uint8' }, { type: 'uint64' }], [fixture.league, fixture.eventId])),
    ] as const })),
  });
  const currentFixtures = new Map((await loadBookingFixtures(currentIds.filter(id => id > 0n), sportsHub.address, blockNumber))
    .map(fixture => [fixture.id, fixture]));
  const matched = new Map<string, string>();
  oldFixtures.forEach((older, index) => {
    const current = currentFixtures.get(currentIds[index]);
    if (current && current.kickoff === older.kickoff && current.homeId === older.homeId && current.awayId === older.awayId) {
      matched.set(String(older.id), String(current.id));
    }
  });
  return picks.flatMap(pick => {
    const fixtureId = matched.get(pick.fixtureId);
    return fixtureId === undefined ? [] : [{ ...pick, fixtureId }];
  });
}

export async function readBookedSelections(picks: PickId[], book: BookKind, useCurrentPhase = false) {
  if (!picks.length) return [];
  const block = await rpcClient.getBlock();
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount', blockNumber: block.number });
  const ids = [...new Set(picks.map(pick => BigInt(pick.fixtureId)))].filter(id => id <= count);
  const fixtures = new Map((await loadBookingFixtures(ids, sportsHub.address, block.number)).map(fixture => [String(fixture.id), fixture]));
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
    const picks = ticket.data ? await remapBooking(draft.picks, ticket.data.registry) : draft.picks;
    return readBookedSelections(picks, activeBook, Boolean(reference));
  }, retry, draft && (reference && activeBook === 'live' || draft.picks.some(pick => pick.live)) ? 8000 : 0);
  const picks = booking.data?.filter(pick => session.now < pick.until) ?? [];
  const unavailable = (draft?.picks.length ?? 0) - picks.length;
  const size = draft?.size;
  const bookedBankers = draft?.picks.filter(pick => pick.banker).length ?? 0;
  const blockedBankers = bookedBankers > 0 && (!bankerSystemsAvailable || !size || picks.length <= size ||
    picks.filter(pick => pick.banker).length !== bookedBankers);
  const blockedFlexi = draft?.mode === 'flexi' && (!flexiTicketsAvailable || unavailable > 0);
  const mode = draft?.mode === 'flexi' ? 'flexi' : size && picks.length > size ? 'system' :
    draft?.mode === 'multiple' && picks.length >= 2 ? 'multiple' : 'singles';

  return <section className="utility">
    <div className="page-intro"><span className="section-label"><Layers3 size={17} /> Booking</span><h1>Booked slip</h1><p>Review current odds before adding these selections to your slip.</p></div>
    {ticket.error || booking.error ? <ErrorBox>Couldn’t load this booking. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : reference && ticket.data === undefined ? <Loading count={1} />
      : !draft ? <Empty title="Invalid booking code"><a href="/">Browse fixtures</a></Empty>
      : !booking.data ? <Loading count={1} />
      : picks.length === 0 ? <Empty title="These selections are closed"><a href="/">Browse open fixtures</a></Empty>
      : <div className="panel form-panel booking-panel">
        <div className="booking-header"><h2>{mode === 'flexi' ? `Flexi · At least ${size} of ${draft.picks.length}` : mode === 'system' ? `System ${size} of ${picks.length}` : mode === 'multiple' ? 'Multiple' : 'Singles'}</h2>
          <span>{picks.length} {picks.length === 1 ? 'selection' : 'selections'}</span></div>
        <div className="booking-picks">{picks.map(pick => <div className="slip-pick booking-pick" key={selectionKey(pick)}>
          <div><strong>{pick.label}</strong><small>{pick.match}{pick.live ? ' · In-play' : ''}{pick.banker ? ' · Banker' : ''}</small></div><strong>{decimalOdds(pick.price)}</strong>
        </div>)}</div>
        {unavailable > 0 && <p>{unavailable} {unavailable === 1 ? 'selection is' : 'selections are'} closed or unavailable.</p>}
        {blockedBankers && <p>This System booking requires its Bankers and enough open selections for the saved System size.</p>}
        {blockedFlexi && <p>A Flexi booking needs all its original selections to be open on a sportsbook that supports Flexi.</p>}
        <button type="button" className="primary full" disabled={session.busy || blockedBankers || blockedFlexi} onClick={() => {
          slip.loadBooking(picks, mode, size);
          navigate('/');
        }}>{slip.picks.length ? 'Replace current slip' : 'Load into bet slip'} <ArrowRight size={16} /></button>
      </div>}
  </section>;
}
