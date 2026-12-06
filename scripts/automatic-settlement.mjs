import { isSuccessful } from 'genlayer-js';
import { isAddressEqual } from 'viem';
import leagues from '../shared/leagues.json' with { type: 'json' };
import fixtureDeployment from '../deployments/sports.json' with { type: 'json' };
import archivedFixtures from '../deployments/sports-previous.json' with { type: 'json' };
import resolverDeployment from '../deployments/football-studio.json' with { type: 'json' };
import utcScoreboardResolver from '../deployments/football-studio-utc-scoreboard.json' with { type: 'json' };
import archivedResolver from '../deployments/football-studio-archive.json' with { type: 'json' };
import previousResolver from '../deployments/football-studio-previous.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { fixtureArgs, matchesResolution, submitResolution, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';

export const adjudicationDelay = 90 * 60;
export const settlementWindow = 7 * 24 * 60 * 60;
export const hub = { address: fixtureDeployment.market.address, abi };
const archivedHub = { address: archivedFixtures.market.address, abi };
const activeResolver = resolverDeployment.resolver.address;
export const settlementTargets = [
  { contract: hub, resolvers: [activeResolver, utcScoreboardResolver.resolver.address] },
  { contract: archivedHub, resolvers: [activeResolver, archivedResolver.resolver.address, previousResolver.resolver.address] },
];
const terminalStatuses = new Set(['FINALIZED', 'CANCELED', 'CANCELLED']);
const voidStatuses = new Set(['STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_ABANDONED']);
const validHash = /^0x[a-f0-9]{64}$/i;

// Check for work before asking validators to fetch the evidence themselves.
export function sourceSaysFinished(header, fixture) {
  const slug = leagues[fixture.league]?.slug;
  if (!slug || header?.league?.slug !== slug || header.league.isTournament !== false ||
      String(header.id) !== String(fixture.eventId) || header.competitions?.length !== 1) return false;
  const [match] = header.competitions;
  if (String(match.id) !== String(fixture.eventId) || match.competitors?.length !== 2) return false;
  const home = match.competitors.find(team => team.homeAway === 'home');
  const away = match.competitors.find(team => team.homeAway === 'away');
  if (String(home?.team?.id) !== String(fixture.homeId) || String(away?.team?.id) !== String(fixture.awayId)) return false;
  const status = match.status?.type;
  const kickoff = Date.parse(match.date) / 1000;
  if (!status || !Number.isSafeInteger(kickoff)) return false;
  if (voidStatuses.has(status.name) || BigInt(kickoff) !== fixture.kickoff) return true;
  return status.name === 'STATUS_FULL_TIME' && status.state === 'post' && status.completed === true &&
    home.shootoutScore == null && away.shootoutScore == null;
}

async function sourceReady(fixture) {
  const slug = leagues[fixture.league]?.slug;
  if (!slug) throw new Error('Unsupported fixture league.');
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/summary?event=${fixture.eventId}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(8500) });
  if (!response.ok) throw new Error(`Football feed returned HTTP ${response.status}.`);
  return sourceSaysFinished((await response.json()).header, fixture);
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
  const { contract, resolvers } = target;
  if (await publicClient.getChainId() !== chain.id || fixtureDeployment.chainId !== chain.id) throw new Error('Wrong LitVM chain.');
  const block = await publicClient.getBlock();
  if (block.number < 2n) throw new Error('LitVM has insufficient confirmation depth.');
  const blockNumber = block.number - 2n;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id], blockNumber });
  const elapsed = Number(block.timestamp - fixture.kickoff);
  if (fixture.result || elapsed >= settlementWindow) {
    await applyFundedLegacyPools(contract, id);
    return;
  }
  if (elapsed < adjudicationDelay) return { delay: adjudicationDelay - elapsed, hub: contract.address };
  const delay = elapsed < 4 * 60 * 60 ? 60 : elapsed < 12 * 60 * 60 ? 900 : 3600;
  const args = fixtureArgs(contract.address, id, fixture);
  let { hash, address } = job;
  if (!hash && !await sourceReady(fixture)) return { delay, hub: contract.address };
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
  await writeSettlement(contract, 'certifyFixture', [id, rules, result, home, away, hash]);
  await applyFundedLegacyPools(contract, id);
}
