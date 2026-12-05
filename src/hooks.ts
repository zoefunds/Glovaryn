import { useEffect, useState } from 'react';
import { isAddress, type Address } from 'viem';
import { getProvider, rpcClient, type WalletState } from './network';

export function useWallet() {
  const provider = getProvider();
  const [wallet, setWallet] = useState<WalletState>({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!provider) return;
    let active = true;
    const accounts = (list: readonly string[]) => {
      if (active) setWallet(previous => ({ ...previous, account: list.find(address => isAddress(address)) as Address | undefined }));
    };
    const network = (id: string) => {
      if (active) setWallet(previous => ({ ...previous, chainId: Number(id) }));
    };
    const disconnect = () => { if (active) setWallet({}); };
    provider.on('accountsChanged', accounts);
    provider.on('chainChanged', network);
    provider.on('disconnect', disconnect);
    void provider.request({ method: 'eth_accounts' }).then(accounts).catch(() => undefined);
    void provider.request({ method: 'eth_chainId' }).then(network).catch(() => undefined);
    return () => {
      active = false;
      provider.removeListener('accountsChanged', accounts);
      provider.removeListener('chainChanged', network);
      provider.removeListener('disconnect', disconnect);
    };
  }, [provider]);
  const connect = async () => {
    if (!provider) return setError('Open Z-Market in a browser with an injected Ethereum wallet.');
    setError('');
    try {
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      const chainId = Number(await provider.request({ method: 'eth_chainId' }));
      setWallet({ account: accounts.find(address => isAddress(address)), chainId });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  };
  return { wallet, provider, connect, error };
}

type Query<T> = { key: string; data?: T; error?: unknown };
export function useQuery<T>(key: string, run: () => Promise<T>, refresh: number, ms = 0) {
  const [value, setValue] = useState<Query<T>>({ key });
  useEffect(() => {
    let active = true;
    let running = false;
    async function load() {
      if (running) return;
      running = true;
      try {
        const data = await run();
        if (active) setValue({ key, data });
      } catch (error) {
        if (active) setValue(previous => ({ key, data: previous.key === key ? previous.data : undefined, error }));
      } finally {
        running = false;
      }
    }
    void load();
    const timer = ms ? window.setInterval(load, ms) : undefined;
    return () => { active = false; window.clearInterval(timer); };
    // The caller incorporates each read dependency into key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh, ms]);
  return value.key === key ? value : { key };
}

export function useChainTime() {
  const time = useQuery('chainTime', async () => {
    const block = await rpcClient.getBlock();
    return { timestamp: Number(block.timestamp), observed: Date.now() };
  }, 0, 12000);
  const [browserTime, setBrowserTime] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setBrowserTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return {
    estimated: time.data ? time.data.timestamp + Math.floor(Math.max(0, browserTime - time.data.observed) / 1000) : Math.floor(browserTime / 1000),
    confirmed: time.error ? undefined : time.data?.timestamp,
  };
}
