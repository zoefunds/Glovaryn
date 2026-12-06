import { releaseLosses, reserveBooks } from '../scripts/reserve-sweep.mjs';
import { continueReserveSweep, queue } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default queue.handleNodeCallback(async job => {
  if (!job || !reserveBooks.some(book => book.address === job.address) ||
      !Number.isSafeInteger(job.slot) || job.slot < 0 ||
      (job.through !== undefined && (typeof job.through !== 'string' || !/^[1-9]\d{0,19}$/.test(job.through)))) {
    throw new Error('Invalid reserve sweep job.');
  }
  const destination = await workerDestination();
  if (destination) return await continueReserveSweep(job, destination);
  const through = await releaseLosses(job);
  if (through) await continueReserveSweep({ ...job, through });
}, { retry: (_, metadata) => ({ afterSeconds: Math.min(900, 60 * 2 ** Math.min(4, metadata.deliveryCount - 1)) }) });
