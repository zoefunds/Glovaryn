import { archiveFixtureHighlights } from '../scripts/highlights-archive.mjs';
import { queue, scheduleHighlights } from '../scripts/settlement-queue.mjs';
import { hub, settlementTarget } from '../scripts/automatic-settlement.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';

export default queue.handleNodeCallback(async job => {
  if (typeof job?.id !== 'string' || !/^[1-9]\d{0,19}$/.test(job.id)) throw new Error('Invalid fixture archive job.');
  const target = settlementTarget(job.hub ?? hub.address);
  if (!target) throw new Error('Unknown fixture registry for highlights.');
  const destination = await workerDestination();
  if (destination) return await scheduleHighlights(job.id, target.contract.address, destination);
  const archive = await archiveFixtureHighlights(BigInt(job.id), target.contract);
  if (archive) console.log('Saved match highlights', JSON.stringify(archive));
}, { retry: (_, metadata) => ({ afterSeconds: Math.min(1800, 60 * 2 ** Math.min(5, metadata.deliveryCount - 1)) }) });
