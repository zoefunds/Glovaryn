import { deepEqual, equal } from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { releaseLosses, reserveBooks } from '../scripts/reserve-sweep.mjs';

const address = reserveBooks.at(-1).address;
const eventAbi = parseAbi(['event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)']);

function reserve(total, losses) {
  const remaining = new Set(losses);
  const pages = [];
  const writes = [];
  const client = {
    getChainId: async () => 4441,
    async readContract({ functionName, args }) {
      if (functionName === 'reserved') return 1n;
      if (functionName === 'betCount') return total;
      equal(functionName, 'findLosses');
      const [book, first, count] = args;
      equal(book, address);
      pages.push([first, count]);
      let mask = 0;
      for (let offset = 0; offset < count; ++offset) {
        if (remaining.has(first + BigInt(offset))) mask |= 1 << offset;
      }
      return mask;
    },
    async simulateContract({ functionName, args }) {
      equal(functionName, 'release');
      equal(args[0], address);
      return { request: args[1] };
    },
    waitForTransactionReceipt: async () => ({ status: 'success', logs: writes.at(-1).map(betId => ({
      address,
      topics: encodeEventTopics({ abi: eventAbi, eventName: 'BetSettled', args: { betId } }),
      data: encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }], [2, 0n]),
    })) }),
  };
  const signer = { async writeContract(ids) {
    writes.push(ids);
    for (const id of ids) remaining.delete(id);
    return '0x01';
  } };
  return { sweep: through => releaseLosses({ address, through }, client, signer), pages, writes, remaining };
}

test('one job scans four limited RPC pages and sends sparse losses together', async () => {
  const losses = [256n, 249n, 232n, 225n, 224n];
  const { sweep, pages, writes } = reserve(256n, losses);
  equal(await sweep(), '224');
  deepEqual(pages, [[249n, 8n], [241n, 8n], [233n, 8n], [225n, 8n]]);
  deepEqual(writes, [losses.slice(0, 4)]);
});

test('the continuation revisits overflow losses without releasing any ticket twice', async () => {
  const losses = [30n, 29n, 28n, 27n, 22n, 21n, 20n, 19n, 18n, 4n];
  const { sweep, writes, remaining } = reserve(34n, losses);
  const next = await sweep();
  equal(next, '18');
  equal(await sweep(next), undefined);
  equal(await sweep(next), undefined);
  deepEqual(writes, [losses.slice(0, 8), losses.slice(8)]);
  equal(remaining.size, 0);
});

test('a full newest page leaves older RPC reads to the next job', async () => {
  const losses = [18n, 17n, 16n, 15n, 14n, 13n, 12n, 11n];
  const { sweep, pages, writes } = reserve(18n, losses);
  equal(await sweep(), '10');
  deepEqual(pages, [[11n, 8n]]);
  deepEqual(writes, [losses]);
  equal(await sweep('10'), undefined);
  deepEqual(pages.slice(1), [[3n, 8n], [1n, 2n]]);
  equal(writes.length, 1);
});
