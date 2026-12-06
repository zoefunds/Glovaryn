import { existsSync, writeFileSync } from 'node:fs';
import { getAddress, isAddressEqual, parseUnits, zeroAddress } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.TOKEN_DEPLOYMENT_RECORD || new URL('../deployments/reserve-token.json', import.meta.url);
if (existsSync(output)) throw new Error('Reserve token deployment already exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge chain.');
const previous = getAddress(process.env.LEGACY_ZUSD_ADDRESS || zeroAddress);
const treasury = getAddress(process.env.TREASURY_ADDRESS ?? '');
const wallet = walletFor('DEPLOY_KEY');
if (isAddressEqual(treasury, wallet.account.address)) throw new Error('Use a dedicated reserve treasury.');
const { abi, bytecode } = artifact('ReserveZUSD');
const hash = await wallet.deployContract({ abi, bytecode: bytecode.object, args: [previous, treasury] });
console.log('Reserve token submitted', hash);
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 90000 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Reserve token deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const token = { address, abi };
const [legacy, issued, balance, name, symbol] = await Promise.all([
  publicClient.readContract({ ...token, functionName: 'legacyToken' }),
  publicClient.readContract({ ...token, functionName: 'totalSupply' }),
  publicClient.readContract({ ...token, functionName: 'balanceOf', args: [treasury] }),
  publicClient.readContract({ ...token, functionName: 'name' }),
  publicClient.readContract({ ...token, functionName: 'symbol' }),
]);
if (!isAddressEqual(legacy, previous) || issued !== parseUnits('2000000000', 6) || balance !== issued ||
    name !== 'Glovaryn Test USD' || symbol !== 'zUSDC') {
  throw new Error('Reserve token genesis balance or conversion token is incorrect.');
}
const data = { chainId: chain.id, address, tx: hash, block: String(blockNumber), legacy, treasury, name, symbol };
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
