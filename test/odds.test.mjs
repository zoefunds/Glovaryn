import assert from 'node:assert/strict';
import test from 'node:test';
import { addModeledMarkets, decimalPrice, inferGoalModel, readListedOdds } from '../scripts/price-feed.mjs';
import { summaryPriceUpdate } from '../scripts/fixture-pricing.mjs';
import { priceCheckpointMessages } from '../scripts/settlement-queue.mjs';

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
});
