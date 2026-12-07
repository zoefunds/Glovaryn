import leagues from '../shared/leagues.json' with { type: 'json' };
import footballPricing from '../deployments/football-pricing.json' with { type: 'json' };
import { hub, footballHub, settlementTarget } from './automatic-settlement.mjs';
import { chain, publicClient } from './litvm.mjs';
import { pricingContract, sendFixtureTransaction } from './fixture-pricing.mjs';
import { corroborateInPlayScore, modelInPlayPrices, quoteSeconds } from './in-play-prices.mjs';
import { earlierPriceOperators, liveAddressForRegistry, liveOperator } from './in-play-operator.mjs';

export const inPlayWindow = 7200;
const source = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';

export function inPlayEnabled() {
  return Boolean(process.env.IN_PLAY_SPORTSBOOK) || process.env.IN_PLAY_AUDIT === '1';
}

async function recentInPlayFixtures(client, block, registry) {
  const count = await client.readContract({ ...registry, functionName: 'fixtureCount', blockNumber: block.number });
  const length = Math.min(192, Number(count));
  const batches = Array.from({ length: Math.ceil(length / 32) }, (_, batch) =>
    Array.from({ length: Math.min(32, length - batch * 32) }, (_, index) => count - BigInt(batch * 32 + index)));
  const fixtures = (await Promise.all(batches.map(async ids => {
    const rows = await client.multicall({
      deployless: true, allowFailure: false, batchSize: 0, blockNumber: block.number,
      contracts: ids.map(id => ({ ...registry, functionName: 'fixture', args: [id] })),
    });
    return rows.map((fixture, index) => ({ ...fixture, id: ids[index] }));
  }))).flat();
  return fixtures.filter(fixture => !fixture.result && fixture.kickoff <= block.timestamp + 30n &&
    block.timestamp < fixture.kickoff + BigInt(inPlayWindow));
}

function boardDates(kickoff) {
  return [0, -86400, 86400].map(offset => new Date((Number(kickoff) + offset) * 1000).toISOString().slice(0, 10).replaceAll('-', ''));
}

export function inPlayObservations(fetcher = fetch) {
  const scoreboards = new Map();
  async function load(path) {
    const response = await fetcher(`${source}${path}`, { signal: AbortSignal.timeout(6500) });
    if (!response.ok || Number(response.headers.get('age') ?? 0) >= 20) return null;
    return response.json();
  }
  async function boardFor(league, fixture) {
    for (const date of boardDates(fixture.kickoff)) {
      const path = `${league}/scoreboard?dates=${date}`;
      if (!scoreboards.has(path)) scoreboards.set(path, load(path));
      const board = await scoreboards.get(path);
      if (board?.events?.some(event => String(event.id) === String(fixture.eventId))) return board;
    }
    return null;
  }
  return async fixture => {
    const league = leagues[fixture.league]?.slug;
    if (!league) return null;
    const [summary, board] = await Promise.all([load(`${league}/summary?event=${fixture.eventId}`), boardFor(league, fixture)]);
    return corroborateInPlayScore(summary, board, fixture);
  };
}

export async function applyInPlayObservation({ client, wallet, contract, id, observedAt, state, observation, baseline }) {
  const [previousAt, previousClock, previousHome, previousAway, trading] = state;
  if (observedAt <= previousAt) return 'already observed';
  const scoreChanged = previousAt > 0n && observation &&
    (observation.homeGoals !== previousHome || observation.awayGoals !== previousAway);
  const pricing = observation && modelInPlayPrices(baseline, observation);
  if (!pricing || observation.elapsed < previousClock || (trading && scoreChanged)) {
    if (trading) {
      await sendFixtureTransaction(wallet, contract, 'suspendLivePrices', [id, observedAt], client);
      return 'suspended';
    }
    return 'unavailable';
  }
  if (previousAt > 0n && observation.elapsed === previousClock) return 'clock unchanged';
  const { elapsed, homeGoals, awayGoals } = observation;
  await sendFixtureTransaction(wallet, contract, 'publishLivePrices',
    [id, observedAt, elapsed, homeGoals, awayGoals, pricing.offers, pricing.model], client);
  return 'published';
}

async function publishObservation(operator, fixture, state, observation, baseline, observedAt) {
  try {
    const result = await applyInPlayObservation({ ...operator, client: publicClient, id: fixture.id, observedAt, state, observation, baseline });
    console.log('In-play price check', String(fixture.id), result, operator.contract.address);
  } catch (error) {
    console.error('In-play write failed', String(fixture.id), error.shortMessage ?? error.message);
  }
}

export async function processInPlaySlot(continueMonitoring, registry = hub.address) {
  const target = settlementTarget(registry);
  if (!target) throw new Error('Unknown in-play registry.');
  const source = target.contract === footballHub ? { ...pricingContract, address: footballPricing.address } : pricingContract;
  const deadline = Date.now() + 25_000;
  const [block, chainId] = await Promise.all([publicClient.getBlock(), publicClient.getChainId()]);
  if (chainId !== chain.id) throw new Error('Wrong LitVM chain for in-play prices.');
  const fixtures = await recentInPlayFixtures(publicClient, block, target.contract);
  if (!fixtures.length) return;
  await continueMonitoring();
  const operator = await liveOperator(liveAddressForRegistry(registry));
  if (operator && operator.registry.toLowerCase() !== registry.toLowerCase()) throw new Error('In-play operator and fixture registry do not match.');
  const earlierBooks = earlierPriceOperators(operator);
  const earlierUpdates = [];
  const observe = inPlayObservations();
  const active = fixtures.filter(fixture => fixture.kickoff <= block.timestamp);
  const offset = active.length ? Number(block.timestamp / 30n) % active.length : 0;
  const ordered = [...active.slice(offset), ...active.slice(0, offset)];
  for (let i = 0; i < ordered.length; i += 8) {
    if (Date.now() >= deadline) break;
    const batch = ordered.slice(i, i + 8);
    const calls = batch.map(fixture => ({ ...source, functionName: 'goalModel', args: [fixture.id] }));
    if (operator) calls.push(...batch.map(fixture => ({ ...operator.contract, functionName: 'liveState', args: [fixture.id] })));
    const mirrors = earlierBooks.flatMap(earlier => batch.flatMap((fixture, index) => fixture.id <= earlier.through ? [{ earlier, fixture, index }] : []));
    calls.push(...mirrors.map(({ earlier, fixture }) => ({ ...earlier.contract, functionName: 'liveState', args: [fixture.id] })));
    const [observations, values] = await Promise.all([
      Promise.all(batch.map(fixture => observe(fixture).catch(() => null))),
      publicClient.multicall({ deployless: true, contracts: calls, blockNumber: block.number }),
    ]);
    const head = operator && await publicClient.getBlock();
    if (head && head.timestamp - block.timestamp >= BigInt(quoteSeconds - 10)) break;
    for (const [offset, { earlier, fixture, index }] of mirrors.entries()) {
      const match = observations[index];
      const baseline = values[index];
      const state = values[batch.length * 2 + offset];
      if (state.status !== 'success' || baseline.status !== 'success' ||
          match && BigInt(match.elapsed) > block.timestamp - fixture.kickoff + 30n) continue;
      earlierUpdates.push({ earlier, fixture, state: state.result, observation: match, baseline: baseline.result });
    }
    for (let index = 0; index < batch.length && Date.now() < deadline; ++index) {
      const fixture = batch[index];
      const observation = observations[index];
      const baseline = values[index];
      const state = operator && values[index + batch.length];
      if (baseline.status !== 'success') {
        console.error('In-play goal model read failed', String(fixture.id), baseline.error?.shortMessage);
        continue;
      }
      if (!operator) {
        if (observation) console.log('In-play audit', String(fixture.id), observation.elapsed, observation.homeGoals, observation.awayGoals,
          modelInPlayPrices(baseline.result, observation)?.offers.length ?? 0);
        else console.log('In-play audit', String(fixture.id), 'waiting for a corroborated score');
        continue;
      }
      if (observation && BigInt(observation.elapsed) > block.timestamp - fixture.kickoff + 30n) continue;
      if (state.status === 'success') await publishObservation(operator, fixture, state.result, observation, baseline.result, block.timestamp);
      else console.error('In-play state read failed', String(fixture.id), state.error?.shortMessage);
    }
  }
  for (const { earlier, fixture, state, observation, baseline } of earlierUpdates) {
    if (Date.now() >= deadline) break;
    await publishObservation(earlier, fixture, state, observation, baseline, block.timestamp);
  }
  return active.length > 0;
}
