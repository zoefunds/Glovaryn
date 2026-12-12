import { deepEqual, equal } from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import bankerBook from '../deployments/banker-sportsbook.json' with { type: 'json' };
import flexiBook from '../deployments/flexi-sportsbook.json' with { type: 'json' };
import currentLossHelper from '../deployments/refresh/loss-settlement.json' with { type: 'json' };
import { releaseLosses, reserveBooks } from '../scripts/reserve-sweep.mjs';
import { scanAutoCashout } from '../scripts/auto-cashout.mjs';

const address = bankerBook.address;
const eventAbi = parseAbi(['event BetSettled(uint256 indexed betId,uint8 grade,uint256 payout)']);

function reserve(total, losses, bookAddress = address) {
  const remaining = new Set(losses);
  const pages = [];
  const writes = [];
  const client = {
    getChainId: async () => 4441,
    async readContract({ address: target, functionName, args }) {
      if (functionName === 'reserved') return 1n;
      if (functionName === 'betCount') return total;
      equal(functionName, 'findLosses');
      equal(target, currentLossHelper.address);
      const [book, first, count] = args;
      equal(book, bookAddress);
      pages.push([first, count]);
      let mask = 0;
      for (let offset = 0; offset < count; ++offset) {
        if (remaining.has(first + BigInt(offset))) mask |= 1 << offset;
      }
      return mask;
    },
    async simulateContract({ address: target, functionName, args }) {
      equal(functionName, 'release');
      equal(target, currentLossHelper.address);
      equal(args[0], bookAddress);
      return { request: args[1] };
    },
    waitForTransactionReceipt: async () => ({ status: 'success', logs: writes.at(-1).map(betId => ({
      address: bookAddress,
      topics: encodeEventTopics({ abi: eventAbi, eventName: 'BetSettled', args: { betId } }),
      data: encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }], [2, 0n]),
    })) }),
  };
  const signer = { async writeContract(ids) {
    writes.push(ids);
    for (const id of ids) remaining.delete(id);
    return '0x01';
  } };
  return { sweep: through => releaseLosses({ address: bookAddress, through }, client, signer), pages, writes, remaining };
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

test('the settlement worker discovers Flexi and releases its losing tickets through the current registry helper', async () => {
  equal(reserveBooks.filter(book => book.address === flexiBook.address).length, 1);
  const { sweep, writes } = reserve(2n, [1n], flexiBook.address);
  equal(await sweep(), undefined);
  deepEqual(writes, [[1n]]);
});

test('Auto Cashout keeps one armed-ticket index snapshot across bounded quote pages', async context => {
  const sportsbook = '0x1111111111111111111111111111111111111111';
  const rules = '0x2222222222222222222222222222222222222222';
  const registry = '0x3333333333333333333333333333333333333333';
  const currency = '0x4444444444444444444444444444444444444444';
  const previous = process.env.AUTO_CASHOUT_SPORTSBOOK;
  process.env.AUTO_CASHOUT_SPORTSBOOK = sportsbook;
  context.after(() => {
    if (previous === undefined) delete process.env.AUTO_CASHOUT_SPORTSBOOK;
    else process.env.AUTO_CASHOUT_SPORTSBOOK = previous;
  });
  const armed = [21n, 28n, 33n, 42n, 50n, 56n, 71n, 72n, 83n, 94n];
  const requested = [];
  const client = {
    getChainId: async () => 4441,
    getBlockNumber: async () => 100n,
    async readContract({ address, functionName, args, blockNumber }) {
      if (functionName === 'active') {
        equal(address, rules);
        equal(blockNumber, 100n);
        equal(args[1], 8n);
        return [BigInt(armed.length), armed.slice(Number(args[0]), Number(args[0] + args[1]))];
      }
      return ({ cashoutRules: rules, sports: registry, token: currency, sportsbook })[functionName];
    },
    async multicall({ contracts }) {
      requested.push(contracts.map(({ args: [id] }) => id));
      return contracts.map(() => [0n, 1n]);
    },
  };
  const job = { address: sportsbook, auto: true, slot: 1, offset: '0' };
  const deployment = { registry, currency };
  const next = await scanAutoCashout(job, client, undefined, deployment);
  deepEqual(next, { ...job, offset: '8', block: '100' });
  equal(await scanAutoCashout(next, client, undefined, deployment), undefined);
  deepEqual(requested, [armed.slice(0, 8), armed.slice(8)]);
});
