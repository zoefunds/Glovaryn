import { ContractFunctionRevertedError, formatEther, isAddressEqual, NonceTooLowError } from 'viem';
import sports from '../deployments/sports.json' with { type: 'json' };
import deployment from '../deployments/sportsbook.json' with { type: 'json' };
import periodBook from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalvesBook from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import { competitionHeaderMatches } from '../shared/football-competitions.mjs';
import registrarAbi from '../shared/registrar-abi.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import { addPeriodMarkets, addModeledMarkets, inferGoalModel, readListedOdds } from './price-feed.mjs';
import { chain, publicClient, walletFor } from './litvm.mjs';
import { activeInPlayAddress, earlierPriceOperators, liveAddressForRegistry, liveOperator } from './in-play-operator.mjs';
import { settlementTarget } from './automatic-settlement.mjs';

export const pricingContract = { address: deployment.address, abi: priceAbi };
const hub = { address: sports.market.address, abi: registrarAbi };
if (!isAddressEqual(deployment.registry, hub.address)) throw new Error('Sportsbook and fixture registry deployments do not match.');
const closedStatuses = new Set(['STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_ABANDONED']);
const fullTimeResult = offers => offers[0]?.selection === 100 && offers[1]?.selection === 101 && offers[2]?.selection === 102;
const sameOffers = (left, right) => left.length === right.length && left.every((offer, index) =>
  offer.selection === right[index].selection && offer.price === right[index].price);

export async function sendFixtureTransaction(wallet, contract, functionName, args, client = publicClient) {
  const call = { ...contract, functionName, args };
  const simulate = async () => {
    try {
      return await client.simulateContract({ ...call, account: wallet.account });
    } catch (error) {
      const revert = error?.walk?.(cause => cause instanceof ContractFunctionRevertedError && cause.raw === '0x');
      if (revert instanceof ContractFunctionRevertedError && revert.raw === '0x') {
        const address = wallet.account.address;
        // LiteForge can return an empty revert for a wallet that cannot cover the call's gas.
        const [balance, gasPrice, gas] = await Promise.all([
          client.getBalance({ address }), client.getGasPrice(), client.estimateContractGas({ ...call, account: address }),
        ]).catch(() => []);
        if (balance !== undefined && gasPrice !== undefined && gas !== undefined && balance < gasPrice * gas) {
          throw new Error(`LitVM publisher ${address} has ${formatEther(balance)} zkLTC. ${functionName} needs about ${formatEther(gasPrice * gas)} zkLTC in gas.`, { cause: error });
        }
      }
      throw error;
    }
  };
  const { request } = await simulate();
  let hash;
  try {
    hash = await wallet.writeContract(request);
  } catch (error) {
    const conflict = error instanceof NonceTooLowError ? error : error?.walk?.(cause => cause instanceof NonceTooLowError);
    const reason = (conflict?.cause?.details ?? conflict?.cause?.message ?? '').toLowerCase();
    // A strictly rejected nonce can be replaced. An already known or uncertain submission must not be retried.
    if (!reason.includes('nonce too low') || /already known|already imported/.test(reason)) throw error;
    const { request: updated } = await simulate();
    const nonce = await client.getTransactionCount({ address: wallet.account.address, blockTag: 'pending' });
    hash = await wallet.writeContract({ ...updated, nonce });
  }
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 20_000, pollingInterval: 900 });
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
  console.log(functionName, hash);
}

export async function publishFixturePrices(wallet, id, offers, suspend = false, book = deployment) {
  if (!offers.length && !suspend) return 'unavailable';
  const contract = { address: book.address, abi: priceAbi };
  const model = book.models ? inferGoalModel(offers) : null;
  const listed = model ? addModeledMarkets(offers, model) : offers;
  const [existing, currentModel] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'offersFor', args: [id] }),
    book.models ? publicClient.readContract({ ...contract, functionName: 'goalModel', args: [id] }) : undefined,
  ]);
  if (!suspend && ((currentModel?.home && !model) || (fullTimeResult(existing) && !fullTimeResult(listed)))) return 'unavailable';
  const updated = !sameOffers(listed, existing) ||
    Boolean(currentModel && (currentModel.home !== (model?.home ?? 0) || currentModel.away !== (model?.away ?? 0)));
  if (!updated) return 'unchanged';
  if (model) await sendFixtureTransaction(wallet, contract, 'publishModeledPrices', [id, listed, model]);
  else await sendFixtureTransaction(wallet, contract, 'publishPrices', [id, listed]);
  return suspend ? 'suspended' : 'updated';
}

export async function syncPrematchPrices(id, { contract, wallet, client = publicClient, source = pricingContract, periods = false, bothHalves = false }, firstHalfCoverage, queueFirstHalf) {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const read = (target, functionName) => client.readContract({ ...target, functionName, args: [id], blockNumber });
  const [offers, model, current, currentModel] = await Promise.all([
    read(source, 'offersFor'), read(source, 'goalModel'), read(contract, 'offersFor'), read(contract, 'goalModel'),
  ]);
  const regulation = offers.filter(offer => offer.selection < 800);
  const existingPeriodCoverage = current.some(offer => offer.selection >= 800) || regulation.length !== offers.length;
  const useFirstHalf = periods && regulation.length && model.home && (firstHalfCoverage ?? existingPeriodCoverage);
  const selected = useFirstHalf ? addPeriodMarkets(regulation, model, bothHalves) : regulation;
  if (queueFirstHalf && useFirstHalf && selected.some(offer => offer.selection >= 800)) await queueFirstHalf();
  if (sameOffers(selected, current) && model.home === currentModel.home && model.away === currentModel.away) return 'unchanged';
  if (model.home) await sendFixtureTransaction(wallet, contract, 'publishModeledPrices', [id, selected, model], client);
  else await sendFixtureTransaction(wallet, contract, 'publishPrices', [id, selected], client);
  return selected.length ? 'updated' : 'suspended';
}

export const stagedPeriodCheckpoint = `seed-${bothHalvesBook.address}`;

export function isStagedPeriodCheckpoint(checkpoint) {
  return checkpoint?.startsWith(`${stagedPeriodCheckpoint}-`) && /^\d+$/.test(checkpoint.slice(stagedPeriodCheckpoint.length + 1));
}

export function canSeedStagedPeriods() {
  const active = activeInPlayAddress();
  return Boolean(active && isAddressEqual(active, periodBook.address));
}

export async function seedStagedPeriodPrices(id, scheduleFirstHalf) {
  if (!canSeedStagedPeriods()) return 'inactive';
  const [fixture, block, chainId] = await Promise.all([
    publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] }), publicClient.getBlock(), publicClient.getChainId(),
  ]);
  if (chainId !== chain.id || bothHalvesBook.chainId !== chain.id) throw new Error('Wrong LitVM chain for staged prices.');
  if (fixture.result || fixture.kickoff - block.timestamp <= 330n) return 'closed';
  const operator = await liveOperator(bothHalvesBook.address);
  const source = { address: periodBook.address, abi: priceAbi };
  return syncPrematchPrices(id, { ...operator, source }, undefined, () => scheduleFirstHalf(String(id), fixture.kickoff));
}

export function summaryPriceUpdate(data, fixture) {
  const header = data?.header;
  if (!competitionHeaderMatches(fixture.league, header?.league) ||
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
  // Full coverage can be advertised before commentary starts, but some competitions
  // use the full flag even when they do not publish a complete regulation timeline.
  const firstHalfCoverage = match.playByPlaySource === 'full' &&
    (match.commentaryAvailable === true || leagues[fixture.league].scheduledHalfTime === true);
  for (const provider of data.pickcenter) {
    const offers = readListedOdds([provider], { currentOnly: true, requireThreeWay: true });
    if (fullTimeResult(offers)) return { offers, suspend: false, firstHalfCoverage };
  }
  return null;
}

export async function refreshFixturePrices(id, scheduleFirstHalf, registry = hub.address) {
  const record = settlementTarget(registry)?.pricing;
  if (!record || !isAddressEqual(registry, record.registry)) throw new Error('Unknown pricing registry.');
  const contract = { address: record.registry, abi: registrarAbi };
  const [fixture, block, chainId] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'fixture', args: [id] }),
    publicClient.getBlock(), publicClient.getChainId(),
  ]);
  if (chainId !== chain.id || record.chainId !== chain.id) throw new Error('Wrong LitVM chain for prices.');
  if (fixture.result || fixture.kickoff - block.timestamp <= 330n) return 'closed';
  const slug = leagues[fixture.league]?.slug;
  if (!slug) throw new Error('Unsupported league for prices.');
  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/summary?event=${fixture.eventId}`;
  let update, feedError;
  try {
    const source = await fetch(url, { signal: AbortSignal.timeout(8500) });
    if (!source.ok) throw new Error(`Football odds feed returned HTTP ${source.status}.`);
    update = summaryPriceUpdate(await source.json(), fixture);
  } catch (error) {
    feedError = error;
  }
  let result = 'unavailable';
  if (update) {
    const wallet = walletFor('REGISTRAR_KEY');
    if (!isAddressEqual(wallet.account.address, record.publisher)) throw new Error('Wrong LitVM price publisher.');
    result = await publishFixturePrices(wallet, id, update.offers, update.suspend, record);
  }
  const selected = await liveOperator(liveAddressForRegistry(registry) ??
    (isAddressEqual(registry, footballBook.registry) ? footballBook.address : undefined));
  const operator = selected && isAddressEqual(selected.registry, registry) ? selected : undefined;
  if (operator) {
    const source = { address: record.address, abi: priceAbi };
    const queueFirstHalf = scheduleFirstHalf && (() => scheduleFirstHalf(String(id), fixture.kickoff, registry));
    console.log('Unified sportsbook pre-match price check', String(id), await syncPrematchPrices(id, { ...operator, source }, update?.firstHalfCoverage, queueFirstHalf));
    const earlierBooks = earlierPriceOperators(operator).filter(book => id <= book.through);
    for (const earlier of earlierBooks) {
      const result = await syncPrematchPrices(id, { ...earlier, source }, update?.firstHalfCoverage, queueFirstHalf);
      console.log('Earlier sportsbook pre-match price check', String(id), result, earlier.contract.address);
    }
  }
  if (feedError) throw feedError;
  return result;
}
