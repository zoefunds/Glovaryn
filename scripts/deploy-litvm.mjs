import { existsSync, writeFileSync } from 'node:fs';
import { getAddress, isAddressEqual } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = new URL('../deployments/litvm.json', import.meta.url);
if (existsSync(output)) throw new Error('Deployment record exists. Move it aside before redeploying.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LitVM chain.');
const wallet = walletFor('DEPLOY_KEY');
const settlementSigner = getAddress(process.env.SETTLEMENT_ADDRESS ?? '');
if (isAddressEqual(settlementSigner, wallet.account.address)) throw new Error('Use a dedicated settlement signer.');
const { abi, bytecode } = artifact('ZUSD');
const hash = await wallet.deployContract({ abi, bytecode: bytecode.object, args: [] });
console.log('zUSDC submitted', hash);
const { status, contractAddress, blockNumber } = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 });
if (status !== 'success' || !contractAddress || !await publicClient.getCode({ address: contractAddress })) {
  throw new Error(`zUSDC deployment did not produce a contract. Inspect ${hash}.`);
}
const data = { chainId: chain.id, settlementSigner, token: { address: contractAddress, tx: hash, block: String(blockNumber) } };
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
