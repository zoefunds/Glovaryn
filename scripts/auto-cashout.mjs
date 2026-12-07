import { ContractFunctionRevertedError, isAddress, isAddressEqual, parseAbi, parseEventLogs } from 'viem';
import footballBook from '../deployments/football-sportsbook.json' with { type: 'json' };
import refreshBook from '../deployments/refresh/sportsbook.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { relaySettlementTransaction } from './settlement-core.mjs';

const sportsbookAbi = parseAbi([
  'function sports() view returns (address)',
  'function token() view returns (address)',
  'function cashoutRules() view returns (address)',
  'function autoCashoutQuote(uint256 id) view returns (uint256 amount, uint64 revision)',
  'function executeAutoCashout(uint256 id, uint64 expectedRevision)',
  'event AutoCashoutExecuted(uint256 indexed id, uint64 revision, uint256 amount)',
  'error AutoCashoutNotReady()',
]);
const rulesAbi = parseAbi([
  'function sportsbook() view returns (address)',
  'function active(uint256 offset, uint256 limit) view returns (uint256 total, uint256[] ids)',
]);
const pageSize = 8n;
const rulesByBook = new Map();

export function configuredAutoCashout() {
  const address = process.env.AUTO_CASHOUT_SPORTSBOOK;
  if (!address) return;
  if (!isAddress(address)) throw new Error('Invalid Auto Cashout sportsbook address.');
  return { address, abi: sportsbookAbi };
}

async function rulesFor(book, client, deployment = isAddressEqual(book.address, refreshBook.address) ? refreshBook : footballBook) {
  if (client === publicClient && rulesByBook.has(book.address)) return rulesByBook.get(book.address);
  const [rulesAddress, registry, token, chainId] = await Promise.all([
    ...['cashoutRules', 'sports', 'token'].map(functionName => client.readContract({ ...book, functionName })),
    client.getChainId(),
  ]);
  if (chainId !== chain.id || !isAddressEqual(registry, deployment.registry) || !isAddressEqual(token, deployment.currency)) {
    throw new Error('Wrong Auto Cashout chain or fixture registry.');
  }
  const rules = { address: rulesAddress, abi: rulesAbi };
  if (!isAddressEqual(await client.readContract({ ...rules, functionName: 'sportsbook' }), book.address)) {
    throw new Error('Wrong Auto Cashout rules contract.');
  }
  if (client === publicClient) rulesByBook.set(book.address, rules);
  return rules;
}

export async function hasAutoCashoutRules(book, client = publicClient) {
  const rules = await rulesFor(book, client);
  const [count] = await client.readContract({ ...rules, functionName: 'active', args: [0n, 0n] });
  return count !== 0n;
}

export async function scanAutoCashout(job, client = publicClient, signer, deployment) {
  const book = configuredAutoCashout();
  if (!book || !isAddressEqual(book.address, job.address)) return;
  const deadline = Date.now() + 25_000;
  const rules = await rulesFor(book, client, deployment);
  const blockNumber = job.block === undefined ? await client.getBlockNumber({ cacheTime: 0 }) : BigInt(job.block);
  let offset = BigInt(job.offset);
  // Snapshot the index so closing a rule cannot shift the next page during this scan.
  const [total, ids] = await client.readContract({ ...rules, functionName: 'active', args: [offset, pageSize], blockNumber });
  if (!ids.length) return;
  const quotes = await client.multicall({ deployless: true, allowFailure: false,
    contracts: ids.map(id => ({ ...book, functionName: 'autoCashoutQuote', args: [id] })),
  });
  for (const [index, [amount, revision]] of quotes.entries()) {
    if (index > 0 && Date.now() >= deadline) break;
    const id = ids[index];
    if (amount > 0n) {
      const wallet = signer ?? walletFor('RESERVE_SWEEP_KEY');
      try {
        const { request } = await client.simulateContract({ ...book, functionName: 'executeAutoCashout',
          args: [id, revision], account: wallet.account });
        const receipt = await relaySettlementTransaction(client, wallet, request);
        const [execution] = parseEventLogs({ abi: book.abi, eventName: 'AutoCashoutExecuted', logs: receipt.logs
          .filter(log => isAddressEqual(log.address, book.address)) });
        if (!execution || execution.args.id !== id || execution.args.revision !== revision || !execution.args.amount) {
          throw new Error('Auto Cashout receipt does not match its rule.');
        }
        console.log('Executed Auto Cashout', book.address, String(id), String(execution.args.amount), receipt.transactionHash);
      } catch (error) {
        const reverted = error.walk?.(cause => cause instanceof ContractFunctionRevertedError);
        if (reverted?.data?.errorName !== 'AutoCashoutNotReady') throw error;
      }
    }
    ++offset;
  }
  return offset < total ? { ...job, block: String(blockNumber), offset: String(offset) } : undefined;
}
