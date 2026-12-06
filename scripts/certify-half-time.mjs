import assert from 'node:assert/strict';
import { decodeFunctionData, encodeFunctionData, isAddressEqual, isHash, keccak256, parseEventLogs, zeroHash } from 'viem';
import deployment from '../deployments/half-time-results.json' with { type: 'json' };
import studioDeployment from '../deployments/football-half-time-studio.json' with { type: 'json' };
import registryAbi from '../shared/settlement-abi.json' with { type: 'json' };
import { verifiedHalfTimeScore } from './football-half-time.mjs';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';
import { fixtureArgs } from './settlement-core.mjs';
import { studio } from './studio.mjs';

const [rawId, studioHash, resumeHash, extra] = process.argv.slice(2);
if (!rawId || !/^[1-9]\d{0,77}$/.test(rawId) || !studioHash || !isHash(studioHash) || (resumeHash && !isHash(resumeHash)) || extra) {
  throw new Error('Usage: node scripts/certify-half-time.mjs <fixture ID> <finalized Studio hash> [LitVM certification hash]');
}
const id = BigInt(rawId);
if (id >= 2n ** 256n || await publicClient.getChainId() !== chain.id || deployment.chainId !== chain.id || studioDeployment.chainId !== 61997) {
  throw new Error('Invalid fixture ID or network.');
}
const hub = { address: deployment.registry, abi: registryAbi };
const results = { address: deployment.address, abi: artifact('HalfTimeResults').abi };
const [fixture, rules, signer, reference, client] = await Promise.all([
  publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] }),
  publicClient.readContract({ ...hub, functionName: 'fixtureHash', args: [id] }),
  publicClient.readContract({ ...hub, functionName: 'settlementSigner' }),
  publicClient.readContract({ ...results, functionName: 'sports' }),
  studio(),
]);
assert.ok(isAddressEqual(reference, hub.address), 'Half-time results are bound to a different registry');
assert.equal(fixture.result, 1, 'A completed regulation result must be certified first');
const studioReceipt = await client.getTransaction({ hash: studioHash });
const { halfTime, regulation } = await verifiedHalfTimeScore(client, studioDeployment.resolver.address, fixtureArgs(hub.address, id, fixture), studioReceipt);
assert.deepEqual(regulation, [fixture.homeGoals, fixture.awayGoals], 'The finalized evidence disagrees with the certified regulation score');
const expected = [id, rules, ...halfTime, ...regulation, studioHash.toLowerCase()];

let hash = resumeHash;
if (!hash) {
  const [recorded] = await publicClient.readContract({ ...results, functionName: 'scores', args: [id] });
  if (recorded !== zeroHash) throw new Error('A half-time score is already certified. Pass its LitVM transaction hash to verify it.');
  const wallet = walletFor('SETTLEMENT_KEY');
  if (!isAddressEqual(wallet.account.address, signer)) throw new Error('Wrong LitVM certification wallet.');
  const call = { ...results, functionName: 'certify', args: expected };
  await publicClient.simulateContract({ ...call, account: wallet.account });
  const data = encodeFunctionData(call);
  const signed = await wallet.signTransaction(await wallet.prepareTransactionRequest({ to: results.address, data }));
  hash = keccak256(signed);
  console.log('Half-time certification submitted', hash);
  if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) throw new Error('Unexpected certification hash.');
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 60000 });
const transaction = await publicClient.getTransaction({ hash });
assert.ok(transaction.to && isAddressEqual(transaction.to, results.address) && isAddressEqual(transaction.from, signer));
assert.equal(receipt.status, 'success');
const call = decodeFunctionData({ abi: results.abi, data: transaction.input });
assert.equal(call.functionName, 'certify');
assert.deepEqual([...call.args], expected);
const [log, extraLog] = parseEventLogs({ abi: results.abi, eventName: 'HalfTimeCertified',
  logs: receipt.logs.filter(event => isAddressEqual(event.address, results.address)) });
assert.ok(log && !extraLog);
assert.deepEqual(log.args, { fixtureId: id, resolutionTx: studioHash.toLowerCase(), regulationTx: fixture.resolutionTx, homeGoals: halfTime[0], awayGoals: halfTime[1] });
assert.deepEqual(await publicClient.readContract({ ...results, functionName: 'scores', args: [id] }), [studioHash.toLowerCase(), ...halfTime]);
console.log(JSON.stringify({ fixture: `${fixture.home} vs ${fixture.away}`, studio: studioHash, certification: hash, regulationResolution: fixture.resolutionTx, halfTime, regulation }, null, 2));
