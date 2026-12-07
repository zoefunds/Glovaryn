import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual, zeroHash } from 'viem';
import fixtureDeployment from '../deployments/sports.json' with { type: 'json' };
import footballRegistryDeployment from '../deployments/football-registry.json' with { type: 'json' };
import resolverDeployment from '../deployments/football-studio.json' with { type: 'json' };
import halfTimeDeployment from '../deployments/football-half-time-studio.json' with { type: 'json' };
import halfTimeResultsDeployment from '../deployments/half-time-results.json' with { type: 'json' };
import footballHalfTimeDeployment from '../deployments/football-half-time-results.json' with { type: 'json' };
import pricing from '../deployments/sportsbook.json' with { type: 'json' };
import footballPricing from '../deployments/football-pricing.json' with { type: 'json' };
import refreshRegistry from '../deployments/refresh/football-registry.json' with { type: 'json' };
import refreshHalves from '../deployments/refresh/half-time-results.json' with { type: 'json' };
import refreshStudio from '../deployments/refresh/football-studio.json' with { type: 'json' };
import refreshHalfStudio from '../deployments/refresh/half-time-studio.json' with { type: 'json' };
import refreshPricing from '../deployments/refresh/football-pricing.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { halfTimeMethod, halfTimeResultsAbi, verifiedHalfTimeScore } from './football-half-time.mjs';
import { discoverResolution, fixtureArgs, relaySettlementTransaction, submitHostedResolution, terminalStatuses, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';
import { footballResultHint } from './final-score-feed.mjs';

export const adjudicationDelay = 90 * 60;
export const settlementWindow = 7 * 24 * 60 * 60;
const voidGrace = 24 * 60 * 60;
const stableVoid = 15 * 60;
export const hub = { address: fixtureDeployment.market.address, abi };
export const footballHub = { address: footballRegistryDeployment.market.address, abi };
export const refreshHub = { address: refreshRegistry.market.address, abi };
export const activeResolver = resolverDeployment.resolver.address;
const validHash = /^0x[a-f0-9]{64}$/i;
const settlementTargets = new Map([
  [hub.address.toLowerCase(), { contract: hub, deployment: fixtureDeployment, halves: halfTimeResultsDeployment,
    pricing, regulation: resolverDeployment, halfTime: halfTimeDeployment }],
  [footballHub.address.toLowerCase(), { contract: footballHub, deployment: footballRegistryDeployment, halves: footballHalfTimeDeployment,
    pricing: footballPricing, regulation: resolverDeployment, halfTime: halfTimeDeployment }],
  [refreshHub.address.toLowerCase(), { contract: refreshHub, deployment: refreshRegistry, halves: refreshHalves,
    pricing: refreshPricing, regulation: refreshStudio, halfTime: refreshHalfStudio }],
]);

export function settlementTarget(address) {
  return typeof address === 'string' ? settlementTargets.get(address.toLowerCase()) : undefined;
}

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

async function writeSettlement(contract, functionName, args, authority = contract) {
  const signer = walletFor('SETTLEMENT_KEY');
  const authorized = await publicClient.readContract({ ...authority, functionName: 'settlementSigner' });
  if (!isAddressEqual(signer.account.address, authorized)) throw new Error('Wrong LitVM certification wallet.');
  const { request } = await publicClient.simulateContract({ ...contract, account: signer.account, functionName, args });
  return await relaySettlementTransaction(publicClient, signer, request);
}

export async function processSettlement(id, job) {
  const target = settlementTarget(job.hub);
  if (!target) return;
  const { contract, deployment, regulation } = target;
  const activeResolver = regulation.resolver.address;
  const { address: registry } = contract;
  if (await publicClient.getChainId() !== chain.id || deployment.chainId !== chain.id || regulation.chainId !== 61997) {
    throw new Error('Wrong settlement networks.');
  }
  const block = await publicClient.getBlock();
  if (block.number < 2n) throw new Error('LitVM has insufficient confirmation depth.');
  const blockNumber = block.number - 2n;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber });
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (fixture.result) return { certified: fixture.result, hub: contract.address };
  if (elapsed >= settlementWindow) return;
  if (elapsed < adjudicationDelay) return { delay: adjudicationDelay - elapsed, hub: contract.address };
  const delay = scoreCheckInterval(elapsed);
  const args = fixtureArgs(contract.address, id, fixture);
  let { hash, address } = job;
  let evidence;
  if (!hash) {
    evidence = await footballResultHint(fixture, fetch, { includeExtraTime: regulation.regulationPeriods });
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
      const observation = await submitHostedResolution(client, activeResolver, args, 'observe_void');
      console.log('Studio interruption observation submitted', String(id), observation, registry);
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
    hash = await submitHostedResolution(client, address, args);
    console.log('Studio resolution submitted', String(id), hash, registry);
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
  return { certified: result, hub: contract.address };
}

export async function processHalfTimeSettlement(id, job) {
  const target = settlementTarget(job.hub);
  if (!target) return;
  const { contract, deployment, halves, halfTime } = target;
  if (!isAddressEqual(halves.registry, contract.address) || await publicClient.getChainId() !== chain.id ||
      deployment.chainId !== chain.id || halves.chainId !== chain.id || halfTime.chainId !== 61997) {
    throw new Error('Wrong half-time settlement network.');
  }
  const block = await publicClient.getBlock();
  if (block.number < 2n) throw new Error('LitVM has insufficient confirmation depth.');
  const blockNumber = block.number - 2n;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber });
  const state = { hub: contract.address };
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (elapsed >= settlementWindow || fixture.result === 2) return;
  if (fixture.result !== 1) return { ...state, delay: Math.max(60, scoreCheckInterval(elapsed)) };

  const halfTimeResults = { address: halves.address, abi: halfTimeResultsAbi };
  const [recorded] = await publicClient.readContract({ ...halfTimeResults, functionName: 'scores', args: [id], blockNumber });
  if (recorded !== zeroHash) return { ...state, certified: 1 };
  const resolver = halfTime.resolver.address;
  const args = fixtureArgs(contract.address, id, fixture);
  let { hash, address } = job;
  if (hash && (!validHash.test(hash) || address !== resolver)) throw new Error('Invalid Studio half-time job identity.');
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Studio operator is missing.');
  const client = await studio(process.env.STUDIO_OPERATOR_KEY);
  if (!hash) {
    hash = (await discoverResolution(client, resolver, args, halfTimeMethod))?.hash;
    if (!hash) {
      hash = await submitHostedResolution(client, resolver, args, halfTimeMethod);
      console.log('Studio half-time resolution submitted', String(id), hash, contract.address);
      return { ...state, delay: 60, address: resolver, hash };
    }
  }
  const receipt = await client.getTransaction({ hash });
  if (!terminalStatuses.has(receipt.statusName)) return { ...state, delay: 60, address: resolver, hash };
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) return { ...state, delay: 1800 };
  const { halfTime: halfScore, regulation } = await verifiedHalfTimeScore(client, resolver, args, receipt);
  if (regulation[0] !== fixture.homeGoals || regulation[1] !== fixture.awayGoals) {
    throw new Error('Half-time evidence disagrees with the certified regulation result.');
  }
  const rules = await publicClient.readContract({ ...contract, functionName: 'fixtureHash', args: [id], blockNumber });
  const certification = await writeSettlement(halfTimeResults, 'certify', [id, rules, ...halfScore, ...regulation, hash], contract);
  console.log('Confirmed LitVM half-time certification', String(id), hash, certification.transactionHash, contract.address);
  return { ...state, certified: 1 };
}
