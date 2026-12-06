import { isAddress, type Address } from 'viem';
import { SportsbookAbi } from './abi';
import deployment from '../deployments/sportsbook.json';
import { rpcClient } from './network';

const address = import.meta.env.VITE_SPORTSBOOK || deployment.address;
if (!isAddress(address)) throw new Error('Invalid sportsbook address.');
export const sportsbook = { address: address as Address, abi: SportsbookAbi } as const;
export const MAX_PAYOUT = 500_000_000n;
export const MAX_STAKE = 100_000_000n;
export const MIN_STAKE = 1_000_000n;
export const MAX_LEGS = 50;
export const MAX_SINGLES = 50;
export const ONE = 1_000_000n;
export const MAX_FIXTURE_ID = 2n ** 64n - 1n;
export const BOOKING_LIMIT = 5 + MAX_LEGS * 25;
export type SlipMode = 'singles' | 'multiple';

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

export function bookingCode(picks: readonly PickId[], mode: SlipMode) {
  return `Z1${mode === 'multiple' ? 'M' : 'S'}-${picks.map(pick => `${pick.fixtureId}.${pick.selection}`).join('-')}`;
}

export function parseBooking(code: string) {
  if (code.length > BOOKING_LIMIT || !/^Z1[MS](?:-[1-9]\d{0,19}\.[1-9]\d{2})+$/i.test(code)) return null;
  const [prefix, ...selections] = code.split('-');
  if (selections.length > MAX_LEGS) return null;
  const mode: SlipMode = prefix.toUpperCase() === 'Z1M' ? 'multiple' : 'singles';
  const picks = selections.map(item => {
    const [fixtureId, selection] = item.split('.');
    return { fixtureId, selection: Number(selection) };
  });
  if (picks.some(pick => BigInt(pick.fixtureId) > MAX_FIXTURE_ID) ||
      new Set(picks.map(selectionMarket)).size !== picks.length ||
      (mode === 'multiple' && (picks.length < 2 || new Set(picks.map(pick => pick.fixtureId)).size !== picks.length))) return null;
  return { mode, picks };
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
  return legs.reduce((returnSoFar, leg) => {
    const next = returnSoFar * BigInt(leg.price) / ONE;
    return next < MAX_PAYOUT ? next : MAX_PAYOUT;
  }, stake);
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

export async function verifySlip(selections: readonly Selection[]) {
  const fixtures = [...new Set(selections.map(selection => selection.fixtureId))];
  const byFixture = new Map(await Promise.all(fixtures.map(async id => [id, await readOffers(BigInt(id))] as const)));
  const prices = new Map(selections.map(selection => [selectionKey(selection),
    byFixture.get(selection.fixtureId)?.find(offer => offer.selection === selection.selection)?.price ?? 0,
  ]));
  const reserve = await rpcClient.readContract({ ...sportsbook, functionName: 'freeReserve' });
  return { prices, reserve };
}

export async function readMyTickets(account?: Address, page = 0) {
  if (!account) return { count: 0n, tickets: [] };
  const [count, ids, tickets] = await rpcClient.readContract({
    ...sportsbook, functionName: 'myBets', args: [account, BigInt(page * 8), 8n],
  });
  const rows = await Promise.all(ids.map(async (id, index) => {
    const ticket = tickets[index];
    const [legs, grade] = await Promise.all([
      rpcClient.readContract({ ...sportsbook, functionName: 'ticketLegs', args: [id] }),
      ticket.grade
        ? Promise.resolve([ticket.grade, ticket.payout] as const)
        : rpcClient.readContract({ ...sportsbook, functionName: 'currentGrade', args: [id] }),
    ]);
    return { id, ...ticket, legs, result: grade[0], amount: grade[1] };
  }));
  return { count, tickets: rows };
}

export const gradeNames = ['Open', 'Won', 'Lost', 'Void'] as const;
