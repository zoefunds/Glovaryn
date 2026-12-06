import { processSettlement, settlementWindow } from '../scripts/automatic-settlement.mjs';
import { queue, settlementTopic } from '../scripts/settlement-queue.mjs';

export default queue.handleNodeCallback(async job => {
  if (!job || typeof job.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id) ||
      !Number.isSafeInteger(job.step) || job.step < 0) throw new Error('Invalid fixture settlement job.');
  try {
    const next = await processSettlement(BigInt(job.id), job);
    if (!next) return;
    const step = job.step + 1;
    const payload = { id: job.id, step, ...(next.hash ? { hash: next.hash, address: next.address } : {}) };
    await queue.send(settlementTopic, payload, {
      idempotencyKey: `fixture-${job.id}-settlement-${step}`,
      delaySeconds: next.delay,
      retentionSeconds: settlementWindow,
    });
  } catch (error) {
    console.error('Settlement attempt failed', job.id, error.shortMessage ?? error.message);
    throw new Error('Fixture settlement will be retried.');
  }
}, { retry: (_, metadata) => ({ afterSeconds: Math.min(900, 60 * 2 ** Math.min(4, metadata.deliveryCount - 1)) }) });
