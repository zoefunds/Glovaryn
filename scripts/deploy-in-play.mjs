import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeDeployData, getContractAddress, isAddressEqual, isHash, keccak256, parseAbi } from 'viem';
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const cli = process.argv.slice(2);
const autoCashout = cli[0] === '--auto-cashout';
const flexi = cli[0] === '--flexi';
const periods = flexi || autoCashout || cli[0] === '--period';
const [resumeHash, extra] = periods ? cli.slice(1) : cli;
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Pass a deployment transaction hash to resume.');
const defaultRecord = flexi ? 'flexi-sportsbook.json' : autoCashout ? 'football-auto-cashout.json' : periods ? 'sportsbook-both-halves.json' : 'sportsbook-in-play.json';
const output = process.env.IN_PLAY_DEPLOYMENT_RECORD || new URL(`../deployments/${defaultRecord}`, import.meta.url);
const pricingRecord = flexi ? 'refresh/football-pricing.json' : autoCashout ? 'football-pricing.json' : 'sportsbook.json';
const prematch = JSON.parse(readFileSync(process.env.SPORTSBOOK_DEPLOYMENT_RECORD || new URL(`../deployments/${pricingRecord}`, import.meta.url)));
if (existsSync(output)) throw new Error('In-play deployment record already exists.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LiteForge chain.');

const wallet = walletFor('DEPLOY_KEY');
const publisher = walletFor('IN_PLAY_PRICE_KEY').account.address;
const { currency, treasury } = prematch;
const selectedRegistry = process.env.SPORTS_DEPLOYMENT_RECORD || ((autoCashout || flexi) &&
  new URL(`../deployments/${flexi ? 'refresh/' : ''}football-registry.json`, import.meta.url));
const registryRecord = selectedRegistry ? JSON.parse(readFileSync(selectedRegistry)) : undefined;
if (registryRecord && (registryRecord.chainId !== chain.id || !isAddressEqual(registryRecord.currency, currency))) {
  throw new Error('The selected registry must use the current LiteForge zUSDC.');
}
const registry = registryRecord?.market.address ?? prematch.registry;
if (!isAddressEqual(registry, prematch.registry)) throw new Error('The pricing sportsbook uses a different fixture registry.');
if ([prematch.publisher, treasury, wallet.account.address].some(address => isAddressEqual(address, publisher))) {
  throw new Error('The in-play sportsbook needs a dedicated publisher.');
}
const modelRecord = flexi ? 'refresh/period-prices.json' : 'both-halves-prices.json';
const publication = periods ? JSON.parse(readFileSync(process.env.PERIOD_PRICES_DEPLOYMENT_RECORD || new URL(`../deployments/${modelRecord}`, import.meta.url))) : undefined;
const resultsRecord = flexi ? 'refresh/half-time-results.json' : autoCashout ? 'football-half-time-results.json' : 'half-time-results.json';
const results = periods ? JSON.parse(readFileSync(process.env.HALF_TIME_DEPLOYMENT_RECORD || new URL(`../deployments/${resultsRecord}`, import.meta.url))) : undefined;
if (periods && (publication.chainId !== chain.id || publication.periods !== 2 || results.chainId !== chain.id || !isAddressEqual(results.registry, registry))) {
  throw new Error('Expected deployed period contracts for this fixture registry.');
}
const name = flexi ? 'FlexiSportsbook' : autoCashout ? 'AutoCashoutSportsbook' : periods ? 'PeriodSportsbook' : 'LiveSportsbook';
const { abi, bytecode, deployedBytecode } = artifact(name);
if ((deployedBytecode.object.length - 2) / 2 > 24_576) throw new Error('The sportsbook exceeds the EVM runtime size limit.');
const args = [registry, currency, publisher, treasury, ...(periods ? [results.address, publication.address] : [])];
const data = encodeDeployData({ abi, bytecode: bytecode.object, args });
let hash = resumeHash;
if (!hash) {
  const request = await wallet.prepareTransactionRequest({ data });
  const signed = await wallet.signTransaction(request);
  hash = keccak256(signed);
  console.log('In-play deployment transaction', hash);
  try {
    if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) {
      throw new Error('RPC returned a different hash.');
    }
  } catch {
    throw new Error(`Submission could not be confirmed. Check ${hash} before retrying and pass the hash to resume.`);
  }
}

const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 120000 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('In-play deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const transaction = await publicClient.getTransaction({ hash });
if (!isAddressEqual(transaction.from, wallet.account.address) || transaction.to !== null || transaction.input !== data) {
  throw new Error('Transaction does not match the expected in-play deployment.');
}

const contract = { address, abi };
const [code, activeRegistry, activeToken, activePublisher, activeTreasury, state, reserve, brand, ticket] = await Promise.all([
  publicClient.getCode({ address }),
  publicClient.readContract({ ...contract, functionName: 'sports' }),
  publicClient.readContract({ ...contract, functionName: 'token' }),
  publicClient.readContract({ ...contract, functionName: 'publisher' }),
  publicClient.readContract({ ...contract, functionName: 'treasury' }),
  publicClient.readContract({ ...contract, functionName: 'liveState', args: [1n] }),
  publicClient.readContract({ ...contract, functionName: 'freeReserve' }),
  publicClient.readContract({ ...contract, functionName: 'BRAND' }),
  publicClient.readContract({ ...contract, functionName: 'ticketDetails', args: [0n] }),
]);
if (code?.length !== deployedBytecode.object.length || !isAddressEqual(activeRegistry, registry) ||
    !isAddressEqual(activeToken, currency) || !isAddressEqual(activePublisher, publisher) ||
    !isAddressEqual(activeTreasury, treasury) || state[0] !== 0n || state[4] || reserve !== 0n || brand !== 'Glovaryn') {
  throw new Error('The staged sportsbook configuration did not match the expected deployment.');
}
const runtime = Buffer.from(code.slice(2), 'hex');
for (const { start, length } of Object.values(deployedBytecode.immutableReferences ?? {}).flat()) runtime.fill(0, start, start + length);
if (!runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex'))) throw new Error('The deployed sportsbook runtime differs.');
const bankerSystems = ticket.length === 4 && ticket[3] === 0;
const systemPayout = bankerSystems ? getContractAddress({ from: address, nonce: 1n }) : undefined;
if (systemPayout) {
  const systems = { address: systemPayout,
    abi: parseAbi(['function calculate(uint32[] prices, uint8 size, uint16 bankers, uint128 stake) pure returns (uint256)']) };
  const quote = await publicClient.readContract({ ...systems, functionName: 'calculate', args: [[2_000_000, 2_000_000, 2_000_000], 2, 2, 1_000_001n] });
  if (quote !== 4_000_004n) throw new Error('The deployed System payout module returned an unexpected quote.');
}
if (periods) {
  const [halfTimeResults, periodPrices, supportedPeriods] = await Promise.all([
    publicClient.readContract({ ...contract, functionName: 'halfTimeResults' }),
    publicClient.readContract({ ...contract, functionName: 'periodPrices' }),
    publicClient.readContract({ ...contract, functionName: 'PERIODS' }),
  ]);
  if (!isAddressEqual(halfTimeResults, results.address) || !isAddressEqual(periodPrices, publication.address) || supportedPeriods !== 2) {
    throw new Error('The period contract configuration differs.');
  }
}
const record = { chainId: chain.id, brand, registry, currency, publisher, treasury, address, tx: hash, block: String(blockNumber),
  ...(periods ? { halfTimeResults: results.address, periodPrices: publication.address, periods: 2 } : {}),
  ...(bankerSystems ? { bankerSystems, systemPayout } : {}) };
if (flexi) {
  const flexiPayout = await publicClient.readContract({ ...contract, functionName: 'flexiPayout' });
  const { abi } = artifact('FlexiPayout');
  const quote = await publicClient.readContract({ address: flexiPayout, abi, functionName: 'quote',
    args: [[2_000_000, 2_000_000, 2_000_000], 2, 10_000_000n] });
  if (!isAddressEqual(flexiPayout, getContractAddress({ from: address, nonce: 2n })) || quote !== 20_000_000n) {
    throw new Error('The deployed Flexi payout module is inconsistent.');
  }
  Object.assign(record, { flexiTickets: true, flexiPayout });
}
if (autoCashout) {
  const rules = await publicClient.readContract({ ...contract, functionName: 'cashoutRules' });
  const { abi } = artifact('AutoCashoutRules');
  const [registeredBook, [count]] = await Promise.all([
    publicClient.readContract({ address: rules, abi, functionName: 'sportsbook' }),
    publicClient.readContract({ address: rules, abi, functionName: 'active', args: [0n, 0n] }),
  ]);
  if (!isAddressEqual(registeredBook, address) || count !== 0n) throw new Error('The Auto Cashout rule index is inconsistent.');
  record.cashoutRules = rules;
}
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
