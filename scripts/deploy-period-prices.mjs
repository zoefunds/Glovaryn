import { existsSync, writeFileSync } from 'node:fs';
import { isHash, keccak256 } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.PERIOD_PRICES_DEPLOYMENT_RECORD || new URL('../deployments/both-halves-prices.json', import.meta.url);
if (existsSync(output)) throw new Error('The period pricing contract is already recorded.');
const [resumeHash, extra] = process.argv.slice(2);
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Pass a deployment transaction hash to resume.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge chain.');

const { bytecode, deployedBytecode } = artifact('PeriodPrices');
const data = bytecode.object;
let hash = resumeHash;
if (!hash) {
  const wallet = walletFor('DEPLOY_KEY');
  const signed = await wallet.signTransaction(await wallet.prepareTransactionRequest({ data }));
  hash = keccak256(signed);
  console.log('PeriodPrices deployment', hash);
  if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) throw new Error('Unexpected deployment hash.');
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 120000 });
const { contractAddress: address, blockNumber } = receipt;
const tx = await publicClient.getTransaction({ hash });
if (receipt.status !== 'success' || !address || tx.to !== null || tx.input !== data ||
    await publicClient.getCode({ address }) !== deployedBytecode.object) throw new Error('Period pricing deployment failed verification.');
const record = { chainId: chain.id, address, tx: hash, block: String(blockNumber), periods: 2 };
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
