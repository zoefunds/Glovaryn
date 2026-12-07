import { timingSafeEqual } from 'node:crypto';
import footballRegistry from '../deployments/football-registry.json' with { type: 'json' };
import footballPricing from '../deployments/football-pricing.json' with { type: 'json' };
import { importFixtures } from '../scripts/fixture-import.mjs';
import { footballHub, hub } from '../scripts/automatic-settlement.mjs';
import { footballBookActive } from '../scripts/in-play-operator.mjs';
import { scheduleInPlay } from '../scripts/price-queue.mjs';
import { recoverFirstHalf, recoverFootballSettlement, recoverHighlights, scheduleAutoCashout, scheduleFixturePrices, scheduleFixtures, scheduleRecentFixtures, scheduleRecentFootballFixtures, scheduleReserveSweep, scheduleStagedPeriodPrices } from '../scripts/settlement-queue.mjs';
import { workerDestination } from '../scripts/worker-release.mjs';
import { fixtureGroups } from '../shared/football-competitions.mjs';

export default async function handler(request, response) {
  const expected = process.env.CRON_SECRET;
  if (!expected || expected.length < 16) return response.status(503).json({ error: 'Cron is not configured.' });
  const actual = Buffer.from(request.headers.authorization ?? '');
  const token = Buffer.from(`Bearer ${expected}`);
  if (request.method !== 'GET' || actual.length !== token.length || !timingSafeEqual(actual, token)) {
    return response.status(401).end();
  }
  const { group, target } = request.query;
  if (target !== undefined && (target !== 'football' || !fixtureGroups.includes(group))) {
    return response.status(400).json({ error: 'Invalid fixture import target.' });
  }
  if (!fixtureGroups.includes(group) && !['settlement', 'highlights', 'first-half-settlement', 'stage-period-prices', 'stage-football-settlement'].includes(group)) return response.status(400).json({ error: 'Invalid league group.' });
  try {
    if (await workerDestination()) return response.status(409).json({ error: 'Use the current Glovaryn deployment.' });
    if (group === 'stage-period-prices') {
      const { fixture } = request.query;
      if (fixture !== undefined && (typeof fixture !== 'string' || !/^[1-9]\d{0,19}$/.test(fixture))) {
        return response.status(400).json({ error: 'Invalid fixture ID.' });
      }
      return response.status(200).json({ stagedPricesQueued: await scheduleStagedPeriodPrices(fixture ? BigInt(fixture) : undefined) });
    }
    if (group === 'highlights') return response.status(200).json({ highlightsQueued: await recoverHighlights() });
    if (group === 'first-half-settlement' || group === 'stage-football-settlement') {
      const { fixture } = request.query;
      if (typeof fixture !== 'string' || !/^[1-9]\d{0,19}$/.test(fixture)) return response.status(400).json({ error: 'Invalid fixture ID.' });
      if (group === 'stage-football-settlement') {
        const report = await recoverFootballSettlement(BigInt(fixture));
        if (!report) return response.status(404).json({ error: 'Fixture is unavailable for football settlement.' });
        return response.status(200).json({ fixture, registry: footballHub.address, ...report });
      }
      if (!await recoverFirstHalf(BigInt(fixture))) return response.status(404).json({ error: 'Fixture is unavailable for first-half verification.' });
      return response.status(200).json({ fixture, firstHalfQueued: true });
    }
    if (group === 'settlement') {
      await Promise.all([scheduleReserveSweep(), scheduleAutoCashout()]);
      const [report, highlightsQueued, stagedFootballQueued] = await Promise.all([scheduleRecentFixtures(), recoverHighlights(), scheduleRecentFootballFixtures()]);
      return response.status(200).json({ ...report, highlightsQueued, stagedFootballQueued });
    }
    const fixtures = [];
    const isFootball = target === 'football' || footballBookActive();
    const contract = isFootball ? footballHub : hub;
    const report = await importFixtures({ privateKey: process.env.REGISTRAR_KEY, group, onFixture: fixture => fixtures.push(fixture),
      ...(isFootball ? { registry: footballRegistry, priceBook: footballPricing } : {}),
    });
    const [queued, pricesQueued, inPlayQueued] = await Promise.all([
      scheduleFixtures(fixtures, contract), scheduleFixturePrices(fixtures, false, contract), scheduleInPlay(fixtures, contract.address),
    ]);
    return response.status(report.errors.length || report.deferred > 0 ? 502 : 200)
      .json({ ...report, registry: contract.address, queued, pricesQueued, inPlayQueued });
  } catch (error) {
    console.error(error.shortMessage ?? error.message);
    return response.status(503).json({ error: 'Fixture import failed. See deployment logs.' });
  }
}
