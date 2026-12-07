import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeDeployData, isAddressEqual, isHash, keccak256 } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const registry = JSON.parse(readFileSync(process.env.SPORTS_DEPLOYMENT_RECORD || new URL('../deployments/sports.json', import.meta.url)));
const output = process.env.HALF_TIME_DEPLOYMENT_RECORD || new URL('../deployments/half-time-results.json', import.meta.url);
if (existsSync(output)) throw new Error('HalfTimeResults is already recorded.');
const [resumeHash, extra] = process.argv.slice(2);
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Pass a deployment transaction hash to resume.');
if (await publicClient.getChainId() !== chain.id || registry.chainId !== chain.id) throw new Error('Wrong LiteForge network.');
const { abi, bytecode, deployedBytecode } = artifact('HalfTimeResults');
const sports = registry.market.address;
const data = encodeDeployData({ abi, bytecode: bytecode.object, args: [sports] });
let hash = resumeHash;
if (!hash) {
  const wallet = walletFor('DEPLOY_KEY');
  const signed = await wallet.signTransaction(await wallet.prepareTransactionRequest({ data }));
  hash = keccak256(signed);
  console.log('HalfTimeResults deployment', hash);
  if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) throw new Error('Unexpected deployment hash.');
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 60000 });
const { contractAddress: address, blockNumber } = receipt;
const tx = await publicClient.getTransaction({ hash });
if (receipt.status !== 'success' || !address || tx.to || tx.input.toLowerCase() !== data.toLowerCase()) {
  throw new Error('HalfTimeResults deployment failed verification.');
}
const [code, registered] = await Promise.all([
  publicClient.getCode({ address }),
  publicClient.readContract({ abi, address, functionName: 'sports' }),
]);
const runtime = Buffer.from(code?.slice(2) ?? '', 'hex');
for (const { start, length } of Object.values(deployedBytecode.immutableReferences ?? {}).flat()) runtime.fill(0, start, start + length);
if (!isAddressEqual(registered, sports) || !runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex'))) {
  throw new Error('HalfTimeResults runtime or fixture registry differs.');
}
const record = { chainId: chain.id, registry: sports, address, tx: hash, block: String(blockNumber) };
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
