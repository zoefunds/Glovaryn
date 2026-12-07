import type { Address } from 'viem';
import { ZUSDAbi } from './abi';
import { rpcClient, token } from './network';
import { inPlaySportsbook, sportsbook } from './book-data';

export const studioExplorer = 'https://explorer-studio-dev.genlayer.com';

export async function readBalance(account?: Address) {
  if (!account) return;
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const [balance, available, bookAllowance, liveAllowance, gas] = await Promise.all([
    rpcClient.readContract({ ...token, functionName: 'balanceOf', args: [account], blockNumber }),
    rpcClient.readContract({ ...token, functionName: 'nextClaimAt', args: [account], blockNumber }),
    rpcClient.readContract({ ...token, functionName: 'allowance', args: [account, sportsbook.address], blockNumber }),
    inPlaySportsbook ? rpcClient.readContract({ ...token, functionName: 'allowance', args: [account, inPlaySportsbook.address], blockNumber }) : 0n,
    rpcClient.getBalance({ address: account, blockNumber }),
  ]);
  return { balance, available, bookAllowance, liveAllowance, gas };
}

export async function readTokenFunds(account: Address, spender: Address, address: Address = token.address) {
  const currency = { address, abi: ZUSDAbi } as const;
  const [balance, allowance] = await Promise.all([
    rpcClient.readContract({ ...currency, functionName: 'balanceOf', args: [account] }),
    rpcClient.readContract({ ...currency, functionName: 'allowance', args: [account, spender] }),
  ]);
  return { balance, allowance };
}
export function readSportsbookAllowance(account: Address, sportsbookAddress: Address) {
  return rpcClient.readContract({ ...token, functionName: 'allowance', args: [account, sportsbookAddress] });
}
