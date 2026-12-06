import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { getAddress, isAddressEqual } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.SPORTSBOOK_DEPLOYMENT_RECORD || new URL('../deployments/sportsbook.json', import.meta.url);
if (existsSync(output)) throw new Error('Sportsbook deployment record exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge chain.');
const parent = JSON.parse(readFileSync(process.env.SPORTS_DEPLOYMENT_RECORD || new URL('../deployments/sports.json', import.meta.url)));
const currency = JSON.parse(readFileSync(process.env.TOKEN_DEPLOYMENT_RECORD || new URL('../deployments/reserve-token.json', import.meta.url))).address;
if (parent.chainId !== chain.id || !isAddressEqual(parent.currency, currency)) throw new Error('Wrong registry or payment token.');
const wallet = walletFor('DEPLOY_KEY');
const treasury = getAddress(process.env.TREASURY_ADDRESS ?? '');
if (isAddressEqual(treasury, wallet.account.address)) throw new Error('Use a dedicated reserve treasury.');
const { abi, bytecode } = artifact('Sportsbook');
const hash = await wallet.deployContract({
  abi, bytecode: bytecode.object,
  args: [parent.market.address, currency, parent.registrar, treasury],
});
console.log('Sportsbook submitted', hash);
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Sportsbook deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const current = await publicClient.readContract({ address, abi, functionName: 'publisher' });
if (!isAddressEqual(current, parent.registrar)) throw new Error('Invalid price publisher.');
const payment = await publicClient.readContract({ address, abi, functionName: 'token' });
if (!isAddressEqual(payment, currency)) throw new Error('Wrong sportsbook payment token.');
const brand = await publicClient.readContract({ address, abi, functionName: 'BRAND' });
if (brand !== 'Glovaryn') throw new Error('Unexpected sportsbook brand.');
const data = {
  chainId: chain.id, brand, registry: parent.market.address, publisher: parent.registrar,
  treasury, currency, address, tx: hash, block: String(blockNumber), models: true, cashout: true,
};
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
