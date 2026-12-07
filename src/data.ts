import { parseAbiItem, type Address } from 'viem';
import { readFixture, readOffer, sportsGenesis, sportsHub, legLabel, matchPath } from './sports-data';
import { ZUSDAbi } from './abi';
import { rpcClient, token } from './network';
import { inPlaySportsbook, sportsbook } from './book-data';
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';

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
export async function readPosition(id: bigint, account?: Address, blockNumber?: bigint) {
  if (!account) return;
  const at = blockNumber ?? await rpcClient.getBlockNumber({ cacheTime: 0 });
  const [[yes, no, redeemed, claimed], claimable] = await Promise.all([
    rpcClient.readContract({ ...sportsHub, functionName: 'positions', args: [id, account], blockNumber: at }),
    rpcClient.readContract({ ...sportsHub, functionName: 'claimable', args: [id, account], blockNumber: at }),
  ]);
  return { yes, no, redeemed, claimed, claimable };
}

export async function readPortfolio(account?: Address) {
  if (!account) return [];
  const blockNumber = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const count = await rpcClient.readContract({ ...sportsHub, functionName: 'positionCount', args: [account], blockNumber });
  const entries = [];
  for (let remaining = count; remaining > 0n; remaining -= 8n) {
    const length = Number(remaining < 8n ? remaining : 8n);
    entries.push(...await Promise.all(Array.from({ length }, async (_, index) => {
      const id = await rpcClient.readContract({
        ...sportsHub, functionName: 'positionMarket', args: [account, remaining - 1n - BigInt(index)], blockNumber,
      });
      const [market, position] = await Promise.all([readOffer(id), readPosition(id, account, blockNumber)]);
      const fixture = await readFixture(market.fixtureId);
      return { market, position: position!, fixture, title: market.legs.map(leg => legLabel(leg, fixture)).join(' + '),
        context: `${fixture.home} vs ${fixture.away}`, link: matchPath(fixture.id, id) };
    })));
  }
  return entries;
}

const stakeEvent = parseAbiItem('event Staked(uint256 indexed id, address indexed wallet, bool yes, uint256 amount, uint256 yesPool, uint256 noPool)');

export async function readActivity(id: bigint) {
  const latest = await rpcClient.getBlockNumber({ cacheTime: 0 });
  const target = latest > 24999n && latest - 24999n > sportsGenesis ? latest - 24999n : sportsGenesis;
  const chunks = [];
  for (let from = target; from <= latest; from += liteForgeMaxLogRange) {
    const to = from + liteForgeMaxLogRange - 1n;
    chunks.push(rpcClient.getLogs({
      address: sportsHub.address, event: stakeEvent, strict: true,
      args: { id }, fromBlock: from, toBlock: to < latest ? to : latest,
    }));
  }
  return { events: (await Promise.all(chunks)).flat(), partial: target > sportsGenesis };
}
