import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeFunctionData, formatUnits, isAddressEqual, parseAbi, parseAbiItem, parseEventLogs, zeroAddress } from 'viem';
import halfTimeResolverDeployment from '../deployments/football-half-time-studio.json' with { type: 'json' };
import lossDeployment from '../deployments/loss-settlement.json' with { type: 'json' };
import multiBookClaimsDeployment from '../deployments/multi-book-win-claims.json' with { type: 'json' };
import winClaimsDeployment from '../deployments/win-claims.json' with { type: 'json' };
import registryAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';
import { halfTimeResultsAbi, verifiedHalfTimeScore, verifyHalfTimeCertificate } from './football-half-time.mjs';
import { settlementTarget } from './automatic-settlement.mjs';
import { publicClient as litvm } from './litvm.mjs';
import { fixtureArgs, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';

if (!process.argv[2]) throw new Error('Usage: node scripts/verify-testnet-trace.mjs <manifest.json>');
const trace = JSON.parse(await readFile(process.argv[2], 'utf8'));
const marketBase = new Map([[undefined, 100], ['half-time-result', 800], ['second-half-result', 1500]]).get(trace.market);
assert.ok(marketBase, 'Unsupported market in testnet trace');
const periodMarket = marketBase !== 100;
const book = {
  address: trace.sportsbook,
  abi: parseAbi([
    'function sports() view returns (address)',
    'function halfTimeResults() view returns (address)',
    'function token() view returns (address)',
    'function freeReserve() view returns (uint256)',
    'function publisher() view returns (address)',
    'function depositReserve(uint256 amount)',
    'function placeSingles((uint64 fixtureId,uint16 selection,uint32 price)[] legs,uint128 amount,bool splitTotal)',
    'function publishModeledPrices(uint64 fixtureId,(uint16 selection,uint32 price)[] offers,(uint16 home,uint16 away) goals)',
    'function publishLivePrices(uint64 fixtureId,uint64 observedAt,uint16 elapsed,uint8 homeGoals,uint8 awayGoals,(uint16 selection,uint32 price)[] offers,(uint16 home,uint16 away) remainingGoals)',
    'function settle(uint256 id)',
    'function currentGrade(uint256 id) view returns (uint8 grade,uint256 payout)',
    'event ReserveDeposited(address indexed account,uint256 value)',
    'event BetPlaced(uint256 indexed betId,address indexed bettor,uint256 stake,uint256 potentialReturn,uint256 legs)',
    'event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)',
    'event LivePricesPublished(uint64 indexed fixtureId,uint64 observedAt,uint16 elapsed,uint8 homeGoals,uint8 awayGoals)',
  ]),
};
const hub = { address: trace.registry, abi: registryAbi };
const lossSettlement = { address: lossDeployment.address, abi: parseAbi(['function release(address sportsbook,uint256[] ids)']) };
const winClaims = { address: winClaimsDeployment.address, abi: parseAbi(['function claimWins(address sportsbook,uint256[] ids) returns (uint256 claimed)']) };
const multiBookClaims = { address: multiBookClaimsDeployment.address,
  abi: parseAbi(['function claimAcrossBooks((address sportsbook,uint256[] ids)[] books) returns (uint256 claimed)']) };
const halfTimeResultsDeployment = settlementTarget(trace.registry)?.halves;
if (periodMarket) assert.ok(halfTimeResultsDeployment, 'Unrecognized period settlement registry');
const halfTimeResults = { address: halfTimeResultsDeployment?.address, abi: halfTimeResultsAbi };
const certified = parseAbiItem('event FixtureCertified(uint256 indexed fixtureId,uint8 result,uint8 homeGoals,uint8 awayGoals,bytes32 indexed resolutionTx)');
const transfer = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
const token = { address: trace.token, abi: [transfer, ...parseAbi([
  'function claim()',
  'function approve(address spender,uint256 value) returns (bool)',
  'event FaucetClaimed(address indexed wallet,uint256 amount,uint256 nextClaim)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
])] };
const id = BigInt(trace.fixtureId);
const amount = value => formatUnits(value, 6);
const utc = value => new Date(Number(value) * 1000).toISOString();

function getEvent(receipt, contract, eventName) {
  const logs = parseEventLogs({ abi: contract.abi, eventName, logs: receipt.logs.filter(log => isAddressEqual(log.address, contract.address)) });
  assert.equal(logs.length, 1, `Expected one ${eventName} event in ${receipt.transactionHash}`);
  return logs[0].args;
}

async function transaction(hash, contract, method) {
  const [tx, receipt] = await Promise.all([litvm.getTransaction({ hash }), litvm.getTransactionReceipt({ hash })]);
  assert.equal(receipt.status, 'success');
  assert.ok(tx.to && isAddressEqual(tx.to, contract.address));
  const call = decodeFunctionData({ abi: contract.abi, data: tx.input });
  assert.equal(call.functionName, method);
  return { tx, receipt, args: call.args };
}

async function verifyReserve() {
  const deployment = await litvm.getTransactionReceipt({ hash: trace.sportsbookDeployment });
  assert.equal(deployment.status, 'success');
  assert.ok(deployment.contractAddress && isAddressEqual(deployment.contractAddress, book.address));
  const { tx, receipt, args: [deposited] } = await transaction(trace.reserveFunding, book, 'depositReserve');
  const { account, value } = getEvent(receipt, book, 'ReserveDeposited');
  const { from, to, value: received } = getEvent(receipt, token, 'Transfer');
  assert.ok(isAddressEqual(account, tx.from) && isAddressEqual(from, account) && isAddressEqual(to, book.address));
  assert.equal(received, deposited);
  assert.equal(value, deposited);

  // The public node prunes historic state. Reconstruct the opening balance from event receipts.
  const toBlock = receipt.blockNumber;
  assert.ok(toBlock >= deployment.blockNumber);
  const sum = logs => logs.reduce((total, log) => total + log.args.value, 0n);
  let freeReserve = 0n;
  for (let fromBlock = deployment.blockNumber; fromBlock <= toBlock; fromBlock += liteForgeMaxLogRange) {
    const limit = fromBlock + liteForgeMaxLogRange - 1n;
    const range = { fromBlock, toBlock: limit < toBlock ? limit : toBlock };
    const [credits, debits, tickets] = await Promise.all([
      litvm.getLogs({ address: token.address, event: transfer, args: { to: book.address }, ...range }),
      litvm.getLogs({ address: token.address, event: transfer, args: { from: book.address }, ...range }),
      litvm.getLogs({ address: book.address, event: book.abi.find(item => item.name === 'BetPlaced'), ...range }),
    ]);
    assert.equal(tickets.length, 0, 'Funding block must predate all ticket liabilities');
    freeReserve += sum(credits) - sum(debits);
  }
  assert.equal(freeReserve, BigInt(trace.freeReserveAtFunding));
  return { transaction: receipt.transactionHash, block: String(toBlock), freeReserve: amount(freeReserve) };
}

async function verifyLiveQuote(fixture, funded) {
  const { tx, receipt, args: [fixtureId, observedAt, elapsed, homeGoals, awayGoals, offers] } =
    await transaction(trace.inPlayQuote, book, 'publishLivePrices');
  const publisher = await litvm.readContract({ ...book, functionName: 'publisher' });
  assert.ok(isAddressEqual(tx.from, publisher));
  assert.equal(fixtureId, id);
  assert.ok(receipt.blockNumber > BigInt(funded.block));
  assert.deepEqual(getEvent(receipt, book, 'LivePricesPublished'), { fixtureId, observedAt, elapsed, homeGoals, awayGoals });
  const { timestamp } = await litvm.getBlock({ blockNumber: receipt.blockNumber });
  const freshnessCutoff = observedAt + 45n;
  const clockCutoff = observedAt + 5400n - BigInt(elapsed);
  const expires = freshnessCutoff < clockCutoff ? freshnessCutoff : clockCutoff;
  assert.ok(observedAt >= fixture.kickoff && observedAt <= timestamp && timestamp < expires);
  assert.ok(BigInt(elapsed) <= observedAt - fixture.kickoff + 30n);
  return { block: receipt.blockNumber, timestamp, expires, offers, elapsed, homeGoals, awayGoals };
}

async function verifyPrematchPrices(fixture) {
  const { tx, receipt, args: [fixtureId, offers, goals] } = await transaction(trace.pricePublication, book, 'publishModeledPrices');
  const publisher = await litvm.readContract({ ...book, functionName: 'publisher' });
  const { timestamp } = await litvm.getBlock({ blockNumber: receipt.blockNumber });
  assert.ok(isAddressEqual(tx.from, publisher) && fixtureId === id && timestamp < fixture.kickoff - 300n);
  assert.ok(goals.home >= 50 && goals.away >= 50);
  return { block: receipt.blockNumber, offers, timestamp };
}

async function verifyPlacement(placement, fixture, funded, market) {
  const { tx, receipt, args: [legs, stake, split] } = await transaction(placement.transaction, book, 'placeSingles');
  assert.ok(isAddressEqual(tx.from, trace.bettor));
  assert.equal(split, false);
  assert.equal(legs.length, 1);
  assert.equal(legs[0].fixtureId, id);
  assert.equal(legs[0].selection, placement.selection);
  if (periodMarket) {
    assert.ok(placement.selection >= marketBase && placement.selection <= marketBase + 2, 'Expected the selected period result');
    assert.equal(legs[0].price, placement.price);
  }
  const paid = getEvent(receipt, token, 'Transfer');
  const placed = getEvent(receipt, book, 'BetPlaced');
  assert.ok(isAddressEqual(paid.from, trace.bettor) && isAddressEqual(paid.to, book.address));
  assert.ok(isAddressEqual(placed.bettor, trace.bettor));
  assert.equal(placed.betId, BigInt(placement.id));
  assert.equal(paid.value, stake);
  assert.equal(placed.stake, stake);
  assert.equal(placed.potentialReturn, stake * BigInt(legs[0].price) / 1_000_000n);
  assert.ok(receipt.blockNumber > BigInt(funded.block));
  const { timestamp } = await litvm.getBlock({ blockNumber: receipt.blockNumber });
  const cutoff = market?.expires ?? (fixture.kickoff - 300n);
  assert.ok(timestamp < cutoff, 'The ticket was placed before betting closed');
  if (market) {
    assert.ok(receipt.blockNumber > market.block && timestamp >= market.timestamp, 'The price was published before placement');
    assert.equal(legs[0].price, market.offers.find(offer => offer.selection === placement.selection)?.price);
  }
  return { ...placement, block: String(receipt.blockNumber), placedAt: utc(timestamp),
    stake: amount(stake), potentialReturn: amount(placed.potentialReturn) };
}

async function verifyBettorFunding(placements) {
  const [faucet, approval] = await Promise.all([
    transaction(trace.faucetClaim, token, 'claim'),
    transaction(trace.stakeApproval, token, 'approve'),
  ]);
  assert.ok(isAddressEqual(faucet.tx.from, trace.bettor) && isAddressEqual(approval.tx.from, trace.bettor));
  const minted = getEvent(faucet.receipt, token, 'Transfer');
  const claimed = getEvent(faucet.receipt, token, 'FaucetClaimed');
  assert.ok(isAddressEqual(minted.from, zeroAddress) && isAddressEqual(minted.to, trace.bettor) && isAddressEqual(claimed.wallet, trace.bettor));
  assert.equal(minted.value, 1_000_000_000n);
  assert.equal(claimed.amount, minted.value);
  const { timestamp } = await litvm.getBlock({ blockNumber: faucet.receipt.blockNumber });
  assert.equal(claimed.nextClaim, timestamp + 259200n);
  const approved = getEvent(approval.receipt, token, 'Approval');
  assert.ok(isAddressEqual(approved.owner, trace.bettor) && isAddressEqual(approved.spender, book.address));
  assert.equal(approved.value, approval.args[1]);
  assert.ok(isAddressEqual(approval.args[0], book.address) && faucet.receipt.blockNumber <= approval.receipt.blockNumber &&
    placements.every(placement => BigInt(placement.block) > approval.receipt.blockNumber));
  return { faucet: faucet.receipt.transactionHash, claimed: amount(claimed.amount), approval: approval.receipt.transactionHash };
}

async function verifyCompletion(fixture, placements) {
  const { certification, claim, claimMethod, ticketId, refunds, lossReleases, halfTime } = trace.completion;
  const [rules, signer, earliestResult] = await Promise.all([
    litvm.readContract({ ...hub, functionName: 'fixtureHash', args: [id] }),
    litvm.readContract({ ...hub, functionName: 'settlementSigner' }),
    litvm.readContract({ ...hub, functionName: 'EARLIEST_RESULT' }),
  ]);
  const relay = await transaction(certification, hub, 'certifyFixture');
  const [fixtureId, certifiedRules, result, home, away, studioHash] = relay.args;
  assert.ok(isAddressEqual(relay.tx.from, signer));
  assert.equal(fixtureId, id);
  assert.equal(certifiedRules, rules);
  assert.equal(studioHash, fixture.resolutionTx);
  assert.equal(result, refunds ? 2 : 1, 'The recorded claim type must match the certified result');
  assert.deepEqual([result, home, away], [fixture.result, fixture.homeGoals, fixture.awayGoals]);
  assert.deepEqual(getEvent(relay.receipt, { address: hub.address, abi: [certified] }, 'FixtureCertified'),
    { fixtureId: id, result, homeGoals: home, awayGoals: away, resolutionTx: studioHash });
  assert.ok(placements.every(placement => BigInt(placement.block) < relay.receipt.blockNumber));
  const { timestamp } = await litvm.getBlock({ blockNumber: relay.receipt.blockNumber });
  assert.ok(timestamp >= fixture.kickoff + earliestResult);
  const client = await studio();
  assert.equal(trace.studioChainId, 61997);
  const receipt = await client.getTransaction({ hash: studioHash });
  assert.deepEqual(await verifiedScore(client, trace.resolver, fixtureArgs(hub.address, id, fixture), receipt), [result, home, away]);
  const deadline = receipt.consensus_history?.latestDecision?.appealDeadline;
  const appealDeadline = /^\d+$/.test(String(deadline)) ? BigInt(deadline) : 0n;
  assert.ok(timestamp >= appealDeadline, 'LitVM certification must follow the Studio appeal window');

  const claimProof = { studio: studioHash, finalization: receipt.statusName,
    ...(appealDeadline > 0n ? { studioAppealDeadline: utc(appealDeadline) } : {}),
    certification, certifiedAt: utc(timestamp), certificationBlock: String(relay.receipt.blockNumber) };
  if (refunds) {
    assert.equal(halfTime, undefined, 'A voided fixture settles from the regulation certificate');
    assert.deepEqual(refunds.map(refund => refund.ticketId).toSorted(), placements.map(placement => placement.id).toSorted());
    const verifiedRefunds = [];
    for (const refund of refunds) {
      verifiedRefunds.push(await verifyClaim(refund, placements, relay.receipt.blockNumber, 3));
    }
    return { ...claimProof, result: 'void', refunds: verifiedRefunds };
  }

  assert.equal(Boolean(halfTime), periodMarket, 'Period bets require a half-time certificate');
  const period = halfTime ? await verifyHalfTime(halfTime, fixture, rules, signer, relay.receipt, client) : undefined;
  const secondHalf = marketBase === 1500 ? [home - period.score[0], away - period.score[1]] : undefined;
  const [gradeHome, gradeAway] = secondHalf ?? period?.score ?? [home, away];
  const settlementBlock = period ? BigInt(period.certificationBlock) : relay.receipt.blockNumber;
  const winner = placements.find(placement => placement.id === ticketId);
  assert.equal(winner?.selection, marketBase + (gradeHome > gradeAway ? 0 : gradeHome === gradeAway ? 1 : 2));
  return { ...claimProof, result: 'full time', score: [home, away],
    ...(period ? { halfTime: period } : {}), ...(secondHalf ? { secondHalf } : {}),
    ...await verifyClaim({ claim, claimMethod, ticketId }, placements, settlementBlock, 1),
    ...(lossReleases ? { lossReleases: await verifyLossReleases(lossReleases, placements.filter(ticket => ticket.id !== ticketId),
      settlementBlock) } : {}) };
}

async function verifyHalfTime({ studio: studioHash, certification }, fixture, rules, signer, regulation, client) {
  assert.equal(halfTimeResolverDeployment.chainId, trace.studioChainId);
  const [receipt, decision] = await Promise.all([
    litvm.getTransactionReceipt({ hash: certification }),
    client.getTransaction({ hash: studioHash }),
  ]);
  const scores = await verifiedHalfTimeScore(client, halfTimeResolverDeployment.resolver.address, fixtureArgs(hub.address, id, fixture), decision);
  assert.deepEqual(scores.regulation, [fixture.homeGoals, fixture.awayGoals]);
  assert.ok(receipt.blockNumber > regulation.blockNumber || receipt.blockNumber === regulation.blockNumber &&
    receipt.transactionIndex > regulation.transactionIndex, 'Half time must be certified after regulation');
  await verifyHalfTimeCertificate(litvm, halfTimeResults, receipt, signer, [id, rules, ...scores.halfTime, ...scores.regulation, studioHash], fixture.resolutionTx);
  const { timestamp } = await litvm.getBlock({ blockNumber: receipt.blockNumber });
  const deadline = decision.consensus_history?.latestDecision?.appealDeadline;
  const appealDeadline = /^\d+$/.test(String(deadline)) ? BigInt(deadline) : 0n;
  assert.ok(timestamp >= appealDeadline, 'Half-time certification must follow the Studio appeal window');
  return { studio: studioHash, finalization: decision.statusName, certification, certifiedAt: utc(timestamp),
    certificationBlock: String(receipt.blockNumber), score: scores.halfTime };
}

async function verifyLossReleases(hashes, losingTickets, certificationBlock) {
  assert.equal(lossDeployment.chainId, trace.liteForgeChainId);
  const remaining = new Map(losingTickets.map(ticket => [BigInt(ticket.id), ticket]));
  const releases = [];
  for (const hash of hashes) {
    const { receipt, args: [address, ids] } = await transaction(hash, lossSettlement, 'release');
    assert.ok(isAddressEqual(address, book.address));
    assert.ok(receipt.blockNumber > certificationBlock);
    const transfers = parseEventLogs({ abi: token.abi, eventName: 'Transfer',
      logs: receipt.logs.filter(log => isAddressEqual(log.address, token.address)) });
    assert.equal(transfers.length, 0, 'Losing stakes must stay in the sportsbook');
    const settled = parseEventLogs({ abi: book.abi, eventName: 'BetSettled',
      logs: receipt.logs.filter(log => isAddressEqual(log.address, book.address)) });
    const released = [];
    for (const { args } of settled) {
      assert.ok(ids.includes(args.betId));
      assert.deepEqual([args.grade, args.payout], [2, 0n]);
      const before = remaining.get(args.betId);
      if (!before) continue;
      assert.deepEqual(await litvm.readContract({ ...book, functionName: 'currentGrade', args: [args.betId] }), [2, 0n]);
      released.push({ ticketId: before.id, stakeRetained: before.stake, liabilityReleased: before.potentialReturn });
      remaining.delete(args.betId);
    }
    assert.ok(released.length > 0, 'Expected a released ticket in every listed transaction');
    releases.push({ transaction: hash, tickets: released });
  }
  assert.equal(remaining.size, 0, 'Every losing test ticket must be released');
  return releases;
}

async function verifyClaim({ claim, claimMethod = 'settle', ticketId }, placements, certificationBlock, grade) {
  const batch = { claimWins: winClaims, claimAcrossBooks: multiBookClaims }[claimMethod];
  assert.ok(claimMethod === 'settle' || batch && grade === 1);
  const payout = await transaction(claim, batch ?? book, claimMethod);
  assert.ok(isAddressEqual(payout.tx.from, trace.bettor));
  if (claimMethod === 'claimAcrossBooks') {
    assert.equal(multiBookClaimsDeployment.chainId, trace.liteForgeChainId);
    const [single, extra] = payout.args[0];
    assert.ok(single && !extra && isAddressEqual(single.sportsbook, book.address));
    assert.deepEqual(single.ids, [BigInt(ticketId)]);
  } else if (claimMethod === 'claimWins') {
    assert.equal(winClaimsDeployment.chainId, trace.liteForgeChainId);
    assert.ok(isAddressEqual(payout.args[0], book.address));
    assert.deepEqual(payout.args[1], [BigInt(ticketId)]);
  } else {
    assert.equal(payout.args[0], BigInt(ticketId));
  }
  assert.ok(payout.receipt.blockNumber > certificationBlock);
  const paid = getEvent(payout.receipt, token, 'Transfer');
  const settled = getEvent(payout.receipt, book, 'BetSettled');
  const ticket = placements.find(placement => placement.id === ticketId);
  assert.ok(ticket && isAddressEqual(paid.from, book.address) && isAddressEqual(paid.to, trace.bettor));
  assert.equal(settled.betId, BigInt(ticketId));
  assert.equal(settled.grade, grade);
  assert.equal(paid.value, settled.payout);
  assert.equal(amount(paid.value), grade === 3 ? ticket.stake : ticket.potentialReturn);
  assert.deepEqual(await litvm.readContract({ ...book, functionName: 'currentGrade', args: [BigInt(ticketId)] }), [grade, paid.value]);
  const claimBlock = await litvm.getBlock({ blockNumber: payout.receipt.blockNumber });
  return { claim, claimMethod, claimedAt: utc(claimBlock.timestamp), claimBlock: String(claimBlock.number), ticketId, payout: amount(paid.value) };
}

const chainId = await litvm.getChainId();
assert.equal(chainId, trace.liteForgeChainId);
assert.equal(chainId, 4441);
const [registry, currency, fixture, funded, currentFreeReserve] = await Promise.all([
  litvm.readContract({ ...book, functionName: 'sports' }),
  litvm.readContract({ ...book, functionName: 'token' }),
  litvm.readContract({ ...hub, functionName: 'fixture', args: [id] }),
  verifyReserve(),
  litvm.readContract({ ...book, functionName: 'freeReserve' }),
]);
assert.ok(isAddressEqual(registry, hub.address) && isAddressEqual(currency, token.address));
assert.equal(fixture.eventId, BigInt(trace.eventId));
assert.equal(fixture.kickoff, BigInt(trace.kickoff));
if (periodMarket) {
  assert.equal(halfTimeResultsDeployment.chainId, chainId);
  assert.ok(isAddressEqual(halfTimeResultsDeployment.registry, hub.address));
  const reference = await litvm.readContract({ ...book, functionName: 'halfTimeResults' });
  assert.ok(isAddressEqual(reference, halfTimeResults.address));
  assert.equal(trace.inPlayQuote, undefined, 'Period prices are published before kickoff');
}
const live = trace.inPlayQuote ? await verifyLiveQuote(fixture, funded) : undefined;
const preMatch = trace.pricePublication ? await verifyPrematchPrices(fixture) : undefined;
const placements = await Promise.all(trace.placements.map(placement => verifyPlacement(placement, fixture, funded, live ?? preMatch)));
const bettorFunding = trace.faucetClaim && trace.stakeApproval ? await verifyBettorFunding(placements) : undefined;
const completion = trace.completion ? await verifyCompletion(fixture, placements) : undefined;
console.log(JSON.stringify({ fixture: `${fixture.home} vs ${fixture.away}`, funded, currentFreeReserve: amount(currentFreeReserve),
  preMatchPublication: preMatch && { transaction: trace.pricePublication, publishedAt: utc(preMatch.timestamp), offers: preMatch.offers.length },
  inPlayQuote: live && { transaction: trace.inPlayQuote, publishedAt: utc(live.timestamp), expiresAt: utc(live.expires),
    elapsedSeconds: live.elapsed, score: [live.homeGoals, live.awayGoals], offers: live.offers.length },
  bettorFunding, placements, status: completion ? 'complete' : fixture.result ? 'awaiting claim evidence' : 'awaiting finalized result', completion }, null, 2));
