import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { isAddressEqual, isHash } from 'viem';
import registry from '../deployments/sports.json' with { type: 'json' };
import registryAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { halfTimeMethod, halfTimeResolverCode, halfTimeView, verifiedHalfTimeScore } from './football-half-time.mjs';
import { publicClient } from './litvm.mjs';
import { fixtureArgs, submitFixtureCall } from './settlement-core.mjs';
import { studio } from './studio.mjs';

const options = process.argv.slice(2);
const cup = options[0] === '--cup';
const registered = options[0] === '--fixture';
const id = registered && /^[1-9]\d{0,77}$/.test(options[1] ?? '') ? BigInt(options[1]) : undefined;
const [existingHash, extra] = registered ? options.slice(2) : cup ? options.slice(1) : options;
if (extra || (registered && (!id || id >= 2n ** 256n)) || (existingHash && !isHash(existingHash))) {
  throw new Error('Usage: node scripts/verify-half-time.mjs [--cup | --fixture <ID>] [Studio transaction hash]');
}
if (!existingHash && !process.env.DEPLOY_KEY) throw new Error('Set DEPLOY_KEY to submit a half-time verification.');
const record = process.env.STUDIO_DEPLOYMENT_RECORD || new URL('../deployments/football-half-time-studio.json', import.meta.url);
const deployment = JSON.parse(readFileSync(record, 'utf8'));
assert.equal(deployment.chainId, 61997);
assert.equal(deployment.halfTimeEvidence, true);
const { address, tx, sourceSha256 } = deployment.resolver;
const source = halfTimeResolverCode();
assert.equal(createHash('sha256').update(source).digest('hex'), sourceSha256);
const client = await studio(existingHash ? undefined : process.env.DEPLOY_KEY);
const deployed = await client.getTransaction({ hash: tx });
assert.ok(deployed.statusName === 'FINALIZED' && isSuccessful(deployed), 'Studio deployment did not finalize successfully');
assert.ok(isAddressEqual(deployed.data.contract_address, address), 'Studio deployment address differs');
assert.ok(Buffer.from(deployed.data.contract_code, 'base64').equals(source), 'Studio deployment source differs');

const hub = { address: registry.market.address, abi: registryAbi };
const fixture = id && await publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] });
if (fixture) assert.equal(fixture.result, 1, 'The registered fixture must have a certified regulation result');
const example = cup ? [13, 401933791n, 1796500800n, 642, 319] : [0, 401879213n, 1796473800n, 363, 364];
// Historical verification uses a reserved ID with no ticket or payout.
const args = fixture ? fixtureArgs(hub.address, id, fixture) : [hub.address, (2n ** 256n) - 1n, ...example];
let hash = existingHash;
if (!hash) {
  const prior = await client.readContract({ address, functionName: halfTimeView, args, transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
  if (prior) throw new Error('The half-time score is already finalized. Pass its Studio transaction hash to verify it.');
  hash = await submitFixtureCall(client, address, args, halfTimeMethod);
  console.log('Half-time verification submitted', hash);
}
const receipt = existingHash ? await client.getTransaction({ hash })
  : await client.waitForFinalization({ hash, retries: 240, interval: 3000, fullTransaction: true });
const scores = await verifiedHalfTimeScore(client, address, args, receipt);
if (fixture) assert.deepEqual(scores.regulation, [fixture.homeGoals, fixture.awayGoals]);
else assert.deepEqual(scores, { halfTime: [1, 0], regulation: cup ? [2, 2] : [3, 0] });
const match = fixture ? `${fixture.home} vs ${fixture.away}` : cup ? 'Barrow vs Kidderminster' : 'Chelsea vs Liverpool';
console.log(JSON.stringify({ hash, finalization: receipt.statusName, match, ...scores }, null, 2));
