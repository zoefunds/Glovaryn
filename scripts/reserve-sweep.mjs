import { isAddressEqual, parseAbi, parseEventLogs } from 'viem';
import deployed from '../deployments/loss-settlement.json' with { type: 'json' };
import current from '../deployments/sportsbook.json' with { type: 'json' };
import live from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import period from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalves from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';

const bookAbi = parseAbi([
  'function betCount() view returns (uint256)',
  'function reserved() view returns (uint256)',
  'event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)',
]);
const releaseContract = { address: deployed.address, abi: parseAbi([
  'function findLosses(address sportsbook,uint256 first,uint256 count) view returns (uint16)',
  'function release(address sportsbook,uint256[] ids)',
]) };
const pageSize = 8n;
export const reserveBooks = [current, live, period, bothHalves];

export async function releaseLosses({ address, through }, client = publicClient, signer) {
  if (deployed.chainId !== chain.id || await client.getChainId() !== chain.id) throw new Error('Wrong LitVM reserve network.');
  const book = { address, abi: bookAbi };
  const available = await client.readContract({ ...book, functionName: 'reserved' });
  if (!available) return;
  const end = through === undefined ? await client.readContract({ ...book, functionName: 'betCount' }) : BigInt(through);
  if (end < 1n) return;
  const count = end < pageSize ? end : pageSize;
  const first = end - count + 1n;
  const mask = await client.readContract({ ...releaseContract, functionName: 'findLosses', args: [address, first, count] });
  const ids = Array.from({ length: Number(count) }, (_, offset) => first + BigInt(offset))
    .filter((_, offset) => (mask & (1 << offset)) !== 0);
  if (ids.length) {
    const wallet = signer ?? walletFor('RESERVE_SWEEP_KEY');
    const { request } = await client.simulateContract({ ...releaseContract, functionName: 'release', args: [address, ids], account: wallet.account });
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 20_000 });
    if (receipt.status !== 'success') throw new Error(`Reserve release reverted: ${hash}`);
    const released = parseEventLogs({ abi: book.abi, eventName: 'BetSettled', logs: receipt.logs
      .filter(log => isAddressEqual(log.address, address)) });
    if (released.some(({ args }) => args.grade !== 2 || args.payout !== 0n)) throw new Error('Unexpected reserve release.');
    console.log('Released losing ticket liabilities', address, released.map(({ args }) => String(args.betId)).join(','), hash);
  }
  return first > 1n ? String(first - 1n) : undefined;
}
