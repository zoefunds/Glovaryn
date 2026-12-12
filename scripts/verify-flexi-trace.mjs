import assert from 'node:assert/strict';
import { decodeFunctionData, formatUnits, isAddressEqual, parseEventLogs } from 'viem';
import deployed from '../deployments/flexi-sportsbook.json' with { type: 'json' };
import trace from '../deployments/flexi-trace.json' with { type: 'json' };
import banker from '../deployments/banker-system-trace.json' with { type: 'json' };
import studioDeployment from '../deployments/refresh/football-studio.json' with { type: 'json' };
import loss from '../deployments/refresh/loss-settlement.json' with { type: 'json' };
import claims from '../deployments/refresh/win-claims.json' with { type: 'json' };
import gasSponsor from '../deployments/refresh/operator-gas.json' with { type: 'json' };
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';
import { artifact, publicClient as client } from './litvm.mjs';
import { fixtureArgs, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';

const book = { address: deployed.address, abi: artifact('FlexiSportsbook').abi };
const token = { address: deployed.currency, abi: artifact('ReserveZUSD').abi };
const hub = { address: deployed.registry, abi: artifact('FootballRegistry').abi };
const model = { address: deployed.flexiPayout, abi: artifact('FlexiPayout').abi };
const reserve = { address: loss.address, abi: artifact('LossSettlement').abi };
const winClaims = { address: claims.address, abi: artifact('MultiBookWinClaims').abi };
const format = value => formatUnits(BigInt(value), 6);
const releaseOperator = gasSponsor.operators.find(operator => operator.role === 'reserve and cashout').wallet;

function flexiReturn(prices, required, stake) {
  const scale = 10n ** 36n;
  const buckets = Array(required + 1).fill(0n);
  buckets[0] = scale;
  for (const price of prices) {
    for (let wins = required; wins >= 0; wins--) {
      const gain = wins ? buckets[wins - 1] * 1_000_000n / BigInt(price) : 0n;
      const lose = wins < required ? buckets[wins] * 1_000_000n / BigInt(price) : 0n;
      buckets[wins] += gain - lose;
    }
  }
  return stake * scale / buckets[required];
}

function events(contract, receipt, eventName) {
  return parseEventLogs({ abi: contract.abi, eventName,
    logs: receipt.logs.filter(log => isAddressEqual(log.address, contract.address)) }).map(log => log.args);
}

async function call(contract, hash, method, signer) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  assert.ok(receipt.status === 'success' && tx.to && isAddressEqual(tx.to, contract.address), `Wrong receipt for ${hash}`);
  if (signer) assert.ok(isAddressEqual(tx.from, signer), `Wrong signer for ${hash}`);
  const data = decodeFunctionData({ abi: contract.abi, data: tx.input });
  assert.equal(data.functionName, method);
  return { receipt, args: data.args };
}

function transfer(receipt, from, to, amount) {
  const [payment] = events(token, receipt, 'Transfer');
  assert.ok(isAddressEqual(payment.from, from) && isAddressEqual(payment.to, to));
  assert.equal(payment.value, amount);
}

assert.equal(await client.getChainId(), trace.liteForgeChainId);
assert.equal(trace.liteForgeChainId, deployed.chainId);
assert.ok(isAddressEqual(trace.sportsbook, book.address) && isAddressEqual(trace.registry, hub.address) && isAddressEqual(trace.token, token.address));
const opening = BigInt(trace.freeReserveAtFunding);
const [approval, funding] = await Promise.all([
  call(token, trace.approval, 'approve', trace.reserveSource), call(book, trace.reserveFunding, 'depositReserve', trace.reserveSource),
]);
assert.ok(isAddressEqual(approval.args[0], book.address) && isAddressEqual(trace.reserveSource, trace.bettor));
assert.ok(approval.receipt.blockNumber < funding.receipt.blockNumber);
assert.equal(funding.args[0], opening);
const [deposit] = events(book, funding.receipt, 'ReserveDeposited');
assert.ok(isAddressEqual(deposit.account, trace.reserveSource));
assert.equal(deposit.value, opening);
transfer(funding.receipt, trace.reserveSource, book.address, opening);

const fixtures = new Map();
assert.equal(trace.fixtures.length, 3);
for (const row of trace.fixtures) {
  const id = BigInt(row.id);
  const [current, publication, source] = await Promise.all([
    client.readContract({ ...hub, functionName: 'fixture', args: [id] }),
    call(book, row.publication, 'publishModeledPrices', deployed.publisher),
    call({ ...book, address: banker.sportsbook }, row.sourcePublication, 'publishModeledPrices', deployed.publisher),
  ]);
  assert.equal(publication.args[0], id);
  assert.deepEqual(publication.args, source.args);
  assert.deepEqual([current.eventId, current.kickoff, current.home, current.away], [BigInt(row.eventId), BigInt(row.kickoff), row.home, row.away]);
  fixtures.set(id, { current, publication, prices: new Map(publication.args[1].map(offer => [offer.selection, offer.price])) });
}

const tickets = new Map();
let locked = 0n;
let stakes = 0n;
let lastPlacementBlock = funding.receipt.blockNumber;
assert.equal(trace.placements.length, 2);
for (const [index, row] of trace.placements.entries()) {
  const { receipt, args: [legs, required, stake, expected] } = await call(book, row.transaction, 'placeFlexi', trace.bettor);
  const id = BigInt(row.id);
  assert.deepEqual([id, required, stake, expected], [BigInt(index + 1), 2, BigInt(row.stake), BigInt(row.expectedReturn)]);
  assert.deepEqual(legs, row.legs.map(leg => ({ ...leg, fixtureId: BigInt(leg.fixtureId) })));
  assert.deepEqual(legs.map(leg => leg.fixtureId), [...fixtures.keys()]);
  const time = (await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp;
  for (const leg of legs) {
    const { current, publication, prices } = fixtures.get(leg.fixtureId);
    assert.ok(receipt.blockNumber > publication.receipt.blockNumber && time < current.kickoff - 300n);
    assert.equal(leg.selection, index === 0 ? 203 : 213);
    assert.equal(leg.price, prices.get(leg.selection));
  }
  assert.deepEqual(events(book, receipt, 'FlexiPlaced'), [{ id, required }]);
  const [accepted] = events(book, receipt, 'BetPlaced');
  assert.ok(isAddressEqual(accepted.bettor, trace.bettor));
  assert.deepEqual([accepted.betId, accepted.stake, accepted.potentialReturn], [id, stake, expected]);
  assert.equal(flexiReturn(legs.map(leg => leg.price), required, stake), expected);
  assert.equal(await client.readContract({ ...model, functionName: 'quote', args: [legs.map(leg => leg.price), required, stake] }), expected);
  assert.equal(await client.readContract({ ...book, functionName: 'flexiRequired', args: [id] }), required);
  transfer(receipt, trace.bettor, book.address, stake);
  assert.ok(receipt.blockNumber > lastPlacementBlock);
  lastPlacementBlock = receipt.blockNumber;
  locked += expected;
  stakes += stake;
  tickets.set(id, { legs, required, stake, expected });
}
assert.equal(approval.args[1], opening + stakes);
assert.equal(locked, BigInt(trace.reservedAfterPlacement));
assert.equal(opening + stakes - locked, BigInt(trace.freeReserveAfterPlacement));

const creation = await client.getTransactionReceipt({ hash: deployed.tx });
assert.ok(creation.status === 'success' && creation.contractAddress && isAddressEqual(creation.contractAddress, book.address));
const transferEvent = token.abi.find(entry => entry.type === 'event' && entry.name === 'Transfer');
const placementEvent = book.abi.find(entry => entry.type === 'event' && entry.name === 'BetPlaced');
let balance = 0n;
let openingBalance = 0n;
let totalLiability = 0n;
for (let fromBlock = creation.blockNumber; fromBlock <= lastPlacementBlock; fromBlock += liteForgeMaxLogRange) {
  const end = fromBlock + liteForgeMaxLogRange - 1n;
  const range = { fromBlock, toBlock: end < lastPlacementBlock ? end : lastPlacementBlock };
  const [inputs, outputs, placements] = await Promise.all([
    client.getLogs({ ...range, address: token.address, event: transferEvent, args: { to: book.address } }),
    client.getLogs({ ...range, address: token.address, event: transferEvent, args: { from: book.address } }),
    client.getLogs({ ...range, address: book.address, event: placementEvent }),
  ]);
  assert.equal(outputs.length, 0);
  for (const { args, blockNumber } of inputs) {
    balance += args.value;
    if (blockNumber <= funding.receipt.blockNumber) openingBalance += args.value;
  }
  for (const { args, blockNumber } of placements) {
    assert.ok(blockNumber > funding.receipt.blockNumber);
    totalLiability += args.potentialReturn;
  }
}
assert.equal(openingBalance, opening);
assert.equal(totalLiability, locked);
assert.equal(balance - totalLiability, BigInt(trace.freeReserveAfterPlacement));

const certified = new Map();
if (trace.resolutions.length) {
  const [gl, signer] = await Promise.all([studio(), client.readContract({ ...hub, functionName: 'settlementSigner' })]);
  for (const decision of trace.resolutions) {
    const id = BigInt(decision.id);
    assert.ok(fixtures.has(id) && !certified.has(id));
    const { current } = fixtures.get(id);
    const verdict = await call(hub, decision.certification, 'certifyFixture', signer);
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
    assert.equal(current.resolutionTx, decision.studio);
    assert.deepEqual(verdict.args, [id, rules, current.result, current.homeGoals, current.awayGoals, decision.studio]);
    const genlayer = await gl.getTransaction({ hash: decision.studio });
    assert.deepEqual(await verifiedScore(gl, studioDeployment.resolver.address, fixtureArgs(hub.address, id, current), genlayer),
      [current.result, current.homeGoals, current.awayGoals]);
    certified.set(id, verdict.receipt);
  }
}

const settled = new Map();
for (const row of trace.settlements) {
  const winning = row.method === 'claimAcrossBooks';
  const releasing = row.method === 'release';
  assert.ok(winning || releasing || row.method === 'settle');
  const { receipt } = await call(winning ? winClaims : releasing ? reserve : book, row.transaction, row.method,
    releasing ? releaseOperator : trace.bettor);
  const results = events(book, receipt, 'BetSettled');
  assert.ok(results.length);
  let totalPayout = 0n;
  for (const { betId, grade, payout } of results) {
    const ticket = tickets.get(betId);
    assert.ok(ticket && !settled.has(betId));
    const outcomes = ticket.legs.flatMap(leg => {
      const verdict = certified.get(leg.fixtureId);
      if (!verdict || verdict.blockNumber > receipt.blockNumber ||
          verdict.blockNumber === receipt.blockNumber && verdict.transactionIndex >= receipt.transactionIndex) return [];
      const { current } = fixtures.get(leg.fixtureId);
      const moreThanTwo = current.homeGoals + current.awayGoals > 2;
      return [{ price: leg.price, outcome: current.result === 2 ? 'void' : moreThanTwo === (leg.selection === 203) ? 'won' : 'lost' }];
    });
    const wins = outcomes.filter(row => row.outcome === 'won').length;
    const voids = outcomes.filter(row => row.outcome === 'void').length;
    const losses = outcomes.length - wins - voids;
    let expected;
    if (wins >= ticket.required) expected = [1, ticket.expected];
    else if (ticket.legs.length - losses < ticket.required) expected = [2, 0n];
    else {
      assert.equal(outcomes.length, ticket.legs.length);
      const prices = outcomes.filter(row => row.outcome !== 'void').map(row => row.price);
      const reduced = voids >= ticket.required ? ticket.stake : flexiReturn(prices, ticket.required - voids, ticket.stake);
      expected = [wins ? 1 : 3, reduced < ticket.expected ? reduced : ticket.expected];
    }
    assert.deepEqual([grade, payout], expected);
    assert.equal(grade, winning ? 1 : releasing ? 2 : 3);
    totalPayout += payout;
    settled.set(betId, { grade, payout: format(payout), transaction: row.transaction });
  }
  const payments = events(token, receipt, 'Transfer');
  assert.ok(payments.every(payment => isAddressEqual(payment.from, book.address) && isAddressEqual(payment.to, trace.bettor)));
  assert.equal(payments.reduce((sum, payment) => sum + payment.value, 0n), totalPayout);
}

console.log(JSON.stringify({ status: settled.size === tickets.size ? 'complete' : 'awaiting certified results and settlement',
  sportsbook: book.address, funding: trace.reserveFunding, openingReserve: format(opening),
  fixtures: [...fixtures].map(([id, { current }]) => ({ id: String(id), result: current.result, verified: certified.has(id) })),
  tickets: [...tickets].map(([id, row]) => ({ id: String(id), required: row.required, payoutAtPlacement: format(row.expected), settlement: settled.get(id) })),
}, null, 2));
