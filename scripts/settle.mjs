import { readFileSync } from 'node:fs';
import { abi, isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';
import { studio } from './studio.mjs';

const [rawId, resumeHash] = process.argv.slice(2);
if (!/^[1-9]\d*$/.test(rawId ?? '') || (resumeHash && !/^0x[a-f\d]{64}$/i.test(resumeHash))) {
  throw new Error('Usage: npm run settle -- <fixture ID> [existing Studio transaction hash]');
}
const id = BigInt(rawId);
const record = name => JSON.parse(readFileSync(new URL(`../deployments/${name}.json`, import.meta.url)));
const deployment = record('sports');
const address = record('football-studio').resolver.address;
const hub = { address: deployment.market.address, abi: artifact('SportsHub').abi };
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
const opens = item.kickoff + 7200n;
if (verifiedBlock.timestamp < opens) throw new Error(`Settlement opens ${new Date(Number(opens) * 1000).toISOString()}.`);

const args = [hub.address, id, item.league, item.eventId, item.kickoff, item.homeId, item.awayId];
const client = await studio(process.env.STUDIO_OPERATOR_KEY);
const call = { address, functionName: 'resolve', args };
const view = { address, functionName: 'score', args, transactionHashVariant: TransactionHashVariant.LATEST_FINAL };
let hash = resumeHash;
if (!hash) {
  const existing = await client.readContract(view);
  if (existing) throw new Error('A GenLayer decision already exists. Run again with its transaction hash.');
  if (!process.env.STUDIO_OPERATOR_KEY) throw new Error('Set STUDIO_OPERATOR_KEY for a new GenLayer adjudication.');
  const estimate = await client.estimateTransactionFeesForWrite({ ...call, appealRounds: 1n, rotations: [1n, 1n] });
  hash = await client.writeContract({ ...call, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
  console.log('GenLayer resolution submitted. Save this hash to resume:', hash);
}
const receipt = await client.waitForFinalization({ hash, retries: 300, interval: 3000 });
if (receipt.statusName !== 'FINALIZED' || !isSuccessful(receipt)) {
  throw new Error(`Resolution did not finalize successfully: ${receipt.statusName} / ${receipt.txExecutionResultName}`);
}
const tx = await client.getTransaction({ hash });
if (!tx.recipient || !isAddressEqual(tx.recipient, address)) throw new Error('Resolution used a different GenLayer contract.');
const raw = tx.data?.calldata?.raw;
if (!Array.isArray(raw) || raw.length > 4096 || raw.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
  throw new Error('Expected inspectable GenLayer calldata.');
}
const parsed = abi.calldata.decode(Uint8Array.from(raw));
const actual = parsed instanceof Map && parsed.get('args');
if (!(parsed instanceof Map) || parsed.get('') !== 'resolve' || !Array.isArray(actual) ||
    actual.length !== args.length || !args.every((value, i) => String(value).toLowerCase() === String(actual[i]).toLowerCase())) {
  throw new Error('GenLayer transaction belongs to different market rules.');
}
const evidence = await client.readContract(view);
if (typeof evidence !== 'string' || !/^\d+\|\d+\|\d+\|\d+$/.test(evidence)) {
  throw new Error('Invalid finalized evidence.');
}
const [time, first, second, last] = evidence.split('|').map(BigInt);
if (time === 0n || first < 1n || first > 2n || second > 99n || last > 99n ||
    (first === 1n && time !== item.kickoff) || (first === 2n && (second !== 0n || last !== 0n))) {
  throw new Error('Inconsistent football evidence.');
}
const rules = await publicClient.readContract({ ...hub, functionName: 'fixtureHash', args: [id], blockNumber });
await write('certifyFixture', [id, rules, Number(first), Number(second), Number(last), hash]);
await applyFixture();
console.log('Verified evidence', evidence);
