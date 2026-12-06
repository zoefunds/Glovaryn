import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual } from 'viem';
import { chain, publicClient, walletFor } from './litvm.mjs';
import { studio } from './studio.mjs';
import { settlementTargets } from './automatic-settlement.mjs';
import { fixtureArgs, submitResolution, verifiedScore } from './settlement-core.mjs';
import { confirmedFootballResult } from './final-score-feed.mjs';

const [rawId, resumeHash] = process.argv.slice(2);
if (!/^[1-9]\d*$/.test(rawId ?? '') || (resumeHash && !/^0x[a-f\d]{64}$/i.test(resumeHash))) {
  throw new Error('Usage: npm run settle -- <fixture ID> [existing Studio transaction hash]');
}
const id = BigInt(rawId);
const { contract: hub, resolvers } = settlementTargets[0];
if (await publicClient.getChainId() !== chain.id) throw new Error('Expected LiteForge chain 4441.');
const signer = walletFor('SETTLEMENT_KEY');
const authorized = await publicClient.readContract({ ...hub, functionName: 'settlementSigner' });
if (!isAddressEqual(signer.account.address, authorized)) throw new Error('Wrong settlement wallet.');

const verifiedBlock = await publicClient.getBlock({ blockTag: 'latest' });
if (verifiedBlock.number < 2n) throw new Error('LitVM chain has insufficient confirmation depth.');
const blockNumber = verifiedBlock.number - 2n;
const item = await publicClient.readContract({ ...hub, functionName: 'fixture', args: [id], blockNumber });

async function write(functionName, args) {
  const { request } = await publicClient.simulateContract({ ...hub, functionName, args, account: signer.account });
  const hash = await signer.writeContract(request);
  console.log(functionName, hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Error(`LitVM reverted ${hash}`);
}

async function applyFixture() {
  const count = await publicClient.readContract({ ...hub, functionName: 'fixtureMarketCount', args: [id] });
  for (let i = 0n; i < count; i += 24n) {
    const length = Number(count - i < 24n ? count - i : 24n);
    const ids = await Promise.all(Array.from({ length }, (_, index) =>
      publicClient.readContract({ ...hub, functionName: 'fixtureMarket', args: [id, i + BigInt(index)] })));
    const markets = await Promise.all(ids.map(offer =>
      publicClient.readContract({ ...hub, functionName: 'market', args: [offer] })));
    const pending = ids.filter((_, index) => markets[index].outcome === 0);
    if (pending.length) await write('applyResults', [pending]);
  }
}

if (item.result !== 0 || verifiedBlock.timestamp >= item.kickoff + 604800n) {
  await applyFixture();
  console.log(item.result ? 'Certified score applied.' : 'Timeout refund applied.');
  process.exit(0);
}
const opens = item.kickoff + await publicClient.readContract({ ...hub, functionName: 'EARLIEST_RESULT', blockNumber });
if (verifiedBlock.timestamp < opens) throw new Error(`Settlement opens ${new Date(Number(opens) * 1000).toISOString()}.`);

const args = fixtureArgs(hub.address, id, item);
const client = await studio(process.env.STUDIO_OPERATOR_KEY);
let hash = resumeHash;
if (!hash) {
  const evidence = await confirmedFootballResult(item);
  if (evidence?.kind !== 'full-time') throw new Error('A matching full-time result is required. The hosted worker rechecks interruption reports.');
  for (const address of resolvers) {
    const existing = await client.readContract({ address, functionName: 'score', args, transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
    if (existing) throw new Error('A GenLayer decision already exists. Run again with its transaction hash.');
  }
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Set STUDIO_OPERATOR_KEY for a new GenLayer adjudication.');
  hash = await submitResolution(client, resolvers[0], args);
  console.log('GenLayer resolution submitted. Save this hash to resume:', hash);
}
await client.waitForFinalization({ hash, retries: 300, interval: 3000 });
const tx = await client.getTransaction({ hash });
const resolver = resolvers.find(address => tx.recipient && isAddressEqual(tx.recipient, address));
if (!resolver) throw new Error('The transaction targeted a resolver outside this fixture registry.');
const score = await verifiedScore(client, resolver, args, tx);
if (score[0] === 2) throw new Error('The hosted worker must complete its interruption rechecks before certification.');
const rules = await publicClient.readContract({ ...hub, functionName: 'fixtureHash', args: [id], blockNumber });
await write('certifyFixture', [id, rules, ...score, hash]);
await applyFixture();
console.log('Verified result', score);
