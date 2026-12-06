import { refreshFixturePrices } from '../scripts/fixture-pricing.mjs';
import { handOffPriceCheck, pricingTopic, queue, scheduleFirstHalf } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default queue.handleNodeCallback(async (job, metadata) => {
  if (!job || typeof job.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id) ||
      (job.checkpoint !== undefined && (typeof job.checkpoint !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(job.checkpoint)))) {
    throw new Error('Invalid football price job.');
  }
  try {
    const destination = await workerDestination();
    if (destination || metadata.topicName !== pricingTopic) return await handOffPriceCheck(job, destination ?? queue);
    console.log('Pre-match price check', job.id, await refreshFixturePrices(BigInt(job.id), scheduleFirstHalf));
  } catch (error) {
    console.error('Pre-match price check failed', job.id, error.shortMessage ?? error.message);
    throw new Error('Pre-match price check will retry.');
  }
}, { retry: (_, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 30 * metadata.deliveryCount } });
