import { writeFileSync } from 'node:fs';
import { artifact } from './litvm.mjs';
const code = ['ZUSD', 'ReserveZUSD', 'SportsHub', 'Sportsbook'].map(name =>
  `export const ${name}Abi = ${JSON.stringify(artifact(name).abi, null, 2)} as const;\n`,
);
writeFileSync(new URL('../src/abi.ts', import.meta.url), code.join('\n'));

const registrarMethods = new Set(['fixtureRegistrar', 'existingFixture', 'fixture', 'registerFixture', 'existingOffer', 'createOffers']);
const registrarAbi = artifact('SportsHub').abi.filter(item => item.type === 'function' && registrarMethods.has(item.name));
writeFileSync(new URL('../shared/registrar-abi.json', import.meta.url), JSON.stringify(registrarAbi, null, 2) + '\n');

const priceMethods = new Set(['publisher', 'offersFor', 'publishPrices', 'publishModeledPrices', 'goalModel']);
const priceAbi = artifact('Sportsbook').abi.filter(item => item.type === 'function' && priceMethods.has(item.name));
writeFileSync(new URL('../shared/price-abi.json', import.meta.url), JSON.stringify(priceAbi, null, 2) + '\n');

const settlementMethods = new Set(['applyResults', 'certifyFixture', 'EARLIEST_RESULT', 'fixture', 'fixtureCount', 'fixtureHash', 'fixtureMarketCount', 'fixtureMarket', 'market', 'settlementSigner']);
const settlementAbi = artifact('SportsHub').abi.filter(item => item.type === 'function' && settlementMethods.has(item.name));
writeFileSync(new URL('../shared/settlement-abi.json', import.meta.url), JSON.stringify(settlementAbi, null, 2) + '\n');
