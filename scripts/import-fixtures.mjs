import { readFileSync } from 'node:fs';
import { importFixtures } from './fixture-import.mjs';
import { fixtureGroups } from '../shared/football-competitions.mjs';
const args = process.argv.slice(2);
const group = args.find(arg => fixtureGroups.includes(arg)) ?? 'all';
const maxArg = args.find(arg => /^--max=[1-9]\d*$/.test(arg));
const rawEvent = args.find(arg => arg.startsWith('--event='))?.slice('--event='.length);
if (rawEvent !== undefined && !/^[1-9]\d{0,17}$/.test(rawEvent)) throw new Error('Pass a valid football event ID.');
const registryFile = process.env.SPORTS_DEPLOYMENT_RECORD;
const priceFile = process.env.SPORTSBOOK_DEPLOYMENT_RECORD;
if (Boolean(registryFile) !== Boolean(priceFile)) throw new Error('Set both the registry and pricing records to import into a staged sportsbook.');
const result = await importFixtures({
  privateKey: process.env.REGISTRAR_KEY,
  dryRun: args.includes('--dry-run'),
  group,
  ...(rawEvent ? { eventId: BigInt(rawEvent) } : {}),
  ...(registryFile ? { registry: JSON.parse(readFileSync(registryFile)), priceBook: JSON.parse(readFileSync(priceFile)) } : {}),
  ...(maxArg ? { max: Number(maxArg.split('=')[1]) } : {}),
});
console.log(JSON.stringify(result, null, 2));
if (rawEvent && result.discovered !== 1) console.error('The selected event was not found in the upcoming fixture window.');
if (result.errors.length || result.deferred > 0 || (rawEvent && result.discovered !== 1)) process.exitCode = 1;
