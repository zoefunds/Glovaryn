import { timingSafeEqual } from 'node:crypto';
import { importFixtures } from '../scripts/fixture-import.mjs';
import { footballHub, hub, refreshHub, settlementTarget } from '../scripts/automatic-settlement.mjs';
import { footballBookActive, refreshBookActive } from '../scripts/in-play-operator.mjs';
import { maintainOperatorGas } from '../scripts/operator-gas.mjs';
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
  const recovery = group === 'stage-football-settlement';
  if (target !== undefined && (!['football', 'refresh'].includes(target) || (!fixtureGroups.includes(group) && !recovery))) {
    return response.status(400).json({ error: 'Invalid fixture import target.' });
  }
  if (!fixtureGroups.includes(group) && !['operator-gas', 'settlement', 'highlights', 'first-half-settlement', 'stage-period-prices', 'stage-football-settlement'].includes(group)) return response.status(400).json({ error: 'Invalid league group.' });
  try {
    if (await workerDestination()) return response.status(409).json({ error: 'Use the current Glovaryn deployment.' });
    if (group === 'operator-gas') return response.status(200).json(await maintainOperatorGas());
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
        const registry = target === 'refresh' ? refreshHub : footballHub;
        const report = await recoverFootballSettlement(BigInt(fixture), undefined, undefined, registry);
        if (!report) return response.status(404).json({ error: 'Fixture is unavailable for football settlement.' });
        return response.status(200).json({ fixture, registry: registry.address, ...report });
      }
      if (!await recoverFirstHalf(BigInt(fixture))) return response.status(404).json({ error: 'Fixture is unavailable for first-half verification.' });
      return response.status(200).json({ fixture, firstHalfQueued: true });
    }
    if (group === 'settlement') {
      const operatorGas = await maintainOperatorGas().catch(error => {
        console.error('Operator gas check failed', error.shortMessage ?? error.message);
        return { status: 'unavailable' };
      });
      await Promise.all([scheduleReserveSweep(), scheduleAutoCashout()]);
      const [report, highlightsQueued, stagedFootballQueued, refreshQueued] = await Promise.all([
        scheduleRecentFixtures(), recoverHighlights(), scheduleRecentFootballFixtures(), scheduleRecentFootballFixtures(refreshHub),
      ]);
      return response.status(200).json({ ...report, highlightsQueued, stagedFootballQueued, refreshQueued, operatorGas });
    }
    const fixtures = [];
    const contract = target === 'refresh' || (!target && refreshBookActive()) ? refreshHub :
      target === 'football' || footballBookActive() ? footballHub : hub;
    const selected = settlementTarget(contract.address);
    const report = await importFixtures({ privateKey: process.env.REGISTRAR_KEY, group, onFixture: fixture => fixtures.push(fixture),
      registry: selected.deployment, priceBook: selected.pricing,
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
