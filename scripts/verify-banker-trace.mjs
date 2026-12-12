import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeFunctionData, formatUnits, isAddressEqual, parseAbi, parseEventLogs, zeroAddress } from 'viem';
import deployment from '../deployments/banker-sportsbook.json' with { type: 'json' };
import resolver from '../deployments/refresh/football-studio.json' with { type: 'json' };
import lossHelper from '../deployments/refresh/loss-settlement.json' with { type: 'json' };
import claimsHelper from '../deployments/refresh/win-claims.json' with { type: 'json' };
import gasSponsor from '../deployments/refresh/operator-gas.json' with { type: 'json' };
import registryAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';
import { publicClient as client } from './litvm.mjs';
import { fixtureArgs, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';

const manifest = process.argv[2] ?? new URL('../deployments/banker-system-trace.json', import.meta.url);
const trace = JSON.parse(await readFile(manifest, 'utf8'));
const market = { address: trace.sportsbook, abi: parseAbi([
  'function sports() view returns (address)',
  'function token() view returns (address)',
  'function publisher() view returns (address)',
  'function depositReserve(uint256 amount)',
  'function publishModeledPrices(uint64 fixtureId,(uint16 selection,uint32 price)[] offers,(uint16 home,uint16 away) goals)',
  'function placeSystemWithBankers((uint64 fixtureId,uint16 selection,uint32 price)[] legs,uint8 size,uint16 bankers,uint128 stake)',
  'function ticketDetails(uint256 id) view returns ((uint64 fixtureId,uint16 selection,uint32 price)[] legs,uint8 size,uint16[][] groups,uint16 bankers)',
  'function currentGrade(uint256 id) view returns (uint8 grade,uint256 payout)',
  'function settle(uint256 id)',
  'event ReserveDeposited(address indexed account,uint256 value)',
  'event PricesPublished(uint64 indexed fixtureId,uint256 count)',
  'event BetPlaced(uint256 indexed betId,address indexed bettor,uint256 stake,uint256 potentialReturn,uint256 legs)',
  'event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)',
]) };
const hub = { address: trace.registry, abi: [...registryAbi, ...parseAbi([
  'event FixtureCertified(uint256 indexed fixtureId,uint8 result,uint8 homeGoals,uint8 awayGoals,bytes32 indexed resolutionTx)',
])] };
const token = { address: trace.token, abi: parseAbi([
  'function claim()',
  'function approve(address spender,uint256 value)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
]) };
const loss = { address: lossHelper.address, abi: parseAbi(['function release(address sportsbook,uint256[] ids)']) };
const claims = { address: claimsHelper.address,
  abi: parseAbi(['function claimAcrossBooks((address sportsbook,uint256[] ids)[] books) returns (uint256 claimed)']) };
const unit = 1_000_000n;
const z = amount => formatUnits(amount, 6);
const addressMatches = (a, b) => Boolean(a && b && isAddressEqual(a, b));
const event = (contract, eventName) => contract.abi.find(item => item.type === 'event' && item.name === eventName);
const blockTime = async receipt => (await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp;
const events = (receipt, contract, eventName) => parseEventLogs({ abi: contract.abi, eventName,
  logs: receipt.logs.filter(log => addressMatches(log.address, contract.address)) }).map(log => log.args);

function singleEvent(receipt, contract, eventName) {
  const found = events(receipt, contract, eventName);
  assert.equal(found.length, 1, `Expected one ${eventName} event in ${receipt.transactionHash}`);
  return found[0];
}

async function transaction(hash, contract, method) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  assert.equal(receipt.status, 'success');
  assert.ok(addressMatches(tx.to, contract.address), `Wrong contract in ${hash}`);
  const call = decodeFunctionData({ abi: contract.abi, data: tx.input });
  assert.equal(call.functionName, method);
  return { tx, receipt, args: call.args };
}

async function openingReserve() {
  const [creation, deposit] = await Promise.all([
    client.getTransactionReceipt({ hash: trace.sportsbookDeployment }),
    transaction(trace.reserveFunding, market, 'depositReserve'),
  ]);
  assert.equal(creation.status, 'success');
  assert.ok(addressMatches(creation.contractAddress, market.address));
  const source = singleEvent(deposit.receipt, token, 'Transfer');
  const funding = singleEvent(deposit.receipt, market, 'ReserveDeposited');
  const amount = BigInt(trace.freeReserveAtFunding);
  assert.equal(deposit.args[0], amount);
  assert.equal(source.value, amount);
  assert.equal(funding.value, amount);
  assert.ok(addressMatches(source.from, deployment.treasury) && addressMatches(source.to, market.address) &&
    addressMatches(deposit.tx.from, funding.account) && addressMatches(funding.account, source.from));
  const to = deposit.receipt.blockNumber;
  let balance = 0n;
  for (let from = creation.blockNumber; from <= to; from += liteForgeMaxLogRange) {
    const end = from + liteForgeMaxLogRange - 1n;
    const range = { fromBlock: from, toBlock: end < to ? end : to };
    const [credits, debits, earlierTickets] = await Promise.all([
      client.getLogs({ ...range, address: token.address, event: event(token, 'Transfer'), args: { to: market.address } }),
      client.getLogs({ ...range, address: token.address, event: event(token, 'Transfer'), args: { from: market.address } }),
      client.getLogs({ ...range, address: market.address, event: event(market, 'BetPlaced') }),
    ]);
    assert.equal(earlierTickets.length, 0);
    for (const { args } of credits) balance += args.value;
    for (const { args } of debits) balance -= args.value;
  }
  assert.equal(balance, amount);
  return { block: to, balance };
}

async function checkFixture(row, publisher, fundedAt) {
  const id = BigInt(row.id);
  const [fixture, publication] = await Promise.all([
    client.readContract({ ...hub, functionName: 'fixture', args: [id] }),
    transaction(row.publication, market, 'publishModeledPrices'),
  ]);
  assert.deepEqual([fixture.eventId, fixture.kickoff, fixture.home, fixture.away],
    [BigInt(row.eventId), BigInt(row.kickoff), row.home, row.away]);
  assert.ok(addressMatches(publication.tx.from, publisher));
  assert.equal(publication.args[0], id);
  assert.ok(publication.receipt.blockNumber > fundedAt && await blockTime(publication.receipt) < fixture.kickoff - 300n);
  assert.deepEqual(singleEvent(publication.receipt, market, 'PricesPublished'),
    { fixtureId: id, count: BigInt(publication.args[1].length) });
  return { ...row, id, fixture, quoteBlock: publication.receipt.blockNumber,
    prices: new Map(publication.args[1].map(offer => [offer.selection, offer.price])) };
}

function returnFor(stake, [banker, first, second]) {
  const share = stake / 2n;
  const apply = (amount, ordinary) => amount * BigInt(banker) / unit * BigInt(ordinary) / unit;
  return apply(share + stake % 2n, first) + apply(share, second);
}

function resultPrice({ result, homeGoals, awayGoals }, { selection, price }) {
  if (result === 2) return unit;
  assert.equal(result, 1);
  const outcome = homeGoals > awayGoals ? 100 : homeGoals === awayGoals ? 101 : 102;
  const goals = homeGoals + awayGoals;
  const won = selection < 200 ? selection === outcome : selection === 203 ? goals >= 3 : goals < 3;
  return won ? BigInt(price) : 0n;
}

async function verifyVerdict(gl, row, resolution, signer, earliest) {
  const { fixture, id } = row;
  const relay = await transaction(resolution.certification, hub, 'certifyFixture');
  assert.ok(addressMatches(relay.tx.from, signer));
  assert.equal(fixture.resolutionTx, resolution.studio);
  const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
  assert.deepEqual(relay.args, [id, rules, fixture.result, fixture.homeGoals, fixture.awayGoals, resolution.studio]);
  assert.deepEqual(singleEvent(relay.receipt, hub, 'FixtureCertified'), {
    fixtureId: id, result: fixture.result, homeGoals: fixture.homeGoals, awayGoals: fixture.awayGoals, resolutionTx: resolution.studio,
  });
  const [receipt, timestamp] = await Promise.all([gl.getTransaction({ hash: resolution.studio }), blockTime(relay.receipt)]);
  assert.deepEqual(await verifiedScore(gl, trace.resolver, fixtureArgs(hub.address, id, fixture), receipt),
    [fixture.result, fixture.homeGoals, fixture.awayGoals]);
  assert.ok(timestamp >= fixture.kickoff + earliest);
  const deadline = receipt.consensus_history?.latestDecision?.appealDeadline;
  if (/^\d+$/.test(String(deadline))) assert.ok(timestamp >= BigInt(deadline));
  return relay.receipt;
}

assert.equal(await client.getChainId(), trace.liteForgeChainId);
assert.equal(trace.liteForgeChainId, deployment.chainId);
assert.equal(trace.studioChainId, resolver.chainId);
assert.equal(trace.sportsbookDeployment, deployment.tx);
assert.ok(addressMatches(market.address, deployment.address) && addressMatches(hub.address, deployment.registry) &&
  addressMatches(token.address, deployment.currency) && addressMatches(trace.resolver, resolver.resolver.address));
const [sports, currency, publisher, funded] = await Promise.all([
  client.readContract({ ...market, functionName: 'sports' }), client.readContract({ ...market, functionName: 'token' }),
  client.readContract({ ...market, functionName: 'publisher' }), openingReserve(),
]);
assert.ok(addressMatches(sports, hub.address) && addressMatches(currency, token.address) && addressMatches(publisher, deployment.publisher));
assert.equal(trace.fixtures.length, 3);
const fixtures = await Promise.all(trace.fixtures.map(row => checkFixture(row, publisher, funded.block)));
assert.ok(fixtures[0].id < fixtures[1].id && fixtures[1].id < fixtures[2].id);

const [faucet, approval] = await Promise.all([
  transaction(trace.faucetClaim, token, 'claim'), transaction(trace.stakeApproval, token, 'approve'),
]);
assert.ok(addressMatches(faucet.tx.from, trace.bettor) && addressMatches(approval.tx.from, trace.bettor));
const mint = singleEvent(faucet.receipt, token, 'Transfer');
assert.ok(addressMatches(mint.from, zeroAddress) && addressMatches(mint.to, trace.bettor));
assert.equal(mint.value, 1_000_000_000n);
assert.ok(addressMatches(approval.args[0], market.address));
const stakes = trace.placements.reduce((total, row) => total + BigInt(row.stake), 0n);
assert.equal(approval.args[1], stakes);
assert.ok(faucet.receipt.blockNumber < approval.receipt.blockNumber);

assert.equal(trace.placements.length, 6);
const tickets = [];
for (const [index, placement] of trace.placements.entries()) {
  const id = BigInt(placement.id);
  assert.equal(id, BigInt(index + 1));
  const { tx, receipt, args: [legs, size, bankers, stake] } =
    await transaction(placement.transaction, market, 'placeSystemWithBankers');
  assert.ok(addressMatches(tx.from, trace.bettor));
  assert.deepEqual([size, bankers, stake, legs], [2, 1, BigInt(placement.stake),
    placement.legs.map(leg => ({ ...leg, fixtureId: BigInt(leg.fixtureId) }))]);
  assert.deepEqual([size, bankers], [placement.size, placement.bankers]);
  assert.deepEqual(legs.map(({ selection }) => selection), [100 + Math.floor(index / 2), index % 2 ? 213 : 203, index % 2 ? 213 : 203]);
  const placedAt = await blockTime(receipt);
  assert.ok(receipt.blockNumber > approval.receipt.blockNumber);
  for (const [i, leg] of legs.entries()) {
    const fixture = fixtures[i];
    assert.equal(leg.fixtureId, fixture.id);
    assert.equal(leg.price, fixture.prices.get(leg.selection));
    assert.ok(receipt.blockNumber > fixture.quoteBlock && placedAt < fixture.fixture.kickoff - 300n);
  }
  const accepted = singleEvent(receipt, market, 'BetPlaced');
  const payment = singleEvent(receipt, token, 'Transfer');
  assert.ok(addressMatches(accepted.bettor, trace.bettor) && addressMatches(payment.from, trace.bettor) &&
    addressMatches(payment.to, market.address));
  assert.deepEqual([accepted.betId, accepted.stake, accepted.legs, payment.value], [id, stake, 3n, stake]);
  assert.equal(accepted.potentialReturn, returnFor(stake, legs.map(leg => leg.price)));
  assert.equal(accepted.potentialReturn, BigInt(placement.potentialReturn));
  assert.deepEqual(await client.readContract({ ...market, functionName: 'ticketDetails', args: [id] }), [legs, size, [[], [], []], bankers]);
  tickets.push({ id, legs, stake, potential: accepted.potentialReturn });
}

const certifiedAt = new Map();
if (trace.resolutions?.length) {
  const [gl, signer, earliest] = await Promise.all([
    studio(), client.readContract({ ...hub, functionName: 'settlementSigner' }), client.readContract({ ...hub, functionName: 'EARLIEST_RESULT' }),
  ]);
  for (const resolution of trace.resolutions) {
    const row = fixtures.find(fixture => fixture.id === BigInt(resolution.id));
    assert.ok(row && !certifiedAt.has(row.id));
    certifiedAt.set(row.id, await verifyVerdict(gl, row, resolution, signer, earliest));
  }
}

const settlements = new Map();
for (const entry of trace.settlements ?? []) {
  const target = entry.method === 'release' ? loss : entry.method === 'claimAcrossBooks' ? claims : market;
  assert.ok(['release', 'claimAcrossBooks', 'settle'].includes(entry.method));
  const { tx, receipt, args } = await transaction(entry.transaction, target, entry.method);
  const settled = events(receipt, market, 'BetSettled');
  assert.ok(settled.length > 0);
  if (entry.method === 'release') {
    assert.ok(addressMatches(args[0], market.address));
    const operator = gasSponsor.operators.find(({ role }) => role === 'reserve and cashout');
    assert.ok(addressMatches(tx.from, operator.wallet), 'Expected the hosted reserve operator');
    assert.ok(settled.every(ticket => args[1].includes(ticket.betId) && ticket.grade === 2));
  } else {
    assert.ok(addressMatches(tx.from, trace.bettor));
    if (entry.method === 'claimAcrossBooks') {
      assert.equal(args[0].length, 1);
      assert.ok(addressMatches(args[0][0].sportsbook, market.address));
      assert.ok(settled.every(ticket => args[0][0].ids.includes(ticket.betId) && ticket.grade === 1));
    } else {
      assert.equal(settled.length, 1);
      assert.equal(args[0], settled[0].betId);
      assert.equal(settled[0].grade, 3);
    }
  }
  const transfers = events(receipt, token, 'Transfer');
  assert.equal(transfers.length, settled.filter(ticket => ticket.payout > 0n).length);
  assert.ok(transfers.every(({ from, to }) => addressMatches(from, market.address) && addressMatches(to, trace.bettor)));
  assert.deepEqual(transfers.map(transfer => transfer.value).sort(), settled.map(ticket => ticket.payout).filter(value => value > 0n).sort());
  for (const settledTicket of settled) {
    const { betId, grade, payout } = settledTicket;
    const ticket = tickets.find(row => row.id === betId);
    assert.ok(ticket && !settlements.has(betId));
    const prices = fixtures.map((row, i) => {
      const verdict = certifiedAt.get(row.id);
      if (!verdict || verdict.blockNumber > receipt.blockNumber ||
        (verdict.blockNumber === receipt.blockNumber && verdict.transactionIndex >= receipt.transactionIndex)) return null;
      return resultPrice(row.fixture, ticket.legs[i]);
    });
    const lost = prices[0] === 0n || (prices[1] === 0n && prices[2] === 0n);
    assert.ok(lost || prices.every(price => price !== null), 'Missing a certified outcome at settlement');
    const expected = lost ? 0n : returnFor(ticket.stake, prices);
    const expectedGrade = expected === 0n ? 2 : prices.some(price => price > unit) ? 1 : 3;
    assert.deepEqual([grade, payout], [expectedGrade, expected]);
    assert.deepEqual(await client.readContract({ ...market, functionName: 'currentGrade', args: [betId] }), [grade, payout]);
    settlements.set(betId, { grade, payout: z(payout), transaction: entry.transaction });
  }
}

const complete = certifiedAt.size === fixtures.length && settlements.size === tickets.length;
if (complete) {
  const grades = [...settlements.values()].map(row => row.grade);
  assert.ok(grades.includes(1) && grades.includes(2), 'Expected won and lost Banker tickets in the complete audit');
}
console.log(JSON.stringify({
  status: complete ? 'complete' : 'awaiting remaining certified scores or settlement receipts',
  sportsbook: market.address, reserveFunding: trace.reserveFunding, openingFreeReserve: z(funded.balance),
  fixtures: fixtures.map(row => ({ id: String(row.id), match: `${row.home} vs ${row.away}`,
    result: row.fixture.result, certificationVerified: certifiedAt.has(row.id) })),
  tickets: tickets.map(row => ({ id: String(row.id), stake: z(row.stake), potentialReturn: z(row.potential),
    settlement: settlements.get(row.id) })),
}, null, 2));
