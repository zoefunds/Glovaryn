import { readFileSync } from 'node:fs';
import { isAddressEqual, parseUnits } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const [raw, claimFlag] = process.argv.slice(2);
if (!/^\d+(\.\d{1,6})?$/.test(raw ?? '')) {
  throw new Error('Usage: node --env-file=.env scripts/fund-reserve.mjs <zUSDC amount> [--claim]');
}
const amount = parseUnits(raw, 6);
if (amount <= 0n) throw new Error('Reserve deposit must be positive.');
const record = JSON.parse(readFileSync(process.env.SPORTSBOOK_DEPLOYMENT_RECORD || new URL('../deployments/sportsbook.json', import.meta.url)));
if (await publicClient.getChainId() !== chain.id || record.chainId !== chain.id) throw new Error('Wrong LiteForge chain.');
const sportsbook = { address: record.address, abi: artifact('Sportsbook').abi };
const currency = await publicClient.readContract({ ...sportsbook, functionName: 'token' });
const token = { address: currency, abi: artifact('ZUSD').abi };
const wallet = walletFor('TREASURY_KEY');
const treasury = await publicClient.readContract({ ...sportsbook, functionName: 'treasury' });
if (!isAddressEqual(treasury, wallet.account.address) || !isAddressEqual(currency, record.currency)) throw new Error('Wrong treasury or payment token.');
async function send(config, functionName, args = []) {
  const { request } = await publicClient.simulateContract({ ...config, functionName, args, account: wallet.account });
  const hash = await wallet.writeContract(request);
  if ((await publicClient.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error(`Reverted ${hash}`);
  console.log(functionName, hash);
}
const balance = () => publicClient.readContract({ ...token, functionName: 'balanceOf', args: [wallet.account.address] });
if (claimFlag === '--claim' && await balance() < amount) await send(token, 'claim');
if (await balance() < amount) throw new Error('Treasury wallet has insufficient zUSDC.');
await send(token, 'approve', [sportsbook.address, amount]);
await send(sportsbook, 'depositReserve', [amount]);
console.log('Free reserve', String(await publicClient.readContract({ ...sportsbook, functionName: 'freeReserve' })));
