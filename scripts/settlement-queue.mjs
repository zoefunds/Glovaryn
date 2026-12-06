import { QueueClient } from '@vercel/queue';
import { publicClient } from './litvm.mjs';
import { adjudicationDelay, hub, settlementTargets, settlementWindow } from './automatic-settlement.mjs';

export const queue = new QueueClient({ region: 'iad1' });
export const settlementTopic = 'z-market-fixture-settlement';

export async function scheduleFixtures(fixtures, contract = hub) {
  if (!fixtures.length) return 0;
  const now = Math.floor(Date.now() / 1000);
  const results = await queue.sendBatch(settlementTopic, fixtures.map(({ id, kickoff }) => ({
    payload: { id: String(id), step: 0, hub: contract.address },
    idempotencyKey: `fixture-${contract.address}-${id}-settlement`,
    delaySeconds: Math.max(0, Number(kickoff) + adjudicationDelay - now),
    retentionSeconds: settlementWindow,
  })));
  if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected one or more fixture jobs.');
  return fixtures.length;
}

async function scheduleRecentRegistry(contract) {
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
  let queued = 0;
  for (let i = 0; i < candidates.length; i += 48) queued += await scheduleFixtures(candidates.slice(i, i + 48), contract);
  return queued;
}

export async function scheduleRecentFixtures() {
  let queued = 0;
  for (const { contract } of settlementTargets) queued += await scheduleRecentRegistry(contract);
  return queued;
}
