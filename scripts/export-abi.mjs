import { writeFileSync } from 'node:fs';
import { artifact } from './litvm.mjs';
const fixtureReads = new Set(['EARLIEST_RESULT', 'existingFixture', 'fixture', 'fixtureCount']);
const code = ['ZUSD', 'ReserveZUSD', 'SportsHub', 'Sportsbook'].map(name => {
  const abi = artifact(name).abi;
  const browserAbi = name === 'SportsHub' ? abi.filter(item => item.type === 'function' && fixtureReads.has(item.name)) : abi;
  return `export const ${name}Abi = ${JSON.stringify(browserAbi, null, 2)} as const;\n`;
});
writeFileSync(new URL('../src/abi.ts', import.meta.url), code.join('\n'));

const registrarMethods = new Set(['fixtureRegistrar', 'existingFixture', 'fixture', 'registerFixture']);
const registrarAbi = artifact('SportsHub').abi.filter(item => item.type === 'function' && registrarMethods.has(item.name));
writeFileSync(new URL('../shared/registrar-abi.json', import.meta.url), JSON.stringify(registrarAbi, null, 2) + '\n');

const priceMethods = new Set(['sports', 'publisher', 'offersFor', 'publishPrices', 'publishModeledPrices', 'goalModel']);
const priceAbi = artifact('Sportsbook').abi.filter(item => item.type === 'function' && priceMethods.has(item.name));
writeFileSync(new URL('../shared/price-abi.json', import.meta.url), JSON.stringify(priceAbi, null, 2) + '\n');

const settlementMethods = new Set(['EARLIEST_RESULT', 'certifyFixture', 'fixture', 'fixtureCount', 'fixtureHash', 'settlementSigner']);
const settlementAbi = artifact('SportsHub').abi.filter(item => item.type === 'function' && settlementMethods.has(item.name));
writeFileSync(new URL('../shared/settlement-abi.json', import.meta.url), JSON.stringify(settlementAbi, null, 2) + '\n');
