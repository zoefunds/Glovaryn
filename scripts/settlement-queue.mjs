import { QueueClient } from '@vercel/queue';
import { publicClient } from './litvm.mjs';
import { adjudicationDelay, archivedHub, hub, settlementTargets, settlementWindow } from './automatic-settlement.mjs';
import { pricingContract } from './fixture-pricing.mjs';
import { scheduleInPlay } from './in-play-queue.mjs';
import { activeInPlayAddress } from './in-play-operator.mjs';
import { queueRegion } from './worker-release.mjs';
import { reserveBooks } from './reserve-sweep.mjs';
import { highlightsArchiveEnabled, missingHighlights } from './highlights-archive.mjs';

export const queue = new QueueClient({ region: queueRegion });
export const settlementTopic = 'glovaryn-fixture-settlement';
export const pricingTopic = 'glovaryn-fixture-prices';
export const reserveTopic = 'glovaryn-reserve-sweep';
export const highlightsTopic = 'glovaryn-match-highlights';
const priceKey = (id, checkpoint) => `prices-${pricingContract.address}-${id}-${checkpoint}`;
const settlementKey = (id, hub) => `fixture-${hub}-${id}-settlement`;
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
  const registry = job.hub ?? archivedHub.address;
  const target = settlementTargets.find(({ contract }) => contract.address.toLowerCase() === registry.toLowerCase());
  if (!target) throw new Error('Unknown fixture registry.');
  const hub = target.contract.address;
  await destination.send(settlementTopic, {
    id: job.id, hub, step: 0, ...(job.hash ? { hash: job.hash, address: job.address } : {}),
    ...(job.observation ? { observation: job.observation } : {}),
  }, { idempotencyKey: settlementKey(job.id, hub), retentionSeconds: settlementWindow });
}

export function priceCheckpointMessages(fixtures, now, recover = false, mirrorAddress) {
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
    return checkpoints.map(({ slot, delaySeconds }) => ({
      payload: { id: String(id), checkpoint: slot },
      idempotencyKey: priceKey(id, slot),
      retentionSeconds, delaySeconds,
    }));
  });
}

export async function scheduleFixturePrices(fixtures, recover = false) {
  const messages = priceCheckpointMessages(fixtures, Math.floor(Date.now() / 1000), recover, activeInPlayAddress());
  for (let offset = 0; offset < messages.length; offset += 48) {
    const results = await queue.sendBatch(pricingTopic, messages.slice(offset, offset + 48));
    if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected one or more price checks.');
  }
  return messages.length;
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
  let pricesQueued = 0;
  let inPlayQueued = 0;
  for (const { contract } of settlementTargets) {
    const fixtures = await recentFixtures(contract);
    for (let i = 0; i < fixtures.length; i += 48) queued += await scheduleFixtures(fixtures.slice(i, i + 48), contract);
    if (contract.address === hub.address) {
      [pricesQueued, inPlayQueued] = await Promise.all([scheduleFixturePrices(fixtures, true), scheduleInPlay(fixtures)]);
    }
  }
  return { queued, pricesQueued, inPlayQueued };
}
