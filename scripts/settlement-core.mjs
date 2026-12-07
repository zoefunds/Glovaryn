import { abi, isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddress, isAddressEqual, isHash, keccak256 } from 'viem';

export const terminalStatuses = new Set(['FINALIZED', 'CANCELED', 'CANCELLED']);

function uncertainSubmission(error) {
  for (let cause = error, depth = 0; cause && depth < 6; cause = cause.cause, ++depth) {
    if (cause.name === 'TimeoutError' || cause.status === 408 || cause.status >= 500 ||
        ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET'].includes(cause.code) ||
        /timed?\s*out|timeout|failed to fetch|fetch failed|socket hang up|already (?:known|imported)/i.test(cause.message ?? '')) return true;
  }
  return false;
}

export async function relaySettlementTransaction(client, wallet, request) {
  let hash;
  const account = {
    ...wallet.account,
    async signTransaction(transaction, options) {
      const signed = await wallet.account.signTransaction(transaction, options);
      hash = keccak256(signed);
      return signed;
    },
  };
  let submitted;
  try {
    submitted = await wallet.writeContract({ ...request, account });
  } catch (error) {
    if (!hash || !uncertainSubmission(error)) throw error;
    console.warn('Checking LitVM certification after an uncertain submission', hash);
  }
  if (!hash || (submitted && submitted.toLowerCase() !== hash)) throw new Error('LitVM returned an unexpected certification hash.');
  console.log(request.functionName, hash);
  const receipt = await client.waitForTransactionReceipt({ hash, checkReplacement: false, confirmations: 2, timeout: 20_000 });
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash) {
    throw new Error('LitVM certification transaction was unsuccessful.');
  }
  return receipt;
}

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

export async function discoverResolution(client, address, args, method = 'resolve', pendingOnly = false) {
  // Studio Next currently accepts exactly one address argument.
  const history = await client.request({ method: 'sim_getTransactionsForAddress', params: [address] });
  if (!Array.isArray(history)) throw new Error('Unexpected Studio transaction history.');
  let pending;
  for (const tx of history) {
    if (!isHash(tx?.hash) || !isAddress(tx.to_address) || !isAddressEqual(tx.to_address, address) ||
        !matchesResolution(tx.data?.calldata, args, method)) continue;
    if (!pendingOnly && tx.status === 'FINALIZED' && tx.txExecutionResultName === 'FINISHED_WITH_RETURN') return tx;
    if (!terminalStatuses.has(tx.status)) pending ??= tx;
  }
  return pending;
}

export async function submitFixtureCall(client, address, args, functionName) {
  const call = { address, functionName, args };
  const estimate = await client.estimateTransactionFeesForWrite({ ...call, appealRounds: 1n, rotations: [1n, 1n] });
  return await client.writeContract({ ...call, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
}

export async function submitHostedResolution(client, address, args, method = 'resolve') {
  try {
    return await submitFixtureCall(client, address, args, method);
  } catch (error) {
    if (!uncertainSubmission(error)) throw error;
    const existing = await discoverResolution(client, address, args, method, method === 'observe_void');
    if (!existing) throw error;
    return existing.hash;
  }
}

export function submitResolution(client, address, args) {
  return submitFixtureCall(client, address, args, 'resolve');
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
