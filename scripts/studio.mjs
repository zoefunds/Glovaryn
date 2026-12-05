import { createClient } from 'genlayer-js';
import { studioDevnet } from 'genlayer-js/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { createPublicClient, http } from 'viem';

export async function studio(key) {
  const rpc = createPublicClient({ transport: http(studioDevnet.rpcUrls.default.http[0]) });
  if (await rpc.getChainId() !== 61997 || studioDevnet.id !== 61997) {
    throw new Error('Expected the Studio Next preview chain ID 61997.');
  }
  return createClient({ chain: studioDevnet, ...(key ? { account: privateKeyToAccount(key) } : {}) });
}
