import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { getAddress } from 'viem';
import catalog from '../shared/leagues.json' with { type: 'json' };
import { studio } from './studio.mjs';

const output = process.env.STUDIO_DEPLOYMENT_RECORD || new URL('../deployments/football-studio.json', import.meta.url);
if (existsSync(output)) throw new Error('Deployment record exists. Move it aside before redeploying.');
const resumeHash = process.argv[2];
if (!resumeHash && !process.env.DEPLOY_KEY) throw new Error('Set DEPLOY_KEY to deploy.');
const client = await studio(process.env.DEPLOY_KEY);
const code = new Uint8Array(readFileSync(new URL('../genlayer/football_resolver.py', import.meta.url)));
const schema = await client.getContractSchemaForCode(code);
if (!schema.methods.resolve || !schema.methods.observe_void || !schema.methods.void_observation ||
    !schema.methods.decision || !schema.methods.competition_count || !schema.methods.brand) throw new Error('Unexpected resolver schema.');

let hash = resumeHash;
if (!hash) {
  const estimate = await client.estimateTransactionFees({});
  hash = await client.deployContract({
    code, args: [],
    fees: { distribution: estimate.distribution, feeValue: estimate.feeValue },
  });
  console.log('Studio deployment submitted', hash);
}
const receipt = await client.waitForFinalization({ hash, interval: 3000, retries: 300, fullTransaction: true });
if (!isSuccessful(receipt)) throw new Error(`Studio deployment failed: ${receipt.statusName} / ${receipt.txExecutionResultName}`);
const address = getAddress(receipt.txDataDecoded?.contractAddress ?? receipt.data?.contract_address ?? receipt.recipient);
const live = await client.getContractSchema(address);
if (!live.methods.resolve || !live.methods.observe_void || !live.methods.void_observation ||
    !live.methods.decision || !live.methods.competition_count) throw new Error('Deployed schema does not match.');
const competitionCount = Number(await client.readContract({
  address, functionName: 'competition_count', args: [], transactionHashVariant: TransactionHashVariant.LATEST_FINAL,
}));
if (competitionCount !== catalog.length) throw new Error('Deployed resolver has an unexpected competition count.');
const brand = await client.readContract({ address, functionName: 'brand', args: [], transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
if (brand !== 'Glovaryn') throw new Error('Unexpected resolver brand.');
const data = { chainId: 61997, brand, competitionCount, regulationPeriods: true,
  resolver: { address, tx: hash, sourceSha256: createHash('sha256').update(code).digest('hex') } };
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
