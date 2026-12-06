import { QueueClient } from '@vercel/queue';

export const queueRegion = 'iad1';
export const releaseFile = 'worker-release.json';
export const deploymentIdFormat = /^dpl_[a-zA-Z0-9]{12,64}$/;
const releaseUrl = `https://z--market.vercel.app/${releaseFile}`;
let cached;

export async function readWorkerRelease(fetcher = fetch) {
  const response = await fetcher(releaseUrl, { redirect: 'error', signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error(`Unable to check active worker deployment (HTTP ${response.status}).`);
  const { deployment } = await response.json();
  if (typeof deployment !== 'string' || !deploymentIdFormat.test(deployment)) {
    throw new Error('Invalid active worker deployment.');
  }
  return deployment;
}

export async function workerDestination() {
  if (process.env.VERCEL_ENV !== 'production') return null;
  const current = process.env.VERCEL_DEPLOYMENT_ID;
  if (!deploymentIdFormat.test(current ?? '')) throw new Error('Vercel did not provide the worker deployment ID.');
  if (!cached || Date.now() >= cached.expires) {
    cached = { result: readWorkerRelease(), expires: Date.now() + 5000 };
  }
  const active = await cached.result;
  return active === current ? null : new QueueClient({ region: queueRegion, deploymentId: active });
}
