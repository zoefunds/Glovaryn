import { isAddressEqual, parseAbi, parseEventLogs } from 'viem';
import deployed from '../deployments/loss-settlement.json' with { type: 'json' };
import current from '../deployments/sportsbook.json' with { type: 'json' };
import live from '../deployments/sportsbook-in-play.json' with { type: 'json' };
import period from '../deployments/sportsbook-period.json' with { type: 'json' };
import bothHalves from '../deployments/sportsbook-both-halves.json' with { type: 'json' };
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import stagedAutoBook from '../deployments/football-auto-cashout.json' with { type: 'json' };
import refreshBook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import refreshLoss from '../deployments/refresh/loss-settlement.json' with { type: 'json' };
import bankerBook from '../deployments/banker-sportsbook.json' with { type: 'json' };
import flexiBook from '../deployments/flexi-sportsbook.json' with { type: 'json' };
import { configuredAutoCashout } from './auto-cashout.mjs';
import { chain, publicClient, walletFor } from './litvm.mjs';

const bookAbi = parseAbi([
  'function betCount() view returns (uint256)',
  'function reserved() view returns (uint256)',
  'event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)',
]);
const releaseAbi = parseAbi([
  'function findLosses(address sportsbook,uint256 first,uint256 count) view returns (uint16)',
  'function release(address sportsbook,uint256[] ids)',
]);
const pageSize = 8n;
const pagesPerJob = 4;
const releaseLimit = 8;
const autoCashout = configuredAutoCashout();
export const reserveBooks = [current, live, period, bothHalves, footballBook, stagedAutoBook, refreshBook];
for (const staged of [bankerBook, flexiBook]) {
  if (!reserveBooks.some(book => isAddressEqual(book.address, staged.address))) reserveBooks.push(staged);
}
if (autoCashout && !reserveBooks.some(book => isAddressEqual(book.address, autoCashout.address))) {
  reserveBooks.push({ address: autoCashout.address, registry: footballBook.registry });
}

async function findPageLosses(client, releaseContract, address, end) {
  const count = end < pageSize ? end : pageSize;
  const first = end - count + 1n;
  const mask = await client.readContract({ ...releaseContract, functionName: 'findLosses', args: [address, first, count] });
  const ids = [];
  for (let offset = Number(count) - 1; offset >= 0; --offset) {
    if (mask & (1 << offset)) ids.push(first + BigInt(offset));
  }
  return { ids, next: first - 1n };
}

export async function releaseLosses({ address, through }, client = publicClient, signer) {
  const bookDeployment = reserveBooks.find(book => isAddressEqual(address, book.address));
  const helper = bookDeployment && isAddressEqual(bookDeployment.registry, refreshBook.registry) ? refreshLoss : deployed;
  if (helper.chainId !== chain.id || await client.getChainId() !== chain.id) throw new Error('Wrong LitVM reserve network.');
  const releaseContract = { address: helper.address, abi: releaseAbi };
  const book = { address, abi: bookAbi };
  const reserved = await client.readContract({ ...book, functionName: 'reserved' });
  if (!reserved) return;
  const end = through === undefined ? await client.readContract({ ...book, functionName: 'betCount' }) : BigInt(through);
  if (end < 1n) return;
  const newest = await findPageLosses(client, releaseContract, address, end);
  let next = newest.next;
  let ids = newest.ids;
  if (ids.length < releaseLimit && next) {
    // Keep each RPC call within the same grading limit as a single page.
    const olderEnds = Array.from({ length: pagesPerJob - 1 }, (_, index) => next - BigInt(index) * pageSize)
      .filter(pageEnd => pageEnd > 0n);
    const olderPages = await Promise.all(olderEnds.map(pageEnd => findPageLosses(client, releaseContract, address, pageEnd)));
    ids = ids.concat(olderPages.flatMap(page => page.ids));
    next = olderPages.at(-1).next;
    if (ids.length > releaseLimit) {
      ids = ids.slice(0, releaseLimit);
      // A continuation must revisit every older loss that did not fit the write.
      next = ids.at(-1) - 1n;
    }
  }
  if (ids.length) {
    const wallet = signer ?? walletFor('RESERVE_SWEEP_KEY');
    const { request } = await client.simulateContract({ ...releaseContract, functionName: 'release', args: [address, ids], account: wallet.account });
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 20_000 });
    if (receipt.status !== 'success') throw new Error(`Reserve release reverted: ${hash}`);
    const released = parseEventLogs({ abi: book.abi, eventName: 'BetSettled', logs: receipt.logs
      .filter(log => isAddressEqual(log.address, address)) });
    if (released.some(({ args }) => args.grade !== 2 || args.payout !== 0n)) throw new Error('Unexpected reserve release.');
    if (released.length) {
      console.log('Released losing ticket liabilities', address, released.map(({ args }) => String(args.betId)).join(','), hash);
    }
  }
  return next > 0n ? String(next) : undefined;
}
