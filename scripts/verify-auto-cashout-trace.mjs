import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeFunctionData, formatUnits, isAddressEqual, parseEventLogs } from 'viem';
import deployment from '../deployments/football-auto-cashout.json' with { type: 'json' };
import { artifact, chain, publicClient as rpc } from './litvm.mjs';

const [path] = process.argv.slice(2);
if (!path) throw new Error('Pass a completed Auto Cashout trace manifest.');
const trace = JSON.parse(readFileSync(path));
const book = { address: deployment.address, abi: artifact('AutoCashoutSportsbook').abi };
const token = { address: deployment.currency, abi: artifact('ReserveZUSD').abi };
const fixtureId = BigInt(trace.fixtureId);
const id = BigInt(trace.id);
const stake = BigInt(trace.stake);
const threshold = BigInt(trace.threshold);

async function confirmed(hash, contract, functionName, sender) {
  const [transaction, receipt] = await Promise.all([rpc.getTransaction({ hash }), rpc.getTransactionReceipt({ hash })]);
  assert.equal(receipt.status, 'success');
  assert.ok(isAddressEqual(transaction.to, contract.address));
  if (sender) assert.ok(isAddressEqual(transaction.from, sender));
  const decoded = decodeFunctionData({ abi: contract.abi, data: transaction.input });
  assert.equal(decoded.functionName, functionName);
  return { receipt, args: decoded.args, sender: transaction.from };
}

function event(receipt, contract, eventName) {
  const [match, extra] = parseEventLogs({ abi: contract.abi, eventName, logs: receipt.logs
    .filter(log => isAddressEqual(log.address, contract.address)) });
  assert.ok(match && !extra, `Expected one ${eventName} event.`);
  return match.args;
}

assert.equal(await rpc.getChainId(), chain.id);
const tx = trace.transactions;
const funding = await confirmed(trace.deposit, book, 'depositReserve', deployment.treasury);
const initial = await confirmed(tx.initialQuote, book, 'publishPrices', deployment.publisher);
const approval = await confirmed(tx.approval, token, 'approve', trace.bettor);
const bet = await confirmed(tx.bet, book, 'placeSingles', trace.bettor);
const configured = await confirmed(tx.rule, book, 'setAutoCashout', trace.bettor);
const repriced = await confirmed(tx.changedQuote, book, 'publishPrices', deployment.publisher);
const execution = await confirmed(tx.execution, book, 'executeAutoCashout', trace.operator);
const steps = [funding, initial, approval, bet, configured, repriced, execution];
assert.ok(steps.every((step, i) => i === 0 || step.receipt.blockNumber > steps[i - 1].receipt.blockNumber));
assert.ok(isAddressEqual(approval.args[0], book.address));
assert.equal(approval.args[1], stake);
assert.deepEqual(bet.args, [[{ fixtureId, selection: 100, price: 2_000_000 }], stake, false]);
assert.equal(event(bet.receipt, book, 'BetPlaced').betId, id);
assert.deepEqual(initial.args, [fixtureId, [{ selection: 100, price: 2_000_000 }]]);
assert.deepEqual(repriced.args, [fixtureId, [{ selection: 100, price: 1_600_000 }]]);
assert.deepEqual(configured.args, [id, threshold, false]);
const revision = event(configured.receipt, book, 'AutoCashoutConfigured').revision;
assert.deepEqual(execution.args, [id, revision]);
const { value: reserve } = event(funding.receipt, book, 'ReserveDeposited');
const fundedTransfer = event(funding.receipt, token, 'Transfer');
assert.equal(fundedTransfer.value, reserve);
assert.ok(isAddressEqual(fundedTransfer.from, deployment.treasury) && isAddressEqual(fundedTransfer.to, book.address));
assert.equal(reserve, 30_000_000n);
const probabilityScale = 10n ** 27n;
const acceptedPrice = BigInt(bet.args[0][0].price);
const potential = stake * acceptedPrice / 1_000_000n;
const quote = price => {
  const probability = probabilityScale * 1_000_000n / BigInt(price);
  return (potential * probability / probabilityScale) * 9700n / 10_000n;
};
const before = quote(initial.args[1][0].price);
const payout = quote(repriced.args[1][0].price);
assert.ok(before > 0n && before < threshold);
assert.ok(payout >= threshold);
assert.deepEqual(event(execution.receipt, book, 'AutoCashoutExecuted'), { id, revision, amount: payout });
assert.deepEqual(event(execution.receipt, book, 'BetSettled'), { betId: id, grade: 4, payout });
const transfer = event(execution.receipt, token, 'Transfer');
assert.ok(isAddressEqual(transfer.from, book.address) && isAddressEqual(transfer.to, trace.bettor));
assert.equal(transfer.value, payout);
console.log({ fixture: trace.fixture, reserve: formatUnits(reserve, 6), threshold: formatUnits(threshold, 6),
  initialQuote: formatUnits(before, 6), paid: formatUnits(payout, 6), execution: tx.execution });
