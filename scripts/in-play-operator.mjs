import { isAddress, isAddressEqual, parseAbi } from 'viem';
import prematch from '../deployments/sportsbook.json' with { type: 'json' };
import outgoing from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import periodBook from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalvesBook from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import footballPricing from '../deployments/football-pricing.json' with { type: 'json' };
import refreshBook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import refreshPricing from '../deployments/refresh/football-pricing.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import { configuredAutoCashout } from './auto-cashout.mjs';
import { publicClient, walletFor } from './litvm.mjs';

const liveAbi = [...priceAbi, ...parseAbi([
  'function sports() view returns (address)',
  'function token() view returns (address)',
  'function liveState(uint64 id) view returns (uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, bool trading)',
  'function publishLivePrices(uint64 id, uint64 observedAt, uint16 elapsed, uint8 homeGoals, uint8 awayGoals, (uint16 selection, uint32 price)[] offers, (uint16 home, uint16 away) remainingGoals)',
  'function suspendLivePrices(uint64 id, uint64 observedAt)',
])];

export function activeInPlayAddress() {
  return process.env.IN_PLAY_AUDIT === '1' ? undefined : process.env.IN_PLAY_SPORTSBOOK;
}

export function footballBookActive(address = activeInPlayAddress()) {
  const auto = configuredAutoCashout();
  return Boolean(address && (isAddressEqual(address, footballBook.address) ||
    auto && !refreshBookActive(address) && isAddressEqual(address, auto.address)));
}

export function refreshBookActive(address = activeInPlayAddress()) {
  return Boolean(address && isAddressEqual(address, refreshBook.address));
}

export function liveAddressForRegistry(registry, active = activeInPlayAddress()) {
  if (isAddressEqual(registry, refreshBook.registry)) return active ? refreshBook.address : undefined;
  if (isAddressEqual(registry, footballBook.registry)) return footballBookActive(active) ? active : active ? footballBook.address : undefined;
  if (isAddressEqual(registry, bothHalvesBook.registry)) {
    return refreshBookActive(active) || footballBookActive(active) ? bothHalvesBook.address : active;
  }
  throw new Error('Unknown in-play registry.');
}

function mirrorOperator(operator, book, lastFixture, periods, bothHalves = false) {
  if (!lastFixture || !/^[1-9]\d{0,19}$/.test(lastFixture)) return;
  const through = BigInt(lastFixture);
  if (through >= 2n ** 64n || !isAddressEqual(operator.wallet.account.address, book.publisher) ||
      !isAddressEqual(book.registry, operator.registry) || !isAddressEqual(book.currency, bothHalvesBook.currency)) return;
  return { ...operator, contract: { address: book.address, abi: liveAbi }, periods, bothHalves, through };
}

export function earlierPriceOperators(operator, lastFixture = process.env.EARLIER_CASHOUT_LAST_FIXTURE,
  periodLastFixture = process.env.PERIOD_CASHOUT_LAST_FIXTURE) {
  if (!operator?.periods) return [];
  if (isAddressEqual(operator.registry, refreshBook.registry)) return [];
  if (!isAddressEqual(operator.registry, bothHalvesBook.registry)) {
    const auto = configuredAutoCashout();
    const earlier = auto && isAddressEqual(operator.contract.address, auto.address) &&
      mirrorOperator(operator, footballBook, process.env.FOOTBALL_CASHOUT_LAST_FIXTURE, true, true);
    return earlier ? [earlier] : [];
  }
  const earlier = [mirrorOperator(operator, outgoing, lastFixture, false)];
  if (operator.bothHalves) earlier.unshift(mirrorOperator(operator, periodBook, periodLastFixture, true));
  return earlier.filter(Boolean);
}

export async function liveOperator(address = activeInPlayAddress()) {
  if (!address) return null;
  if (!isAddress(address) || isAddressEqual(address, prematch.address)) throw new Error('Set a dedicated in-play sportsbook address.');
  const refreshed = refreshBookActive(address);
  const isFootballBook = footballBookActive(address);
  const source = refreshed ? refreshPricing : isFootballBook ? footballPricing : prematch;
  const contract = { address, abi: liveAbi };
  const wallet = walletFor('IN_PLAY_PRICE_KEY');
  const [publisher, registry, token] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'publisher' }),
    publicClient.readContract({ ...contract, functionName: 'sports' }),
    publicClient.readContract({ ...contract, functionName: 'token' }),
  ]);
  if (!isAddressEqual(publisher, wallet.account.address) || isAddressEqual(publisher, source.publisher) ||
      !isAddressEqual(registry, source.registry) || !isAddressEqual(token, source.currency)) {
    throw new Error('The in-play sportsbook must use the active fixture registry, zUSDC and its dedicated publisher.');
  }
  const bothHalves = refreshed || isFootballBook || isAddressEqual(address, bothHalvesBook.address);
  return { contract, wallet, registry, periods: bothHalves || isAddressEqual(address, periodBook.address), bothHalves };
}
