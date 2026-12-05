import { spawn } from 'node:child_process';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { artifact } from './litvm.mjs';

const rpc = 'http://127.0.0.1:18545';
const chain = defineChain({
  id: 4441, name: 'Z-Market E2E',
  nativeCurrency: { name: 'Test zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const evm = spawn('anvil', ['--chain-id', '4441', '--port', '18545', '--silent'], { stdio: 'inherit' });
const client = createPublicClient({ chain, transport: http(rpc, { retryCount: 0, timeout: 1000 }) });
const deployer = createWalletClient({ chain, transport: http(rpc) });
let web;
const shutdown = () => { if (web) web.kill(); evm.kill(); };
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
const [owner, registrar, signer] = await deployer.getAddresses();
async function deploy(contract, args) {
  const { abi, bytecode } = artifact(contract);
  const hash = await deployer.deployContract({ account: owner, abi, bytecode: bytecode.object, args });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`Could not deploy ${contract}`);
  return { address: receipt.contractAddress, block: receipt.blockNumber, abi };
}
const token = await deploy('ZUSD', []);
const hub = await deploy('SportsHub', [token.address, signer, registrar]);
const kickoff = (await client.getBlock()).timestamp + 3600n;
for (const [functionName, args, account] of [
  ['registerFixture', [0, 10001n, kickoff, 101, 102, 'Harbor FC', 'Northbridge'], registrar],
  ['createOffer', [1n, [100]], owner],
  ['createOffer', [1n, [203]], owner],
  ['createOffer', [1n, [300]], owner],
]) {
  const hash = await deployer.writeContract({ ...hub, account, functionName, args });
  if ((await client.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error(`Could not seed ${functionName}.`);
}
web = spawn('node', ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '15173', '--strictPort'], {
  stdio: 'inherit',
  env: { ...process.env, VITE_LITVM_RPC: rpc, VITE_ZUSD: token.address, VITE_SPORTS_HUB: hub.address, VITE_SPORTS_DEPLOY_BLOCK: String(hub.block) },
});
web.once('exit', code => process.exit(code ?? 1));
