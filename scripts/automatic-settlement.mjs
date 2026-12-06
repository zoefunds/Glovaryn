import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual } from 'viem';
import fixtureDeployment from '../deployments/sports.json' with { type: 'json' };
import earlierFixtures from '../deployments/sports-earlier.json' with { type: 'json' };
import archivedFixtures from '../deployments/sports-previous.json' with { type: 'json' };
import resolverDeployment from '../deployments/football-studio.json' with { type: 'json' };
import previousCurrentResolver from '../deployments/football-studio-before-void-grace.json' with { type: 'json' };
import earlierResolver from '../deployments/football-studio-earlier.json' with { type: 'json' };
import utcScoreboardResolver from '../deployments/football-studio-utc-scoreboard.json' with { type: 'json' };
import archivedResolver from '../deployments/football-studio-archive.json' with { type: 'json' };
import previousResolver from '../deployments/football-studio-previous.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { fixtureArgs, matchesResolution, submitResolution, submitVoidObservation, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';
import { footballResultHint } from './final-score-feed.mjs';

export const adjudicationDelay = 90 * 60;
export const settlementWindow = 7 * 24 * 60 * 60;
const voidGrace = 24 * 60 * 60;
const stableVoid = 15 * 60;
export const hub = { address: fixtureDeployment.market.address, abi };
export const archivedHub = { address: archivedFixtures.market.address, abi };
const activeResolver = resolverDeployment.resolver.address;
const oldCurrent = previousCurrentResolver.resolver.address;
const earlier = earlierResolver.resolver.address;
export const settlementTargets = [
  { contract: hub, resolvers: [activeResolver], compatible: [oldCurrent], includeExtraTime: resolverDeployment.regulationPeriods },
  { contract: { address: earlierFixtures.market.address, abi },
    resolvers: [activeResolver], compatible: [earlier, utcScoreboardResolver.resolver.address], includeExtraTime: earlierResolver.regulationPeriods },
  { contract: archivedHub, resolvers: [activeResolver], compatible: [earlier, archivedResolver.resolver.address, previousResolver.resolver.address],
    includeExtraTime: false },
];
const terminalStatuses = new Set(['FINALIZED', 'CANCELED', 'CANCELLED']);
const validHash = /^0x[a-f0-9]{64}$/i;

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

async function writeSettlement(contract, functionName, args) {
  const signer = walletFor('SETTLEMENT_KEY');
  const authorized = await publicClient.readContract({ ...contract, functionName: 'settlementSigner' });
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
  const registry = job.hub ?? archivedHub.address;
  const target = settlementTargets.find(({ contract }) => contract.address.toLowerCase() === registry.toLowerCase());
  if (!target) throw new Error('Unknown fixture registry.');
  const { contract, resolvers, compatible, includeExtraTime } = target;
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
    evidence = await footballResultHint(fixture, fetch, { includeExtraTime });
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
    for (const resolver of resolvers) {
      const existing = await discoverResolution(client, resolver, args);
      if (existing) {
        hash = existing.hash;
        address = resolver;
        break;
      }
    }
  }
  if (!hash) {
    address = resolvers[0];
    hash = await submitResolution(client, address, args);
    console.log('Studio resolution submitted', String(id), hash);
    return { delay: 30, address, hash, hub: contract.address };
  }
  if (!validHash.test(hash) || ![...resolvers, ...compatible].includes(address)) throw new Error('Invalid Studio job identity.');
  const receipt = await client.getTransaction({ hash });
  if (!terminalStatuses.has(receipt.statusName)) return { delay: 30, address, hash, hub: contract.address };
  if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) return { delay: Math.max(300, delay), hub: contract.address };
  const [result, home, away] = await verifiedScore(client, address, args, receipt);
  if (result === 2 && address !== activeResolver) return { delay, hub: contract.address };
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
