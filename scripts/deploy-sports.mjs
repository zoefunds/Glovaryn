import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { getAddress, isAddressEqual } from 'viem';
import catalog from '../shared/leagues.json' with { type: 'json' };
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.SPORTS_DEPLOYMENT_RECORD || new URL('../deployments/sports.json', import.meta.url);
if (existsSync(output)) throw new Error('Sports deployment record already exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LitVM chain.');
const tokenRecord = process.env.TOKEN_DEPLOYMENT_RECORD || new URL('../deployments/reserve-token.json', import.meta.url);
const currency = JSON.parse(readFileSync(tokenRecord)).address;
const wallet = walletFor('DEPLOY_KEY');
const { abi, bytecode } = artifact('SportsHub');
const registrar = getAddress(process.env.REGISTRAR_ADDRESS ?? '');
const settlementSigner = getAddress(process.env.SETTLEMENT_ADDRESS ?? '');
if (isAddressEqual(registrar, wallet.account.address)) throw new Error('Use a dedicated registrar.');
const hash = await wallet.deployContract({
  abi, bytecode: bytecode.object,
  args: [currency, settlementSigner, registrar],
});
console.log('SportsHub submitted', hash);
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('SportsHub deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const [actualRegistrar, actualSigner, actualToken, competitionCount, brand] = await Promise.all([
  publicClient.readContract({ address, abi, functionName: 'fixtureRegistrar' }),
  publicClient.readContract({ address, abi, functionName: 'settlementSigner' }),
  publicClient.readContract({ address, abi, functionName: 'token' }),
  publicClient.readContract({ address, abi, functionName: 'COMPETITION_COUNT' }),
  publicClient.readContract({ address, abi, functionName: 'BRAND' }),
]);
if (!isAddressEqual(registrar, actualRegistrar) || !isAddressEqual(settlementSigner, actualSigner) ||
    !isAddressEqual(currency, actualToken) || competitionCount !== catalog.length || brand !== 'Glovaryn') {
  throw new Error('Unexpected fixture registry configuration.');
}
const data = {
  chainId: chain.id,
  brand,
  competitionCount,
  registrar,
  settlementSigner,
  currency,
  market: { address, tx: hash, block: String(blockNumber) },
};
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
