import { existsSync, writeFileSync } from 'node:fs';
import { isAddressEqual, isHash, keccak256 } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const record = process.env.LOSS_SETTLEMENT_DEPLOYMENT_RECORD || new URL('../deployments/loss-settlement.json', import.meta.url);
if (existsSync(record)) throw new Error('Loss settlement is already recorded.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LitVM network.');
const wallet = walletFor('DEPLOY_KEY');
const { bytecode, deployedBytecode } = artifact('LossSettlement');
const data = bytecode.object;
let hash = process.argv[2];
if (hash && !isHash(hash)) throw new Error('Pass a deployment transaction hash to resume.');
if (!hash) {
  const request = await wallet.prepareTransactionRequest({ data });
  const signed = await wallet.signTransaction(request);
  hash = keccak256(signed);
  console.log('Loss settlement deployment', hash);
  if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) {
    throw new Error('RPC returned a different transaction hash.');
  }
}
const [transaction, receipt] = await Promise.all([
  publicClient.getTransaction({ hash }),
  publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 60_000 }),
]);
const { contractAddress: address, blockNumber } = receipt;
if (receipt.status !== 'success' || !address || transaction.to !== null || transaction.input !== data ||
    !isAddressEqual(transaction.from, wallet.account.address) || await publicClient.getCode({ address }) !== deployedBytecode.object) {
  throw new Error('Loss settlement deployment failed bytecode verification.');
}
const deployment = { chainId: chain.id, address, tx: hash, block: String(blockNumber) };
writeFileSync(record, JSON.stringify(deployment, null, 2) + '\n', { flag: 'wx' });
console.log(deployment);
