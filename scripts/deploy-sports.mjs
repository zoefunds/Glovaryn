import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { encodeDeployData, getAddress, isAddressEqual, isHash, keccak256 } from 'viem';
import catalog from '../shared/leagues.json' with { type: 'json' };
import { artifact, chain, publicClient, walletFor } from './litvm.mjs';

const output = process.env.SPORTS_DEPLOYMENT_RECORD || new URL('../deployments/sports.json', import.meta.url);
if (existsSync(output)) throw new Error('Sports deployment record already exists.');
const [resumeHash, extra] = process.argv.slice(2);
if (extra || (resumeHash && !isHash(resumeHash))) throw new Error('Pass a deployment transaction hash to resume.');
if (await publicClient.getChainId() !== chain.id) throw new Error('Wrong LitVM chain.');
const tokenRecord = process.env.TOKEN_DEPLOYMENT_RECORD || new URL('../deployments/reserve-token.json', import.meta.url);
const currency = JSON.parse(readFileSync(tokenRecord)).address;
const wallet = walletFor('DEPLOY_KEY');
const { abi, bytecode, deployedBytecode } = artifact('FootballRegistry');
const registrar = getAddress(process.env.REGISTRAR_ADDRESS ?? '');
const settlementSigner = getAddress(process.env.SETTLEMENT_ADDRESS ?? '');
if ([registrar, settlementSigner].some(address => isAddressEqual(address, wallet.account.address))) {
  throw new Error('Use separate wallets for deployment, registration and certification.');
}
const data = encodeDeployData({ abi, bytecode: bytecode.object, args: [settlementSigner, registrar] });
let hash = resumeHash;
if (!hash) {
  const signed = await wallet.signTransaction(await wallet.prepareTransactionRequest({ data }));
  hash = keccak256(signed);
  console.log('FootballRegistry deployment transaction', hash);
  try {
    if (await publicClient.sendRawTransaction({ serializedTransaction: signed }) !== hash) throw new Error('Unexpected transaction hash.');
  } catch {
    throw new Error(`Check ${hash} before retrying. Pass the transaction hash to resume.`);
  }
}
const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 120_000 });
if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('FootballRegistry deployment failed.');
const { contractAddress: address, blockNumber } = receipt;
const [transaction, code, actualRegistrar, actualSigner, competitionCount, brand] = await Promise.all([
  publicClient.getTransaction({ hash }),
  publicClient.getCode({ address }),
  publicClient.readContract({ address, abi, functionName: 'fixtureRegistrar' }),
  publicClient.readContract({ address, abi, functionName: 'settlementSigner' }),
  publicClient.readContract({ address, abi, functionName: 'COMPETITION_COUNT' }),
  publicClient.readContract({ address, abi, functionName: 'BRAND' }),
]);
const runtime = Buffer.from(code?.slice(2) ?? '', 'hex');
for (const { start, length } of Object.values(deployedBytecode.immutableReferences ?? {}).flat()) runtime.fill(0, start, start + length);
if (transaction.to !== null || !isAddressEqual(transaction.from, wallet.account.address) || transaction.input !== data ||
    !runtime.equals(Buffer.from(deployedBytecode.object.slice(2), 'hex')) ||
    !isAddressEqual(registrar, actualRegistrar) || !isAddressEqual(settlementSigner, actualSigner) ||
    competitionCount !== catalog.length || brand !== 'Glovaryn') {
  throw new Error('Unexpected fixture registry configuration.');
}
const record = {
  contract: 'FootballRegistry',
  chainId: chain.id,
  brand,
  competitionCount,
  registrar,
  settlementSigner,
  currency,
  market: { address, tx: hash, block: String(blockNumber) },
};
writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
console.log(record);
