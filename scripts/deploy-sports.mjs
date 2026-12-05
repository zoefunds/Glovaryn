import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { getAddress, isAddressEqual } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = new URL('../deployments/sports.json', import.meta.url);
if (existsSync(output)) throw new Error('Sports deployment record already exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LitVM chain.');
const parent = JSON.parse(readFileSync(new URL('../deployments/litvm.json', import.meta.url)));
const wallet = walletFor('DEPLOY_KEY');
const { abi, bytecode } = artifact('SportsHub');
const registrar = getAddress(process.env.REGISTRAR_ADDRESS ?? '');
if (isAddressEqual(registrar, wallet.account.address)) throw new Error('Use a dedicated registrar.');
const hash = await wallet.deployContract({
  abi, bytecode: bytecode.object,
  args: [parent.token.address, parent.settlementSigner, registrar],
});
console.log('SportsHub submitted', hash);
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('SportsHub deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const actual = await publicClient.readContract({ address, abi, functionName: 'fixtureRegistrar' });
if (!isAddressEqual(registrar, actual)) throw new Error('Unexpected SportsHub registrar.');
const data = {
  chainId: chain.id,
  registrar,
  settlementSigner: parent.settlementSigner,
  market: { address, tx: hash, block: String(blockNumber) },
};
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
