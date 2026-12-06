import { isAddress, isAddressEqual, parseAbi } from 'viem';
import leagues from '../shared/leagues.json' with { type: 'json' };
import sports from '../deployments/sports.json' with { type: 'json' };
import sportsbookDeployment from '../deployments/sportsbook.json' with { type: 'json' };
import settlementAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { pricingContract, sendFixtureTransaction } from './fixture-pricing.mjs';
import { corroborateInPlayScore, modelInPlayPrices, quoteSeconds } from './in-play-prices.mjs';

export const inPlayWindow = 7200;
const registry = { address: sports.market.address, abi: settlementAbi };
const source = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const liveAbi = parseAbi([
  'function publisher() view returns (address)',
  'function sports() view returns (address)',
  'function token() view returns (address)',
  'function liveState(uint64 id) view returns (uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, bool trading)',
  'function publishLivePrices(uint64 id, uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, (uint16 selection, uint32 price)[] offers, (uint16 home, uint16 away) remainingGoals)',
  'function suspendLivePrices(uint64 id, uint64 observedAt)',
]);

export function inPlayEnabled() {
  return Boolean(process.env.IN_PLAY_SPORTSBOOK) || process.env.IN_PLAY_AUDIT === '1';
}

async function recentInPlayFixtures(client, block) {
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
  if (previousAt > 0n && observation.elapsed === previousClock && !scoreChanged) return 'clock unchanged';
  const { elapsed, homeGoals, awayGoals } = observation;
  await sendFixtureTransaction(wallet, contract, 'publishLivePrices',
    [id, observedAt, elapsed, homeGoals, awayGoals, pricing.offers, pricing.model], client);
  return 'published';
}

async function liveContract() {
  const address = process.env.IN_PLAY_SPORTSBOOK;
  if (!address) return null;
  if (!isAddress(address) || isAddressEqual(address, pricingContract.address)) throw new Error('Set a dedicated in-play sportsbook address.');
  const contract = { address, abi: liveAbi };
  const wallet = walletFor('IN_PLAY_PRICE_KEY');
  const [publisher, registered, token] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'publisher' }),
    publicClient.readContract({ ...contract, functionName: 'sports' }),
    publicClient.readContract({ ...contract, functionName: 'token' }),
  ]);
  if (!isAddressEqual(publisher, wallet.account.address) || isAddressEqual(publisher, sportsbookDeployment.publisher) ||
      !isAddressEqual(registered, registry.address) || !isAddressEqual(token, sportsbookDeployment.currency)) {
    throw new Error('The in-play sportsbook must use the active fixture registry, zUSDC and its dedicated publisher.');
  }
  return { contract, wallet };
}

export async function processInPlaySlot() {
  const deadline = Date.now() + 25_000;
  const [block, chainId] = await Promise.all([publicClient.getBlock(), publicClient.getChainId()]);
  if (chainId !== chain.id) throw new Error('Wrong LitVM chain for in-play prices.');
  const fixtures = await recentInPlayFixtures(publicClient, block);
  if (!fixtures.length) return false;
  const operator = process.env.IN_PLAY_AUDIT === '1' ? null : await liveContract();
  const observe = inPlayObservations();
  const active = fixtures.filter(fixture => fixture.kickoff <= block.timestamp);
  const offset = active.length ? Number(block.timestamp / 30n) % active.length : 0;
  const ordered = [...active.slice(offset), ...active.slice(0, offset)];
  for (let i = 0; i < ordered.length; i += 8) {
    if (Date.now() >= deadline) break;
    const batch = ordered.slice(i, i + 8);
    const observations = await Promise.allSettled(batch.map(async fixture => {
      const [observation, baseline] = await Promise.all([
        observe(fixture).catch(() => null),
        publicClient.readContract({ ...pricingContract, functionName: 'goalModel', args: [fixture.id], blockNumber: block.number }),
      ]);
      return { fixture, observation, baseline };
    }));
    for (const outcome of observations) {
      if (outcome.status === 'rejected') {
        console.error('In-play read failed', outcome.reason.shortMessage ?? outcome.reason.message);
        continue;
      }
      const { fixture, observation, baseline } = outcome.value;
      if (!operator) {
        if (observation) console.log('In-play audit', String(fixture.id), observation.elapsed, observation.homeGoals, observation.awayGoals,
          modelInPlayPrices(baseline, observation)?.offers.length ?? 0);
        else console.log('In-play audit', String(fixture.id), 'waiting for a corroborated score');
        continue;
      }
      const head = await publicClient.getBlock();
      if (Date.now() >= deadline || head.timestamp - block.timestamp >= BigInt(quoteSeconds - 10)) return true;
      if (observation && BigInt(observation.elapsed) > block.timestamp - fixture.kickoff + 30n) continue;
      try {
        const state = await publicClient.readContract({ ...operator.contract, functionName: 'liveState', args: [fixture.id] });
        const result = await applyInPlayObservation({ ...operator, client: publicClient, id: fixture.id,
          observedAt: block.timestamp, state, observation, baseline });
        console.log('In-play price check', String(fixture.id), result);
      } catch (error) {
        console.error('In-play write failed', String(fixture.id), error.shortMessage ?? error.message);
      }
    }
  }
  return true;
}
