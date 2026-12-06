import { isAddressEqual } from 'viem';
import sports from '../deployments/sports.json' with { type: 'json' };
import deployment from '../deployments/sportsbook.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import registrarAbi from '../shared/registrar-abi.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import { addModeledMarkets, inferGoalModel, readListedOdds } from './price-feed.mjs';
import { chain, publicClient, walletFor } from './litvm.mjs';

export const pricingContract = { address: deployment.address, abi: priceAbi };
const hub = { address: sports.market.address, abi: registrarAbi };
if (!isAddressEqual(deployment.registry, hub.address)) throw new Error('Sportsbook and fixture registry deployments do not match.');
const closedStatuses = new Set(['STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_ABANDONED']);
const fullTimeResult = offers => offers[0]?.selection === 100 && offers[1]?.selection === 101 && offers[2]?.selection === 102;

export async function sendFixtureTransaction(wallet, contract, functionName, args, client = publicClient) {
  const { request } = await client.simulateContract({ ...contract, functionName, args, account: wallet.account });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 20_000, pollingInterval: 900 });
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
  console.log(functionName, hash);
}

export async function publishFixturePrices(wallet, id, offers, suspend = false) {
  if (!offers.length && !suspend) return 'unavailable';
  const model = deployment.models ? inferGoalModel(offers) : null;
  const listed = model ? addModeledMarkets(offers, model) : offers;
  const [existing, currentModel] = await Promise.all([
    publicClient.readContract({ ...pricingContract, functionName: 'offersFor', args: [id] }),
    deployment.models ? publicClient.readContract({ ...pricingContract, functionName: 'goalModel', args: [id] }) : undefined,
  ]);
  if (!suspend && ((currentModel?.home && !model) || (fullTimeResult(existing) && !fullTimeResult(listed)))) return 'unavailable';
  const updated = listed.length !== existing.length ||
    listed.some((offer, index) => offer.selection !== existing[index].selection || offer.price !== existing[index].price) ||
    Boolean(currentModel && (currentModel.home !== (model?.home ?? 0) || currentModel.away !== (model?.away ?? 0)));
  if (!updated) return 'unchanged';
  if (model) await sendFixtureTransaction(wallet, pricingContract, 'publishModeledPrices', [id, listed, model]);
  else await sendFixtureTransaction(wallet, pricingContract, 'publishPrices', [id, listed]);
  return suspend ? 'suspended' : 'updated';
}

export function summaryPriceUpdate(data, fixture) {
  const header = data?.header;
  const slug = leagues[fixture.league]?.slug;
  if (!slug || header?.league?.slug !== slug || header.league.isTournament !== false ||
      String(header.id) !== String(fixture.eventId) || header.competitions?.length !== 1) return null;
  const [match] = header.competitions;
  if (String(match.id) !== String(fixture.eventId) || match.competitors?.length !== 2) return null;
  const home = match.competitors.find(team => team.homeAway === 'home');
  const away = match.competitors.find(team => team.homeAway === 'away');
  if (String(home?.team?.id) !== String(fixture.homeId) || String(away?.team?.id) !== String(fixture.awayId)) return null;
  const observed = Date.parse(match.date) / 1000;
  const status = match.status?.type;
  if (!status || !Number.isSafeInteger(observed)) return null;
  if (BigInt(observed) !== fixture.kickoff || closedStatuses.has(status.name) || status.state === 'in' || status.state === 'post') {
    return { offers: [], suspend: true };
  }
  if (status.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || !Array.isArray(data.pickcenter)) return null;
  for (const provider of data.pickcenter) {
    const offers = readListedOdds([provider], { currentOnly: true });
    if (fullTimeResult(offers)) return { offers, suspend: false };
  }
  return null;
}

export async function refreshFixturePrices(id) {
  const [fixture, block, chainId] = await Promise.all([
    publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] }),
    publicClient.getBlock(), publicClient.getChainId(),
  ]);
  if (chainId !== chain.id || deployment.chainId !== chain.id) throw new Error('Wrong LitVM chain for prices.');
  if (fixture.result || fixture.kickoff - block.timestamp <= 330n) return 'closed';
  const slug = leagues[fixture.league]?.slug;
  if (!slug) throw new Error('Unsupported league for prices.');
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/summary?event=${fixture.eventId}`;
  const source = await fetch(url, { signal: AbortSignal.timeout(8500) });
  if (!source.ok) throw new Error(`Football odds feed returned HTTP ${source.status}.`);
  const update = summaryPriceUpdate(await source.json(), fixture);
  if (!update) return 'unavailable';
  const wallet = walletFor('REGISTRAR_KEY');
  if (!isAddressEqual(wallet.account.address, deployment.publisher)) throw new Error('Wrong LitVM price publisher.');
  return publishFixturePrices(wallet, id, update.offers, update.suspend);
}
