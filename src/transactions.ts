import { useCallback, useEffect, useRef, useState } from 'react';
import { isAddress, isAddressEqual, isHash, isHex, type Address, type Hash } from 'viem';
import * as net from './network';
import type { Send } from './ui';

type Submitted = { label: string; hash: Hash; from: Address; to: Address; input: Hash; nonce?: number };
type Tx = { label: string; phase: 'signature' | 'pending' | 'confirmed' | 'error'; hash?: Hash; message?: string };
const storageKey = `glovaryn-submitted-${net.chain.id}-${net.token.address.toLowerCase()}`;

function restoreSubmitted(): Submitted | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    if (typeof value?.label === 'string' && isHash(value.hash) && isAddress(value.from) &&
        isAddress(value.to) && isHex(value.input) &&
        (value.nonce === undefined || Number.isSafeInteger(value.nonce) && value.nonce >= 0)) return value;
  } catch {
    return undefined;
  }
}

function saveSubmitted(value?: Submitted) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Some browsers block storage. Confirmation can still continue in this tab.
  }
}

async function waitForReceipt(request: Submitted, onDelay: () => void) {
  let nonce = request.nonce;
  let retryDelay = 0;
  for (;;) {
    if (nonce === undefined) {
      const transaction = await net.rpcClient.getTransaction({ hash: request.hash }).catch(() => undefined);
      if (transaction) {
        nonce = transaction.nonce;
        saveSubmitted({ ...request, nonce });
      }
    }
    let replacementMatches = false;
    const receipt = await net.rpcClient.waitForTransactionReceipt({
      hash: request.hash,
      ...(nonce === undefined ? {} : { replacement: { from: request.from, to: request.to, input: request.input, nonce, value: 0n } }),
      onReplaced: ({ transaction }) => {
        replacementMatches = Boolean(transaction.to && isAddressEqual(transaction.to, request.to) &&
          isAddressEqual(transaction.from, request.from) && transaction.input === request.input && transaction.value === 0n);
      },
      pollingInterval: 2500,
      timeout: 20000,
    }).catch(() => undefined);
    if (receipt) {
      const { transactionHash: hash } = receipt;
      if (hash !== request.hash && !replacementMatches) return { hash, message: 'The wallet replaced or cancelled this request.' };
      if (receipt.status !== 'success') return { hash, message: 'The transaction reverted on LitVM.' };
      return { hash };
    }

    onDelay();
    retryDelay = retryDelay ? Math.min(retryDelay * 2, 30000) : 5000;
    await new Promise(resolve => window.setTimeout(resolve, retryDelay));
  }
}

export function useTransactions(provider: net.Provider | undefined, account: Address | undefined, ready: boolean) {
  const [restored] = useState(restoreSubmitted);
  const [tx, setTx] = useState<Tx | undefined>(restored && { ...restored, phase: 'pending' });
  const [refresh, setRefresh] = useState(0);
  const inFlight = useRef(Boolean(restored));
  const busy = tx?.phase === 'signature' || tx?.phase === 'pending';

  const confirm = useCallback(async (pending: Submitted) => {
    const { label, hash } = pending;
    saveSubmitted(pending);
    setTx({ label, phase: 'pending', hash });
    const result = await waitForReceipt(pending, () => setTx({ label, phase: 'pending', hash,
      message: 'Confirmation is taking longer than usual. Glovaryn is still checking LitVM.' }));
    saveSubmitted();
    setTx(result.message ? { label, phase: 'error', ...result } : { label, phase: 'confirmed', hash: result.hash });
    setRefresh(value => value + 1);
    inFlight.current = false;
    return result.message === undefined;
  }, []);

  useEffect(() => {
    if (restored) void confirm(restored);
  }, [confirm, restored]);

  const send: Send = async (label, target, data) => {
    if (!provider || !account || !ready || inFlight.current) return false;
    inFlight.current = true;
    setTx({ label, phase: 'signature' });
    try {
      const client = net.createWallet(provider);
      const [selectedChain, available] = await Promise.all([client.getChainId(), client.getAddresses()]);
      if (selectedChain !== net.chain.id || !available.some(address => isAddressEqual(address, account))) {
        throw new Error('The wallet or network changed. Reconnect and try again.');
      }
      await net.rpcClient.call({ account, to: target, data });
      const hash = await client.sendTransaction({ account, to: target, data });
      return await confirm({ label, hash, from: account, to: target, input: data });
    } catch (cause) {
      inFlight.current = false;
      setTx({ label, phase: 'error', message: net.errorMessage(cause) });
      setRefresh(value => value + 1);
      return false;
    }
  };
  return { tx, busy, refresh, send, close: () => setTx(undefined) };
}
