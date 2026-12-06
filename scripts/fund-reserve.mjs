import { readFileSync } from 'node:fs';
import { parseUnits } from 'viem';
import { artifact, publicClient, walletFor } from './litvm.mjs';

const [raw, claimFlag] = process.argv.slice(2);
if (!/^\d+(\.\d{1,6})?$/.test(raw ?? '')) {
  throw new Error('Usage: node --env-file=.env scripts/fund-reserve.mjs <zUSDC amount> [--claim]');
}
const amount = parseUnits(raw, 6);
if (amount <= 0n) throw new Error('Reserve deposit must be positive.');
const record = name => JSON.parse(readFileSync(new URL(`../deployments/${name}.json`, import.meta.url)));
const sportsbook = { address: record('sportsbook').address, abi: artifact('Sportsbook').abi };
const currency = await publicClient.readContract({ ...sportsbook, functionName: 'token' });
const token = { address: currency, abi: artifact('ZUSD').abi };
const wallet = walletFor('TREASURY_KEY');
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
