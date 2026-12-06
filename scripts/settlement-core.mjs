import { abi, isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual } from 'viem';

export function fixtureArgs(hub, id, fixture) {
  return [hub, id, fixture.league, fixture.eventId, fixture.kickoff, fixture.homeId, fixture.awayId];
}

export function matchesResolution(calldata, args, method = 'resolve') {
  let bytes;
  if (typeof calldata === 'string' && /^[A-Za-z0-9+/]{1,5464}={0,2}$/.test(calldata)) {
    bytes = Buffer.from(calldata, 'base64');
  } else if (Array.isArray(calldata?.raw) && calldata.raw.length <= 4096 &&
      calldata.raw.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    bytes = Uint8Array.from(calldata.raw);
  }
  if (!bytes || !bytes.length || bytes.length > 4096) return false;
  try {
    const parsed = abi.calldata.decode(bytes);
    const actual = parsed instanceof Map && parsed.get('args');
    return parsed instanceof Map && parsed.get('') === method && Array.isArray(actual) &&
      actual.length === args.length && args.every((value, i) => String(value).toLowerCase() === String(actual[i]).toLowerCase());
  } catch {
    return false;
  }
}

export async function submitFixtureCall(client, address, args, functionName) {
  const call = { address, functionName, args };
  const estimate = await client.estimateTransactionFeesForWrite({ ...call, appealRounds: 1n, rotations: [1n, 1n] });
  return await client.writeContract({ ...call, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
}

export function submitResolution(client, address, args) {
  return submitFixtureCall(client, address, args, 'resolve');
}

export function submitVoidObservation(client, address, args) {
  return submitFixtureCall(client, address, args, 'observe_void');
}

export async function verifiedScore(client, address, args, receipt) {
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) throw new Error('Expected successful Studio finalization.');
  if (!receipt.recipient || !isAddressEqual(receipt.recipient, address) || !matchesResolution(receipt.data?.calldata, args)) {
    throw new Error('GenLayer transaction belongs to different fixture rules.');
  }
  const evidence = await client.readContract({
    address, functionName: 'score', args, transactionHashVariant: TransactionHashVariant.LATEST_FINAL,
  });
  if (typeof evidence !== 'string' || !/^\d+\|[12]\|\d{1,2}\|\d{1,2}$/.test(evidence)) throw new Error('Invalid finalized evidence.');
  const [time, result, home, away] = evidence.split('|').map(BigInt);
  if (time === 0n || (result === 1n && time !== args[4]) || (result === 2n && (home !== 0n || away !== 0n))) {
    throw new Error('Inconsistent football evidence.');
  }
  return [Number(result), Number(home), Number(away)];
}
