import { QueueClient } from '@vercel/queue';
import { publicClient } from './litvm.mjs';
import { adjudicationDelay, footballHub, hub, refreshHub, settlementTarget, settlementWindow } from './automatic-settlement.mjs';
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import refreshBook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import { canSeedStagedPeriods, pricingContract, stagedPeriodCheckpoint } from './fixture-pricing.mjs';
import { priceQueue, pricingTopic, scheduleInPlay } from './price-queue.mjs';
import { liveAddressForRegistry } from './in-play-operator.mjs';
import { queueRegion } from './worker-release.mjs';
import { reserveBooks } from './reserve-sweep.mjs';
import { configuredAutoCashout, hasAutoCashoutRules } from './auto-cashout.mjs';
import { highlightsArchiveEnabled, missingHighlights } from './highlights-archive.mjs';

export const queue = new QueueClient({ region: queueRegion });
export const settlementTopic = 'glovaryn-fresh-fixture-settlement';
export const reserveTopic = 'glovaryn-fresh-reserve-sweep';
export const highlightsTopic = 'glovaryn-fresh-match-highlights';
const priceKey = (id, checkpoint, address = pricingContract.address) => `prices-${address}-${id}-${checkpoint}`;
export const settlementKey = (id, hub, firstHalf = false) => `fixture-${hub}-${id}-${firstHalf ? 'half-time' : 'settlement'}`;
const reserveKey = ({ address, slot, through }) => `reserve-${address}-${slot}-${through ?? 'start'}`;

export async function scheduleHighlights(id, registry, destination = queue) {
  const target = settlementTarget(registry);
  if (!highlightsArchiveEnabled() || !target) return;
  const address = target.contract.address;
  await destination.send(highlightsTopic, { id, hub: address }, { idempotencyKey: `highlights-${address}-${id}`,
    retentionSeconds: settlementWindow });
}

export async function recoverHighlights() {
  let queued = 0;
  for (const contract of [hub, footballHub, refreshHub]) {
    const ids = await missingHighlights(contract);
    for (let i = 0; i < ids.length; i += 48) {
      const results = await queue.sendBatch(highlightsTopic, ids.slice(i, i + 48).map(id => ({
        payload: { id, hub: contract.address }, idempotencyKey: `highlights-recovery-${contract.address}-${id}-${Math.floor(Date.now() / 86400000)}`,
        retentionSeconds: settlementWindow,
      })));
      if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected a highlight archive job.');
    }
    queued += ids.length;
  }
  return queued;
}

export async function scheduleReserveSweep(registry) {
  if (!process.env.RESERVE_SWEEP_KEY) return;
  const books = registry ? reserveBooks.filter(book => book.registry.toLowerCase() === registry.toLowerCase()) : reserveBooks;
  const now = Math.floor(Date.now() / 1000);
  const slot = Math.floor(now / 60);
  for (const book of books) {
    const job = { address: book.address, slot };
    await queue.send(reserveTopic, job, {
      idempotencyKey: reserveKey(job),
      delaySeconds: (slot + 1) * 60 - now + 5,
      retentionSeconds: settlementWindow,
    });
  }
}

export async function continueReserveSweep(job, destination = queue) {
  await destination.send(reserveTopic, job, { idempotencyKey: reserveKey(job), retentionSeconds: settlementWindow });
}

export async function scheduleAutoCashout(registry, destination = queue) {
  if (!process.env.RESERVE_SWEEP_KEY) return;
  const book = configuredAutoCashout();
  if (!book) return;
  const source = book.address.toLowerCase() === refreshBook.address.toLowerCase() ? refreshHub : footballHub;
  if ((registry && settlementTarget(registry)?.contract !== source) || !await hasAutoCashoutRules(book)) return;
  const job = { address: book.address, auto: true, slot: Math.floor(Date.now() / 10_000), offset: '0' };
  await continueAutoCashout(job, destination);
}

export async function continueAutoCashout(job, destination = queue) {
  await destination.send(reserveTopic, job, {
    idempotencyKey: `auto-cashout-${job.address}-${job.slot}-${job.offset}`,
    retentionSeconds: 300,
  });
}

export async function handOffPriceCheck(job, destination) {
  const target = settlementTarget(job.hub ?? hub.address);
  if (!target) throw new Error('Unknown pricing registry.');
  const namespace = target.contract === hub ? {} : { hub: target.contract.address };
  const checkpoint = job.checkpoint ?? `handoff-${Math.floor(Date.now() / 60_000)}`;
  await destination.send(pricingTopic, { id: job.id, checkpoint, ...namespace }, {
    idempotencyKey: priceKey(job.id, checkpoint, target.pricing.address), retentionSeconds: 900,
  });
}

export async function handOffSettlement(job, destination) {
  const target = settlementTarget(job.hub);
  if (!target) return;
  const registry = target.contract.address;
  await destination.send(settlementTopic, {
    id: job.id, hub: registry, step: 0, ...(job.hash ? { hash: job.hash, address: job.address } : {}),
    ...(job.observation ? { observation: job.observation } : {}), ...(job.firstHalf ? { firstHalf: true } : {}),
  }, { idempotencyKey: settlementKey(job.id, registry, job.firstHalf), retentionSeconds: settlementWindow });
}

function settlementMessage(id, kickoff, contract, firstHalf, now) {
  return {
    payload: { id: String(id), hub: contract.address, step: 0, ...(firstHalf ? { firstHalf: true } : {}) },
    idempotencyKey: settlementKey(id, contract.address, firstHalf),
    delaySeconds: Math.max(0, Number(kickoff) + adjudicationDelay - now),
    retentionSeconds: settlementWindow,
  };
}

export async function scheduleFirstHalf(id, kickoff, destination = queue, registry = hub.address) {
  const target = settlementTarget(registry);
  if (!target) throw new Error('Unknown period settlement registry.');
  const { payload, ...options } = settlementMessage(id, kickoff, target.contract, true, Math.floor(Date.now() / 1000));
  await destination.send(settlementTopic, payload, options);
}

async function readFixtureWithinSettlementWindow(id, contract, client) {
  const block = await client.getBlock();
  const count = await client.readContract({ ...contract, functionName: 'fixtureCount', blockNumber: block.number });
  if (id < 1n || id > count) return;
  const fixture = await client.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber: block.number });
  if (fixture.result === 2 || block.timestamp >= fixture.kickoff + BigInt(settlementWindow)) return;
  return { ...fixture, id, blockNumber: block.number };
}

export async function recoverFirstHalf(id, client = publicClient, destination = queue) {
  const fixture = await readFixtureWithinSettlementWindow(id, hub, client);
  if (!fixture) return false;
  await scheduleFirstHalf(String(id), fixture.kickoff, destination);
  return true;
}

async function queueFootballFixture(fixture, client, destination, contract) {
  const { id, kickoff, result, blockNumber } = fixture;
  const book = contract === refreshHub ? refreshBook : footballBook;
  const offers = await client.readContract({ address: book.address, abi: priceAbi, functionName: 'offersFor', args: [id], blockNumber });
  const firstHalfQueued = offers.some(({ selection }) => selection >= 800);
  const regulationQueued = result === 0;
  const now = Math.floor(Date.now() / 1000);
  const messages = [];
  if (regulationQueued) messages.push(settlementMessage(id, kickoff, contract, false, now));
  if (firstHalfQueued) messages.push(settlementMessage(id, kickoff, contract, true, now));
  await Promise.all(messages.map(({ payload, ...options }) => destination.send(settlementTopic, payload, options)));
  return { regulationQueued, firstHalfQueued };
}

export async function recoverFootballSettlement(id, client = publicClient, destination = queue, contract = footballHub) {
  const fixture = await readFixtureWithinSettlementWindow(id, contract, client);
  if (!fixture) return;
  return await queueFootballFixture(fixture, client, destination, contract);
}

export function priceCheckpointMessages(fixtures, now, recover = false, mirrorAddress, contract = hub) {
  const priceBook = settlementTarget(contract.address).pricing.address;
  const namespace = contract === hub ? {} : { hub: contract.address };
  const sameTime = new Map();
  return fixtures.flatMap(({ id, kickoff }) => {
    const untilKickoff = Number(kickoff) - now;
    const retentionSeconds = untilKickoff - 300;
    if (retentionSeconds < 60 || untilKickoff > 172800) return [];
    const checkpoints = [3600, 900].filter(lead => untilKickoff >= lead).map(lead => ({ slot: String(lead), delaySeconds: untilKickoff - lead }));
    if (recover && untilKickoff <= 43200 && checkpoints.every(checkpoint => checkpoint.delaySeconds > 300)) {
      checkpoints.push({ slot: `recovery-${Math.floor(now / 86400)}`, delaySeconds: 0 });
    }
    if (mirrorAddress && checkpoints.every(checkpoint => checkpoint.delaySeconds > 300)) {
      // A failed import seed can still hold its queue key until kickoff. Give daily recovery its own key.
      const slot = recover ? `recovery-${Math.floor(now / 86400)}` : `seed-${mirrorAddress}`;
      checkpoints.push({ slot, delaySeconds: 0 });
    }
    return checkpoints.map(({ slot, delaySeconds }) => {
      const collisions = sameTime.get(delaySeconds) ?? 0;
      sameTime.set(delaySeconds, collisions + 1);
      // Stagger simultaneous kickoff checks and reserve time for live slots.
      const stagger = Math.min(collisions * 3, 90);
      return {
        payload: { id: String(id), checkpoint: slot, ...namespace },
        idempotencyKey: priceKey(id, slot, priceBook),
        retentionSeconds, delaySeconds: Math.min(delaySeconds + stagger, retentionSeconds - 60),
      };
    });
  });
}

function kickoffOrder(fixtures) {
  return [...fixtures].sort((first, next) => Number(first.kickoff - next.kickoff));
}

async function queueFixturePrices(messages) {
  for (let offset = 0; offset < messages.length; offset += 48) {
    const results = await priceQueue.sendBatch(pricingTopic, messages.slice(offset, offset + 48));
    if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected one or more price checks.');
  }
  return messages.length;
}

export async function scheduleFixturePrices(fixtures, recover = false, contract = hub) {
  const mirror = liveAddressForRegistry(contract.address);
  return queueFixturePrices(priceCheckpointMessages(kickoffOrder(fixtures), Math.floor(Date.now() / 1000), recover, mirror, contract));
}

export async function scheduleStagedPeriodPrices(fixtureId) {
  if (!canSeedStagedPeriods()) return 0;
  const fixtures = await recentFixtures(hub);
  const selected = fixtureId === undefined ? fixtures : fixtures.filter(fixture => fixture.id === fixtureId);
  return queueFixturePrices(stagedPeriodPriceMessages(selected, Math.floor(Date.now() / 1000)));
}

export function stagedPeriodPriceMessages(fixtures, now) {
  const checkpoint = `${stagedPeriodCheckpoint}-${Math.floor(now / 900)}`;
  return kickoffOrder(fixtures).filter(({ kickoff }) => Number(kickoff) - now >= 360 && Number(kickoff) - now <= 172800)
    .map(({ id, kickoff }, index) => {
      const retentionSeconds = Math.min(900, Number(kickoff) - now - 300);
      return { payload: { id: String(id), checkpoint }, idempotencyKey: priceKey(id, checkpoint), retentionSeconds,
        delaySeconds: Math.min(index * 3, 90, retentionSeconds - 60) };
    });
}

export async function scheduleFixtures(fixtures, contract = hub) {
  if (!fixtures.length) return 0;
  const now = Math.floor(Date.now() / 1000);
  const results = await queue.sendBatch(settlementTopic, fixtures.map(({ id, kickoff }) => settlementMessage(id, kickoff, contract, false, now)));
  if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected one or more fixture jobs.');
  return fixtures.length;
}

async function recentFixtures(contract, includeComplete = false) {
  const block = await publicClient.getBlock();
  const count = await publicClient.readContract({ ...contract, functionName: 'fixtureCount', blockNumber: block.number });
  const limit = Math.min(144, Number(count));
  const candidates = [];
  for (let offset = 0; offset < limit; offset += 32) {
    const ids = Array.from({ length: Math.min(32, limit - offset) }, (_, index) => count - BigInt(offset + index));
    const rows = await publicClient.multicall({
      deployless: true, allowFailure: false, batchSize: 0, blockNumber: block.number,
      contracts: ids.map(id => ({ ...contract, functionName: 'fixture', args: [id] })),
    });
    rows.forEach((fixture, index) => {
      if ((fixture.result === 0 || includeComplete && fixture.result === 1) &&
        block.timestamp < fixture.kickoff + BigInt(settlementWindow)) candidates.push({ ...fixture, id: ids[index] });
    });
  }
  return candidates;
}

export async function scheduleRecentFootballFixtures(contract = footballHub) {
  const fixtures = await recentFixtures(contract, true);
  const open = fixtures.filter(fixture => fixture.result === 0);
  const [pricesQueued, inPlayQueued] = await Promise.all([
    scheduleFixturePrices(open, true, contract), scheduleInPlay(open, contract.address),
  ]);
  const report = { regulation: 0, firstHalf: 0, pricesQueued, inPlayQueued };
  for (const fixture of fixtures) {
    const queued = await queueFootballFixture(fixture, publicClient, queue, contract);
    if (queued.regulationQueued) ++report.regulation;
    if (queued.firstHalfQueued) ++report.firstHalf;
  }
  return report;
}

export async function scheduleRecentFixtures() {
  let queued = 0;
  const fixtures = await recentFixtures(hub);
  for (let i = 0; i < fixtures.length; i += 48) queued += await scheduleFixtures(fixtures.slice(i, i + 48));
  const [pricesQueued, inPlayQueued] = await Promise.all([scheduleFixturePrices(fixtures, true), scheduleInPlay(fixtures)]);
  return { queued, pricesQueued, inPlayQueued };
}
