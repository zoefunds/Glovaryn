import { decodeFunctionData, isAddress, isAddressEqual, parseAbi, parseAbiItem, zeroHash, type Address } from 'viem';
import { SportsbookAbi } from './abi';
import deployment from '../deployments/sportsbook.json';
import liveDeployment from '../deployments/sportsbook-in-play.json';
import periodDeployment from '../deployments/sportsbook-period.json';
import bothHalvesDeployment from '../deployments/sportsbook-both-halves.json';
import footballDeployment from '../deployments/football-sportsbook.json';
import winClaimsDeployment from '../deployments/multi-book-win-claims.json';
import refreshBook from '../deployments/refresh/sportsbook.json';
import refreshClaims from '../deployments/refresh/win-claims.json';
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';
import { MAX_FOOTBALL_SELECTION, normalizePeriodSelection, selectionPeriod } from './football-periods';
import { rpcClient } from './network';
import { frontendInPlayAddress, refreshActive } from './deployment';

const address = import.meta.env.VITE_SPORTSBOOK || deployment.address;
if (!isAddress(address)) throw new Error('Invalid sportsbook address.');
export const sportsbook = { address: address as Address, abi: SportsbookAbi } as const;
const liveAddress = frontendInPlayAddress;
if (liveAddress && (!isAddress(liveAddress) || isAddressEqual(liveAddress, sportsbook.address))) {
  throw new Error('Invalid in-play sportsbook address.');
}
export const inPlaySportsbook = liveAddress ? { address: liveAddress as Address, abi: SportsbookAbi } : undefined;
const autoCashoutAddress = refreshActive ? refreshBook.address : import.meta.env.VITE_AUTO_CASHOUT_SPORTSBOOK;
if (autoCashoutAddress && !isAddress(autoCashoutAddress)) throw new Error('Invalid Auto Cashout sportsbook address.');
const autoCashoutActive = Boolean(autoCashoutAddress && inPlaySportsbook && isAddressEqual(autoCashoutAddress, inPlaySportsbook.address));
const bothHalvesActive = !!inPlaySportsbook && isAddressEqual(inPlaySportsbook.address, bothHalvesDeployment.address as Address);
const footballBookActive = !!inPlaySportsbook && (isAddressEqual(inPlaySportsbook.address, footballDeployment.address as Address) ||
  autoCashoutActive && !import.meta.env.DEV);
export const bothHalvesAvailable = bothHalvesActive || footballBookActive || import.meta.env.DEV && import.meta.env.VITE_BOTH_HALVES === '1';
const periodBook = inPlaySportsbook && [periodDeployment, bothHalvesDeployment, footballDeployment]
  .find(book => isAddressEqual(inPlaySportsbook.address, book.address as Address));
const halfTimeAddress = refreshActive ? refreshBook.halfTimeResults : import.meta.env.DEV && import.meta.env.VITE_HALF_TIME_RESULTS ||
  (autoCashoutActive ? footballDeployment.halfTimeResults : periodBook?.halfTimeResults);
if (halfTimeAddress && !isAddress(halfTimeAddress)) throw new Error('Invalid half-time results address.');
const halfTimeAbi = parseAbi([
  'function scores(uint256 id) view returns (bytes32 resolutionTx, uint8 homeGoals, uint8 awayGoals)',
]);
export const firstHalfMarketsAvailable = Boolean(halfTimeAddress);

export async function readHalfTimeResult(id: bigint, address: Address | undefined = halfTimeAddress) {
  if (!address) return;
  const [transaction, home, away] = await rpcClient.readContract({ address, abi: halfTimeAbi, functionName: 'scores', args: [id] });
  if (transaction !== zeroHash) return { address, transaction, home, away };
}

const earlierAddress = refreshActive ? undefined : bothHalvesActive || footballBookActive ? periodDeployment.address : import.meta.env.VITE_EARLIER_SPORTSBOOK;
if (earlierAddress && !isAddress(earlierAddress)) throw new Error('Invalid earlier sportsbook address.');
export const earlierSportsbook = earlierAddress && !isAddressEqual(earlierAddress, sportsbook.address) &&
  (!inPlaySportsbook || !isAddressEqual(earlierAddress, inPlaySportsbook.address)) ? { address: earlierAddress, abi: SportsbookAbi } : undefined;
const originalAddress = refreshActive ? undefined : bothHalvesActive || footballBookActive ? liveDeployment.address : import.meta.env.DEV && import.meta.env.VITE_ORIGINAL_SPORTSBOOK;
if (originalAddress && !isAddress(originalAddress)) throw new Error('Invalid original sportsbook address.');
export const originalSportsbook = originalAddress && ![sportsbook, inPlaySportsbook, earlierSportsbook]
  .some(book => book && isAddressEqual(originalAddress, book.address)) ? { address: originalAddress, abi: SportsbookAbi } : undefined;
const previousAddress = refreshActive ? undefined : footballBookActive ? bothHalvesDeployment.address : import.meta.env.DEV && import.meta.env.VITE_PREVIOUS_BOTH_HALVES_SPORTSBOOK;
if (previousAddress && !isAddress(previousAddress)) throw new Error('Invalid two-half history sportsbook address.');
const previousSportsbook = previousAddress && ![sportsbook, inPlaySportsbook, earlierSportsbook, originalSportsbook]
  .some(book => book && isAddressEqual(previousAddress, book.address)) ? { address: previousAddress, abi: SportsbookAbi } : undefined;
const previousFootballBook = !refreshActive && autoCashoutActive && footballBookActive
  ? { address: footballDeployment.address as Address, abi: SportsbookAbi } : undefined;
const prematchHistoryBook = footballBookActive ? { address: deployment.address as Address, abi: SportsbookAbi } : sportsbook;
export type BookKind = 'prematch' | 'live' | 'earlier' | 'original' | 'both-halves' | 'previous-football';
export const activeBook: BookKind = inPlaySportsbook ? 'live' : 'prematch';
export const bankerSystemsAvailable = refreshActive
  ? 'bankerSystems' in refreshBook && refreshBook.bankerSystems === true
  : import.meta.env.DEV && import.meta.env.VITE_BANKER_SYSTEMS === '1';
export const flexiTicketsAvailable = refreshActive
  ? 'flexiTickets' in refreshBook && refreshBook.flexiTickets === true
  : import.meta.env.DEV && import.meta.env.VITE_FLEXI_TICKETS === '1';
export const flexiBookAbi = parseAbi([
  'function placeFlexi((uint64 fixtureId,uint16 selection,uint32 price)[] legs,uint8 required,uint128 stake,uint256 expectedReturn) returns (uint256)',
  'function flexiRequired(uint256 id) view returns (uint8)',
]);

function readFlexiRequired(id: bigint, kind: BookKind, blockNumber?: bigint) {
  if (!flexiTicketsAvailable || kind !== activeBook) return Promise.resolve(0);
  return rpcClient.readContract({ address: bookFor(kind).address, abi: flexiBookAbi,
    functionName: 'flexiRequired', args: [id], blockNumber });
}
export const bookKinds: BookKind[] = !refreshActive && inPlaySportsbook && !previousSportsbook && import.meta.env.VITE_PREMATCH_HISTORY === '1'
  ? ['prematch', 'live'] : [activeBook];
if (previousSportsbook) bookKinds.push('both-halves');
if (previousFootballBook) bookKinds.push('previous-football');
if (earlierSportsbook) bookKinds.push('earlier');
if (originalSportsbook) bookKinds.push('original');
if (previousSportsbook) bookKinds.push('prematch');
export const bookLabel = {
  prematch: inPlaySportsbook ? earlierSportsbook ? 'Earlier pre-match tickets' : 'Earlier tickets' : 'Current sportsbook',
  live: 'Current sportsbook',
  earlier: 'Earlier tickets',
  original: 'Original tickets',
  'both-halves': 'Previous two-half tickets',
  'previous-football': 'Earlier football tickets',
} as const;
export function bookHistoryPath(kind: BookKind) {
  if (kind === activeBook) return '/portfolio';
  if (kind === 'original') return '/portfolio/original';
  if (kind === 'both-halves') return '/portfolio/both-halves';
  if (kind === 'previous-football') return '/portfolio/previous-football';
  return kind === 'earlier' || !earlierSportsbook ? '/portfolio/earlier' : '/portfolio/prematch';
}
export function supportsInPlay(kind: BookKind) {
  return kind === 'live' || kind === 'original' || kind === 'both-halves' || kind === 'previous-football' || kind === 'earlier' && Boolean(earlierSportsbook &&
    (isAddressEqual(earlierSportsbook.address, liveDeployment.address as Address) ||
      isAddressEqual(earlierSportsbook.address, periodDeployment.address as Address) || import.meta.env.DEV && originalSportsbook));
}
const liveMarketAbi = parseAbi([
  'function liveOpen(uint64 id) view returns (bool)',
  'function liveState(uint64 id) view returns (uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, bool trading)',
]);
export function bookFor(kind: BookKind) {
  if (kind === 'prematch') return prematchHistoryBook;
  if (kind === 'previous-football') {
    if (!previousFootballBook) throw new Error('Earlier football tickets are unavailable.');
    return previousFootballBook;
  }
  if (kind === 'both-halves') {
    if (!previousSportsbook) throw new Error('Previous two-half tickets are unavailable.');
    return previousSportsbook;
  }
  if (kind === 'earlier') {
    if (!earlierSportsbook) throw new Error('Earlier tickets are unavailable.');
    return earlierSportsbook;
  }
  if (kind === 'original') {
    if (!originalSportsbook) throw new Error('Original tickets are unavailable.');
    return originalSportsbook;
  }
  if (!inPlaySportsbook) throw new Error('In-play betting is unavailable.');
  return inPlaySportsbook;
}
export const fixtureNamespace = (refreshActive ? refreshBook.registry : import.meta.env.VITE_SPORTS_HUB ||
  (footballBookActive ? footballDeployment.registry : deployment.registry)).toLowerCase();
const bookRegistries = new Map<Address, Address>();

export async function readBookRegistry(kind: BookKind) {
  const book = bookFor(kind);
  const cached = bookRegistries.get(book.address);
  if (cached) return cached;
  const registry = await rpcClient.readContract({ ...book, functionName: 'sports' });
  bookRegistries.set(book.address, registry);
  return registry;
}

async function currentFixtureBook(kind: BookKind) {
  const registry = await readBookRegistry(kind);
  if (registry.toLowerCase() !== fixtureNamespace) throw new Error('This sportsbook uses a different fixture registry.');
  return bookFor(kind);
}

const bookingPrefix = `G2-${fixtureNamespace.slice(2)}-`;
const livePrefixFor = (address: Address) => `G2L-${fixtureNamespace.slice(2)}-${address.slice(2).toLowerCase()}-`;
const liveBookingPrefix = inPlaySportsbook ? livePrefixFor(inPlaySportsbook.address) : undefined;
const mixedBookingPrefix = liveBookingPrefix?.replace('G2L-', 'G3-');
const historicalLivePrefixes = [earlierSportsbook, originalSportsbook, previousFootballBook].flatMap(book => book ? [livePrefixFor(book.address)] : []);
const bookingFormats = [
  { prefix: bookingPrefix, phase: 'prematch' },
  { prefix: liveBookingPrefix, phase: 'live' },
  { prefix: mixedBookingPrefix, phase: 'mixed' },
  ...historicalLivePrefixes.flatMap(prefix => [{ prefix, phase: 'live' }, { prefix: prefix.replace('G2L-', 'G3-'), phase: 'mixed' }]),
] as const;
export const MAX_STAKE = 100_000_000n;
export const MIN_STAKE = 1_000_000n;
export const MAX_LEGS = 50;
export const MAX_SINGLES = 50;
export const MAX_SYSTEM_LEGS = 15;
export const MAX_GROUP_PICKS = 8;
export const ONE = 1_000_000n;
export const TICKET_UNITS = 10_000;
export const MAX_FIXTURE_ID = 2n ** 64n - 1n;
export const BOOKING_LIMIT = (liveBookingPrefix ?? bookingPrefix).length + 5 + MAX_LEGS * 27;
export type SlipMode = 'singles' | 'multiple' | 'system' | 'flexi';

export type Selection = {
  fixtureId: string;
  selection: number;
  price: number;
  label: string;
  match: string;
  kickoff: number;
  live?: true;
  banker?: true;
};

export type Leg = { fixtureId: bigint; selection: number; price: number };
export type PickId = Pick<Selection, 'fixtureId' | 'selection' | 'live' | 'banker'>;

export function selectionKey(selection: PickId) {
  return `${selection.fixtureId}/${selection.selection}${selection.live ? 'L' : ''}`;
}

export function selectionMarket(selection: PickId) {
  const family = Math.floor(selection.selection / 100);
  const baseFamily = Math.floor(normalizePeriodSelection(selection.selection) / 100);
  const group = [2, 6, 7].includes(baseFamily) ? family * 100 + selection.selection % 10 : family * 100;
  return `${selection.fixtureId}/${group}`;
}

export function groupByFixture<T extends PickId>(picks: readonly T[]) {
  const grouped = new Map<string, T[]>();
  for (const pick of picks) {
    const current = grouped.get(pick.fixtureId);
    if (current) current.push(pick);
    else grouped.set(pick.fixtureId, [pick]);
  }
  return grouped;
}

function winsAtScore(code: number, home: number, away: number) {
  const family = Math.floor(code / 100);
  const outcome = code % 100;
  const result = home > away ? 0 : home === away ? 1 : 2;
  if (family === 1) return result === outcome;
  if (family === 3) return (home > 0 && away > 0) === (outcome === 0);
  if (family === 4) return home === Math.floor(outcome / 10) && away === outcome % 10;
  if (family === 5) return result !== outcome;
  const goals = family === 2 ? home + away : family === 6 ? home : away;
  return outcome < 10 ? goals >= outcome : goals < outcome - 10;
}

export function findScoreConflict(picks: readonly Selection[]) {
  function canWinTogether(group: readonly Selection[]) {
    const byPeriod: number[][] = [[], [], []];
    group.forEach(pick => byPeriod[selectionPeriod(pick.selection)].push(normalizePeriodSelection(pick.selection)));
    const [fullTime, firstHalf, secondHalf] = byPeriod;
    // The contract model considers up to 16 goals per team across both halves.
    const scores = (periodPicks: number[]) => {
      const result: [number, number][] = [];
      for (let home = 0; home <= 16; home++) {
        for (let away = 0; away <= 16; away++) {
          if (periodPicks.every(pick => winsAtScore(pick, home, away))) result.push([home, away]);
        }
      }
      return result;
    };
    const finalScores = scores(fullTime);
    if (!firstHalf.length && !secondHalf.length) return Boolean(finalScores.length);
    const firstScores = scores(firstHalf);
    const secondScores = new Set(scores(secondHalf).map(([home, away]) => home * 17 + away));
    return finalScores.some(([home, away]) => firstScores.some(([firstHome, firstAway]) =>
      firstHome <= home && firstAway <= away && secondScores.has((home - firstHome) * 17 + away - firstAway)));
  }

  if (canWinTogether(picks)) return [];
  let conflict = [...picks];
  for (const pick of picks) {
    const remaining = conflict.filter(candidate => candidate !== pick);
    if (!canWinTogether(remaining)) conflict = remaining;
  }
  return conflict;
}

export function bookingCode(picks: readonly PickId[], mode: SlipMode, size?: number) {
  const prefix = mode === 'system' ? `Y${size}` : mode === 'flexi' ? `F${size}` : mode === 'multiple' ? 'M' : 'S';
  const namespace = picks.some(pick => pick.live) ? mixedBookingPrefix : bookingPrefix;
  if (!namespace) throw new Error('In-play betting is unavailable.');
  return `${namespace}${prefix}-${picks.map(pick => `${pick.fixtureId}.${pick.selection}${pick.live ? 'L' : ''}${mode === 'system' && pick.banker ? 'B' : ''}`).join('-')}`;
}

export function parseBooking(code: string) {
  const lowered = code.toLowerCase().replace(/^z(?=[23])/, 'g');
  const namespace = bookingFormats.find(({ prefix }) => prefix && lowered.startsWith(prefix.toLowerCase()));
  if (!namespace?.prefix || code.length > BOOKING_LIMIT) return null;
  const body = code.slice(namespace.prefix.length);
  const format = namespace.phase === 'mixed' ? /^(?:[MS]|[YF]\d{1,2})(?:-[1-9]\d{0,19}\.[1-9]\d{2,3}L?B?)+$/i
    : /^(?:[MS]|[YF]\d{1,2})(?:-[1-9]\d{0,19}\.[1-9]\d{2,3}B?)+$/i;
  if (!format.test(body)) return null;
  const [prefix, ...selections] = body.split('-');
  if (selections.length > MAX_LEGS) return null;
  const kind = prefix[0].toUpperCase();
  const mode: SlipMode = kind === 'Y' ? 'system' : kind === 'F' ? 'flexi' : kind === 'M' ? 'multiple' : 'singles';
  const size = mode === 'system' || mode === 'flexi' ? Number(prefix.slice(1)) : undefined;
  const picks: PickId[] = selections.map(item => {
    const [fixtureId, code] = item.split('.');
    const banker = /B$/i.test(code) ? true : undefined;
    const live = namespace.phase === 'live' || /LB?$/i.test(code) ? true : undefined;
    return { fixtureId, selection: Number(code.replace(/L?B?$/i, '')), live, banker };
  });
  const groups = [...groupByFixture(picks).values()];
  const bankers = picks.filter(pick => pick.banker).length;
  if (picks.some(pick => BigInt(pick.fixtureId) > MAX_FIXTURE_ID || pick.selection > MAX_FOOTBALL_SELECTION || pick.live && selectionPeriod(pick.selection) !== 0) ||
      new Set(picks.map(selectionMarket)).size !== picks.length ||
      groups.some(group => group.some(pick => pick.live !== group[0].live)) ||
      (mode === 'multiple' && (picks.length < 2 || groups.some(group => group.length > MAX_GROUP_PICKS))) ||
      (bankers > 0 && (mode !== 'system' || size === undefined || bankers >= size)) ||
      (size !== undefined && (size < (mode === 'flexi' ? 1 : 2) || size >= picks.length ||
        picks.length < 3 || picks.length > MAX_SYSTEM_LEGS || groups.length !== picks.length))) return null;
  return { mode, picks, size };
}

export function ticketBookingCode(id: bigint, kind: BookKind) {
  return `GT1-${bookFor(kind).address.slice(2).toLowerCase()}-${id}`;
}

export function parseTicketBooking(code: string) {
  const match = /^GT1-([0-9a-f]{40})-([1-9]\d{0,77})$/i.exec(code);
  if (!match) return;
  const id = BigInt(match[2]);
  const kind = bookKinds.find(value => bookFor(value).address.slice(2).toLowerCase() === match[1].toLowerCase());
  if (kind === undefined || id >= 2n ** 256n) return;
  return { id, kind };
}

const originalTicketDetails = parseAbi([
  'function ticketDetails(uint256 id) view returns ((uint64 fixtureId, uint16 selection, uint32 price)[] legs, uint8 size, uint16[][] groups)',
]);

function ticketDetailsCall(id: bigint, kind: BookKind) {
  const book = bookFor(kind);
  const abi = (bankerSystemsAvailable || flexiTicketsAvailable) && kind === activeBook ? book.abi : originalTicketDetails;
  return { address: book.address, abi, functionName: 'ticketDetails' as const, args: [id] as const };
}

export async function readTicketBooking({ id, kind }: NonNullable<ReturnType<typeof parseTicketBooking>>) {
  const [registry, [legs, size, groups, bankers = 0], flexi] = await Promise.all([
    readBookRegistry(kind), rpcClient.readContract(ticketDetailsCall(id, kind)), readFlexiRequired(id, kind),
  ]);
  if (!legs.length) return;
  const picks: PickId[] = legs.flatMap((leg, index) => (groups[index].length ? groups[index] : [leg.selection])
    .map(selection => ({ fixtureId: String(leg.fixtureId), selection, banker: isBanker(bankers, index) ? true : undefined })));
  const mode: SlipMode = flexi ? 'flexi' : size ? 'system' : picks.length > 1 ? 'multiple' : 'singles';
  return { picks, mode, size: flexi || size || undefined, registry };
}

const winClaimsAddress = refreshActive ? refreshClaims.address : import.meta.env.VITE_MULTI_BOOK_WIN_CLAIMS || winClaimsDeployment.address;
if (!isAddress(winClaimsAddress)) throw new Error('Invalid win claims contract address.');
export const winClaims = { address: winClaimsAddress, abi: parseAbi([
  'function winningTickets(address sportsbook, address bettor, uint256 offset, uint256 limit) view returns (uint256 total, uint256[] wins, uint256 count)',
  'function claimAcrossBooks((address sportsbook,uint256[] ids)[] books) returns (uint256 claimed)',
  'error NoClaimableWins()',
]) } as const;

async function readWinningTickets(account: Address, address: Address, blockNumber: bigint) {
  const pageSize = 8n;
  const read = (offset: bigint) => rpcClient.readContract({ ...winClaims, functionName: 'winningTickets',
    args: [address, account, offset, pageSize], blockNumber });
  const [total, first, count] = await read(0n);
  const wins = first.slice(0, Number(count));
  const pagesPerBatch = 4n;
  for (let offset = pageSize; offset < total; offset += pageSize * pagesPerBatch) {
    const requests = [];
    for (let page = 0n; page < pagesPerBatch && offset + page * pageSize < total; ++page) {
      requests.push(read(offset + page * pageSize));
    }
    for (const [, ids, found] of await Promise.all(requests)) wins.push(...ids.slice(0, Number(found)));
  }
  return wins;
}

export async function readWinningBooks(account: Address) {
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const books = [];
  for (const kind of bookKinds) {
    const sportsbook = bookFor(kind).address;
    const ids = await readWinningTickets(account, sportsbook, blockNumber);
    if (ids.length) books.push({ sportsbook, ids });
  }
  return books;
}

export function decimalOdds(price: number | bigint) {
  const scaled = BigInt(price);
  const whole = scaled / ONE;
  const fraction = (scaled % ONE).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${whole}.${fraction}`;
}

export function combinedOdds(legs: readonly Pick<Selection, 'price'>[]) {
  return legs.reduce((result, leg) => result * BigInt(leg.price) / ONE, ONE);
}

export function exactReturn(stake: bigint, legs: readonly Pick<Selection, 'price'>[]) {
  return legs.reduce((returnSoFar, leg) => returnSoFar * BigInt(leg.price) / ONE, stake);
}

export function flexiReturn(stake: bigint, legs: readonly Pick<Selection, 'price'>[], required: number) {
  if (required < 1 || required >= legs.length || legs.length < 3 || legs.length > MAX_SYSTEM_LEGS || !stake) return 0n;
  const scale = 10n ** 36n;
  const chance = Array<bigint>(required + 1).fill(0n);
  chance[0] = scale;
  legs.forEach(({ price }, index) => {
    const odds = BigInt(price);
    for (let wins = Math.min(index + 1, required); wins > 0; wins--) {
      const next = chance[wins - 1] * 1_000_000n / odds;
      chance[wins] += next - (wins < required ? chance[wins] * 1_000_000n / odds : 0n);
    }
    chance[0] -= chance[0] * 1_000_000n / odds;
  });
  return stake * scale / chance[required];
}

export function combinationCount(length: number, size: number) {
  let count = 1;
  for (let i = 0; i < size; ++i) count = count * (length - i) / (i + 1);
  return count;
}

export function isBanker(mask: number, index: number) {
  return (mask & 1 << index) !== 0;
}

export function systemReturn(stake: bigint, legs: readonly Pick<Selection, 'price' | 'banker'>[], size: number) {
  const bankers = legs.filter(leg => leg.banker);
  const prices = legs.filter(leg => !leg.banker).map(leg => BigInt(leg.price));
  const remaining = size - bankers.length;
  const count = BigInt(combinationCount(prices.length, remaining));
  let remainder = stake % count;
  let payout = 0n;
  function addCombinations(start: number, remaining: number, low: bigint, high: bigint) {
    if (!remaining) {
      payout += remainder > 0n ? high : low;
      if (remainder > 0n) --remainder;
      return;
    }
    for (let i = start; i <= prices.length - remaining; ++i) {
      addCombinations(i + 1, remaining - 1, low * prices[i] / ONE, high * prices[i] / ONE);
    }
  }
  addCombinations(0, remaining, exactReturn(stake / count, bankers), exactReturn(stake / count + 1n, bankers));
  return payout;
}

export function legFrom(selection: Selection): Leg {
  return { fixtureId: BigInt(selection.fixtureId), selection: selection.selection, price: selection.price };
}

export async function fixturePrices(ids: readonly bigint[], kind: BookKind) {
  const contract = await currentFixtureBook(kind);
  return rpcClient.readContract({ ...contract, functionName: 'matchPrices', args: [ids] });
}

function liveQuote(open: boolean, [observedAt, elapsed, home, away]: readonly [bigint, number, number, number, boolean]) {
  return { open, until: Number(observedAt) + Math.min(45, 5400 - elapsed), elapsed, home, away };
}

async function readLiveQuotes(ids: readonly bigint[], contract: ReturnType<typeof bookFor>, blockNumber: bigint) {
  if (!ids.length) return new Map<bigint, ReturnType<typeof liveQuote>>();
  const markets = { ...contract, abi: liveMarketAbi };
  const contracts = [
    ...ids.map(id => ({ ...markets, functionName: 'liveState', args: [id] } as const)),
    ...ids.map(id => ({ ...markets, functionName: 'liveOpen', args: [id] } as const)),
  ];
  const states = await rpcClient.multicall({ deployless: true, allowFailure: false, batchSize: 1536, contracts, blockNumber });
  return new Map(ids.map((id, index) => {
    const state = states[index];
    const open = states[index + ids.length];
    if (typeof state === 'boolean' || typeof open !== 'boolean') throw new Error('Unexpected in-play price response.');
    return [id, liveQuote(open, state)];
  }));
}

export async function liveFixturePrices(ids: readonly bigint[], kind: BookKind) {
  const contract = await currentFixtureBook(kind);
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const [prices, states] = await Promise.all([
    rpcClient.readContract({ ...contract, functionName: 'matchPrices', args: [ids], blockNumber }),
    readLiveQuotes(ids, contract, blockNumber),
  ]);
  return new Map(ids.map((id, index) => {
    const state = states.get(id);
    if (!state) throw new Error('Missing in-play price state.');
    return [id, { ...state, prices: prices[index] }];
  }));
}

export async function readMarketOffers(id: bigint, kind: BookKind, inPlay = false) {
  const contract = await currentFixtureBook(kind);
  if (!inPlay) return { offers: await rpcClient.readContract({ ...contract, functionName: 'offersFor', args: [id] }) };
  const [open, state, offers] = await rpcClient.multicall({ deployless: true, allowFailure: false, contracts: [
    { ...contract, abi: liveMarketAbi, functionName: 'liveOpen', args: [id] },
    { ...contract, abi: liveMarketAbi, functionName: 'liveState', args: [id] },
    { ...contract, functionName: 'offersFor', args: [id] },
  ] });
  return { offers: open ? offers : [], live: liveQuote(open, state) };
}

const pricesPublished = parseAbiItem('event PricesPublished(uint64 indexed fixtureId, uint256 count)');
const publicationAbi = [...SportsbookAbi, ...parseAbi([
  'function publishLivePrices(uint64 id, uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, (uint16 selection, uint32 price)[] offers, (uint16 home, uint16 away) remainingGoals)',
])] as const;
const priceHistoryWindow = 2n * liteForgeMaxLogRange;
export type PriceCursor = { block: bigint; logIndex?: number };

export async function readPriceHistory(id: bigint, kind: BookKind, before?: PriceCursor) {
  const book = await currentFixtureBook(kind);
  const record = [deployment, liveDeployment, periodDeployment, bothHalvesDeployment, footballDeployment]
    .find(candidate => isAddressEqual(book.address, candidate.address as Address));
  const first = record ? BigInt(record.block) : 0n;
  const end = before?.block ?? await rpcClient.getBlockNumber();
  const start = end - first >= priceHistoryWindow ? end - priceHistoryWindow + 1n : first;
  const ranges = [];
  for (let fromBlock = start; fromBlock <= end; fromBlock += liteForgeMaxLogRange) {
    const last = fromBlock + liteForgeMaxLogRange - 1n;
    ranges.push(rpcClient.getLogs({ address: book.address, event: pricesPublished, args: { fixtureId: id },
      fromBlock, toBlock: last < end ? last : end, strict: true }));
  }
  const logs = (await Promise.all(ranges)).flat()
    .filter(log => before?.logIndex === undefined || log.blockNumber < before.block || log.logIndex < before.logIndex)
    .sort((a, b) => a.blockNumber === b.blockNumber ? b.logIndex - a.logIndex : a.blockNumber > b.blockNumber ? -1 : 1);
  const page = logs.slice(0, 5);
  const rows = await Promise.all(page.map(async log => {
    const [transaction, block] = await Promise.all([
      rpcClient.getTransaction({ hash: log.transactionHash }), rpcClient.getBlock({ blockNumber: log.blockNumber }),
    ]);
    const call = decodeFunctionData({ abi: publicationAbi, data: transaction.input });
    const live = call.functionName === 'publishLivePrices';
    const offers = live ? call.args[5] : call.functionName === 'publishPrices' || call.functionName === 'publishModeledPrices' ? call.args[1] : undefined;
    if (!offers || !transaction.to || !isAddressEqual(transaction.to, book.address) ||
        call.args?.[0] !== id || BigInt(offers.length) !== log.args.count) throw new Error('Price publication could not be verified.');
    const odds = [100, 101, 102].map(selection => offers.find(offer => offer.selection === selection)?.price ?? 0);
    return { hash: log.transactionHash, timestamp: block.timestamp, live, odds };
  }));
  const last = page.at(-1);
  const next: PriceCursor | undefined = last && logs.length > page.length ? { block: last.blockNumber, logIndex: last.logIndex }
    : start > first ? { block: start - 1n } : undefined;
  return { rows, next };
}

export async function readSelectionPrices(selections: readonly PickId[], kind: BookKind, blockNumber: bigint) {
  const contract = await currentFixtureBook(kind);
  const liveIds = [...new Set(selections.filter(pick => pick.live).map(pick => BigInt(pick.fixtureId)))];
  const contracts = selections.map(pick => ({ ...contract, functionName: 'price', args: [BigInt(pick.fixtureId), pick.selection] } as const));
  const [listed, live] = await Promise.all([
    contracts.length ? rpcClient.multicall({ deployless: true, allowFailure: false, batchSize: 1536, contracts, blockNumber }) : [],
    readLiveQuotes(liveIds, contract, blockNumber),
  ]);
  const prices = new Map(selections.map((pick, index) => {
    const state = live.get(BigInt(pick.fixtureId));
    const available = state ? pick.live && state.open : !pick.live;
    return [selectionKey(pick), available ? listed[index] : 0];
  }));
  return { prices, live };
}

export async function verifySlip(selections: readonly Selection[], fixturesToQuote: ReadonlySet<string>, kind: BookKind) {
  const contract = bookFor(kind);
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const groups = [...groupByFixture(selections)].map(([id, picks]) => ({ id, fixtureId: BigInt(id), picks }));
  const [{ prices, live }, reserve] = await Promise.all([
    readSelectionPrices(selections, kind, blockNumber),
    rpcClient.readContract({ ...contract, functionName: 'freeReserve', blockNumber }),
  ]);
  const deadlines = new Map(groups.map(({ id, fixtureId, picks }) => {
    const state = live.get(fixtureId);
    return [id, state?.open ? Math.min(state.until, picks[0].kickoff + 7200) : 0];
  }));
  const quotes = new Map(groups.map(({ id }) => [id, 0]));
  const eligible = groups.filter(({ id, picks }) => fixturesToQuote.has(id) && picks.every(pick => prices.get(selectionKey(pick))));
  // Each joint quote runs the full contract score model. Keep them out of the multicall.
  for (let i = 0; i < eligible.length; i += 3) {
    await Promise.all(eligible.slice(i, i + 3).map(async ({ id, fixtureId, picks }) => {
      const quote = await rpcClient.readContract({ ...contract, functionName: 'matchQuote', args: [fixtureId, picks.map(pick => pick.selection)], blockNumber });
      quotes.set(id, quote);
    }));
  }
  return { prices, reserve, quotes, deadlines };
}

export function readCashoutQuote(id: bigint, fraction: number, kind: BookKind, blockNumber?: bigint) {
  return rpcClient.readContract({ ...bookFor(kind), functionName: 'cashoutQuote', args: [id, fraction], blockNumber });
}

const autoCashoutAbi = parseAbi([
  'function setAutoCashout(uint256 id, uint256 threshold, bool atOrBelow)',
  'function cashoutRules() view returns (address)',
]);
const autoCashoutRulesAbi = parseAbi([
  'function rules(uint256 id) view returns (uint256 threshold, uint64 revision, bool atOrBelow)',
]);
let autoRulesAddress: Address | undefined;
export function autoCashoutContract(kind: BookKind) {
  const { address } = bookFor(kind);
  if (autoCashoutAddress && isAddressEqual(address, autoCashoutAddress)) return { address, abi: autoCashoutAbi };
}

export async function readAutoCashoutRule(id: bigint, contract: NonNullable<ReturnType<typeof autoCashoutContract>>) {
  autoRulesAddress ??= await rpcClient.readContract({ ...contract, functionName: 'cashoutRules' });
  return rpcClient.readContract({ address: autoRulesAddress, abi: autoCashoutRulesAbi, functionName: 'rules', args: [id] });
}

export const ticketViews = ['All', 'Open', 'Cashout', 'Claimable', 'Settled'] as const;
export type TicketView = typeof ticketViews[number];
export type TicketCursor = { offset: bigint; total?: bigint };
const ticketGroupsPerPage = 20;
const ticketReadSize = 8;
// A deployless read returns its data as contract code. Two maximum-size tickets fit LiteForge's code size limit.
const ticketDetailsReadSize = 2;
const ticketWindow = 32n;
const ticketSearchSize = 2 * Number(ticketWindow);

export const canClaimTicket = (ticket: { amount: bigint; grade: number }) => ticket.amount > 0n && ticket.grade === 0;

function matchesTicketView(view: TicketView, ticket: { grade: number; result: number; amount: bigint }) {
  if (view === 'Open' || view === 'Cashout') return ticket.result === 0;
  if (view === 'Claimable') return canClaimTicket(ticket);
  if (view === 'Settled') return ticket.result !== 0 && !canClaimTicket(ticket);
  return true;
}

export async function readMyTickets(account: Address, cursor: TicketCursor, view: TicketView, kind: BookKind) {
  const contract = bookFor(kind);
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const requiresPending = view === 'Open' || view === 'Cashout' || view === 'Claimable';
  const readPage = (offset: bigint, size: bigint) => rpcClient.readContract({
    ...contract, functionName: 'myBets', args: [account, offset, size], blockNumber,
  });
  let newer = 0n;
  if (cursor.total !== undefined) {
    const [currentTotal] = await readPage(0n, 0n);
    if (currentTotal > cursor.total) newer = currentTotal - cursor.total;
  }
  const tickets = [];
  const groupKeys = new Set<string>();
  const start = cursor.offset + newer;
  let scanned = 0;
  let count = 0n;
  // Stop before consuming the first ticket that needs a new card beyond the page limit.
  scan: while (scanned < ticketSearchSize) {
    const [total, ids, entries] = await readPage(start + BigInt(scanned), ticketWindow);
    count = total;
    for (let from = 0; from < ids.length; from += ticketReadSize) {
      const batch = ids.slice(from, from + ticketReadSize);
      const candidates = await Promise.all(batch.map(async (id, index) => {
        const entry = entries[from + index];
        if (requiresPending && entry.grade !== 0) return undefined;
        const cashoutOffer = view === 'Cashout' ? (await readCashoutQuote(id, TICKET_UNITS, kind, blockNumber))[0] : 0n;
        if (view === 'Cashout' && cashoutOffer === 0n) return undefined;
        const [[result, amount, cashout], flexi] = await Promise.all([
          rpcClient.readContract({ ...contract, functionName: 'ticketOutcome', args: [id], blockNumber }),
          readFlexiRequired(id, kind, blockNumber),
        ]);
        const ticket = { id, ...entry, result, amount, cashout, cashoutOffer, flexi };
        return matchesTicketView(view, ticket) ? ticket : undefined;
      }));
      const matches = candidates.filter(ticket => ticket !== undefined);
      const detailReads = [];
      for (let offset = 0; offset < matches.length; offset += ticketDetailsReadSize) {
        const contracts = matches.slice(offset, offset + ticketDetailsReadSize)
          .map(ticket => ticketDetailsCall(ticket.id, kind));
        detailReads.push(rpcClient.multicall({ deployless: true, allowFailure: false, batchSize: 0, blockNumber, contracts }));
      }
      const details = (await Promise.all(detailReads)).flat();
      let detailIndex = 0;
      for (const ticket of candidates) {
        if (ticket) {
          const [legs, size, groups, bankers = 0] = details[detailIndex++];
          const groupKey = legs.length === 1 && (groups[0]?.length ?? 0) < 2 ? `fixture-${legs[0].fixtureId}` : `ticket-${ticket.id}`;
          if (!groupKeys.has(groupKey) && groupKeys.size === ticketGroupsPerPage) break scan;
          groupKeys.add(groupKey);
          tickets.push({ ...ticket, legs, size, groups, groupKey, bankers });
        }
        ++scanned;
      }
    }
    if (start + BigInt(scanned) >= count) break;
  }
  const total = count - newer;
  const offset = cursor.offset + BigInt(scanned);
  const next: TicketCursor | undefined = offset < total ? { offset, total } : undefined;
  return { count, tickets, next, blockNumber };
}

export const gradeNames = ['Open', 'Won', 'Lost', 'Void', 'Cashed out'] as const;
