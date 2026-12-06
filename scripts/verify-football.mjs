import assert from 'node:assert/strict';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual, isHash } from 'viem';
import registry from '../deployments/sports.json' with { type: 'json' };
import deployment from '../deployments/football-studio.json' with { type: 'json' };
import previous from '../deployments/football-studio-before-void-grace.json' with { type: 'json' };
import { submitResolution, verifiedScore } from './settlement-core.mjs';
import { studio } from './studio.mjs';

const options = process.argv.slice(2);
const cup = options[0] === '--cup';
const [existingHash, extra] = cup ? options.slice(1) : options;
if (extra || (existingHash && !isHash(existingHash))) {
  throw new Error('Usage: node scripts/verify-football.mjs [--cup] [Studio transaction hash]');
}
if (!existingHash && !process.env.DEPLOY_KEY) throw new Error('Set DEPLOY_KEY to submit a historical verification.');
const client = await studio(existingHash ? undefined : process.env.DEPLOY_KEY);
const address = deployment.resolver.address;
const match = cup ? [13, 401933791n, 1796500800n, 642, 319] : [0, 401879214n, 1796500800n, 337, 382];
// A reserved fixture ID keeps this evidence separate from tickets. Both matches are real.
const args = [registry.market.address, (2n ** 256n) - 1n, ...match];
let hash = existingHash;
if (!hash) {
  const view = { address, transactionHashVariant: TransactionHashVariant.LATEST_FINAL };
  if (await client.readContract({ ...view, functionName: 'score', args })) {
    throw new Error('This match already has a decision. Pass its Studio transaction hash to verify it.');
  }
  hash = await submitResolution(client, address, args);
  console.log('Historical football verification submitted', hash);
}
const receipt = existingHash ? await client.getTransaction({ hash })
  : await client.waitForFinalization({ hash, retries: 240, interval: 3000, fullTransaction: true });
const resolver = [address, previous.resolver.address].find(candidate => receipt.recipient && isAddressEqual(receipt.recipient, candidate));
if (!resolver) throw new Error('The transaction did not target a Glovaryn resolver.');
const view = { address: resolver, transactionHashVariant: TransactionHashVariant.LATEST_FINAL };
const result = await verifiedScore(client, resolver, args, receipt);
assert.deepEqual(result, cup ? [1, 2, 2] : [1, 1, 1]);
const selections = cup ? [[101], [100], [203, 300]] : [[101, 212, 300], [101, 213, 300]];
const decisions = await Promise.all(selections.map(legs => client.readContract({ ...view, functionName: 'decision', args: [...args, legs] })));
assert.deepEqual(decisions.map(Number), cup ? [1, 2, 1] : [2, 1]);
console.log(JSON.stringify({ hash, finalization: receipt.statusName, regulation: result.slice(1), decisions: decisions.map(Number) }, null, 2));
