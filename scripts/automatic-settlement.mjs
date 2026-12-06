import { isSuccessful } from 'genlayer-js';
import { isAddressEqual } from 'viem';
import fixtureDeployment from '../deployments/sports.json' with { type: 'json' };
import earlierFixtures from '../deployments/sports-earlier.json' with { type: 'json' };
import archivedFixtures from '../deployments/sports-previous.json' with { type: 'json' };
import resolverDeployment from '../deployments/football-studio.json' with { type: 'json' };
import earlierResolver from '../deployments/football-studio-earlier.json' with { type: 'json' };
import utcScoreboardResolver from '../deployments/football-studio-utc-scoreboard.json' with { type: 'json' };
import archivedResolver from '../deployments/football-studio-archive.json' with { type: 'json' };
import previousResolver from '../deployments/football-studio-previous.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { fixtureArgs, matchesResolution, submitResolution, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';
import { confirmedFootballResult } from './final-score-feed.mjs';

export const adjudicationDelay = 90 * 60;
export const settlementWindow = 7 * 24 * 60 * 60;
export const hub = { address: fixtureDeployment.market.address, abi };
export const archivedHub = { address: archivedFixtures.market.address, abi };
const activeResolver = resolverDeployment.resolver.address;
export const settlementTargets = [
  { contract: hub, resolvers: [activeResolver], includeExtraTime: resolverDeployment.regulationPeriods },
  { contract: { address: earlierFixtures.market.address, abi },
    resolvers: [earlierResolver.resolver.address, utcScoreboardResolver.resolver.address], includeExtraTime: earlierResolver.regulationPeriods },
  { contract: archivedHub, resolvers: [earlierResolver.resolver.address, archivedResolver.resolver.address, previousResolver.resolver.address], includeExtraTime: false },
];
const terminalStatuses = new Set(['FINALIZED', 'CANCELED', 'CANCELLED']);
const validHash = /^0x[a-f0-9]{64}$/i;

export function scoreCheckInterval(elapsed) {
  if (elapsed < 100 * 60) return 60;
  if (elapsed < 125 * 60) return 30;
  if (elapsed < 4 * 60 * 60) return 60;
  return elapsed < 12 * 60 * 60 ? 900 : 3600;
}

async function discoverResolution(client, address, args) {
  // Studio Next currently accepts exactly one address argument.
  const history = await client.request({ method: 'sim_getTransactionsForAddress', params: [address] });
  if (!Array.isArray(history)) throw new Error('Unexpected Studio transaction history.');
  return history.find(tx => validHash.test(tx.hash) && tx.to_address && isAddressEqual(tx.to_address, address) &&
    (!terminalStatuses.has(tx.status) || tx.status === 'FINALIZED' && tx.txExecutionResultName === 'FINISHED_WITH_RETURN') &&
    matchesResolution(tx.data?.calldata, args));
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
  const { contract, resolvers, includeExtraTime } = target;
  if (await publicClient.getChainId() !== chain.id || fixtureDeployment.chainId !== chain.id) throw new Error('Wrong LitVM chain.');
  const block = await publicClient.getBlock();
  if (block.number < 2n) throw new Error('LitVM has insufficient confirmation depth.');
  const blockNumber = block.number - 2n;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber });
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (fixture.result || elapsed >= settlementWindow) {
    await applyFundedLegacyPools(contract, id);
    return fixture.result === 1 ? { certified: true, hub: contract.address } : undefined;
  }
  if (elapsed < adjudicationDelay) return { delay: adjudicationDelay - elapsed, hub: contract.address };
  const delay = scoreCheckInterval(elapsed);
  const args = fixtureArgs(contract.address, id, fixture);
  let { hash, address } = job;
  if (!hash && !await confirmedFootballResult(fixture, fetch, { includeExtraTime })) {
    return { delay, hub: contract.address };
  }
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Studio operator is missing.');
  const client = await studio(process.env.STUDIO_OPERATOR_KEY);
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
  if (!validHash.test(hash) || !resolvers.includes(address)) throw new Error('Invalid Studio job identity.');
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
  return result === 1 ? { certified: true, hub: contract.address } : undefined;
}
