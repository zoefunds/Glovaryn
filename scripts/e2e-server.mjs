import { spawn } from 'node:child_process';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { artifact } from './litvm.mjs';

const rpc = 'http://127.0.0.1:18545';
const chain = defineChain({
  id: 4441, name: 'Glovaryn E2E',
  nativeCurrency: { name: 'Test zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const evm = spawn('anvil', ['--chain-id', '4441', '--port', '18545', '--accounts', '11', '--silent'], { stdio: 'inherit' });
const client = createPublicClient({ chain, transport: http(rpc, { retryCount: 0, timeout: 1000 }) });
const deployer = createWalletClient({ chain, transport: http(rpc) });
const servers = [];
const shutdown = () => { for (const server of servers) server.kill(); evm.kill(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', shutdown);
for (let attempts = 0; ; ++attempts) {
  try { await client.getChainId(); break; }
  catch (cause) {
    if (attempts === 40) throw cause;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
const [owner, registrar, signer, , , legacyHolder, , , livePublisher, , flexiReserve] = await deployer.getAddresses();
async function deploy(contract, args) {
  const { abi, bytecode } = artifact(contract);
  const hash = await deployer.deployContract({ account: owner, abi, bytecode: bytecode.object, args });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`Could not deploy ${contract}`);
  return { address: receipt.contractAddress, block: receipt.blockNumber, abi };
}
const old = await deploy('ZUSD', []);
const hub = await deploy('SportsHub', [old.address, signer, registrar]);
const token = await deploy('ReserveZUSD', [old.address, owner]);
const book = await deploy('Sportsbook', [hub.address, token.address, registrar, owner]);
const liveBook = await deploy('LiveSportsbook', [hub.address, token.address, livePublisher, owner]);
const expandedHub = await deploy('SportsHub', [old.address, signer, registrar]);
const expandedBook = await deploy('LiveSportsbook', [expandedHub.address, token.address, livePublisher, owner]);
const winClaims = await deploy('MultiBookWinClaims', []);
const periodResults = await deploy('HalfTimeResults', [hub.address]);
const periodPrices = await deploy('PeriodPrices', []);
const periodBook = await deploy('PeriodSportsbook', [hub.address, token.address, livePublisher, owner, periodResults.address, periodPrices.address]);
const earlierPeriodBook = await deploy('PeriodSportsbook', [hub.address, token.address, livePublisher, owner, periodResults.address, periodPrices.address]);
const footballRegistry = await deploy('FootballRegistry', [signer, registrar]);
const footballResults = await deploy('HalfTimeResults', [footballRegistry.address]);
const footballBook = await deploy('PeriodSportsbook', [footballRegistry.address, token.address, livePublisher, owner, footballResults.address, periodPrices.address]);
const autoBook = await deploy('AutoCashoutSportsbook', [footballRegistry.address, token.address, livePublisher, owner, footballResults.address, periodPrices.address]);
const flexiBook = await deploy('FlexiSportsbook', [hub.address, token.address, livePublisher, owner, periodResults.address, periodPrices.address]);
const kickoff = (await client.getBlock()).timestamp + 3600n;
const offers = [
  { selection: 100, price: 2_000_000 },
  { selection: 101, price: 3_200_000 },
  { selection: 102, price: 3_750_000 },
  { selection: 203, price: 1_900_000 },
  { selection: 204, price: 2_150_000 },
  { selection: 213, price: 2_440_000 },
  { selection: 215, price: 1_230_000 },
];
for (const [target, functionName, args, account] of [
  [hub, 'registerFixture', [0, 10001n, kickoff, 101, 102, 'Harbor FC', 'Northbridge'], registrar],
  [hub, 'registerFixture', [0, 10002n, kickoff + 86400n, 103, 104, 'Westport', 'Kingsgate'], registrar],
  [hub, 'registerFixture', [0, 10003n, kickoff + 90000n, 105, 106, 'Milltown', 'River Rovers'], registrar],
  [hub, 'registerFixture', [0, 10004n, kickoff + 93600n, 107, 108, 'Eastgate', 'Forest Athletic'], registrar],
  [expandedHub, 'registerFixture', [37, 20001n, kickoff, 132911, 19414, 'Colombe', 'Simba SC'], registrar],
  [book, 'publishModeledPrices', [1n, offers, { home: 1400, away: 1100 }], registrar],
  [book, 'publishModeledPrices', [2n, offers, { home: 1400, away: 1100 }], registrar],
  [book, 'publishModeledPrices', [3n, offers, { home: 1400, away: 1100 }], registrar],
  [book, 'publishModeledPrices', [4n, offers, { home: 1400, away: 1100 }], registrar],
  [old, 'claim', [], legacyHolder],
  [token, 'approve', [book.address, 2_000_000_000_000_000n], owner],
  [book, 'depositReserve', [2_000_000_000_000_000n], owner],
  [token, 'claim', [], flexiReserve],
  [token, 'approve', [flexiBook.address, 1_000_000_000n], flexiReserve],
  [flexiBook, 'depositReserve', [1_000_000_000n], flexiReserve],
  ...[2n, 3n, 4n].map(id => [flexiBook, 'publishModeledPrices', [id, offers, { home: 1400, away: 1100 }], livePublisher]),
]) {
  const hash = await deployer.writeContract({ ...target, account, functionName, args });
  if ((await client.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error(`Could not seed ${functionName}.`);
}
for (const [port, liveAddress, registry] of [['15174', liveBook.address, hub], ['15173', '', hub], ['15175', expandedBook.address, expandedHub],
  ['15176', periodBook.address, hub], ['15177', periodBook.address, hub], ['15178', footballBook.address, footballRegistry],
  ['15179', autoBook.address, footballRegistry], ['15180', flexiBook.address, hub]]) {
  const migrated = registry.address === expandedHub.address;
  const footballCutover = registry.address === footballRegistry.address;
  const earlierBooks = port === '15177' || footballCutover;
  const server = spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', port, '--strictPort'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_LITVM_RPC: rpc, VITE_ZUSD: token.address, VITE_LEGACY_ZUSD: old.address, VITE_SPORTS_HUB: registry.address, VITE_MULTI_BOOK_WIN_CLAIMS: winClaims.address, VITE_BANKER_SYSTEMS: '1',
      VITE_SPORTSBOOK: migrated ? expandedBook.address : book.address, VITE_IN_PLAY_SPORTSBOOK: migrated ? '' : liveAddress,
      VITE_AUTO_CASHOUT_SPORTSBOOK: liveAddress === autoBook.address ? liveAddress : '',
      VITE_FLEXI_TICKETS: liveAddress === flexiBook.address ? '1' : '',
      VITE_EARLIER_SPORTSBOOK: earlierBooks ? earlierPeriodBook.address : migrated ? book.address : liveAddress === periodBook.address ? liveBook.address : '',
      VITE_ORIGINAL_SPORTSBOOK: earlierBooks ? liveBook.address : '',
      VITE_PREVIOUS_BOTH_HALVES_SPORTSBOOK: footballCutover ? periodBook.address : '',
      VITE_PREVIOUS_FIXTURE_REGISTRY: footballCutover ? hub.address : '',
      VITE_PREVIOUS_HALF_TIME_RESULTS: footballCutover ? periodResults.address : '',
      VITE_HALF_TIME_RESULTS: footballCutover ? footballResults.address : liveAddress === periodBook.address ? periodResults.address : '',
      VITE_BOTH_HALVES: footballCutover || liveAddress === periodBook.address ? '1' : '',
      VITE_PREMATCH_HISTORY: earlierBooks ? '' : '1' },
  });
  servers.push(server);
  server.once('exit', code => process.exit(code ?? 1));
}
