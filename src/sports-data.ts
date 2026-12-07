import { encodeAbiParameters, isAddress, keccak256, type Address } from 'viem';
import { SportsHubAbi } from './abi';
import sports from '../deployments/sports.json' with { type: 'json' };
import adjudication from '../deployments/football-studio.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import { normalizePeriodSelection, selectionPeriod } from './football-periods';
import { rpcClient } from './network';
import { readStudioScore } from './studio-client';

const hubAddress = import.meta.env.VITE_SPORTS_HUB || sports.market.address;
const resolverAddress = import.meta.env.VITE_FOOTBALL_RESOLVER || adjudication.resolver.address;
if (!isAddress(hubAddress) || !isAddress(resolverAddress)) throw new Error('Invalid sports deployment addresses.');

export const sportsHub = { address: hubAddress as Address, abi: SportsHubAbi } as const;
export const sportsResolver = resolverAddress as Address;
export const sportsGenesis = BigInt(import.meta.env.VITE_SPORTS_DEPLOY_BLOCK || sports.market.block);
export { leagues };

const matchNamespace = sportsHub.address.slice(-12).toLowerCase();
const matchPattern = new RegExp(`^/sports/${matchNamespace}-([1-9]\\d{0,19})(?:/([1-9]\\d{0,76}))?$`);

export function matchPath(id: bigint, selection?: bigint) {
  return `/sports/${matchNamespace}-${id}${selection === undefined ? '' : `/${selection}`}`;
}

export function matchRoute(path: string) {
  const match = matchPattern.exec(path) ?? (import.meta.env.DEV ? /^\/sports\/([1-9]\d{0,19})(?:\/([1-9]\d{0,76}))?$/.exec(path) : null);
  if (!match) return;
  return { id: BigInt(match[1]), selected: match[2] ? BigInt(match[2]) : undefined };
}

export async function readFixture(id: bigint, address = sportsHub.address) {
  const fixture = await rpcClient.readContract({ ...sportsHub, address, functionName: 'fixture', args: [id] });
  return { id, ...fixture };
}
export function readCertificationDelay() {
  return rpcClient.readContract({ ...sportsHub, functionName: 'EARLIEST_RESULT' });
}
export type Fixture = Awaited<ReturnType<typeof readFixture>>;
export async function readFixtureGroup(ids: readonly bigint[], address: Address, blockNumber: bigint) {
  const fixtures = await rpcClient.multicall({
    deployless: true, allowFailure: false, batchSize: 0, blockNumber,
    contracts: ids.map(id => ({ ...sportsHub, address, functionName: 'fixture' as const, args: [id] as const })),
  });
  return fixtures.map((fixture, index) => ({ ...fixture, id: ids[index] }));
}

export async function readFixtures(limit: number) {
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureCount', blockNumber });
  const length = Math.min(limit, Number(count));
  const batches = Array.from({ length: Math.ceil(length / 32) }, (_, batch) => {
    const offset = batch * 32;
    return Array.from({ length: Math.min(32, length - offset) }, (_, index) => count - BigInt(offset + index));
  });
  const rows: Fixture[] = [];
  for (let offset = 0; offset < batches.length; offset += 4) {
    const group = await Promise.all(batches.slice(offset, offset + 4)
      .map(ids => readFixtureGroup(ids, sportsHub.address, blockNumber)));
    rows.push(...group.flat());
  }
  return { count, rows };
}
export async function readOffer(id: bigint, verifiedFixtureId?: bigint) {
  const [market, legs, fixtureId] = await Promise.all([
    rpcClient.readContract({ ...sportsHub, functionName: 'market', args: [id] }),
    rpcClient.readContract({ ...sportsHub, functionName: 'legsFor', args: [id] }),
    verifiedFixtureId ?? rpcClient.readContract({ ...sportsHub, functionName: 'fixtureOf', args: [id] }),
  ]);
  return { ...market, id, fixtureId, legs };
}
export async function fixturesOffers(id: bigint, page: number) {
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'fixtureMarketCount', args: [id] });
  const first = BigInt(page * 28);
  const remaining = count - first;
  const length = remaining <= 0n ? 0 : Math.min(28, Number(remaining));
  const ids = await Promise.all(Array.from({ length }, (_, i) =>
    rpcClient.readContract({ ...sportsHub, functionName: 'fixtureMarket', args: [id, first + BigInt(i)] })));
  return { count, offers: await Promise.all(ids.map(marketId => readOffer(marketId, id))) };
}
export function lookupOffer(id: bigint, legs: readonly number[]) {
  const key = keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint16[]' }], [id, legs]));
  return rpcClient.readContract({ ...sportsHub, functionName: 'existingOffer', args: [key] });
}

export function fixturePhase(fixture: Fixture, now: number) {
  if (fixture.result === 1) return 'Final score';
  if (fixture.result === 2) return 'Void';
  if (now < Number(fixture.kickoff) - 300) return 'Open';
  if (now >= Number(fixture.kickoff) + 604800) return 'Refund available';
  if (now >= Number(fixture.kickoff) + 5400) return 'Awaiting resolution';
  if (now >= Number(fixture.kickoff)) return 'Staking closed';
  return 'Closed for kickoff';
}
export const offerGroups = [
  { title: 'Full-time result', legs: [100, 101, 102] },
  { title: 'Total goals', legs: [202, 203, 204, 212, 213, 214] },
  { title: 'Both teams to score', legs: [300, 301] },
  { title: 'Double chance', legs: [500, 501, 502] },
  { title: 'Team goals', legs: [601, 602, 611, 612, 701, 702, 711, 712] },
];
export function legLabel(leg: number, fixture: Pick<Fixture, 'home' | 'away'>) {
  const period = selectionPeriod(leg);
  const family = Math.floor(normalizePeriodSelection(leg) / 100);
  const value = leg % 100;
  if (period === 1 && family === 1) return [`${fixture.home} to lead at half time`, 'Draw at half time', `${fixture.away} to lead at half time`][value];
  if (period === 2 && family === 1) return [`${fixture.home} to win the second half`, 'Draw in the second half', `${fixture.away} to win the second half`][value];
  if (family === 1) return [`${fixture.home} to win`, 'Draw', `${fixture.away} to win`][value];
  const half = period === 1 ? 'first half' : period === 2 ? 'second half' : '';
  const suffix = half ? ` · ${half}` : '';
  if (family === 3) return (value === 0 ? 'Both teams to score' : 'At least one team to stay scoreless') + suffix;
  if (family === 4) return `Correct score · ${Math.floor(value / 10)}–${value % 10}${suffix}`;
  if (family === 5) return [`Draw or ${fixture.away}`, `${fixture.home} or ${fixture.away}`, `${fixture.home} or draw`][value] + suffix;
  const line = value % 10 - .5;
  const team = family === 6 ? ` · ${fixture.home}` : family === 7 ? ` · ${fixture.away}` : '';
  const prefix = half ? `${half.replace(' ', '-')} ` : '';
  return `${value < 10 ? 'Over' : 'Under'} ${line} ${prefix}goals${team}`;
}

export async function readFootballDecision(fixture: Fixture) {
  const raw = await readStudioScore(sportsResolver, [sportsHub.address, fixture.id, fixture.league, fixture.eventId, fixture.kickoff, fixture.homeId, fixture.awayId]);
  if (raw === '') return null;
  if (typeof raw !== 'string' || !/^\d+\|[12]\|\d{1,2}\|\d{1,2}$/.test(raw)) throw new Error('Unexpected GenLayer score data.');
  const [time, status, home, away] = raw.split('|').map(Number);
  if ((status === 1 && time !== Number(fixture.kickoff)) || (status === 2 && (home !== 0 || away !== 0))) {
    throw new Error('Inconsistent GenLayer score data.');
  }
  return { status, home, away };
}

export type Market = Awaited<ReturnType<typeof readOffer>>;
export function offerPhase(offer: Market, fixture: Fixture, now: number) {
  if (offer.outcome === 1) return 'YES won';
  if (offer.outcome === 2) return 'NO won';
  if (offer.outcome === 3) return 'Refund';
  if (fixture.result) return 'Result ready';
  return fixturePhase(fixture, now);
}

export function sportSourceLink(fixture: Fixture) {
  return `https://www.espn.com/soccer/match/_/gameId/${fixture.eventId}`;
}
