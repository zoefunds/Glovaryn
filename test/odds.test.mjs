import assert from 'node:assert/strict';
import test from 'node:test';
import { addModeledMarkets, decimalPrice, inferGoalModel, readListedOdds } from '../scripts/price-feed.mjs';
import { summaryPriceUpdate } from '../scripts/fixture-pricing.mjs';
import { priceCheckpointMessages } from '../scripts/settlement-queue.mjs';
import { corroborateInPlayScore, modelInPlayPrices } from '../scripts/in-play-prices.mjs';
import { inPlayObservations } from '../scripts/in-play-publisher.mjs';
import { inPlaySeedSlots } from '../scripts/in-play-queue.mjs';
import { confirmedFootballResult } from '../scripts/final-score-feed.mjs';
import { scoreCheckInterval } from '../scripts/automatic-settlement.mjs';

const raw = {
  provider: { id: '100' },
  moneyline: { home: { close: { odds: '+135' } }, draw: { close: { odds: '+240' } }, away: { close: { odds: '+205' } } },
  total: { over: { close: { line: 'o2.5', odds: '-105' } }, under: { close: { line: 'u2.5', odds: '-120' } } },
};

test('uses listed prices and derives monotonic alternate goal lines', () => {
  const offers = new Map(readListedOdds([raw]).map(({ selection, price }) => [selection, price]));
  assert.equal(offers.get(100), 2_350_000);
  assert.equal(offers.get(101), 3_400_000);
  assert.equal(offers.get(102), 3_050_000);
  assert.equal(offers.get(203), 1_952_380);
  assert.equal(offers.get(213), 1_833_333);
  assert.ok(offers.get(205) > offers.get(204) && offers.get(204) > offers.get(203));
  assert.ok(offers.get(215) < offers.get(214) && offers.get(214) < offers.get(213));
});

test('does not publish odds from incomplete or inconsistent sources', () => {
  const incomplete = structuredClone(raw);
  delete incomplete.moneyline.draw;
  incomplete.total.under.close.line = 'u3.5';
  assert.deepEqual(readListedOdds([incomplete]), []);
  for (const input of [undefined, 'OFF', '2.5', '-20', '+20000']) assert.equal(decimalPrice(input), 0);
  assert.equal(decimalPrice('EVEN'), 2_000_000);
});

test('modeled score markets preserve listed prices and cover contract-supported selections', () => {
  const listed = readListedOdds([raw]);
  const model = inferGoalModel(listed);
  assert.ok(model.home > model.away);
  const markets = addModeledMarkets(listed, model);
  const prices = new Map(markets.map(({ selection, price }) => [selection, price]));
  for (const offer of listed) assert.equal(prices.get(offer.selection), offer.price);
  for (const code of [300, 301, 400, 411, 500, 501, 502, 601, 611, 701, 711]) assert.ok(prices.has(code));
  assert.ok(markets.length <= 64);
  assert.ok(markets.every((offer, index) => index === 0 || offer.selection > markets[index - 1].selection));
});

test('pre-match checks require the registered game and a current full-time result line', () => {
  const kickoff = '2026-12-06T11:15Z';
  const fixture = { league: 6, eventId: 12n, kickoff: BigInt(Date.parse(kickoff) / 1000), homeId: 10, awayId: 11 };
  const summary = {
    header: { id: '12', league: { slug: 'ned.1', isTournament: false }, competitions: [{
      id: '12', date: kickoff, status: { type: { name: 'STATUS_SCHEDULED', state: 'pre' } },
      competitors: [{ homeAway: 'home', team: { id: '10' } }, { homeAway: 'away', team: { id: '11' } }],
    }] },
    pickcenter: [structuredClone(raw)],
  };
  assert.deepEqual(summaryPriceUpdate(summary, fixture), { offers: readListedOdds([raw]), suspend: false });
  assert.equal(summaryPriceUpdate(summary, { ...fixture, homeId: 99 }), null);
  summary.pickcenter[0].moneyline.home = { open: { odds: '+135' } };
  assert.equal(summaryPriceUpdate(summary, fixture), null);
  summary.header.competitions[0].status.type = { name: 'STATUS_FIRST_HALF', state: 'in' };
  assert.deepEqual(summaryPriceUpdate(summary, fixture), { offers: [], suspend: true });
  assert.deepEqual(summaryPriceUpdate({ ...summary, pickcenter: [] }, fixture), { offers: [], suspend: true });
});

test('price checkpoints queue at one hour and fifteen minutes and expire at the betting cutoff', () => {
  const now = 1_800_000_000;
  const fixture = { id: 1n, kickoff: BigInt(now + 7200) };
  const regular = priceCheckpointMessages([fixture], now);
  assert.deepEqual(regular.map(message => message.delaySeconds), [3600, 6300]);
  assert.ok(regular.every(message => message.retentionSeconds === 6900));
  const recovery = priceCheckpointMessages([fixture], now, true);
  assert.deepEqual(recovery.map(message => message.delaySeconds), [3600, 6300, 0]);
  assert.equal(new Set(recovery.map(message => message.idempotencyKey)).size, 3);
  assert.deepEqual(priceCheckpointMessages([{ ...fixture, kickoff: BigInt(now + 350) }], now, true), []);
  assert.deepEqual(priceCheckpointMessages([{ ...fixture, kickoff: BigInt(now + 180000) }], now, true), []);
  const mirror = '0x0000000000000000000000000000000000000001';
  const mirrored = priceCheckpointMessages([{ ...fixture, kickoff: BigInt(now + 50000) }], now, true, mirror);
  assert.equal(mirrored.filter(message => message.delaySeconds === 0).length, 1);
  assert.ok(mirrored.some(message => message.idempotencyKey.endsWith(`seed-${mirror}`)));
  assert.equal(priceCheckpointMessages([fixture], now, true, mirror).filter(message => message.delaySeconds === 0).length, 1);
});

const inPlayFixture = { league: 8, eventId: 17n, kickoff: 1_796_517_000n, homeId: 42, awayId: 77 };
function inPlaySource() {
  const match = {
    id: '17', date: '2026-12-06T00:30Z',
    competitors: [{ homeAway: 'home', team: { id: '42' }, score: '1' }, { homeAway: 'away', team: { id: '77' }, score: '0' }],
    status: { type: { state: 'in', name: 'STATUS_FIRST_HALF', shortDetail: "21'" }, displayClock: '21:30' },
  };
  return {
    summary: { header: { id: '17', league: { slug: 'usa.1', isTournament: false }, competitions: [match] } },
    board: { leagues: [{ slug: 'usa.1' }], events: [{ id: '17', competitions: [structuredClone(match)] }] },
  };
}

test('the full-time worker waits for a matching regulation score on both feed views', async () => {
  const { summary, board } = inPlaySource();
  const [match] = summary.header.competitions;
  const [second] = board.events[0].competitions;
  const requests = [];
  function fetchFeed(url) {
    requests.push(url);
    const body = url.includes('/summary?') ? summary : url.endsWith('20261205') ? board : { ...board, events: [] };
    return new Response(JSON.stringify(body));
  }
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  assert.equal(requests.length, 1);
  match.status.type = { state: 'post', name: 'STATUS_FULL_TIME', completed: true };
  second.status.type = structuredClone(match.status.type);
  second.competitors[1].score = '1';
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  second.competitors[1].score = '0';
  const kickoff = Number(inPlayFixture.kickoff);
  assert.deepEqual(await confirmedFootballResult(inPlayFixture, fetchFeed), { kickoff, kind: 'full-time', home: 1, away: 0 });
  assert.ok(requests.some(url => url.endsWith('20261205')));
  second.competitors[1].shootoutScore = 2;
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  match.status.type = { state: 'post', name: 'STATUS_ABANDONED' };
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  second.status.type = { state: 'post', name: 'STATUS_CANCELED' };
  assert.deepEqual(await confirmedFootballResult(inPlayFixture, fetchFeed), { kickoff, kind: 'void', home: 0, away: 0 });
  assert.equal(scoreCheckInterval(100 * 60), 30);
  assert.equal(scoreCheckInterval(125 * 60), 60);
  assert.equal(scoreCheckInterval(4 * 3600), 900);
});

test('in-play prices use corroborated goals and a regulation clock', () => {
  const { summary, board } = inPlaySource();
  const latest = corroborateInPlayScore(summary, board, inPlayFixture);
  assert.deepEqual(latest, { phase: 'STATUS_FIRST_HALF', elapsed: 1290, homeGoals: 1, awayGoals: 0 });
  const modeled = modelInPlayPrices({ home: 1400, away: 1100 }, latest);
  const prices = new Map(modeled.offers.map(({ selection, price }) => [selection, price]));
  assert.deepEqual(modeled.model, { home: 1065, away: 837 });
  assert.ok(prices.get(100) > 1_010_000 && !prices.has(201) && !prices.has(211) && !prices.has(400));
  assert.ok(modeled.offers.length <= 64);
  board.events[0].competitions[0].competitors[0].score = '2';
  assert.equal(corroborateInPlayScore(summary, board, inPlayFixture), null);
  const records = [summary.header.competitions[0], board.events[0].competitions[0]];
  for (const match of records) {
    match.status.displayClock = '45:00';
    match.status.type.shortDetail = "45+2'";
  }
  assert.equal(corroborateInPlayScore(summary, board, inPlayFixture), null);
});

test('live observation finds the registered match on the adjacent date and rejects cached responses', async () => {
  const { summary, board } = inPlaySource();
  const requests = [];
  const fetcher = async input => {
    requests.push(input);
    if (input.includes('/summary?')) return Response.json(summary);
    if (input.includes('20261205')) return Response.json(board);
    return Response.json({ leagues: board.leagues, events: [] });
  };
  const observe = inPlayObservations(fetcher);
  assert.ok(await observe(inPlayFixture));
  assert.ok(await observe(inPlayFixture));
  assert.equal(requests.filter(path => path.includes('/scoreboard?')).length, 2);
  const cached = inPlayObservations(async input => input.includes('/summary?')
    ? Response.json(summary, { headers: { age: '25' } }) : fetcher(input));
  assert.equal(await cached(inPlayFixture), null);
});

test('in-play scheduling deduplicates overlapping kickoff slots and drops expired fixtures', () => {
  const now = 1_800_000_000;
  const fixtures = [1, 18, 44, -7310, -60, 180000].map(seconds => ({ kickoff: BigInt(now + seconds) }));
  assert.deepEqual(inPlaySeedSlots(fixtures, now), [now, now + 30, now + 60]);
});
