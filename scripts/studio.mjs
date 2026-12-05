import { createClient } from 'genlayer-js';
import { studioDevnet } from 'genlayer-js/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { createPublicClient } from 'viem';
import { rpcHttp, studioOperatorFetch, studioPolicy } from '../shared/rpc.mjs';

const url = studioDevnet.rpcUrls.default.http[0];
const transport = rpcHttp(url, studioPolicy);
let installed = false;

export async function studio(key) {
  const rpc = createPublicClient({ transport });
  if (await rpc.getChainId() !== 61997 || studioDevnet.id !== 61997) {
    throw new Error('Expected the Studio Next preview chain ID 61997.');
  }
  if (!installed) {
    globalThis.fetch = studioOperatorFetch(url, globalThis.fetch);
    installed = true;
  }
  return createClient({ chain: studioDevnet, ...(key ? { account: privateKeyToAccount(key) } : {}) });
}
