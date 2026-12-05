import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { studio } from './studio.mjs';

if (!process.env.DEPLOY_KEY) throw new Error('Set DEPLOY_KEY for the isolated historical smoke test.');
const record = name => JSON.parse(readFileSync(new URL(`../deployments/${name}.json`, import.meta.url)));
const client = await studio(process.env.DEPLOY_KEY);
const address = record('football-studio').resolver.address;
// Reserved synthetic fixture ID only. Score and identity are from a real historical match.
const args = [record('sports').market.address, (2n ** 256n) - 1n, 0, 401879214n, 1796500800n, 337, 382];
const call = { address, functionName: 'resolve', args };
const estimate = await client.estimateTransactionFeesForWrite(call);
const hash = await client.writeContract({ ...call, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
console.log('Historical football verification submitted', hash);
const receipt = await client.waitForFinalization({ hash, retries: 240, interval: 3000 });
if (!isSuccessful(receipt)) throw new Error(`Historical football adjudication failed: ${receipt.statusName} / ${receipt.txExecutionResultName}`);
const view = { address, transactionHashVariant: TransactionHashVariant.LATEST_FINAL };
const evidence = await client.readContract({ ...view, functionName: 'score', args });
const combo = await client.readContract({ ...view, functionName: 'decision', args: [...args, [101, 212, 300]] });
const decided = await client.readContract({ ...view, functionName: 'decision', args: [...args, [101, 213, 300]] });
if (evidence !== '1796500800|1|1|1' || Number(combo) !== 2 || Number(decided) !== 1) {
  throw new Error(`Unexpected football evidence or combo evaluation: ${evidence}, ${combo}, ${decided}`);
}
console.log('Verified regulation score and two three-leg decisions.', evidence, hash);
