import { http } from 'viem';

export const liteForgePolicy = { concurrency: 6, interval: 55, timeout: 9_000 };
export const liteForgeMaxLogRange = 3000n;
export const studioPolicy = { concurrency: 1, interval: 2_200, timeout: 12_000 };

const readMethod = /^(eth_(?:chainId|blockNumber|call|estimateGas|feeHistory|gasPrice|maxPriorityFeePerGas|get\w+)|gen_(?:call|get\w+)|sim_(?:call|get\w+))$/;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function classify(error) {
  let current = error;
  for (let depth = 0; current && depth < 6; ++depth, current = current.cause) {
    const status = current.status;
    const throttled = status === 429 || current.code === -32005 || current.name === 'LimitExceededRpcError';
    if (throttled) {
      const retryAfter = current.headers?.get?.('retry-after');
      const seconds = Number(retryAfter);
      const delay = !retryAfter ? 1_200 : Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(retryAfter) - Date.now();
      return { retry: true, sharedDelay: Math.min(60_000, Math.max(1_000, delay || 1_200)) };
    }
    if (current.name === 'TimeoutError' || current.name === 'AbortError' && current.timeout === true ||
        status === 408 || status >= 500 ||
        ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(current.code) ||
        (current.name === 'TypeError' && /fetch|network/i.test(current.message))) {
      return { retry: true, sharedDelay: 0 };
    }
  }
  return { retry: false, sharedDelay: 0 };
}

function createGate({ concurrency, interval }, { retries = 2, queueLimit = 96 } = {}) {
  const queue = [];
  const identical = new Map();
  let running = 0;
  let nextStart = 0;
  let pausedUntil = 0;
  let timer;

  function pump() {
    clearTimeout(timer);
    timer = undefined;
    while (queue.length && running < concurrency) {
      const now = Date.now();
      while (queue[0]?.expires <= now) {
        queue.shift().reject(new Error('The network request queue is busy. Try again shortly.'));
      }
      if (!queue.length) return;
      const delay = Math.max(nextStart, pausedUntil) - now;
      if (delay > 0) {
        timer = setTimeout(pump, Math.min(delay, queue[0].expires - now));
        return;
      }
      const job = queue.shift();
      ++running;
      nextStart = now + interval;
      Promise.resolve().then(job.operation).then(job.resolve, job.reject).finally(() => {
        --running;
        pump();
      });
    }
  }

  function enqueue(operation, write) {
    return new Promise((resolve, reject) => {
      if (queue.length >= queueLimit) return reject(new Error('The network request queue is busy. Try again shortly.'));
      const job = { operation, resolve, reject, expires: Date.now() + 20_000 };
      if (write) queue.unshift(job);
      else queue.push(job);
      pump();
    });
  }

  return function execute(method, operation, key) {
    const read = readMethod.test(method);
    if (read && key && identical.has(key)) return identical.get(key);
    async function run() {
      for (let attempt = 0; ; ++attempt) {
        try { return await enqueue(operation, !read); }
        catch (error) {
          const { retry, sharedDelay } = classify(error);
          if (sharedDelay) pausedUntil = Math.max(pausedUntil, Date.now() + sharedDelay);
          if (!read || !retry || attempt >= retries || sharedDelay > 15_000) throw error;
          await wait(Math.max(sharedDelay, 350 * 2 ** attempt + Math.floor(Math.random() * 150)));
        }
      }
    }

    const result = run();
    if (read && key) {
      identical.set(key, result);
      void result.then(() => identical.delete(key), () => identical.delete(key));
    }
    return result;
  };
}

export function rpcHttp(url, policy) {
  const transport = http(url, { retryCount: 0, timeout: policy.timeout });
  const run = createGate(policy);
  return config => {
    const base = transport({ ...config, timeout: policy.timeout });
    return {
      ...base,
      request: (args, options) =>
        run(args.method, () => base.request(args, { ...options, retryCount: 0 }), options?.signal ? undefined : JSON.stringify(args)),
    };
  };
}

// The pinned GenLayer SDK does not expose an HTTP transport override. This adapter
// is installed only in our operator processes and only wraps the exact Studio RPC.
export function studioOperatorFetch(url, fetcher, policy = { ...studioPolicy, timeout: 25_000 }) {
  const canonical = new URL(url).href;
  const run = createGate(policy);
  return async (input, init) => {
    if (typeof input !== 'string' || (input !== url && input !== canonical) || init?.method !== 'POST' || typeof init.body !== 'string') {
      return fetcher(input, init);
    }
    const { method } = JSON.parse(init.body);
    return run(method, async () => {
      const signal = AbortSignal.timeout(policy.timeout);
      const response = await fetcher(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error(`Studio RPC returned HTTP ${response.status}.`), { status: response.status, headers: response.headers });
      }
      const body = await response.text();
      const envelope = JSON.parse(body);
      if (envelope.error?.code === -32005) {
        throw Object.assign(new Error(envelope.error.message), { code: envelope.error.code, headers: response.headers });
      }
      return new Response(body, { status: response.status, headers: response.headers });
    });
  };
}
