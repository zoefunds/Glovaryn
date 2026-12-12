import assert from 'node:assert/strict';
import test from 'node:test';
import { abi } from 'genlayer-js';
import { ContractFunctionRevertedError, NonceTooLowError } from 'viem';
import earlierBook from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import periodBook from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalvesBook from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import vercel from '../vercel.json' with { type: 'json' };
import { addPeriodMarkets, addModeledMarkets, decimalPrice, inferGoalModel, readListedOdds } from '../scripts/price-feed.mjs';
import { isStagedPeriodCheckpoint, sendFixtureTransaction, summaryPriceUpdate } from '../scripts/fixture-pricing.mjs';
import { handOffPriceCheck, handOffSettlement, priceCheckpointMessages, recoverFirstHalf, recoverFootballSettlement, scheduleFirstHalf, settlementTopic, stagedPeriodPriceMessages } from '../scripts/settlement-queue.mjs';
import { corroborateInPlayScore, modelInPlayPrices } from '../scripts/in-play-prices.mjs';
import { earlierPriceOperators, footballBookActive, liveAddressForRegistry } from '../scripts/in-play-operator.mjs';
import { inPlayObservations } from '../scripts/in-play-publisher.mjs';
import { handOffInPlaySlot, inPlaySeedSlots, pricingTopic, validInPlaySlot } from '../scripts/price-queue.mjs';
import { confirmedFootballResult, footballResultHint } from '../scripts/final-score-feed.mjs';
import { footballHub, hub, scoreCheckInterval, settlementTarget, timeUntilVoidCanResolve } from '../scripts/automatic-settlement.mjs';
import { halfTimeMethod, halfTimeView, verifiedHalfTimeScore } from '../scripts/football-half-time.mjs';
import { discoverResolution, submitHostedResolution, verifiedScore } from '../scripts/settlement-core.mjs';
import { readWorkerRelease, workerDestination } from '../scripts/worker-release.mjs';

const raw = {
  provider: { id: '100' },
  moneyline: { home: { close: { odds: '+135' } }, draw: { close: { odds: '+240' } }, away: { close: { odds: '+205' } } },
  total: { over: { close: { line: 'o2.5', odds: '-105' } }, under: { close: { line: 'u2.5', odds: '-120' } } },
};

test('price publication refreshes a rejected nonce once and leaves ambiguous writes alone', async context => {
  const account = { address: `0x${'1'.repeat(40)}` };
  const contract = { address: `0x${'2'.repeat(40)}` };
  const hash = `0x${'a'.repeat(64)}`;
  for (const [error, retry] of [
    [new NonceTooLowError({ cause: new Error('nonce too low: next nonce 4') }), true],
    [new NonceTooLowError({ cause: new Error('already known') }), false],
    [new Error('Gateway timed out during submission'), false],
  ]) {
    const writeContract = context.mock.fn(async request => {
      if (request.nonce === 4) return hash;
      throw error;
    });
    const client = {
      simulateContract: context.mock.fn(async request => ({ request })),
      getTransactionCount: context.mock.fn(async () => 4),
      waitForTransactionReceipt: context.mock.fn(async () => ({ status: 'success' })),
    };
    const send = sendFixtureTransaction({ account, writeContract }, contract, 'publishPrices', [1n, []], client);
    if (retry) {
      await send;
      assert.deepEqual(client.getTransactionCount.mock.calls[0].arguments[0], { address: account.address, blockTag: 'pending' });
      assert.equal(client.waitForTransactionReceipt.mock.calls[0].arguments[0].hash, hash);
    } else {
      await assert.rejects(send, actual => actual === error);
    }
    assert.equal(writeContract.mock.callCount(), retry ? 2 : 1);
    assert.equal(client.simulateContract.mock.callCount(), retry ? 2 : 1);
    assert.equal(client.getTransactionCount.mock.callCount(), retry ? 1 : 0);
  }
});

test('an empty LiteForge revert identifies a publisher balance below the estimated transaction fee', async context => {
  const account = { address: `0x${'1'.repeat(40)}` };
  const contract = { address: `0x${'2'.repeat(40)}` };
  const revert = new ContractFunctionRevertedError({ abi: [], functionName: 'publishModeledPrices', data: '0x' });
  const wallet = { account, writeContract: context.mock.fn() };
  const client = {
    async simulateContract() { throw revert; },
    async getBalance() { return 1_000_000_000_000n; },
    async getGasPrice() { return 10_000_000n; },
    async estimateContractGas({ account: sender }) {
      assert.equal(sender, account.address);
      return 2_500_000n;
    },
  };
  await assert.rejects(sendFixtureTransaction(wallet, contract, 'publishModeledPrices', [1n, []], client),
    error => error.cause === revert && error.message.includes(account.address) && error.message.includes('0.000025 zkLTC'));
  await assert.rejects(sendFixtureTransaction(wallet, contract, 'publishModeledPrices', [1n, []],
    { ...client, getBalance: async () => 25_000_000_000_000n }), error => error === revert);
  assert.equal(wallet.writeContract.mock.callCount(), 0);
});

test('a first-half cutover mirrors regulation odds to the earlier book only through the fixture cutoff', () => {
  const operator = { periods: true, registry: periodBook.registry,
    contract: { address: periodBook.address }, wallet: { account: { address: periodBook.publisher } } };
  const [earlier] = earlierPriceOperators(operator, '38');
  assert.equal(earlier.contract.address, earlierBook.address);
  assert.strictEqual(earlier.wallet, operator.wallet);
  assert.equal(earlier.periods, false);
  assert.equal(earlier.through, 38n);
  assert.deepEqual(earlierPriceOperators({ ...operator, periods: false }, '38'), []);
  assert.deepEqual(earlierPriceOperators(operator, '0'), []);
  assert.deepEqual(earlierPriceOperators(operator, '18446744073709551616'), []);
  assert.deepEqual(earlierPriceOperators({ ...operator, wallet: { account: { address: periodBook.treasury } } }, '38'), []);
  const replacement = { ...operator, bothHalves: true, contract: { address: bothHalvesBook.address } };
  const mirrors = earlierPriceOperators(replacement, '38', '50');
  assert.deepEqual(mirrors.map(({ contract, periods, bothHalves, through }) => [contract.address, periods, bothHalves, through]),
    [[periodBook.address, true, false, 50n], [earlierBook.address, false, false, 38n]]);
  assert.deepEqual(earlierPriceOperators({ ...replacement, registry: footballBook.registry }, '38', '50'), []);
});

test('the football cutover keeps each set of live prices on its own registry', () => {
  assert.equal(footballBookActive(bothHalvesBook.address), false);
  assert.equal(footballBookActive(footballBook.address), true);
  assert.equal(liveAddressForRegistry(hub.address, periodBook.address), periodBook.address);
  assert.equal(liveAddressForRegistry(hub.address, footballBook.address), bothHalvesBook.address);
  assert.equal(liveAddressForRegistry(footballHub.address, bothHalvesBook.address), footballBook.address);
  assert.equal(liveAddressForRegistry(footballHub.address, footballBook.address), footballBook.address);
  assert.equal(liveAddressForRegistry(footballHub.address, ''), undefined);
  assert.throws(() => liveAddressForRegistry(`0x${'1'.repeat(40)}`, footballBook.address), /Unknown in-play registry/);
});

test('uses listed prices and derives monotonic alternate goal lines', () => {
  const offers = new Map(readListedOdds([raw]).map(({ selection, price }) => [selection, price]));
  assert.equal(offers.get(100), 2_350_000);
  assert.equal(offers.get(101), 3_400_000);
  assert.equal(offers.get(102), 3_050_000);
  assert.equal(offers.get(203), 1_952_380);
  assert.equal(offers.get(213), 1_833_333);
  assert.ok(offers.get(205) > offers.get(204) && offers.get(204) > offers.get(203));
  assert.ok(offers.get(215) < offers.get(214) && offers.get(214) < offers.get(213));
});

test('does not publish odds from incomplete or inconsistent sources', () => {
  const incomplete = structuredClone(raw);
  delete incomplete.moneyline.draw;
  incomplete.total.under.close.line = 'u3.5';
  assert.deepEqual(readListedOdds([incomplete]), []);
  const twoWay = structuredClone(raw);
  delete twoWay.moneyline.draw;
  assert.ok(readListedOdds([twoWay]).length > 0);
  assert.deepEqual(readListedOdds([twoWay], { requireThreeWay: true }), []);
  assert.ok(readListedOdds([twoWay, raw], { requireThreeWay: true }).some(offer => offer.selection === 101));
  for (const input of [undefined, 'OFF', '2.5', '-20', '+20000']) assert.equal(decimalPrice(input), 0);
  assert.equal(decimalPrice('EVEN'), 2_000_000);
});

test('modeled score markets preserve listed prices and cover contract-supported selections', () => {
  const listed = readListedOdds([raw]);
  const model = inferGoalModel(listed);
  assert.ok(model.home > model.away);
  const markets = addModeledMarkets(listed, model);
  const prices = new Map(markets.map(({ selection, price }) => [selection, price]));
  for (const offer of listed) assert.equal(prices.get(offer.selection), offer.price);
  for (const code of [300, 301, 400, 411, 500, 501, 502, 601, 611, 701, 711]) assert.ok(prices.has(code));
  assert.ok(markets.length <= 64);
  assert.ok(markets.every((offer, index) => index === 0 || offer.selection > markets[index - 1].selection));
});

test('pre-match checks require the registered game and a current full-time result line', () => {
  const kickoff = '2026-12-06T11:15Z';
  const fixture = { league: 1, eventId: 12n, kickoff: BigInt(Date.parse(kickoff) / 1000), homeId: 10, awayId: 11 };
  const summary = {
    header: { id: '12', league: { slug: 'esp.1', isTournament: false }, competitions: [{
      id: '12', date: kickoff, status: { type: { name: 'STATUS_SCHEDULED', state: 'pre' } },
      competitors: [{ homeAway: 'home', team: { id: '10' } }, { homeAway: 'away', team: { id: '11' } }],
    }] },
    pickcenter: [structuredClone(raw)],
  };
  assert.deepEqual(summaryPriceUpdate(summary, fixture), { offers: readListedOdds([raw]), suspend: false, firstHalfCoverage: false });
  const [match] = summary.header.competitions;
  match.commentaryAvailable = false;
  match.playByPlaySource = 'full';
  assert.deepEqual(summaryPriceUpdate(summary, fixture), { offers: readListedOdds([raw]), suspend: false, firstHalfCoverage: true });
  const lowerDivision = structuredClone(summary);
  lowerDivision.header.league.slug = 'esp.2';
  const lowerDivisionFixture = { ...fixture, league: 20 };
  assert.equal(summaryPriceUpdate(lowerDivision, lowerDivisionFixture).firstHalfCoverage, false);
  lowerDivision.header.competitions[0].commentaryAvailable = true;
  assert.equal(summaryPriceUpdate(lowerDivision, lowerDivisionFixture).firstHalfCoverage, true);
  match.commentaryAvailable = true;
  match.playByPlaySource = 'basic';
  assert.equal(summaryPriceUpdate(summary, fixture).firstHalfCoverage, false);
  assert.equal(summaryPriceUpdate(summary, { ...fixture, homeId: 99 }), null);
  summary.pickcenter[0].moneyline.home = { open: { odds: '+135' } };
  assert.equal(summaryPriceUpdate(summary, fixture), null);
  match.status.type = { name: 'STATUS_FIRST_HALF', state: 'in' };
  assert.deepEqual(summaryPriceUpdate(summary, fixture), { offers: [], suspend: true });
  assert.deepEqual(summaryPriceUpdate({ ...summary, pickcenter: [] }, fixture), { offers: [], suspend: true });
});

test('first-half markets include result and goal lines within the publication limit', () => {
  const listed = readListedOdds([raw]);
  const base = addModeledMarkets(listed, { home: 1400, away: 1100 });
  const published = addPeriodMarkets(base, { home: 1400, away: 1100 });
  assert.ok(published.length <= 64);
  assert.deepEqual(published.filter(offer => offer.selection < 400), base.filter(offer => offer.selection < 400));
  assert.ok([800, 801, 802, 901, 911].every(selection => published.some(offer => offer.selection === selection)));
  assert.equal(new Set(published.map(offer => offer.selection)).size, published.length);
  assert.ok(published.every(offer => offer.selection < 1000));
  const both = addPeriodMarkets(base, { home: 1400, away: 1100 }, true);
  const prices = new Map(both.map(({ selection, price }) => [selection, price]));
  assert.ok([800, 801, 802, 1000, 1200, 1500, 1501, 1502, 1601, 1611, 1700, 1900].every(selection => prices.has(selection)));
  assert.ok(prices.get(1501) !== prices.get(801));
  assert.ok(both.length <= 64 && prices.size === both.length);
});

test('first-half settlement has a distinct queue identity and survives worker handoff', async () => {
  const messages = [];
  const destination = { send: async (...args) => { messages.push(args); } };
  const kickoff = BigInt(Math.floor(Date.now() / 1000) + 3600);
  await scheduleFirstHalf('23', kickoff, destination);
  const [topic, job, settings] = messages[0];
  assert.equal(topic, settlementTopic);
  assert.deepEqual(job, { id: '23', hub: hub.address, firstHalf: true, step: 0 });
  assert.equal(settings.idempotencyKey, `fixture-${hub.address}-23-half-time`);
  assert.ok(settings.delaySeconds >= 8999 && settings.delaySeconds <= 9000);
  const hash = '0x' + 'a'.repeat(64);
  const address = '0x' + 'b'.repeat(40);
  await handOffSettlement({ ...job, step: 2, hash, address }, destination);
  assert.deepEqual(messages[1][1], { ...job, hash, address });
  assert.equal(messages[1][2].idempotencyKey, settings.idempotencyKey);
});

test('first-half recovery only queues a registered fixture within its settlement window', async () => {
  const messages = [];
  const destination = { send: async (...args) => { messages.push(args); } };
  const start = 1_796_587_200n;
  let fixture = { kickoff: start, result: 1 };
  const client = {
    getBlock: async () => ({ number: 123n, timestamp: start + 7200n }),
    readContract: async ({ functionName, blockNumber }) => {
      assert.equal(blockNumber, 123n);
      return functionName === 'fixtureCount' ? 28n : fixture;
    },
  };
  assert.equal(await recoverFirstHalf(29n, client, destination), false);
  fixture = { kickoff: start, result: 2 };
  assert.equal(await recoverFirstHalf(12n, client, destination), false);
  fixture = { kickoff: start - 604800n, result: 1 };
  assert.equal(await recoverFirstHalf(12n, client, destination), false);
  assert.equal(messages.length, 0);
  fixture = { kickoff: start, result: 1 };
  assert.equal(await recoverFirstHalf(12n, client, destination), true);
  assert.deepEqual(messages[0][1], { id: '12', hub: hub.address, step: 0, firstHalf: true });
});

test('staged football settlement queues both proofs under its registry even when fixture IDs overlap', async () => {
  const messages = [];
  const destination = { send: async (...args) => { messages.push(args); } };
  const kickoff = 1_796_587_200n;
  let status = 0;
  let selections = [100, 1501];
  const client = {
    getBlock: async () => ({ number: 321n, timestamp: kickoff + 7500n }),
    readContract: async ({ address, functionName, blockNumber }) => {
      assert.equal(blockNumber, 321n);
      if (functionName === 'offersFor') {
        assert.equal(address, footballBook.address);
        return selections.map(selection => ({ selection }));
      }
      assert.equal(address, footballHub.address);
      return functionName === 'fixtureCount' ? 1n : { kickoff, result: status };
    },
  };
  assert.equal(await recoverFootballSettlement(2n, client, destination), undefined);
  assert.deepEqual(await recoverFootballSettlement(1n, client, destination), { regulationQueued: true, firstHalfQueued: true });
  assert.deepEqual(messages.map(([topic, job, options]) => [topic, job.hub, options.idempotencyKey]), [
    [settlementTopic, footballHub.address, `fixture-${footballHub.address}-1-settlement`],
    [settlementTopic, footballHub.address, `fixture-${footballHub.address}-1-half-time`],
  ]);
  assert.equal(settlementTarget(footballHub.address).halves.address, footballBook.halfTimeResults);
  assert.notEqual(settlementTarget(hub.address).halves.address, footballBook.halfTimeResults);
  await handOffSettlement({ ...messages[1][1], step: 12 }, destination);
  assert.deepEqual(messages[2][1], messages[1][1]);
  status = 1;
  selections = [100];
  assert.deepEqual(await recoverFootballSettlement(1n, client, destination), { regulationQueued: false, firstHalfQueued: false });
  assert.equal(messages.length, 3);
});

test('price checkpoints queue at one hour and fifteen minutes and expire at the betting cutoff', () => {
  const now = 1_800_000_000;
  const fixture = { id: 1n, kickoff: BigInt(now + 7200) };
  const regular = priceCheckpointMessages([fixture], now);
  assert.deepEqual(regular.map(message => message.delaySeconds), [3600, 6300]);
  assert.ok(regular.every(message => message.retentionSeconds === 6900));
  const recovery = priceCheckpointMessages([fixture], now, true);
  assert.deepEqual(recovery.map(message => message.delaySeconds), [3600, 6300, 0]);
  assert.equal(new Set(recovery.map(message => message.idempotencyKey)).size, 3);
  assert.deepEqual(priceCheckpointMessages([{ ...fixture, kickoff: BigInt(now + 350) }], now, true), []);
  assert.deepEqual(priceCheckpointMessages([{ ...fixture, kickoff: BigInt(now + 180000) }], now, true), []);
  const mirror = '0x0000000000000000000000000000000000000001';
  const distant = { ...fixture, kickoff: BigInt(now + 50000) };
  const mirrored = priceCheckpointMessages([distant], now, false, mirror);
  assert.equal(mirrored.filter(message => message.delaySeconds === 0).length, 1);
  const seed = mirrored.find(message => message.idempotencyKey.endsWith(`seed-${mirror}`));
  assert.ok(seed);
  const repair = priceCheckpointMessages([distant], now, true, mirror).filter(message => message.delaySeconds === 0);
  assert.equal(repair.length, 1);
  assert.notEqual(repair[0].idempotencyKey, seed.idempotencyKey);
  assert.equal(repair[0].payload.checkpoint, `recovery-${Math.floor(now / 86400)}`);
  assert.equal(priceCheckpointMessages([fixture], now, true, mirror).filter(message => message.delaySeconds === 0).length, 1);
  const simultaneous = Array.from({ length: 40 }, (_, index) => ({ ...fixture, id: BigInt(index + 1) }));
  const seedDelays = priceCheckpointMessages(simultaneous, now, true).filter(message => message.payload.checkpoint.startsWith('recovery-'))
    .map(message => message.delaySeconds);
  assert.deepEqual(seedDelays.slice(0, 4), [0, 3, 6, 9]);
  assert.equal(seedDelays.length, simultaneous.length);
  assert.equal(Math.max(...seedDelays), 90);
  const nearlyClosed = simultaneous.map(item => ({ ...item, kickoff: BigInt(now + 365) }));
  const remaining = priceCheckpointMessages(nearlyClosed, now, true);
  assert.ok(remaining.length && remaining.every(message => message.delaySeconds + 60 <= message.retentionSeconds));
  const incoming = stagedPeriodPriceMessages([fixture, { id: 2n, kickoff: BigInt(now + 900) }, { id: 3n, kickoff: BigInt(now + 345) }], now);
  assert.deepEqual(incoming.map(message => message.payload.id), ['2', '1']);
  assert.deepEqual(incoming.map(message => message.delaySeconds), [0, 3]);
  assert.ok(incoming.every(message => isStagedPeriodCheckpoint(message.payload.checkpoint)));
  assert.equal(new Set(incoming.map(message => message.idempotencyKey)).size, 2);
});

test('only the deployment serving the canonical site runs background jobs', async context => {
  const release = 'dpl_testDeploymentExample123';
  const previousDeployment = process.env.VERCEL_DEPLOYMENT_ID;
  const previousEnvironment = process.env.VERCEL_ENV;
  context.after(() => {
    if (previousDeployment === undefined) delete process.env.VERCEL_DEPLOYMENT_ID;
    else process.env.VERCEL_DEPLOYMENT_ID = previousDeployment;
    if (previousEnvironment === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousEnvironment;
  });
  const request = context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://glovaryn.vercel.app/worker-release.json');
    assert.equal(options.redirect, 'error');
    return Response.json({ deployment: release });
  });
  process.env.VERCEL_ENV = 'production';
  process.env.VERCEL_DEPLOYMENT_ID = release;
  assert.equal(await workerDestination(), null);
  process.env.VERCEL_DEPLOYMENT_ID = 'dpl_previousDeployment123';
  assert.ok(await workerDestination());
  process.env.VERCEL_ENV = 'preview';
  assert.equal(await workerDestination(), null);
  assert.equal(request.mock.callCount(), 1);
  await assert.rejects(readWorkerRelease(async () => Response.json({ deployment: 'untrusted' })), /Invalid active worker/);
});

test('worker handoffs preserve receipt evidence and deduplicate work already scheduled on the current deployment', async () => {
  const dispatched = [];
  const destination = { send: async (...message) => { dispatched.push(message); } };
  const now = Math.floor(Date.now() / 1000);
  const fixture = { id: 15n, kickoff: BigInt(now + 7200) };
  const [check] = priceCheckpointMessages([fixture], now);
  const proof = { hash: '0x' + 'a'.repeat(64), address: '0x' + 'b'.repeat(40) };
  await handOffPriceCheck(check.payload, destination);
  await handOffSettlement({ id: '15', hub: hub.address.toUpperCase(), step: 12, ...proof }, destination);
  await handOffInPlaySlot(Math.floor(now / 30) * 30 - 90, destination);
  const [price, settlement, inPlay] = dispatched;
  assert.deepEqual(price.slice(0, 2), [pricingTopic, check.payload]);
  assert.equal(price[2].idempotencyKey, check.idempotencyKey);
  assert.deepEqual(settlement.slice(0, 2), [settlementTopic, { id: '15', hub: hub.address, step: 0, ...proof }]);
  assert.equal(settlement[2].idempotencyKey, `fixture-${hub.address}-15-settlement`);
  assert.equal(inPlay[0], pricingTopic);
  assert.ok(validInPlaySlot(inPlay[1].slot));
  assert.deepEqual(Object.entries(vercel.functions).flatMap(([path, config]) => (config.experimentalTriggers ?? [])
    .filter(trigger => trigger.topic === pricingTopic).map(trigger => [path, trigger.maxConcurrency])), [['api/refresh-prices.mjs', 1]]);
  assert.ok(inPlay[1].slot >= now - 29 && inPlay[1].slot <= now + 1);
  assert.equal(inPlay[2].idempotencyKey, `in-play-${inPlay[1].slot}`);
});

test('football price and period jobs keep their registry identity when fixture IDs overlap', async () => {
  const messages = [];
  const destination = { send: async (...message) => { messages.push(message); } };
  const now = Math.floor(Date.now() / 1000);
  const fixture = { id: 1n, kickoff: BigInt(now + 7200) };
  const [earlier] = priceCheckpointMessages([fixture], now);
  const [football] = priceCheckpointMessages([fixture], now, false, undefined, footballHub);
  assert.equal(earlier.payload.hub, undefined);
  assert.equal(football.payload.hub, footballHub.address);
  assert.notEqual(earlier.idempotencyKey, football.idempotencyKey);
  await handOffPriceCheck(football.payload, destination);
  assert.deepEqual(messages[0].slice(0, 2), [pricingTopic, football.payload]);
  assert.equal(messages[0][2].idempotencyKey, football.idempotencyKey);
  await scheduleFirstHalf('1', fixture.kickoff, destination, footballHub.address);
  assert.deepEqual(messages[1][1], { id: '1', hub: footballHub.address, step: 0, firstHalf: true });
  await assert.rejects(handOffPriceCheck({ ...football.payload, hub: '0x' + 'a'.repeat(40) }, destination), /Unknown pricing registry/);
});

test('Vercel background entry points load their deployed imports', async () => {
  await import('../scripts/check-worker-entrypoints.mjs');
});

test('Studio recovery picks the exact finalized resolution after a submission timeout', async context => {
  const resolver = `0x${'a'.repeat(40)}`;
  const args = [hub.address, 1n, 6, 401875524n, 1796555700n, 42, 77];
  const encoded = (method, values) => ({ calldata: { raw: [...abi.calldata.encode(new Map([['', method], ['args', values]]))] } });
  const success = { to_address: resolver, data: encoded('resolve', args), status: 'FINALIZED', txExecutionResultName: 'FINISHED_WITH_RETURN' };
  const history = [
    { ...success, hash: `0x${'1'.repeat(64)}`, data: encoded('resolve', [...args.slice(0, -1), 78]) },
    { ...success, hash: `0x${'2'.repeat(64)}`, data: encoded('observe_void', args) },
    { ...success, hash: `0x${'3'.repeat(64)}`, status: 'PENDING', txExecutionResultName: undefined },
    { ...success, hash: `0x${'4'.repeat(64)}`, txExecutionResultName: 'FINISHED_WITH_ERROR' },
    { ...success, hash: `0x${'5'.repeat(64)}` },
  ];
  const request = context.mock.fn(async ({ method, params }) => {
    assert.equal(method, 'sim_getTransactionsForAddress');
    assert.deepEqual(params, [resolver]);
    return history;
  });
  const client = {
    request,
    estimateTransactionFeesForWrite: async () => ({ distribution: {}, feeValue: 1n }),
    writeContract: context.mock.fn(async () => { throw new Error('Studio submission timed out'); }),
  };
  assert.equal(await submitHostedResolution(client, resolver, args), history[4].hash);
  assert.equal(client.writeContract.mock.callCount(), 1);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(await discoverResolution(client, resolver, args, 'resolve', true), history[2]);
  assert.equal(await discoverResolution(client, resolver, args, 'observe_void', true), undefined);
  await assert.rejects(submitHostedResolution(client, resolver, [...args.slice(0, -1), 79]), /submission timed out/);
});

test('certification accepts only a successful finalized Studio receipt for the exact fixture', async context => {
  const resolver = `0x${'a'.repeat(40)}`;
  const args = [hub.address, 1n, 6, 401875524n, 1796555700n, 42, 77];
  const data = { calldata: { raw: [...abi.calldata.encode(new Map([['', 'resolve'], ['args', args]]))] } };
  const receipt = { recipient: resolver, data, statusName: 'FINALIZED', txExecutionResultName: 'FINISHED_WITH_RETURN' };
  const read = context.mock.fn(async () => '1796555700|1|2|1');
  const client = { readContract: read };

  await assert.rejects(verifiedScore(client, resolver, args, { ...receipt, statusName: 'ACCEPTED' }), /successful Studio finalization/);
  await assert.rejects(verifiedScore(client, resolver, args, { ...receipt, txExecutionResultName: 'FINISHED_WITH_ERROR' }), /successful Studio finalization/);
  await assert.rejects(verifiedScore(client, resolver, args, { ...receipt, recipient: `0x${'b'.repeat(40)}` }), /different fixture rules/);
  await assert.rejects(verifiedScore(client, resolver, [...args.slice(0, -1), 78], receipt), /different fixture rules/);
  const observation = { calldata: { raw: [...abi.calldata.encode(new Map([['', 'observe_void'], ['args', args]]))] } };
  await assert.rejects(verifiedScore(client, resolver, args, { ...receipt, data: observation }), /different fixture rules/);
  assert.equal(read.mock.callCount(), 0);
  assert.deepEqual(await verifiedScore(client, resolver, args, receipt), [1, 2, 1]);
  assert.equal(read.mock.callCount(), 1);
  assert.deepEqual(read.mock.calls[0].arguments[0].args, args);
});

test('half-time certification rejects other fixtures and scores that exceed regulation', async context => {
  const resolver = `0x${'a'.repeat(40)}`;
  const args = [hub.address, 1n, 6, 401875524n, 1796555700n, 42, 77];
  const data = { calldata: { raw: [...abi.calldata.encode(new Map([['', halfTimeMethod], ['args', args]]))] } };
  const receipt = { recipient: resolver, data, statusName: 'FINALIZED', txExecutionResultName: 'FINISHED_WITH_RETURN' };
  const read = context.mock.fn(async () => '1796555700|1|0|2|1');
  const client = { readContract: read };

  await assert.rejects(verifiedHalfTimeScore(client, resolver, args, { ...receipt, statusName: 'ACCEPTED' }), /successful Studio finalization/);
  await assert.rejects(verifiedHalfTimeScore(client, resolver, [...args.slice(0, -1), 78], receipt), /different half-time fixture rules/);
  await assert.rejects(verifiedHalfTimeScore(client, `0x${'b'.repeat(40)}`, args, receipt), /different half-time fixture rules/);
  assert.equal(read.mock.callCount(), 0);
  assert.deepEqual(await verifiedHalfTimeScore(client, resolver, args, receipt), { halfTime: [1, 0], regulation: [2, 1] });
  assert.deepEqual(read.mock.calls[0].arguments[0].args, args);
  assert.equal(read.mock.calls[0].arguments[0].functionName, halfTimeView);
  read.mock.mockImplementation(async () => '1796555700|3|0|2|1');
  await assert.rejects(verifiedHalfTimeScore(client, resolver, args, receipt), /Inconsistent finalized half-time evidence/);
});

const inPlayFixture = { league: 8, eventId: 17n, kickoff: 1_796_517_000n, homeId: 42, awayId: 77 };
function inPlaySource() {
  const match = {
    id: '17', date: '2026-12-06T00:30Z',
    competitors: [{ homeAway: 'home', team: { id: '42' }, score: '1' }, { homeAway: 'away', team: { id: '77' }, score: '0' }],
    status: { type: { state: 'in', name: 'STATUS_FIRST_HALF', shortDetail: "21'" }, displayClock: '21:30' },
  };
  return {
    summary: { header: { id: '17', league: { slug: 'usa.1', isTournament: false }, competitions: [match] } },
    board: { leagues: [{ slug: 'usa.1' }], events: [{ id: '17', competitions: [structuredClone(match)] }] },
  };
}

test('the scheduling hint reads only the summary and contains no score', async () => {
  const { summary } = inPlaySource();
  const [match] = summary.header.competitions;
  const kickoff = Number(inPlayFixture.kickoff);
  const fetchFeed = async url => {
    assert.match(url, /\/summary\?event=17$/);
    return Response.json(summary);
  };
  assert.equal(await footballResultHint(inPlayFixture, fetchFeed), null);
  match.status.type = { state: 'post', name: 'STATUS_FULL_TIME', completed: true };
  assert.deepEqual(await footballResultHint(inPlayFixture, fetchFeed), { kickoff, kind: 'full-time' });
  match.status.type.name = 'STATUS_CANCELLED';
  assert.deepEqual(await footballResultHint(inPlayFixture, fetchFeed), { kickoff, kind: 'void', reason: 'STATUS_CANCELED' });
});

test('terminal evidence matches the regulation score on both feed views and normalizes interruptions', async () => {
  const { summary, board } = inPlaySource();
  const [match] = summary.header.competitions;
  const [second] = board.events[0].competitions;
  const requests = [];
  function fetchFeed(url) {
    requests.push(url);
    const body = url.includes('/summary?') ? summary : url.endsWith('20261205') ? board : { ...board, events: [] };
    return new Response(JSON.stringify(body));
  }
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  assert.equal(requests.length, 1);
  match.status.type = { state: 'post', name: 'STATUS_FULL_TIME', completed: true };
  second.status.type = structuredClone(match.status.type);
  second.competitors[1].score = '1';
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  second.competitors[1].score = '0';
  const kickoff = Number(inPlayFixture.kickoff);
  assert.deepEqual(await confirmedFootballResult(inPlayFixture, fetchFeed), { kickoff, kind: 'full-time', home: 1, away: 0 });
  assert.ok(requests.some(url => url.endsWith('20261205')));
  second.competitors[1].shootoutScore = 2;
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  match.status.type = { state: 'post', name: 'STATUS_ABANDONED' };
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  second.status.type = { state: 'post', name: 'STATUS_CANCELED' };
  assert.equal(await confirmedFootballResult(inPlayFixture, fetchFeed), null);
  second.status.type.name = 'STATUS_ABANDONED';
  const voidResult = await confirmedFootballResult(inPlayFixture, fetchFeed);
  assert.deepEqual(voidResult, { kickoff, kind: 'void', home: 0, away: 0, reason: 'STATUS_ABANDONED' });
  const report = `${kickoff + 86400}|STATUS_ABANDONED:${kickoff}`;
  assert.equal(timeUntilVoidCanResolve(voidResult, kickoff + 87299, report), 1);
  assert.equal(timeUntilVoidCanResolve(voidResult, kickoff + 87300, report), 0);
  assert.equal(timeUntilVoidCanResolve(voidResult, kickoff + 90000, ''), undefined);
  assert.equal(timeUntilVoidCanResolve({ ...voidResult, reason: 'STATUS_CANCELED' }, kickoff + 90000, report), undefined);
  assert.equal(scoreCheckInterval(100 * 60), 30);
  assert.equal(scoreCheckInterval(125 * 60), 60);
  assert.equal(scoreCheckInterval(4 * 3600), 900);
});

test('cup results corroborate the official final and grade the first two periods', async () => {
  const { summary, board } = inPlaySource();
  const fixture = { ...inPlayFixture, league: 10 };
  summary.header.league = { slug: 'uefa.champions', isTournament: true };
  board.leagues[0].slug = 'uefa.champions';
  const first = summary.header.competitions[0];
  const second = board.events[0].competitions[0];
  first.status.type = { name: 'STATUS_FINAL_AET', state: 'post', completed: true };
  second.status.type = structuredClone(first.status.type);
  first.competitors[0].score = second.competitors[0].score = '4';
  first.competitors[1].score = second.competitors[1].score = '3';
  first.competitors[0].linescores = [2, 1, 1, 0].map(goal => ({ displayValue: String(goal) }));
  first.competitors[1].linescores = [0, 3, 0, 0].map(goal => ({ displayValue: String(goal) }));
  const fetchFeed = async url => Response.json(url.includes('/summary?') ? summary : board);
  assert.deepEqual(await confirmedFootballResult(fixture, fetchFeed), {
    kickoff: Number(fixture.kickoff), kind: 'full-time', home: 3, away: 3,
  });
  assert.equal(await confirmedFootballResult(fixture, fetchFeed, { includeExtraTime: false }), null);
  second.competitors[0].score = '3';
  assert.equal(await confirmedFootballResult(fixture, fetchFeed), null);
  second.competitors[0].score = '4';
  second.competitors[0].linescores = [2, 1, 1, 0].map(value => ({ value }));
  assert.equal((await confirmedFootballResult(fixture, fetchFeed))?.home, 3);
  second.competitors[0].linescores = [2, 2, 0, 0].map(value => ({ value }));
  assert.equal(await confirmedFootballResult(fixture, fetchFeed), null);
  second.competitors[0].linescores = [2, 1, 1, 0].map(value => ({ value, displayValue: String(value) }));
  second.competitors[0].linescores[0].displayValue = '1';
  assert.equal(await confirmedFootballResult(fixture, fetchFeed), null);
  delete second.competitors[0].linescores;
  first.competitors[0].linescores[2].displayValue = '0';
  assert.equal(await confirmedFootballResult(fixture, fetchFeed), null);
});

test('in-play prices use corroborated goals and a regulation clock', () => {
  const { summary, board } = inPlaySource();
  const latest = corroborateInPlayScore(summary, board, inPlayFixture);
  assert.deepEqual(latest, { phase: 'STATUS_FIRST_HALF', elapsed: 1290, homeGoals: 1, awayGoals: 0 });
  const modeled = modelInPlayPrices({ home: 1400, away: 1100 }, latest);
  const prices = new Map(modeled.offers.map(({ selection, price }) => [selection, price]));
  assert.deepEqual(modeled.model, { home: 1065, away: 837 });
  assert.ok(prices.get(100) > 1_010_000 && !prices.has(201) && !prices.has(211) && !prices.has(400));
  assert.ok(modeled.offers.length <= 64);
  board.events[0].competitions[0].competitors[0].score = '2';
  assert.equal(corroborateInPlayScore(summary, board, inPlayFixture), null);
  const records = [summary.header.competitions[0], board.events[0].competitions[0]];
  for (const match of records) {
    match.status.displayClock = '45:00';
    match.status.type.shortDetail = "45+2'";
  }
  assert.equal(corroborateInPlayScore(summary, board, inPlayFixture), null);
});

test('live observation finds the registered match on the adjacent date and rejects cached responses', async () => {
  const { summary, board } = inPlaySource();
  const requests = [];
  const fetcher = async input => {
    requests.push(input);
    if (input.includes('/summary?')) return Response.json(summary);
    if (input.includes('20261205')) return Response.json(board);
    return Response.json({ leagues: board.leagues, events: [] });
  };
  const observe = inPlayObservations(fetcher);
  assert.ok(await observe(inPlayFixture));
  assert.ok(await observe(inPlayFixture));
  assert.equal(requests.filter(path => path.includes('/scoreboard?')).length, 2);
  const cached = inPlayObservations(async input => input.includes('/summary?')
    ? Response.json(summary, { headers: { age: '25' } }) : fetcher(input));
  assert.equal(await cached(inPlayFixture), null);
});

test('in-play scheduling deduplicates overlapping kickoff slots and drops expired fixtures', () => {
  const now = 1_800_000_000;
  const fixtures = [1, 18, 44, -7310, -60, 180000].map(seconds => ({ kickoff: BigInt(now + seconds) }));
  assert.deepEqual(inPlaySeedSlots(fixtures, now), [now, now + 30, now + 60]);
});

test('live slots use separate queue keys and retain the registry across a worker handoff', async () => {
  const calls = [];
  const destination = { send: async (...message) => { calls.push(message); } };
  const slot = Math.ceil(Date.now() / 30000) * 30 + 60;
  await handOffInPlaySlot(slot, destination);
  await handOffInPlaySlot(slot, destination, footballHub.address.toUpperCase());
  assert.deepEqual(calls[0].slice(0, 2), [pricingTopic, { slot }]);
  assert.deepEqual(calls[1].slice(0, 2), [pricingTopic, { slot, hub: footballHub.address }]);
  assert.notEqual(calls[0][2].idempotencyKey, calls[1][2].idempotencyKey);
  await assert.rejects(handOffInPlaySlot(slot, destination, `0x${'1'.repeat(40)}`), /Unknown in-play registry/);
});
