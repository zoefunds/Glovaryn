import { QueueClient } from '@vercel/queue';
import { publicClient } from './litvm.mjs';
import { adjudicationDelay, hub, settlementWindow } from './automatic-settlement.mjs';
import { canSeedStagedPeriods, pricingContract, stagedPeriodCheckpoint } from './fixture-pricing.mjs';
import { priceQueue, pricingTopic, scheduleInPlay } from './price-queue.mjs';
import { activeInPlayAddress } from './in-play-operator.mjs';
import { queueRegion } from './worker-release.mjs';
import { reserveBooks } from './reserve-sweep.mjs';
import { highlightsArchiveEnabled, missingHighlights } from './highlights-archive.mjs';

export const queue = new QueueClient({ region: queueRegion });
export const settlementTopic = 'glovaryn-fresh-fixture-settlement';
export const reserveTopic = 'glovaryn-fresh-reserve-sweep';
export const highlightsTopic = 'glovaryn-fresh-match-highlights';
const priceKey = (id, checkpoint) => `prices-${pricingContract.address}-${id}-${checkpoint}`;
export const settlementKey = (id, hub, firstHalf = false) => `fixture-${hub}-${id}-${firstHalf ? 'half-time' : 'settlement'}`;
const reserveKey = ({ address, slot, through }) => `reserve-${address}-${slot}-${through ?? 'start'}`;

export async function scheduleHighlights(id, registry, destination = queue) {
  if (!highlightsArchiveEnabled() || registry.toLowerCase() !== hub.address.toLowerCase()) return;
  await destination.send(highlightsTopic, { id }, { idempotencyKey: `highlights-${hub.address}-${id}`,
    retentionSeconds: settlementWindow });
}

export async function recoverHighlights() {
  const ids = await missingHighlights();
  for (let i = 0; i < ids.length; i += 48) {
    const results = await queue.sendBatch(highlightsTopic, ids.slice(i, i + 48).map(id => ({
      payload: { id }, idempotencyKey: `highlights-recovery-${hub.address}-${id}-${Math.floor(Date.now() / 86400000)}`,
      retentionSeconds: settlementWindow,
    })));
    if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected a highlight archive job.');
  }
  return ids.length;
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

export async function handOffPriceCheck(job, destination) {
  const checkpoint = job.checkpoint ?? `handoff-${Math.floor(Date.now() / 60_000)}`;
  await destination.send(pricingTopic, { id: job.id, checkpoint }, {
    idempotencyKey: priceKey(job.id, checkpoint), retentionSeconds: 900,
  });
}

export async function handOffSettlement(job, destination) {
  if (job.hub?.toLowerCase() !== hub.address.toLowerCase()) return;
  const registry = hub.address;
  await destination.send(settlementTopic, {
    id: job.id, hub: registry, step: 0, ...(job.hash ? { hash: job.hash, address: job.address } : {}),
    ...(job.observation ? { observation: job.observation } : {}), ...(job.firstHalf ? { firstHalf: true } : {}),
  }, { idempotencyKey: settlementKey(job.id, registry, job.firstHalf), retentionSeconds: settlementWindow });
}

export async function scheduleFirstHalf(id, kickoff, destination = queue) {
  await destination.send(settlementTopic, { id, hub: hub.address, step: 0, firstHalf: true }, {
    idempotencyKey: settlementKey(id, hub.address, true),
    delaySeconds: Math.max(0, Number(kickoff) + adjudicationDelay - Math.floor(Date.now() / 1000)),
    retentionSeconds: settlementWindow,
  });
}

export async function recoverFirstHalf(id, client = publicClient, destination = queue) {
  const block = await client.getBlock();
  const count = await client.readContract({ ...hub, functionName: 'fixtureCount', blockNumber: block.number });
  if (id < 1n || id > count) return false;
  const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [id], blockNumber: block.number });
  if (fixture.result === 2 || block.timestamp >= fixture.kickoff + BigInt(settlementWindow)) return false;
  await scheduleFirstHalf(String(id), fixture.kickoff, destination);
  return true;
}

export function priceCheckpointMessages(fixtures, now, recover = false, mirrorAddress) {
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
      checkpoints.push({ slot: `seed-${mirrorAddress}`, delaySeconds: 0 });
    }
    return checkpoints.map(({ slot, delaySeconds }) => {
      const collisions = sameTime.get(delaySeconds) ?? 0;
      sameTime.set(delaySeconds, collisions + 1);
      // Stagger simultaneous kickoff checks and reserve time for live slots.
      const stagger = Math.min(collisions * 3, 90);
      return {
        payload: { id: String(id), checkpoint: slot },
        idempotencyKey: priceKey(id, slot),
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

export async function scheduleFixturePrices(fixtures, recover = false) {
  return queueFixturePrices(priceCheckpointMessages(kickoffOrder(fixtures), Math.floor(Date.now() / 1000), recover, activeInPlayAddress()));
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
  const results = await queue.sendBatch(settlementTopic, fixtures.map(({ id, kickoff }) => ({
    payload: { id: String(id), step: 0, hub: contract.address },
    idempotencyKey: settlementKey(id, contract.address),
    delaySeconds: Math.max(0, Number(kickoff) + adjudicationDelay - now),
    retentionSeconds: settlementWindow,
  })));
  if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected one or more fixture jobs.');
  return fixtures.length;
}

async function recentFixtures(contract) {
  const count = await publicClient.readContract({ ...contract, functionName: 'fixtureCount' });
  const now = (await publicClient.getBlock()).timestamp;
  const candidates = [];
  for (let offset = 0n; offset < count && offset < 144n; offset += 18n) {
    const size = Math.min(18, Number(count - offset));
    const rows = await Promise.all(Array.from({ length: size }, async (_, index) => {
      const id = count - offset - BigInt(index);
      return { id, ...await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id] }) };
    }));
    candidates.push(...rows.filter(fixture => !fixture.result && now < fixture.kickoff + BigInt(settlementWindow)));
  }
  return candidates;
}

export async function scheduleRecentFixtures() {
  let queued = 0;
  const fixtures = await recentFixtures(hub);
  for (let i = 0; i < fixtures.length; i += 48) queued += await scheduleFixtures(fixtures.slice(i, i + 48));
  const [pricesQueued, inPlayQueued] = await Promise.all([scheduleFixturePrices(fixtures, true), scheduleInPlay(fixtures)]);
  return { queued, pricesQueued, inPlayQueued };
}
