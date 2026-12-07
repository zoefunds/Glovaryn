import assert from 'node:assert/strict';
import { formatUnits, isAddressEqual, parseAbi } from 'viem';
import registry from '../deployments/sports.json' with { type: 'json' };
import source from '../deployments/sportsbook.json' with { type: 'json' };
import live from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import firstHalf from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalves from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import firstHalfTrace from '../deployments/glovaryn-atletico-period-trace.json' with { type: 'json' };
import secondHalfTrace from '../deployments/glovaryn-guadalajara-second-half-trace.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import registryAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { chain, publicClient } from './litvm.mjs';

const [mode, extra] = process.argv.slice(2);
if (extra || mode && mode !== '--both-halves') throw new Error('Use --both-halves to inspect the second-half cutover.');
const expanded = mode === '--both-halves';
const [current, staged, priceSource, trace] = expanded
  ? [firstHalf, bothHalves, firstHalf, secondHalfTrace]
  : [live, firstHalf, source, firstHalfTrace];
const [chainId, block] = await Promise.all([publicClient.getChainId(), publicClient.getBlock()]);
assert.ok([chain.id, registry.chainId, source.chainId, current.chainId, staged.chainId].every(id => id === chainId));
const hub = { address: registry.market.address, abi: registryAbi };
const books = [current, staged];
const bookAbi = parseAbi([
  'function sports() view returns (address)',
  'function token() view returns (address)',
  'function treasury() view returns (address)',
  'function freeReserve() view returns (uint256)',
  'function reserved() view returns (uint256)',
  'function betCount() view returns (uint256)',
]);
const read = (target, functionName, args = []) => publicClient.readContract({ ...target, functionName, args, blockNumber: block.number });
const batch = contracts => publicClient.multicall({ contracts, blockNumber: block.number, deployless: true, allowFailure: false, batchSize: 0 });
const amount = value => formatUnits(value, 6);

const balances = [];
for (const book of books) {
  const [registryAddress, currency, treasury, free, reserved, tickets] = await batch(
    ['sports', 'token', 'treasury', 'freeReserve', 'reserved', 'betCount'].map(functionName => ({ address: book.address, abi: bookAbi, functionName })),
  );
  assert.ok(isAddressEqual(registryAddress, hub.address) && isAddressEqual(currency, registry.currency) &&
    isAddressEqual(treasury, current.treasury), 'The sportsbooks must share a registry, token and treasury');
  balances.push({ address: book.address, freeReserve: amount(free), reserved: amount(reserved), tickets: String(tickets) });
}

const count = await read(hub, 'fixtureCount');
const fixtures = [];
const limit = count < 144n ? count : 144n;
for (let offset = 0n; offset < limit; offset += 24n) {
  const ids = Array.from({ length: Math.min(24, Number(limit - offset)) }, (_, i) => count - offset - BigInt(i));
  const rows = await batch(ids.map(id => ({ ...hub, functionName: 'fixture', args: [id] })));
  rows.forEach((fixture, i) => {
    if (!fixture.result && fixture.kickoff > block.timestamp + 300n && fixture.kickoff <= block.timestamp + 172800n) {
      fixtures.push({ id: ids[i], ...fixture });
    }
  });
}

const matches = [];
for (let offset = 0; offset < fixtures.length; offset += 3) {
  const group = fixtures.slice(offset, offset + 3);
  const lines = await batch(group.flatMap(({ id }) => [priceSource, staged].map(book => ({
    address: book.address, abi: priceAbi, functionName: 'offersFor', args: [id],
  }))));
  group.forEach((fixture, i) => {
    const [listed, target] = lines.slice(i * 2, i * 2 + 2);
    const replacement = new Map(target.map(offer => [offer.selection, offer.price]));
    const missing = listed.filter(offer => !replacement.has(offer.selection));
    const reachedOfferLimit = expanded && target.length === 64 && target.some(offer => offer.selection >= 1500);
    const removedCorrectScores = reachedOfferLimit
      ? missing.filter(({ selection }) => selection >= 400 && selection < 500).map(offer => offer.selection) : [];
    const preserved = listed.filter(offer => !removedCorrectScores.includes(offer.selection));
    const stagedOffers = expanded ? target.length : target.filter(offer => offer.selection < 800).length;
    const pricesMatch = preserved.every(offer => replacement.get(offer.selection) === offer.price) &&
      (expanded ? Boolean(listed.length) === Boolean(stagedOffers) : stagedOffers === listed.length);
    matches.push({ id: String(fixture.id), match: `${fixture.home} vs ${fixture.away}`,
      sourceOffers: listed.length, stagedOffers, pricesMatch,
      ...(expanded ? { secondHalfOffers: target.filter(offer => offer.selection >= 1500).length, removedCorrectScores } : {}) });
  });
}

console.log(JSON.stringify({ chainId, block: String(block.number), current: balances[0], staged: balances[1],
  [expanded ? 'secondHalfTrace' : 'firstHalfTrace']: trace.completion?.halfTime ? 'receipts recorded' : 'awaiting finalized result',
  fixturesChecked: String(limit), pricedFixtures: matches.filter(match => match.sourceOffers).length,
  priceGaps: matches.filter(match => !match.pricesMatch), unpriced: matches.filter(match => !match.sourceOffers && !match.stagedOffers),
  ...(expanded ? { reducedCorrectScoreMenus: matches.filter(match => match.removedCorrectScores.length) } : {}),
}, null, 2));
