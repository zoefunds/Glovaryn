import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { encodeDeployData, isAddress, isAddressEqual, keccak256 } from 'viem';
import token from '../deployments/reserve-token.json' with { type: 'json' };
import registry from '../deployments/sports.json' with { type: 'json' };
import sportsbook from '../deployments/sportsbook.json' with { type: 'json' };
import live from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import lossSettlement from '../deployments/loss-settlement.json' with { type: 'json' };
import winClaims from '../deployments/win-claims.json' with { type: 'json' };
import halfTimeResults from '../deployments/half-time-results.json' with { type: 'json' };
import resolver from '../deployments/football-studio.json' with { type: 'json' };
import halfTimeResolver from '../deployments/football-half-time-studio.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import { halfTimeResolverCode } from './football-half-time.mjs';
import { artifact, chain, publicClient } from './litvm.mjs';
import { studio } from './studio.mjs';

async function verifyLitVM(name, { address, tx, block }, constructorArgs, settings) {
  const { abi, bytecode, deployedBytecode } = artifact(name);
  const deploymentData = encodeDeployData({ abi, bytecode: bytecode.object, args: constructorArgs });
  const [creation, receipt, code] = await Promise.all([
    publicClient.getTransaction({ hash: tx }), publicClient.getTransactionReceipt({ hash: tx }), publicClient.getCode({ address }),
  ]);
  assert.ok(receipt.status === 'success' && receipt.contractAddress && isAddressEqual(receipt.contractAddress, address), `${name} deployment receipt differs`);
  assert.equal(receipt.blockNumber, BigInt(block));
  assert.ok(creation.to === null && creation.input.toLowerCase() === deploymentData.toLowerCase(), `${name} creation bytecode or constructor arguments differ`);
  assert.ok(code && code.length === deployedBytecode.object.length, `${name} runtime bytecode size differs`);

  // Solidity fills these slots with constructor values. Check the values through the contract getters.
  const runtime = Buffer.from(code.slice(2), 'hex');
  for (const { start, length } of Object.values(deployedBytecode.immutableReferences ?? {}).flat()) runtime.fill(0, start, start + length);
  assert.ok(runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex')), `${name} runtime bytecode differs`);
  await Promise.all(Object.entries(settings).map(async ([functionName, expected]) => {
    const actual = await publicClient.readContract({ abi, address, functionName });
    if (typeof expected === 'string' && isAddress(expected)) assert.ok(isAddressEqual(actual, expected), `${name}.${functionName} differs`);
    else assert.equal(actual, expected, `${name}.${functionName} differs`);
  }));
  return { contract: name, address, deployment: tx, block, runtimeHash: keccak256(code) };
}

const litvmChainId = await publicClient.getChainId();
assert.ok([chain.id, token.chainId, registry.chainId, sportsbook.chainId, live.chainId, lossSettlement.chainId,
  winClaims.chainId, halfTimeResults.chainId].every(id => id === litvmChainId));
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
assert.ok(isAddressEqual(halfTimeResults.registry, registry.market.address));
litvm.push(await verifyLitVM('HalfTimeResults', halfTimeResults, [halfTimeResults.registry], { sports: halfTimeResults.registry }));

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
console.log(JSON.stringify({ litvmChainId, litvm, studio: regulation, halfTimeStudio: halfTime }, null, 2));
