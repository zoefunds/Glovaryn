import { existsSync, writeFileSync } from 'node:fs';
import { isAddressEqual, isHash, keccak256 } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const options = process.argv.slice(2);
const multiBook = options[0] === '--multi-book';
const [resumeHash, extra] = multiBook ? options.slice(1) : options;
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Pass a deployment transaction hash to resume.');
const recordName = multiBook ? 'multi-book-win-claims.json' : 'win-claims.json';
const output = process.env.WIN_CLAIMS_DEPLOYMENT_RECORD || new URL(`../deployments/${recordName}`, import.meta.url);
if (existsSync(output)) throw new Error('The win claims contract is already recorded.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge network.');
const wallet = walletFor('DEPLOY_KEY');
const { bytecode, deployedBytecode } = artifact(multiBook ? 'MultiBookWinClaims' : 'WinClaims');
const data = bytecode.object;
let hash = resumeHash;
if (!hash) {
  const signed = await wallet.signTransaction(await wallet.prepareTransactionRequest({ data }));
  hash = keccak256(signed);
  console.log('WinClaims deployment', hash);
  if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) throw new Error('Unexpected deployment hash.');
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 60000 });
const { contractAddress: address, blockNumber } = receipt;
const tx = await publicClient.getTransaction({ hash });
if (receipt.status !== 'success' || !address || tx.to || tx.input !== data || !isAddressEqual(tx.from, wallet.account.address) ||
    await publicClient.getCode({ address }) !== deployedBytecode.object) throw new Error('WinClaims deployment failed verification.');
const record = { chainId: chain.id, address, tx: hash, block: String(blockNumber) };
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
