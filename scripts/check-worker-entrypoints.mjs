import vercel from '../vercel.json' with { type: 'json' };

for (const path of Object.keys(vercel.functions)) {
  const worker = await import(new URL(`../${path}`, import.meta.url));
  if (typeof worker.default !== 'function') throw new Error(`Hosted worker has no handler: ${path}`);
}
