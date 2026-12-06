import { inPlayEnabled, processInPlaySlot } from '../scripts/in-play-publisher.mjs';
import { handOffInPlaySlot, inPlayInterval, inPlayQueue, inPlayTopic, scheduleNextInPlaySlot } from '../scripts/in-play-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default inPlayQueue.handleNodeCallback(async (job, metadata) => {
  if (!Number.isSafeInteger(job?.slot) || job.slot <= 0 || job.slot % inPlayInterval !== 0) throw new Error('Invalid in-play slot.');
  const destination = await workerDestination();
  if (destination || metadata.topicName !== inPlayTopic) return handOffInPlaySlot(job.slot, destination ?? inPlayQueue);
  if (!inPlayEnabled()) return;
  if (await processInPlaySlot()) await scheduleNextInPlaySlot(job.slot);
}, { retry: (_, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 10 } });
