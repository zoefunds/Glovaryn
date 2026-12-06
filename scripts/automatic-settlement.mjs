import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual, parseAbi, zeroHash } from 'viem';
import fixtureDeployment from '../deployments/sports.json' with { type: 'json' };
import resolverDeployment from '../deployments/football-studio.json' with { type: 'json' };
import halfTimeDeployment from '../deployments/football-half-time-studio.json' with { type: 'json' };
import halfTimeResultsDeployment from '../deployments/half-time-results.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { halfTimeMethod, verifiedHalfTimeScore } from './football-half-time.mjs';
import { fixtureArgs, matchesResolution, submitFixtureCall, submitResolution, submitVoidObservation, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';
import { footballResultHint } from './final-score-feed.mjs';

export const adjudicationDelay = 90 * 60;
export const settlementWindow = 7 * 24 * 60 * 60;
const voidGrace = 24 * 60 * 60;
const stableVoid = 15 * 60;
export const hub = { address: fixtureDeployment.market.address, abi };
export const activeResolver = resolverDeployment.resolver.address;
const terminalStatuses = new Set(['FINALIZED', 'CANCELED', 'CANCELLED']);
const validHash = /^0x[a-f0-9]{64}$/i;
const halfTimeResults = { address: halfTimeResultsDeployment.address, abi: parseAbi([
  'function scores(uint256 id) view returns (bytes32 resolutionTx, uint8 homeGoals, uint8 awayGoals)',
  'function certify(uint256 id, bytes32 rules, uint8 homeHalf, uint8 awayHalf, uint8 homeFinal, uint8 awayFinal, bytes32 resolutionTx)',
]) };

export function scoreCheckInterval(elapsed) {
  if (elapsed < 100 * 60) return 60;
  if (elapsed < 125 * 60) return 30;
  if (elapsed < 4 * 60 * 60) return 60;
  return elapsed < 12 * 60 * 60 ? 900 : 3600;
}

export function timeUntilVoidCanResolve(result, now, recorded) {
  const reason = `${result.reason}:${result.kickoff}`;
  const [timestamp, signature] = typeof recorded === 'string' ? recorded.split('|') : [];
  if (signature !== reason || !/^\d+$/.test(timestamp ?? '')) return undefined;
  return Math.max(0, Number(timestamp) + stableVoid - now);
}

async function discoverResolution(client, address, args, method = 'resolve', pendingOnly = false) {
  // Studio Next currently accepts exactly one address argument.
  const history = await client.request({ method: 'sim_getTransactionsForAddress', params: [address] });
  if (!Array.isArray(history)) throw new Error('Unexpected Studio transaction history.');
  return history.find(tx => validHash.test(tx.hash) && tx.to_address && isAddressEqual(tx.to_address, address) &&
    (!terminalStatuses.has(tx.status) || !pendingOnly && tx.status === 'FINALIZED' && tx.txExecutionResultName === 'FINISHED_WITH_RETURN') &&
    matchesResolution(tx.data?.calldata, args, method));
}

async function writeSettlement(contract, functionName, args, authority = contract) {
  const signer = walletFor('SETTLEMENT_KEY');
  const authorized = await publicClient.readContract({ ...authority, functionName: 'settlementSigner' });
  if (!isAddressEqual(signer.account.address, authorized)) throw new Error('Wrong LitVM certification wallet.');
  const { request } = await publicClient.simulateContract({ ...contract, account: signer.account, functionName, args });
  const hash = await signer.writeContract(request);
  console.log(functionName, hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 20_000 });
  if (receipt.status !== 'success') throw new Error('LitVM certification transaction reverted.');
  return receipt;
}

async function applyFundedLegacyPools(contract, id) {
  const count = await publicClient.readContract({ ...contract, functionName: 'fixtureMarketCount', args: [id] });
  for (let offset = 0n; offset < count; offset += 24n) {
    const ids = await Promise.all(Array.from({ length: Math.min(24, Number(count - offset)) }, (_, index) =>
      publicClient.readContract({ ...contract, functionName: 'fixtureMarket', args: [id, offset + BigInt(index)] })));
    const markets = await Promise.all(ids.map(offer => publicClient.readContract({ ...contract, functionName: 'market', args: [offer] })));
    const funded = ids.filter((_, index) => !markets[index].outcome && markets[index].participants);
    if (funded.length) await writeSettlement(contract, 'applyResults', [funded]);
  }
}

export async function processSettlement(id, job) {
  const { address: registry } = hub;
  if (job.hub?.toLowerCase() !== registry.toLowerCase()) return;
  const contract = hub;
  if (await publicClient.getChainId() !== chain.id || fixtureDeployment.chainId !== chain.id) throw new Error('Wrong LitVM chain.');
  const block = await publicClient.getBlock();
  if (block.number < 2n) throw new Error('LitVM has insufficient confirmation depth.');
  const blockNumber = block.number - 2n;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber });
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (fixture.result || elapsed >= settlementWindow) {
    await applyFundedLegacyPools(contract, id);
    return fixture.result ? { certified: fixture.result, hub: contract.address } : undefined;
  }
  if (elapsed < adjudicationDelay) return { delay: adjudicationDelay - elapsed, hub: contract.address };
  const delay = scoreCheckInterval(elapsed);
  const args = fixtureArgs(contract.address, id, fixture);
  let { hash, address } = job;
  let evidence;
  if (!hash) {
    evidence = await footballResultHint(fixture, fetch, { includeExtraTime: resolverDeployment.regulationPeriods });
    if (!evidence) return { delay, hub: contract.address };
    if (evidence.kind === 'void' && elapsed < voidGrace) return { delay, hub: contract.address };
  }
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Studio operator is missing.');
  const client = await studio(process.env.STUDIO_OPERATOR_KEY);
  if (evidence?.kind === 'void') {
    const recorded = await client.readContract({ address: activeResolver, functionName: 'void_observation', args,
      transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
    const remaining = timeUntilVoidCanResolve(evidence, Number(block.timestamp), recorded);
    if (remaining === undefined) {
      const pending = job.observation ?? (await discoverResolution(client, activeResolver, args, 'observe_void', true))?.hash;
      if (pending) {
        const receipt = await client.getTransaction({ hash: pending });
        if (!terminalStatuses.has(receipt.statusName)) return { delay: 120, hub: contract.address, observation: pending };
        // Read finalized state again on the next delivery once it has caught up with the receipt.
        return { delay: isSuccessful(receipt) ? 60 : Math.max(300, delay), hub: contract.address };
      }
      const observation = await submitVoidObservation(client, activeResolver, args);
      console.log('Studio interruption observation submitted', String(id), observation);
      return { delay: 120, hub: contract.address, observation };
    }
    if (remaining > 0) return { delay: Math.min(delay, remaining), hub: contract.address };
  }
  if (!hash) {
    const existing = await discoverResolution(client, activeResolver, args);
    if (existing) {
      hash = existing.hash;
      address = activeResolver;
    }
  }
  if (!hash) {
    address = activeResolver;
    hash = await submitResolution(client, address, args);
    console.log('Studio resolution submitted', String(id), hash);
    return { delay: 30, address, hash, hub: contract.address };
  }
  if (!validHash.test(hash) || address !== activeResolver) throw new Error('Invalid Studio job identity.');
  const receipt = await client.getTransaction({ hash });
  if (!terminalStatuses.has(receipt.statusName)) return { delay: 30, address, hash, hub: contract.address };
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) return { delay: Math.max(300, delay), hub: contract.address };
  const [result, home, away] = await verifiedScore(client, address, args, receipt);
  const minimum = await publicClient.readContract({ ...contract, functionName: 'EARLIEST_RESULT' });
  if (BigInt(elapsed) < minimum) return { delay: Number(minimum) - elapsed, address, hash, hub: contract.address };
  const rules = await publicClient.readContract({ ...contract, functionName: 'fixtureHash', args: [id], blockNumber });
  const proof = { registry, fixtureId: String(id), studioTransaction: hash, resolver: address,
    status: receipt.statusName, execution: receipt.txExecutionResultName, result, home, away };
  console.log('Verified Studio resolution', JSON.stringify(proof));
  const certification = await writeSettlement(contract, 'certifyFixture', [id, rules, result, home, away, hash]);
  console.log('Confirmed LitVM certification', JSON.stringify({ ...proof, transaction: certification.transactionHash,
    block: String(certification.blockNumber) }));
  await applyFundedLegacyPools(contract, id);
  return { certified: result, hub: contract.address };
}

export async function processHalfTimeSettlement(id, job) {
  if (job.hub?.toLowerCase() !== hub.address.toLowerCase()) return;
  if (!isAddressEqual(halfTimeResultsDeployment.registry, hub.address) || await publicClient.getChainId() !== chain.id ||
      halfTimeResultsDeployment.chainId !== chain.id || halfTimeDeployment.chainId !== 61997) throw new Error('Wrong half-time settlement network.');
  const [block, fixture] = await Promise.all([publicClient.getBlock(), publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] })]);
  const state = { hub: hub.address };
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (elapsed >= settlementWindow || fixture.result === 2) return;
  if (fixture.result !== 1) return { ...state, delay: Math.max(60, scoreCheckInterval(elapsed)) };

  const [recorded] = await publicClient.readContract({ ...halfTimeResults, functionName: 'scores', args: [id] });
  if (recorded !== zeroHash) return { ...state, certified: 1 };
  const resolver = halfTimeDeployment.resolver.address;
  const args = fixtureArgs(hub.address, id, fixture);
  let { hash, address } = job;
  if (hash && (!validHash.test(hash) || address !== resolver)) throw new Error('Invalid Studio half-time job identity.');
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Studio operator is missing.');
  const client = await studio(process.env.STUDIO_OPERATOR_KEY);
  if (!hash) {
    hash = (await discoverResolution(client, resolver, args, halfTimeMethod))?.hash;
    if (!hash) {
      hash = await submitFixtureCall(client, resolver, args, halfTimeMethod);
      console.log('Studio half-time resolution submitted', String(id), hash);
      return { ...state, delay: 60, address: resolver, hash };
    }
  }
  const receipt = await client.getTransaction({ hash });
  if (!terminalStatuses.has(receipt.statusName)) return { ...state, delay: 60, address: resolver, hash };
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) return { ...state, delay: 1800 };
  const { halfTime, regulation } = await verifiedHalfTimeScore(client, resolver, args, receipt);
  if (regulation[0] !== fixture.homeGoals || regulation[1] !== fixture.awayGoals) {
    throw new Error('Half-time evidence disagrees with the certified regulation result.');
  }
  const rules = await publicClient.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
  const certification = await writeSettlement(halfTimeResults, 'certify', [id, rules, ...halfTime, ...regulation, hash], hub);
  console.log('Confirmed LitVM half-time certification', String(id), hash, certification.transactionHash);
  return { ...state, certified: 1 };
}
