import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { encodeDeployData, formatEther, isAddressEqual, isHash, keccak256, parseEther } from 'viem';
import registry from '../deployments/refresh/football-registry.json' with { type: 'json' };
import sportsbook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = new URL('../deployments/refresh/operator-gas.json', import.meta.url);
const [resume, extra] = process.argv.slice(2);
if (extra || resume && !isHash(resume)) throw new Error('Pass the deployment transaction hash to resume.');
if (existsSync(output)) throw new Error('The gas sponsor is already recorded.');
assert.equal(await publicClient.getChainId(), chain.id);

const wallet = walletFor('DEPLOY_KEY');
const operators = [
  ['odds', sportsbook.publisher, '0.020', '0.050'],
  ['certification', registry.settlementSigner, '0.010', '0.035'],
  ['fixture imports', registry.registrar, '0.012', '0.040'],
  ['reserve and cashout', walletFor('RESERVE_SWEEP_KEY').account.address, '0.008', '0.025'],
].map(([role, wallet, minimum, target]) => ({ role, wallet, minimum: parseEther(minimum), target: parseEther(target) }));

const { abi, bytecode, deployedBytecode } = artifact('OperatorGasSponsor');
const data = encodeDeployData({ abi, bytecode: bytecode.object, args: [sportsbook.treasury, operators] });
let hash = resume;
if (!hash) {
  const request = await wallet.prepareTransactionRequest({ data });
  const signed = await wallet.signTransaction(request);
  hash = keccak256(signed);
  console.log('Operator gas sponsor deployment', hash);
  assert.equal(await publicClient.sendRawTransaction({ serializedTransaction: signed }), hash);
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 60_000 });
const address = receipt.contractAddress;
assert.ok(address && receipt.status === 'success');
const contract = { address, abi };
const [tx, code, settings, treasury] = await Promise.all([
  publicClient.getTransaction({ hash }), publicClient.getCode({ address }),
  publicClient.readContract({ ...contract, functionName: 'settings' }),
  publicClient.readContract({ ...contract, functionName: 'treasury' }),
]);
assert.ok(isAddressEqual(tx.from, wallet.account.address) && tx.to === null && tx.input === data && code);
assert.ok(isAddressEqual(treasury, sportsbook.treasury));
assert.equal(code.length, deployedBytecode.object.length);
const runtime = Buffer.from(code.slice(2), 'hex');
for (const { start, length } of Object.values(deployedBytecode.immutableReferences).flat()) runtime.fill(0, start, start + length);
assert.ok(runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex')));
assert.deepEqual(settings.map(({ wallet, minimum, target }) => [wallet.toLowerCase(), minimum, target]),
  operators.map(({ wallet, minimum, target }) => [wallet.toLowerCase(), minimum, target]));
const record = {
  chainId: chain.id, address, tx: hash, block: String(receipt.blockNumber), treasury, runtimeHash: keccak256(code),
  operators: operators.map(({ role, wallet, minimum, target }) =>
    ({ role, wallet, minimum: formatEther(minimum), target: formatEther(target) })),
};
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
