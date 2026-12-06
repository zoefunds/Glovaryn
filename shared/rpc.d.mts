import type { Transport } from 'viem';

type RpcPolicy = {
  concurrency: number;
  interval: number;
  timeout: number;
};

export const liteForgePolicy: RpcPolicy;
export const liteForgeMaxLogRange: bigint;
export const studioPolicy: RpcPolicy;
export function rpcHttp(url: string, policy: RpcPolicy): Transport;
export function studioOperatorFetch(url: string, fetcher: typeof fetch, policy?: RpcPolicy): typeof fetch;
