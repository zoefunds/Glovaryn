import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeDeployData, isAddressEqual, isHash, keccak256 } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.IN_PLAY_DEPLOYMENT_RECORD || new URL('../deployments/sportsbook-in-play.json', import.meta.url);
const prematch = JSON.parse(readFileSync(process.env.SPORTSBOOK_DEPLOYMENT_RECORD || new URL('../deployments/sportsbook.json', import.meta.url)));
if (existsSync(output)) throw new Error('In-play deployment record already exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge chain.');

const wallet = walletFor('DEPLOY_KEY');
const publisher = walletFor('IN_PLAY_PRICE_KEY').account.address;
const { currency, treasury } = prematch;
const selectedRegistry = process.env.SPORTS_DEPLOYMENT_RECORD;
const registryRecord = selectedRegistry ? JSON.parse(readFileSync(selectedRegistry)) : undefined;
if (registryRecord && (registryRecord.chainId !== chain.id || !isAddressEqual(registryRecord.currency, currency))) {
  throw new Error('The selected registry must use the current LiteForge zUSDC.');
}
const registry = registryRecord?.market.address ?? prematch.registry;
if ([prematch.publisher, treasury, wallet.account.address].some(address => isAddressEqual(address, publisher))) {
  throw new Error('The in-play sportsbook needs a dedicated publisher.');
}
const { abi, bytecode, deployedBytecode } = artifact('LiveSportsbook');
const data = encodeDeployData({ abi, bytecode: bytecode.object, args: [registry, currency, publisher, treasury] });
let hash = process.argv[2];
if (hash && !isHash(hash)) throw new Error('Pass a deployment transaction hash to resume.');
if (!hash) {
  const request = await wallet.prepareTransactionRequest({ data });
  const signed = await wallet.signTransaction(request);
  hash = keccak256(signed);
  console.log('In-play deployment transaction', hash);
  try {
    if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) {
      throw new Error('RPC returned a different hash.');
    }
  } catch {
    throw new Error(`Submission could not be confirmed. Check ${hash} before retrying and pass the hash to resume.`);
  }
}

const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 120000 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('In-play deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const transaction = await publicClient.getTransaction({ hash });
if (!isAddressEqual(transaction.from, wallet.account.address) || transaction.to !== null || transaction.input !== data) {
  throw new Error('Transaction does not match the expected in-play deployment.');
}

const contract = { address, abi };
const [code, activeRegistry, activeToken, activePublisher, activeTreasury, state, reserve, brand] = await Promise.all([
  publicClient.getCode({ address }),
  publicClient.readContract({ ...contract, functionName: 'sports' }),
  publicClient.readContract({ ...contract, functionName: 'token' }),
  publicClient.readContract({ ...contract, functionName: 'publisher' }),
  publicClient.readContract({ ...contract, functionName: 'treasury' }),
  publicClient.readContract({ ...contract, functionName: 'liveState', args: [1n] }),
  publicClient.readContract({ ...contract, functionName: 'freeReserve' }),
  publicClient.readContract({ ...contract, functionName: 'BRAND' }),
]);
if (code?.length !== deployedBytecode.object.length || !isAddressEqual(activeRegistry, registry) ||
    !isAddressEqual(activeToken, currency) || !isAddressEqual(activePublisher, publisher) ||
    !isAddressEqual(activeTreasury, treasury) || state[0] !== 0n || state[4] || reserve !== 0n || brand !== 'Glovaryn') {
  throw new Error('The staged sportsbook configuration did not match the expected deployment.');
}
const record = { chainId: chain.id, brand, registry, currency, publisher, treasury, address, tx: hash, block: String(blockNumber) };
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
