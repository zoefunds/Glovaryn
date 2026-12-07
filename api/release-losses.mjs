import { releaseLosses, reserveBooks } from '../scripts/reserve-sweep.mjs';
import { scanAutoCashout } from '../scripts/auto-cashout.mjs';
import { continueAutoCashout, continueReserveSweep, queue } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default queue.handleNodeCallback(async job => {
  if (!job || !Number.isSafeInteger(job.slot) || job.slot < 0) throw new Error('Invalid reserve job.');
  if (job.auto === true) {
    if (typeof job.address !== 'string' || !/^0x[a-f0-9]{40}$/i.test(job.address) ||
        typeof job.offset !== 'string' || !/^(?:0|[1-9]\d{0,19})$/.test(job.offset) ||
        (job.block !== undefined && (typeof job.block !== 'string' || !/^[1-9]\d{0,19}$/.test(job.block)))) {
      throw new Error('Invalid Auto Cashout job.');
    }
    const destination = await workerDestination();
    if (destination) return await continueAutoCashout(job, destination);
    const next = await scanAutoCashout(job);
    if (next) await continueAutoCashout(next);
    return;
  }
  if (!reserveBooks.some(book => book.address === job.address) ||
      (job.through !== undefined && (typeof job.through !== 'string' || !/^[1-9]\d{0,19}$/.test(job.through)))) {
    throw new Error('Invalid reserve sweep job.');
  }
  const destination = await workerDestination();
  if (destination) return await continueReserveSweep(job, destination);
  const through = await releaseLosses(job);
  if (through) await continueReserveSweep({ ...job, through });
}, { retry: (_, metadata) => ({ afterSeconds: Math.min(900, 60 * 2 ** Math.min(4, metadata.deliveryCount - 1)) }) });
