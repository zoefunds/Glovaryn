import { importFixtures } from './fixture-import.mjs';
import { fixtureGroups } from '../shared/football-competitions.mjs';
const args = process.argv.slice(2);
const group = args.find(arg => fixtureGroups.includes(arg)) ?? 'all';
const maxArg = args.find(arg => /^--max=[1-9]\d*$/.test(arg));
const result = await importFixtures({
  privateKey: process.env.REGISTRAR_KEY,
  dryRun: args.includes('--dry-run'),
  group,
  ...(maxArg ? { max: Number(maxArg.split('=')[1]) } : {}),
});
console.log(JSON.stringify(result, null, 2));
if (result.errors.length || result.deferred > 0) process.exitCode = 1;
