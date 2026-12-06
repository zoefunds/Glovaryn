import { isAddress, type Address } from 'viem';
import { SportsbookAbi } from './abi';
import deployment from '../deployments/sportsbook.json';
import { rpcClient } from './network';

const address = import.meta.env.VITE_SPORTSBOOK || deployment.address;
if (!isAddress(address)) throw new Error('Invalid sportsbook address.');
export const sportsbook = { address: address as Address, abi: SportsbookAbi } as const;
export const fixtureNamespace = (import.meta.env.VITE_SPORTS_HUB || deployment.registry).toLowerCase();
const bookingPrefix = `Z2-${fixtureNamespace.slice(2)}-`;
export const MAX_STAKE = 100_000_000n;
export const MIN_STAKE = 1_000_000n;
export const MAX_LEGS = 50;
export const MAX_SINGLES = 50;
export const MAX_SYSTEM_LEGS = 15;
export const MAX_GROUP_PICKS = 8;
export const ONE = 1_000_000n;
export const TICKET_UNITS = 10_000;
export const MAX_FIXTURE_ID = 2n ** 64n - 1n;
export const BOOKING_LIMIT = bookingPrefix.length + 5 + MAX_LEGS * 25;
export type SlipMode = 'singles' | 'multiple' | 'system';

export type Selection = {
  fixtureId: string;
  selection: number;
  price: number;
  label: string;
  match: string;
  kickoff: number;
};

export type Leg = { fixtureId: bigint; selection: number; price: number };
export type PickId = Pick<Selection, 'fixtureId' | 'selection'>;

export function selectionKey(selection: PickId) {
  return `${selection.fixtureId}/${selection.selection}`;
}

export function selectionMarket(selection: PickId) {
  const family = Math.floor(selection.selection / 100);
  const group = family === 2 || family === 6 || family === 7 ? family * 100 + selection.selection % 10 : family * 100;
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

export function bookingCode(picks: readonly PickId[], mode: SlipMode, size?: number) {
  const prefix = mode === 'system' ? `Y${size}` : mode === 'multiple' ? 'M' : 'S';
  return `${bookingPrefix}${prefix}-${picks.map(pick => `${pick.fixtureId}.${pick.selection}`).join('-')}`;
}

export function parseBooking(code: string) {
  if (code.length > BOOKING_LIMIT || !code.toLowerCase().startsWith(bookingPrefix.toLowerCase())) return null;
  const body = code.slice(bookingPrefix.length);
  if (!/^(?:[MS]|Y\d{1,2})(?:-[1-9]\d{0,19}\.[1-9]\d{2})+$/i.test(body)) return null;
  const [prefix, ...selections] = body.split('-');
  if (selections.length > MAX_LEGS) return null;
  const kind = prefix[0].toUpperCase();
  const mode: SlipMode = kind === 'Y' ? 'system' : kind === 'M' ? 'multiple' : 'singles';
  const size = mode === 'system' ? Number(prefix.slice(1)) : undefined;
  const picks = selections.map(item => {
    const [fixtureId, selection] = item.split('.');
    return { fixtureId, selection: Number(selection) };
  });
  if (picks.some(pick => BigInt(pick.fixtureId) > MAX_FIXTURE_ID) ||
      new Set(picks.map(selectionMarket)).size !== picks.length ||
      (mode === 'multiple' && (picks.length < 2 || [...groupByFixture(picks).values()].some(group => group.length > MAX_GROUP_PICKS))) ||
      (size !== undefined && (size < 2 || size >= picks.length || picks.length > MAX_SYSTEM_LEGS || groupByFixture(picks).size !== picks.length))) return null;
  return { mode, picks, size };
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

export function combinationCount(length: number, size: number) {
  let count = 1;
  for (let i = 0; i < size; ++i) count = count * (length - i) / (i + 1);
  return count;
}

export function systemReturn(stake: bigint, legs: readonly Pick<Selection, 'price'>[], size: number) {
  const count = BigInt(combinationCount(legs.length, size));
  let remainder = stake % count;
  let payout = 0n;
  const prices = legs.map(leg => BigInt(leg.price));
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
  addCombinations(0, size, stake / count, stake / count + 1n);
  return payout;
}

export function legFrom(selection: Selection): Leg {
  return { fixtureId: BigInt(selection.fixtureId), selection: selection.selection, price: selection.price };
}

export function fixturePrices(ids: readonly bigint[]) {
  return rpcClient.readContract({ ...sportsbook, functionName: 'matchPrices', args: [ids] });
}

export function readOffers(id: bigint) {
  return rpcClient.readContract({ ...sportsbook, functionName: 'offersFor', args: [id] });
}

export async function verifySlip(selections: readonly Selection[], grouped: boolean) {
  const byId = groupByFixture(selections);
  const fixtures = [...byId.keys()];
  const byFixture = new Map(await Promise.all(fixtures.map(async id => [id, await readOffers(BigInt(id))] as const)));
  const prices = new Map(selections.map(selection => [selectionKey(selection),
    byFixture.get(selection.fixtureId)?.find(offer => offer.selection === selection.selection)?.price ?? 0,
  ]));
  const reserve = await rpcClient.readContract({ ...sportsbook, functionName: 'freeReserve' });
  const quotes = grouped ? new Map(await Promise.all([...byId].filter(([, group]) => group.length > 1).map(async ([id, group]) => [id,
    await rpcClient.readContract({ ...sportsbook, functionName: 'matchQuote', args: [BigInt(id), group.map(pick => pick.selection)] }),
  ] as const))) : new Map<string, number>();
  return { prices, reserve, quotes };
}

export function readCashoutQuote(id: bigint, fraction: number) {
  return rpcClient.readContract({ ...sportsbook, functionName: 'cashoutQuote', args: [id, fraction] });
}

export async function readMyTickets(account?: Address, page = 0) {
  if (!account) return { count: 0n, tickets: [] };
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const [count, ids, tickets] = await rpcClient.readContract({
    ...sportsbook, functionName: 'myBets', args: [account, BigInt(page * 8), 8n], blockNumber,
  });
  const rows = await Promise.all(ids.map(async (id, index) => {
    const [[legs, size, groups], [result, amount, cashout]] = await Promise.all([
      rpcClient.readContract({ ...sportsbook, functionName: 'ticketDetails', args: [id], blockNumber }),
      rpcClient.readContract({ ...sportsbook, functionName: 'ticketOutcome', args: [id], blockNumber }),
    ]);
    return { id, ...tickets[index], legs, size, groups, result, amount, cashout };
  }));
  return { count, tickets: rows };
}

export const gradeNames = ['Open', 'Won', 'Lost', 'Void', 'Cashed out'] as const;
