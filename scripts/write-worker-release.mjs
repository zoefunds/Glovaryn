import { writeFileSync } from 'node:fs';
import './check-worker-entrypoints.mjs';
import { deploymentIdFormat, releaseFile } from './worker-release.mjs';

const deployment = process.env.VERCEL_DEPLOYMENT_ID;
if (!deploymentIdFormat.test(deployment ?? '')) {
  throw new Error('Enable Vercel system environment variables to identify the background worker deployment.');
}
writeFileSync(new URL(`../dist/${releaseFile}`, import.meta.url), JSON.stringify({ deployment }) + '\n');
