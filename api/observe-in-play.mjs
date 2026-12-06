import { inPlayEnabled, processInPlaySlot } from '../scripts/in-play-publisher.mjs';
import { inPlayInterval, inPlayQueue, scheduleNextInPlaySlot } from '../scripts/in-play-queue.mjs';

export default inPlayQueue.handleNodeCallback(async job => {
  if (!inPlayEnabled()) return;
  if (!Number.isSafeInteger(job?.slot) || job.slot <= 0 || job.slot % inPlayInterval !== 0) throw new Error('Invalid in-play slot.');
  if (await processInPlaySlot()) await scheduleNextInPlaySlot(job.slot);
}, { retry: (_, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 10 } });
