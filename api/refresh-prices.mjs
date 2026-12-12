import { isStagedPeriodCheckpoint, refreshFixturePrices, seedStagedPeriodPrices } from '../scripts/fixture-pricing.mjs';
import { inPlayEnabled, processInPlaySlot } from '../scripts/in-play-publisher.mjs';
import { handOffInPlaySlot, priceQueue, pricingTopic, scheduleNextInPlaySlot, validInPlaySlot } from '../scripts/price-queue.mjs';
import { handOffPriceCheck, scheduleAutoCashout, scheduleFirstHalf } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';
import { hub, settlementTarget } from '../scripts/automatic-settlement.mjs';

async function runInPlaySlot(job, metadata) {
  if (!validInPlaySlot(job.slot) || job.id !== undefined) throw new Error('Invalid in-play slot.');
  const target = settlementTarget(job.hub ?? hub.address);
  if (!target) throw new Error('Invalid in-play slot registry.');
  const registry = target.contract.address;
  try {
    const destination = await workerDestination();
    if (destination || metadata.topicName !== pricingTopic) return await handOffInPlaySlot(job.slot, destination ?? priceQueue, registry);
    if (inPlayEnabled() && await processInPlaySlot(() => scheduleNextInPlaySlot(job.slot, registry), registry)) {
      await scheduleAutoCashout(registry);
    }
  } catch (error) {
    console.error('In-play price job failed', registry, job.slot, error.shortMessage ?? error.message);
    throw new Error('In-play price job will retry.');
  }
}

// Both price jobs that use the sportsbook publisher run in this consumer.
export default priceQueue.handleNodeCallback(async (job, metadata) => {
  if (job?.slot !== undefined) return runInPlaySlot(job, metadata);
  if (!job || typeof job.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id) ||
      (job.checkpoint !== undefined && (typeof job.checkpoint !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(job.checkpoint)))) {
    throw new Error('Invalid football price job.');
  }
  const target = settlementTarget(job.hub ?? hub.address);
  if (!target || job.hub !== undefined && isStagedPeriodCheckpoint(job.checkpoint)) {
    throw new Error('Invalid football price job registry.');
  }
  try {
    const destination = await workerDestination();
    if (destination || metadata.topicName !== pricingTopic) return await handOffPriceCheck(job, destination ?? priceQueue);
    if (isStagedPeriodCheckpoint(job.checkpoint)) {
      console.log('Staged period price check', job.id, await seedStagedPeriodPrices(BigInt(job.id), scheduleFirstHalf));
      return;
    }
    const queueFirstHalf = (id, kickoff, registry) => scheduleFirstHalf(id, kickoff, undefined, registry);
    console.log('Pre-match price check', job.id, target.contract.address,
      await refreshFixturePrices(BigInt(job.id), queueFirstHalf, target.contract.address));
    await scheduleAutoCashout(target.contract.address);
  } catch (error) {
    console.error('Pre-match price check failed', target.contract.address, job.id, error.shortMessage ?? error.message);
    throw new Error('Pre-match price check will retry.');
  }
}, { retry: (error, metadata) => metadata.deliveryCount >= 3 ? { acknowledge: true } : {
  afterSeconds: error.message === 'In-play price job will retry.' ? 10 : 30 * metadata.deliveryCount,
} });
