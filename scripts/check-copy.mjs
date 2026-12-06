import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const folders = ['api', 'contracts', 'deployments', 'docs', 'genlayer', 'public', 'scripts', 'shared', 'src'];
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.md', '.mjs', '.py', '.sol', '.svg', '.ts', '.tsx', '.txt']);
const dash = String.fromCodePoint(0x2014);
const escapedDash = /&(?:mdash|#0*8212|#x0*2014);|\\(?:u(?:2014|\{0*2014\})|0*2014(?![\da-f]))/i;

const files = [join(root, 'index.html'), join(root, 'README.md')];
for (const folder of folders) {
  for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && textExtensions.has(extname(entry.name))) files.push(join(entry.parentPath, entry.name));
  }
}
const matches = files.flatMap(file => readFileSync(file, 'utf8').split('\n').flatMap((line, index) =>
  line.includes(dash) || escapedDash.test(line) ? [`${relative(root, file)}:${index + 1}`] : []));
assert.deepEqual(matches, [], 'Use words or other punctuation in place of em dashes.');
