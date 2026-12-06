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
    if (!provider) return setError('Open Glovaryn in a browser with an injected Ethereum wallet.');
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
    let failures = 0;
    let timer: number | undefined;

    function schedule() {
      if (!active || !ms || document.hidden) return;
      const interval = Math.min(180_000, ms * 2 ** Math.min(failures, 3));
      timer = window.setTimeout(load, interval + Math.random() * Math.min(ms / 10, 4_000));
    }

    async function load() {
      if (!active || running || document.hidden) return;
      running = true;
      try {
        const data = await run();
        failures = 0;
        if (active) setValue({ key, data });
      } catch (error) {
        ++failures;
        if (active) setValue(previous => ({ key, data: previous.key === key ? previous.data : undefined, error }));
      } finally {
        running = false;
        schedule();
      }
    }

    const visibility = () => {
      window.clearTimeout(timer);
      if (!document.hidden && !failures) void load();
      else schedule();
    };
    void load();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
    // Callers include the read dependencies in the query key.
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
