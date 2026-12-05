import { writeFileSync } from 'node:fs';
import { artifact } from './litvm.mjs';
const code = ['ZUSD', 'SportsHub'].map(name =>
  `export const ${name}Abi = ${JSON.stringify(artifact(name).abi, null, 2)} as const;\n`,
);
writeFileSync(new URL('../src/abi.ts', import.meta.url), code.join('\n'));
