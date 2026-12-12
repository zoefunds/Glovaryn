import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { encodeAbiParameters, encodeDeployData, getContractAddress, isAddress, isAddressEqual, keccak256, parseAbi, parseEther } from 'viem';
import token from '../deployments/reserve-token.json' with { type: 'json' };
import registry from '../deployments/sports.json' with { type: 'json' };
import sportsbook from '../deployments/sportsbook.json' with { type: 'json' };
import live from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import lossSettlement from '../deployments/loss-settlement.json' with { type: 'json' };
import winClaims from '../deployments/win-claims.json' with { type: 'json' };
import multiBookWinClaims from '../deployments/multi-book-win-claims.json' with { type: 'json' };
import halfTimeResults from '../deployments/half-time-results.json' with { type: 'json' };
import periodPrices from '../deployments/period-prices.json' with { type: 'json' };
import periodBook from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalvesPrices from '../deployments/both-halves-prices.json' with { type: 'json' };
import bothHalvesBook from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import footballRegistry from '../deployments/football-registry.json' with { type: 'json' };
import footballPricing from '../deployments/football-pricing.json' with { type: 'json' };
import footballHalfTime from '../deployments/football-half-time-results.json' with { type: 'json' };
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import autoCashoutBook from '../deployments/football-auto-cashout.json' with { type: 'json' };
import resolver from '../deployments/football-studio.json' with { type: 'json' };
import halfTimeResolver from '../deployments/football-half-time-studio.json' with { type: 'json' };
import refreshToken from '../deployments/refresh/reserve-token.json' with { type: 'json' };
import refreshRegistry from '../deployments/refresh/football-registry.json' with { type: 'json' };
import refreshPricing from '../deployments/refresh/football-pricing.json' with { type: 'json' };
import refreshModels from '../deployments/refresh/period-prices.json' with { type: 'json' };
import refreshHalves from '../deployments/refresh/half-time-results.json' with { type: 'json' };
import refreshBook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import refreshLoss from '../deployments/refresh/loss-settlement.json' with { type: 'json' };
import refreshWins from '../deployments/refresh/win-claims.json' with { type: 'json' };
import refreshStudio from '../deployments/refresh/football-studio.json' with { type: 'json' };
import refreshHalfStudio from '../deployments/refresh/half-time-studio.json' with { type: 'json' };
import operatorGas from '../deployments/refresh/operator-gas.json' with { type: 'json' };
import bankerBook from '../deployments/banker-sportsbook.json' with { type: 'json' };
import flexiBook from '../deployments/flexi-sportsbook.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import { halfTimeResolverCode } from './football-half-time.mjs';
import { artifact, chain, publicClient } from './litvm.mjs';
import { studio } from './studio.mjs';

function verifyRuntime(name, code, deployedBytecode) {
  assert.equal(code.length, deployedBytecode.object.length, `${name} runtime bytecode size differs`);
  const runtime = Buffer.from(code.slice(2), 'hex');
  for (const { start, length } of Object.values(deployedBytecode.immutableReferences ?? {}).flat()) runtime.fill(0, start, start + length);
  assert.ok(runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex')), `${name} runtime bytecode differs`);
}

async function verifyLitVM(name, { address, tx, block, verifiedBuild }, constructorArgs, settings) {
  const { abi, bytecode, deployedBytecode } = artifact(name);
  const [creation, receipt, code] = await Promise.all([
    publicClient.getTransaction({ hash: tx }), publicClient.getTransactionReceipt({ hash: tx }), publicClient.getCode({ address }),
  ]);
  assert.ok(receipt.status === 'success' && receipt.contractAddress && isAddressEqual(receipt.contractAddress, address), `${name} deployment receipt differs`);
  assert.equal(receipt.blockNumber, BigInt(block));
  assert.ok(creation.to === null && code, `${name} creation or runtime bytecode is missing`);
  const runtimeHash = keccak256(code);
  if (verifiedBuild) {
    assert.equal(keccak256(creation.input), verifiedBuild.creationHash, `${name} historical creation bytecode differs`);
    assert.equal(runtimeHash, verifiedBuild.runtimeHash, `${name} historical runtime bytecode differs`);
    const input = abi.find(item => item.type === 'constructor')?.inputs ?? [];
    const parameters = encodeAbiParameters(input, constructorArgs).slice(2).toLowerCase();
    assert.ok(creation.input.toLowerCase().endsWith(parameters), `${name} historical constructor arguments differ`);
  } else {
    const deploymentData = encodeDeployData({ abi, bytecode: bytecode.object, args: constructorArgs });
    assert.equal(creation.input.toLowerCase(), deploymentData.toLowerCase(), `${name} creation bytecode or constructor arguments differ`);
    verifyRuntime(name, code, deployedBytecode);
  }
  await Promise.all(Object.entries(settings).map(async ([functionName, expected]) => {
    const actual = await publicClient.readContract({ abi, address, functionName });
    if (typeof expected === 'string' && isAddress(expected)) assert.ok(isAddressEqual(actual, expected), `${name}.${functionName} differs`);
    else assert.equal(actual, expected, `${name}.${functionName} differs`);
  }));
  return { contract: name, address, deployment: tx, block, runtimeHash, sourceRevision: verifiedBuild?.sourceRevision };
}

const litvmChainId = await publicClient.getChainId();
assert.ok([chain.id, token.chainId, registry.chainId, sportsbook.chainId, live.chainId, lossSettlement.chainId,
  winClaims.chainId, multiBookWinClaims.chainId, halfTimeResults.chainId, periodPrices.chainId, periodBook.chainId,
  bothHalvesPrices.chainId, bothHalvesBook.chainId, footballRegistry.chainId, footballPricing.chainId,
  footballHalfTime.chainId, footballBook.chainId, autoCashoutBook.chainId].every(id => id === litvmChainId));
assert.ok([registry.currency, sportsbook.currency, live.currency].every(address => isAddressEqual(address, token.address)));
assert.ok([sportsbook.registry, live.registry].every(address => isAddressEqual(address, registry.market.address)));
const litvm = [
  await verifyLitVM('ReserveZUSD', token, [token.legacy, token.treasury], {
    legacyToken: token.legacy, name: 'Glovaryn Test USD', symbol: 'zUSDC',
  }),
  await verifyLitVM('SportsHub', registry.market, [registry.currency, registry.settlementSigner, registry.registrar], {
    fixtureRegistrar: registry.registrar, settlementSigner: registry.settlementSigner, token: registry.currency,
    BRAND: 'Glovaryn', COMPETITION_COUNT: leagues.length,
  }),
];
for (const [name, book] of [['Sportsbook', sportsbook], ['LiveSportsbook', live]]) {
  litvm.push(await verifyLitVM(name, book, [book.registry, book.currency, book.publisher, book.treasury], {
    sports: book.registry, token: book.currency, publisher: book.publisher, treasury: book.treasury, BRAND: 'Glovaryn',
  }));
}
litvm.push(await verifyLitVM('LossSettlement', lossSettlement, [], { MAX_BATCH: 16n }));
litvm.push(await verifyLitVM('WinClaims', winClaims, [], {}));
litvm.push(await verifyLitVM('MultiBookWinClaims', multiBookWinClaims, [], {}));
assert.ok(isAddressEqual(halfTimeResults.registry, registry.market.address));
litvm.push(await verifyLitVM('HalfTimeResults', halfTimeResults, [halfTimeResults.registry], { sports: halfTimeResults.registry }));
assert.ok(isAddressEqual(periodBook.registry, registry.market.address) && isAddressEqual(periodBook.currency, token.address));
assert.ok(isAddressEqual(periodBook.halfTimeResults, halfTimeResults.address) && isAddressEqual(periodBook.periodPrices, periodPrices.address));
litvm.push(await verifyLitVM('PeriodPrices', periodPrices, [], {}));
litvm.push(await verifyLitVM('PeriodSportsbook', periodBook,
  [periodBook.registry, periodBook.currency, periodBook.publisher, periodBook.treasury, periodBook.halfTimeResults, periodBook.periodPrices], {
    sports: periodBook.registry, token: periodBook.currency, publisher: periodBook.publisher, treasury: periodBook.treasury,
    halfTimeResults: periodBook.halfTimeResults, periodPrices: periodBook.periodPrices, BRAND: 'Glovaryn',
  }));
assert.ok(isAddressEqual(bothHalvesBook.registry, registry.market.address) && isAddressEqual(bothHalvesBook.currency, token.address));
assert.ok(isAddressEqual(bothHalvesBook.halfTimeResults, halfTimeResults.address) && isAddressEqual(bothHalvesBook.periodPrices, bothHalvesPrices.address));
litvm.push(await verifyLitVM('PeriodPrices', bothHalvesPrices, [], {}));
litvm.push(await verifyLitVM('PeriodSportsbook', bothHalvesBook,
  [bothHalvesBook.registry, bothHalvesBook.currency, bothHalvesBook.publisher, bothHalvesBook.treasury, bothHalvesBook.halfTimeResults, bothHalvesBook.periodPrices], {
    sports: bothHalvesBook.registry, token: bothHalvesBook.currency, publisher: bothHalvesBook.publisher, treasury: bothHalvesBook.treasury,
    halfTimeResults: bothHalvesBook.halfTimeResults, periodPrices: bothHalvesBook.periodPrices, BRAND: 'Glovaryn', PERIODS: 2,
  }));

assert.ok([footballPricing.registry, footballHalfTime.registry, footballBook.registry]
  .every(address => isAddressEqual(address, footballRegistry.market.address)));
assert.ok([footballRegistry.currency, footballPricing.currency, footballBook.currency]
  .every(address => isAddressEqual(address, token.address)));
assert.ok(isAddressEqual(footballBook.halfTimeResults, footballHalfTime.address) && isAddressEqual(footballBook.periodPrices, bothHalvesPrices.address));
litvm.push(await verifyLitVM('FootballRegistry', footballRegistry.market, [footballRegistry.settlementSigner, footballRegistry.registrar], {
  fixtureRegistrar: footballRegistry.registrar, settlementSigner: footballRegistry.settlementSigner,
  BRAND: 'Glovaryn', COMPETITION_COUNT: leagues.length, KICKOFF_BUFFER: 300n, EARLIEST_RESULT: 5400n, GRACE: 604800n,
}));
litvm.push(await verifyLitVM('Sportsbook', footballPricing,
  [footballPricing.registry, footballPricing.currency, footballPricing.publisher, footballPricing.treasury], {
    sports: footballPricing.registry, token: footballPricing.currency, publisher: footballPricing.publisher,
    treasury: footballPricing.treasury, BRAND: 'Glovaryn',
  }));
litvm.push(await verifyLitVM('HalfTimeResults', footballHalfTime, [footballHalfTime.registry], { sports: footballHalfTime.registry }));
litvm.push(await verifyLitVM('PeriodSportsbook', footballBook,
  [footballBook.registry, footballBook.currency, footballBook.publisher, footballBook.treasury, footballBook.halfTimeResults, footballBook.periodPrices], {
    sports: footballBook.registry, token: footballBook.currency, publisher: footballBook.publisher, treasury: footballBook.treasury,
    halfTimeResults: footballBook.halfTimeResults, periodPrices: footballBook.periodPrices, BRAND: 'Glovaryn', PERIODS: 2,
  }));

assert.ok(isAddressEqual(autoCashoutBook.registry, footballBook.registry) && isAddressEqual(autoCashoutBook.currency, token.address));
assert.ok(isAddressEqual(autoCashoutBook.halfTimeResults, footballHalfTime.address) && isAddressEqual(autoCashoutBook.periodPrices, bothHalvesPrices.address));
litvm.push(await verifyLitVM('AutoCashoutSportsbook', autoCashoutBook,
  [autoCashoutBook.registry, autoCashoutBook.currency, autoCashoutBook.publisher, autoCashoutBook.treasury, autoCashoutBook.halfTimeResults, autoCashoutBook.periodPrices], {
    sports: autoCashoutBook.registry, token: autoCashoutBook.currency, publisher: autoCashoutBook.publisher, treasury: autoCashoutBook.treasury,
    halfTimeResults: autoCashoutBook.halfTimeResults, periodPrices: autoCashoutBook.periodPrices, cashoutRules: autoCashoutBook.cashoutRules,
    BRAND: 'Glovaryn', PERIODS: 2,
  }));
const rulesAddress = autoCashoutBook.cashoutRules;
assert.ok(isAddressEqual(rulesAddress, getContractAddress({ from: autoCashoutBook.address, nonce: 1n })));
const rulesAbi = parseAbi(['function sportsbook() view returns (address)']);
const [rulesCode, rulesBook] = await Promise.all([
  publicClient.getCode({ address: rulesAddress }),
  publicClient.readContract({ address: rulesAddress, abi: rulesAbi, functionName: 'sportsbook' }),
]);
assert.ok(rulesCode && isAddressEqual(rulesBook, autoCashoutBook.address));
assert.equal(keccak256(rulesCode), autoCashoutBook.cashoutRulesRuntimeHash, 'Historical Auto Cashout rules bytecode differs');
litvm.push({ contract: 'AutoCashoutRules', address: rulesAddress, deployment: autoCashoutBook.tx, block: autoCashoutBook.block, runtimeHash: keccak256(rulesCode) });

const freshChain = [refreshToken, refreshRegistry, refreshPricing, refreshModels, refreshHalves, refreshBook, refreshLoss, refreshWins];
assert.ok(freshChain.every(record => record.chainId === litvmChainId));
assert.ok([refreshPricing.registry, refreshHalves.registry, refreshBook.registry].every(address => isAddressEqual(address, refreshRegistry.market.address)));
assert.ok([refreshRegistry.currency, refreshPricing.currency, refreshBook.currency].every(address => isAddressEqual(address, refreshToken.address)));
assert.ok(isAddressEqual(refreshBook.halfTimeResults, refreshHalves.address) && isAddressEqual(refreshBook.periodPrices, refreshModels.address));
const fresh = [];
fresh.push(await verifyLitVM('ReserveZUSD', refreshToken, [refreshToken.legacy, refreshToken.treasury], {
  legacyToken: refreshToken.legacy, name: 'Glovaryn Test USD', symbol: 'zUSDC',
}));
fresh.push(await verifyLitVM('FootballRegistry', refreshRegistry.market, [refreshRegistry.settlementSigner, refreshRegistry.registrar], {
  fixtureRegistrar: refreshRegistry.registrar, settlementSigner: refreshRegistry.settlementSigner,
  BRAND: 'Glovaryn', COMPETITION_COUNT: leagues.length,
}));
fresh.push(await verifyLitVM('Sportsbook', refreshPricing,
  [refreshPricing.registry, refreshPricing.currency, refreshPricing.publisher, refreshPricing.treasury],
  { sports: refreshPricing.registry, token: refreshPricing.currency, publisher: refreshPricing.publisher, treasury: refreshPricing.treasury }));
fresh.push(await verifyLitVM('PeriodPrices', refreshModels, [], {}));
fresh.push(await verifyLitVM('HalfTimeResults', refreshHalves, [refreshHalves.registry], { sports: refreshHalves.registry }));
fresh.push(await verifyLitVM('AutoCashoutSportsbook', refreshBook,
  [refreshBook.registry, refreshBook.currency, refreshBook.publisher, refreshBook.treasury, refreshBook.halfTimeResults, refreshBook.periodPrices], {
    sports: refreshBook.registry, token: refreshBook.currency, publisher: refreshBook.publisher, treasury: refreshBook.treasury,
    halfTimeResults: refreshBook.halfTimeResults, periodPrices: refreshBook.periodPrices, cashoutRules: refreshBook.cashoutRules,
    BRAND: 'Glovaryn', PERIODS: 2,
  }));
const [freshRulesCode, freshRulesBook] = await Promise.all([
  publicClient.getCode({ address: refreshBook.cashoutRules }),
  publicClient.readContract({ address: refreshBook.cashoutRules, abi: rulesAbi, functionName: 'sportsbook' }),
]);
assert.ok(freshRulesCode && isAddressEqual(freshRulesBook, refreshBook.address));
assert.ok(isAddressEqual(refreshBook.cashoutRules, getContractAddress({ from: refreshBook.address, nonce: 1n })));
assert.equal(keccak256(freshRulesCode), refreshBook.cashoutRulesRuntimeHash, 'Historical Auto Cashout rules bytecode differs');
fresh.push({ contract: 'AutoCashoutRules', address: refreshBook.cashoutRules, deployment: refreshBook.tx, block: refreshBook.block });
fresh.push(await verifyLitVM('LossSettlement', refreshLoss, [], { MAX_BATCH: 16n }));
fresh.push(await verifyLitVM('MultiBookWinClaims', refreshWins, [], {}));

assert.equal(operatorGas.chainId, litvmChainId);
const operators = operatorGas.operators.map(({ wallet, minimum, target }) =>
  ({ wallet, minimum: parseEther(minimum), target: parseEther(target) }));
fresh.push(await verifyLitVM('OperatorGasSponsor', operatorGas, [operatorGas.treasury, operators],
  { treasury: refreshBook.treasury, COOLDOWN: 86400n }));
assert.equal(fresh.at(-1).runtimeHash, operatorGas.runtimeHash);
const [gasDeposit, gasReceipt] = await Promise.all([
  publicClient.getTransaction({ hash: operatorGas.initialFunding.transaction }),
  publicClient.getTransactionReceipt({ hash: operatorGas.initialFunding.transaction }),
]);
assert.ok(gasReceipt.status === 'success' && gasDeposit.to && isAddressEqual(gasDeposit.to, operatorGas.address));
assert.equal(gasDeposit.value, parseEther(operatorGas.initialFunding.zkLTC));

assert.ok(bankerBook.chainId === litvmChainId && bankerBook.bankerSystems &&
  isAddressEqual(bankerBook.registry, refreshBook.registry) && isAddressEqual(bankerBook.currency, refreshBook.currency));
const banker = await verifyLitVM('AutoCashoutSportsbook', bankerBook,
  [bankerBook.registry, bankerBook.currency, bankerBook.publisher, bankerBook.treasury, bankerBook.halfTimeResults, bankerBook.periodPrices], {
    sports: refreshBook.registry, token: refreshBook.currency, publisher: refreshBook.publisher, treasury: refreshBook.treasury,
    halfTimeResults: refreshBook.halfTimeResults, periodPrices: refreshBook.periodPrices, cashoutRules: bankerBook.cashoutRules,
    BRAND: 'Glovaryn', PERIODS: 2,
  });
const systemPayout = {
  address: bankerBook.systemPayout,
  abi: parseAbi(['function calculate(uint32[] prices, uint8 size, uint16 bankers, uint128 stake) pure returns (uint256)']),
};
assert.ok(isAddressEqual(systemPayout.address, getContractAddress({ from: bankerBook.address, nonce: 1n })));
assert.ok(isAddressEqual(bankerBook.cashoutRules, getContractAddress({ from: bankerBook.address, nonce: 2n })));
const [payout, bankerRulesBook] = await Promise.all([
  publicClient.readContract({ ...systemPayout, functionName: 'calculate', args: [[2_000_000, 2_000_000, 0], 2, 2, 1_000_001n] }),
  publicClient.readContract({ address: bankerBook.cashoutRules, abi: rulesAbi, functionName: 'sportsbook' }),
]);
assert.equal(payout, 2_000_004n);
assert.ok(isAddressEqual(bankerRulesBook, bankerBook.address));

assert.equal(flexiBook.chainId, litvmChainId);
assert.ok(flexiBook.flexiTickets && flexiBook.bankerSystems);
const flexi = await verifyLitVM('FlexiSportsbook', flexiBook,
  [flexiBook.registry, flexiBook.currency, flexiBook.publisher, flexiBook.treasury, flexiBook.halfTimeResults, flexiBook.periodPrices], {
    sports: refreshBook.registry, token: refreshBook.currency, publisher: refreshBook.publisher, treasury: refreshBook.treasury,
    halfTimeResults: refreshBook.halfTimeResults, periodPrices: refreshBook.periodPrices, flexiPayout: flexiBook.flexiPayout,
    BRAND: 'Glovaryn', PERIODS: 2,
  });
assert.ok(isAddressEqual(flexiBook.systemPayout, getContractAddress({ from: flexiBook.address, nonce: 1n })));
assert.ok(isAddressEqual(flexiBook.flexiPayout, getContractAddress({ from: flexiBook.address, nonce: 2n })));
const flexiQuote = { address: flexiBook.flexiPayout, abi: artifact('FlexiPayout').abi };
assert.equal(await publicClient.readContract({ ...flexiQuote, functionName: 'quote', args: [[2_000_000, 2_000_000, 2_000_000], 2, 10_000_000n] }), 20_000_000n);

const client = await studio();
async function verifyStudio(record, source) {
  assert.equal(record.chainId, 61997);
  const { address, tx, sourceSha256 } = record.resolver;
  const receipt = await client.getTransaction({ hash: tx });
  assert.ok(receipt.statusName === 'FINALIZED' && isSuccessful(receipt), 'Studio deployment did not finalize successfully');
  assert.ok(isAddressEqual(receipt.data.contract_address, address), 'Studio deployment address differs');
  assert.ok(Buffer.from(receipt.data.contract_code, 'base64').equals(source), 'Studio deployment source differs');
  assert.equal(createHash('sha256').update(source).digest('hex'), sourceSha256);
  const view = { address, transactionHashVariant: TransactionHashVariant.LATEST_FINAL };
  const brand = await client.readContract({ ...view, functionName: 'brand' });
  const competitionCount = Number(await client.readContract({ ...view, functionName: 'competition_count' }));
  assert.equal(brand, 'Glovaryn');
  assert.equal(competitionCount, leagues.length);
  return { chainId: record.chainId, address, deployment: tx, finalization: receipt.statusName, sourceSha256, brand, competitionCount };
}

const regulation = await verifyStudio(resolver, readFileSync(new URL('../genlayer/football_resolver.py', import.meta.url)));
const halfTime = await verifyStudio(halfTimeResolver, halfTimeResolverCode());
const freshRegulation = await verifyStudio(refreshStudio, readFileSync(new URL('../genlayer/football_resolver.py', import.meta.url)));
const freshHalfTime = await verifyStudio(refreshHalfStudio, halfTimeResolverCode());
console.log(JSON.stringify({ litvmChainId, litvm, studio: regulation, halfTimeStudio: halfTime,
  refresh: { litvm: fresh, studio: freshRegulation, halfTimeStudio: freshHalfTime },
  stagedBankerBook: { ...banker, systemPayout: systemPayout.address },
  stagedFlexiBook: { ...flexi, flexiPayout: flexiQuote.address },
}, null, 2));
