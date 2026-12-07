import { processHalfTimeSettlement, processSettlement, settlementWindow } from '../scripts/automatic-settlement.mjs';
import { handOffSettlement, queue, scheduleAutoCashout, scheduleHighlights, scheduleReserveSweep, settlementKey, settlementTopic } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default queue.handleNodeCallback(async (job, metadata) => {
  if (!job || typeof job.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id) ||
      !Number.isSafeInteger(job.step) || job.step < 0 ||
      (job.firstHalf !== undefined && job.firstHalf !== true) ||
      (job.hub !== undefined && (typeof job.hub !== 'string' || !/^0x[a-f0-9]{40}$/i.test(job.hub))) ||
      (job.observation !== undefined && (typeof job.observation !== 'string' || !/^0x[a-f0-9]{64}$/i.test(job.observation)))) {
    throw new Error('Invalid fixture settlement job.');
  }
  try {
    const destination = await workerDestination();
    if (destination || metadata.topicName !== settlementTopic) return await handOffSettlement(job, destination ?? queue);
    const next = await (job.firstHalf ? processHalfTimeSettlement : processSettlement)(BigInt(job.id), job);
    if (!next) return;
    if (next.certified) {
      await Promise.all([
        job.firstHalf ? undefined : scheduleHighlights(job.id, next.hub),
        next.certified === 1 ? scheduleReserveSweep(next.hub) : undefined,
        scheduleAutoCashout(next.hub),
      ]);
      return;
    }
    const step = job.step + 1;
    const payload = { id: job.id, step, hub: next.hub, ...(next.hash ? { hash: next.hash, address: next.address } : {}),
      ...(next.observation ? { observation: next.observation } : {}), ...(job.firstHalf ? { firstHalf: true } : {}) };
    await queue.send(settlementTopic, payload, {
      idempotencyKey: `${settlementKey(job.id, next.hub, job.firstHalf)}-${step}`,
      delaySeconds: next.delay,
      retentionSeconds: settlementWindow,
    });
  } catch (error) {
    console.error('Settlement attempt failed', job.hub, job.id, error.shortMessage ?? error.message);
    throw new Error('Fixture settlement will be retried.');
  }
}, { retry: (_, metadata) => ({ afterSeconds: Math.min(900, 60 * 2 ** Math.min(4, metadata.deliveryCount - 1)) }) });
