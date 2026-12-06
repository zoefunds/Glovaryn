import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isSuccessful } from 'genlayer-js';
import { TransactionHashVariant } from 'genlayer-js/types';
import { getAddress, isHash } from 'viem';
import catalog from '../shared/leagues.json' with { type: 'json' };
import { halfTimeMethod, halfTimeResolverCode, halfTimeView } from './football-half-time.mjs';
import { studio } from './studio.mjs';

const options = process.argv.slice(2);
const halfTime = options[0] === '--half-time';
const [resumeHash, extra] = halfTime ? options.slice(1) : options;
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Usage: node scripts/deploy-studio.mjs [--half-time] [Studio transaction hash]');
const defaultRecord = halfTime ? 'football-half-time-studio.json' : 'football-studio.json';
const output = process.env.STUDIO_DEPLOYMENT_RECORD || new URL(`../deployments/${defaultRecord}`, import.meta.url);
if (existsSync(output)) throw new Error('Deployment record exists. Move it aside before redeploying.');
if (!resumeHash && !process.env.DEPLOY_KEY) throw new Error('Set DEPLOY_KEY to deploy.');
const client = await studio(process.env.DEPLOY_KEY);
const code = new Uint8Array(halfTime ? halfTimeResolverCode() : readFileSync(new URL('../genlayer/football_resolver.py', import.meta.url)));
const expected = ['brand', 'competition_count', ...(halfTime ? [halfTimeMethod, halfTimeView] : ['resolve', 'observe_void', 'void_observation', 'decision', 'score'])];
const schema = await client.getContractSchemaForCode(code);
if (!expected.every(name => schema.methods[name])) throw new Error('Unexpected resolver schema.');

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
if (receipt.statusName !== 'FINALIZED' || !receipt.data?.contract_code || !Buffer.from(receipt.data.contract_code, 'base64').equals(Buffer.from(code))) {
  throw new Error('Expected successful finalization of the exact resolver source.');
}
const address = getAddress(receipt.txDataDecoded?.contractAddress ?? receipt.data?.contract_address ?? receipt.recipient);
const live = await client.getContractSchema(address);
if (!expected.every(name => live.methods[name])) throw new Error('Deployed schema does not match.');
const competitionCount = Number(await client.readContract({
  address, functionName: 'competition_count', args: [], transactionHashVariant: TransactionHashVariant.LATEST_FINAL,
}));
if (competitionCount !== catalog.length) throw new Error('Deployed resolver has an unexpected competition count.');
const brand = await client.readContract({ address, functionName: 'brand', args: [], transactionHashVariant: TransactionHashVariant.LATEST_FINAL });
if (brand !== 'Glovaryn') throw new Error('Unexpected resolver brand.');
const data = { chainId: 61997, brand, competitionCount, regulationPeriods: true, ...(halfTime ? { halfTimeEvidence: true } : {}),
  resolver: { address, tx: hash, sourceSha256: createHash('sha256').update(code).digest('hex') } };
writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
console.log(data);
