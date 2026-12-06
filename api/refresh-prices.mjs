import { refreshFixturePrices } from '../scripts/fixture-pricing.mjs';
import { queue } from '../scripts/settlement-queue.mjs';

export default queue.handleNodeCallback(async job => {
  if (!job || typeof job.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id)) throw new Error('Invalid football price job.');
  try {
    console.log('Pre-match price check', job.id, await refreshFixturePrices(BigInt(job.id)));
  } catch (error) {
    console.error('Pre-match price check failed', job.id, error.shortMessage ?? error.message);
    throw new Error('Pre-match price check will retry.');
  }
}, { retry: (_, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : { afterSeconds: 30 * metadata.deliveryCount } });
