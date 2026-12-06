import {
  createPublicClient, createWalletClient, custom, defineChain,
  isAddress, isAddressEqual, parseUnits, formatUnits, zeroAddress, type Address, type EIP1193Provider,
} from 'viem';
import { ReserveZUSDAbi, ZUSDAbi } from './abi';
import { liteForgePolicy, rpcHttp } from '../shared/rpc.mjs';
import reserveDeployment from '../deployments/reserve-token.json';
import type { Market } from './sports-data';

const rpc = import.meta.env.VITE_LITVM_RPC || 'https://rpc.testnet.liteforge.zeeve.net/';
export const explorer = 'https://explorer.testnet.liteforge.zeeve.net';
export const chain = defineChain({
  id: 4441, name: 'LitVM LiteForge',
  nativeCurrency: { name: 'zkLTC', symbol: 'zkLTC', decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
  blockExplorers: { default: { name: 'LiteForge Explorer', url: explorer } },
});
const tokenAddress = import.meta.env.VITE_ZUSD || reserveDeployment.address;
const legacyAddress = import.meta.env.VITE_LEGACY_ZUSD || (import.meta.env.VITE_ZUSD ? zeroAddress : reserveDeployment.legacy);
if (!isAddress(tokenAddress) || !isAddress(legacyAddress)) throw new Error('Invalid token deployment address.');
export const token = { address: tokenAddress as Address, abi: ReserveZUSDAbi } as const;
export const legacyToken = { address: legacyAddress as Address, abi: ZUSDAbi } as const;
export const conversionAvailable = legacyToken.address !== zeroAddress && !isAddressEqual(token.address, legacyToken.address);
export const rpcClient = createPublicClient({ chain, transport: rpcHttp(rpc, liteForgePolicy) });

export type Provider = EIP1193Provider;
export type WalletState = { account?: Address; chainId?: number };
export function getProvider() {
  return (window as Window & { ethereum?: Provider }).ethereum;
}
export function createWallet(provider: Provider) {
  return createWalletClient({ chain, transport: custom(provider, { retryCount: 0 }) });
}
export async function switchNetwork(provider: Provider) {
  const wallet = createWallet(provider);
  try {
    await wallet.switchChain({ id: chain.id });
  } catch (error) {
    const codes = error as { code?: number; cause?: { code?: number } };
    if (codes.code !== 4902 && codes.cause?.code !== 4902) throw error;
    await wallet.addChain({ chain });
    await wallet.switchChain({ id: chain.id });
  }
}
export const total = (m: Pick<Market, 'yes' | 'no'>) => m.yes + m.no;
export function poolShare(m: Pick<Market, 'yes' | 'no'>, yes = true) {
  return total(m) ? Number((yes ? m.yes : m.no) * 10000n / total(m)) / 100 : null;
}
export function displayAmount(value: bigint) {
  const [whole, fractional] = formatUnits(value, 6).split('.');
  return BigInt(whole).toLocaleString() + (fractional ? '.' + fractional : '');
}
export function stakeAmount(input: string) {
  return /^\d{1,18}(\.\d{1,6})?$/.test(input.trim()) ? parseUnits(input.trim(), 6) : 0n;
}
export function dateLabel(seconds: bigint | number) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(Number(seconds) * 1000);
}
export function duration(seconds: number) {
  const remaining = Math.max(0, Math.ceil(seconds));
  const days = Math.floor(remaining / 86400);
  const hours = Math.floor(remaining / 3600) % 24;
  const minutes = Math.floor(remaining / 60) % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${remaining % 60}s`;
  return `${remaining}s`;
}
export function errorMessage(error: unknown) {
  const details = error as { shortMessage?: string; message?: string; walk?: (fn: (cause: { data?: { errorName?: string } }) => boolean) => { data?: { errorName?: string } } };
  const reason = details.walk?.(cause => Boolean(cause.data?.errorName))?.data?.errorName;
  const messages: Record<string, string> = {
    FaucetCoolingDown: 'The faucet is cooling down for this wallet.',
    MarketClosed: 'The staking or offer creation window has closed.',
    InvalidSelection: 'Choose compatible selections from distinct groups.',
    DuplicateMarket: 'Choose one outcome per market in this slip.',
    AlreadyExists: 'This selection already has a betting pool. Open its existing ticket.',
    InvalidRules: 'This offer is outside the supported rules.',
    NothingToRedeem: 'This wallet has no remaining payout for that market.',
    ERC20InsufficientAllowance: 'Approve zUSDC before staking.',
    ERC20InsufficientBalance: 'Your zUSDC balance is too low for this stake.',
    InsufficientReserve: 'The sportsbook does not have enough unreserved zUSDC for the full payout.',
    CashoutUnavailable: 'Cashout is unavailable for this ticket at the current odds.',
    CashoutQuoteChanged: 'The Cashout quote changed. Review the current offer and try again.',
    CashoutExpired: 'The Cashout request expired. Review the current offer and try again.',
  };
  return messages[reason ?? ''] || details.shortMessage || (details.message ?? String(error)).slice(0, 250);
}
