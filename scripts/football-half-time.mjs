import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { decodeFunctionData, isAddressEqual, parseAbi, parseEventLogs } from 'viem';
import { matchesResolution } from './settlement-core.mjs';

export const halfTimeMethod = 'resolve_half_time';
export const halfTimeView = 'half_time_score';
export const halfTimeResultsAbi = parseAbi([
  'function sports() view returns (address)',
  'function scores(uint256 id) view returns (bytes32 resolutionTx, uint8 homeGoals, uint8 awayGoals)',
  'function certify(uint256 id, bytes32 rules, uint8 homeHalf, uint8 awayHalf, uint8 homeFinal, uint8 awayFinal, bytes32 resolutionTx)',
  'event HalfTimeCertified(uint256 indexed fixtureId, bytes32 indexed resolutionTx, bytes32 regulationTx, uint8 homeGoals, uint8 awayGoals)',
]);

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

export async function verifyHalfTimeCertificate(client, results, receipt, signer, args, regulationTx) {
  assert.equal(receipt.status, 'success');
  const [fixtureId, , homeGoals, awayGoals, , , resolutionTx] = args;
  const [transaction, stored] = await Promise.all([
    client.getTransaction({ hash: receipt.transactionHash }),
    client.readContract({ ...results, functionName: 'scores', args: [fixtureId] }),
  ]);
  assert.ok(transaction.to && isAddressEqual(transaction.to, results.address) && isAddressEqual(transaction.from, signer));
  const call = decodeFunctionData({ abi: results.abi, data: transaction.input });
  assert.equal(call.functionName, 'certify');
  assert.deepEqual([...call.args], args);
  const logs = parseEventLogs({ abi: results.abi, eventName: 'HalfTimeCertified',
    logs: receipt.logs.filter(event => isAddressEqual(event.address, results.address)) });
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].args, { fixtureId, resolutionTx, regulationTx, homeGoals, awayGoals });
  assert.deepEqual(stored, [resolutionTx, homeGoals, awayGoals]);
}
