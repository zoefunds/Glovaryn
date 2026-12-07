import { handOffInPlaySlot, priceQueue, validInPlaySlot } from '../scripts/price-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

// Earlier deployments can still deliver delayed slots to this queue.
export default priceQueue.handleNodeCallback(async job => {
  if (!validInPlaySlot(job?.slot)) throw new Error('Invalid in-play slot.');
  await handOffInPlaySlot(job.slot, await workerDestination() ?? priceQueue, job.hub);
}, { retry: (_, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 10 } });
