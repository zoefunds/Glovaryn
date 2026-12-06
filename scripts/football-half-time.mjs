import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual } from 'viem';
import { matchesResolution } from './settlement-core.mjs';

export const halfTimeMethod = 'resolve_half_time';
export const halfTimeView = 'half_time_score';

export function halfTimeResolverCode() {
  const shared = readFileSync(new URL('../genlayer/football_resolver.py', import.meta.url), 'utf8');
  const end = shared.indexOf('\nclass GlovarynFootballResolver(');
  if (end < 0) throw new Error('Could not find the shared football evidence helpers.');
  const contract = readFileSync(new URL('../genlayer/football_half_time.py', import.meta.url), 'utf8');
  return Buffer.from(shared.slice(0, end) + '\n' + contract);
}

export async function verifiedHalfTimeScore(client, address, args, receipt) {
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) throw new Error('Expected successful Studio finalization.');
  if (!receipt.recipient || !isAddressEqual(receipt.recipient, address) || !matchesResolution(receipt.data?.calldata, args, halfTimeMethod)) {
    throw new Error('GenLayer transaction belongs to different half-time fixture rules.');
  }
  const evidence = await client.readContract({ address, functionName: halfTimeView, args, transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
  if (typeof evidence !== 'string' || !/^\d{1,20}(\|\d{1,2}){4}$/.test(evidence)) throw new Error('Invalid finalized half-time evidence.');
  const [kickoff, halfHome, halfAway, home, away] = evidence.split('|').map(BigInt);
  if (kickoff !== BigInt(args[4]) || halfHome > home || halfAway > away) throw new Error('Inconsistent finalized half-time evidence.');
  return { halfTime: [Number(halfHome), Number(halfAway)], regulation: [Number(home), Number(away)] };
}
