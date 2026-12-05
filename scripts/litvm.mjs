import { createPublicClient, createWalletClient, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { liteForgePolicy, rpcHttp } from '../shared/rpc.mjs';

export const chain = defineChain({
  id: 4441,
  name: 'LitVM LiteForge',
  nativeCurrency: { name: 'zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.testnet.liteforge.zeeve.net/'] } },
  blockExplorers: { default: { name: 'LiteForge Explorer', url: 'https://explorer.testnet.liteforge.zeeve.net' } },
});

export const transport = rpcHttp(chain.rpcUrls.default.http[0], liteForgePolicy);
export const publicClient = createPublicClient({ chain, transport });

export function walletFor(name) {
  if (!process.env[name]) throw new Error(`Set ${name} in the operator environment.`);
  const account = privateKeyToAccount(process.env[name]);
  return createWalletClient({ account, chain, transport });
}

export function artifact(contract) {
  return JSON.parse(readFileSync(new URL(`../out/${contract}.sol/${contract}.json`, import.meta.url)));
}
