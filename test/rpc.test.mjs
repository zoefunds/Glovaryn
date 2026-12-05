import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'viem';
import { rpcHttp, studioOperatorFetch } from '../shared/rpc.mjs';

async function serverFor(t, handler) {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      await handler(input, res);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

function reply(res, request, fields = { result: '0x1' }) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...fields }));
}

test('coalesces reads and keeps concurrent requests within the network limit', async t => {
  let pending = 0;
  let peak = 0;
  let requests = 0;
  const url = await serverFor(t, async (req, res) => {
    peak = Math.max(peak, ++pending);
    ++requests;
    await delay(50);
    --pending;
    reply(res, req);
  });
  const client = createClient({ transport: rpcHttp(url, { concurrency: 2, interval: 0, timeout: 1000 }) });
  await Promise.all([
    ...Array.from({ length: 6 }, () => client.request({ method: 'eth_blockNumber' })),
    ...Array.from({ length: 5 }, (_, n) => client.request({ method: 'eth_getBlockByNumber', params: [`0x${n}`, false] })),
  ]);
  assert.equal(requests, 6);
  assert.equal(peak, 2);
});

test('retries throttled reads and never repeats ambiguous writes or invalid requests', async t => {
  const attempts = {};
  const url = await serverFor(t, (req, res) => {
    attempts[req.method] = (attempts[req.method] ?? 0) + 1;
    if (req.method === 'eth_blockNumber' && attempts[req.method] === 1) {
      res.writeHead(429, { 'retry-after': '1' });
      return res.end('rate limited');
    }
    if (req.method === 'eth_sendRawTransaction') {
      res.writeHead(503);
      return res.end('submission state unknown');
    }
    if (req.method === 'eth_getLogs') return reply(res, req, { error: { code: -32602, message: 'range too large' } });
    reply(res, req);
  });
  const client = createClient({ transport: rpcHttp(url, { concurrency: 2, interval: 0, timeout: 2000 }) });
  const started = Date.now();
  assert.equal(await client.request({ method: 'eth_blockNumber' }), '0x1');
  assert.ok(Date.now() - started >= 950);
  await assert.rejects(client.request({ method: 'eth_getLogs', params: [{}] }));
  await assert.rejects(client.request({ method: 'eth_sendRawTransaction', params: ['0x00'] }, { retryCount: 5 }));
  assert.deepEqual(attempts, { eth_blockNumber: 2, eth_getLogs: 1, eth_sendRawTransaction: 1 });
});

test('Studio operator requests time out and back off on read-only failures', async t => {
  let count = 0;
  const endpoint = await serverFor(t, async (req, res) => {
    ++count;
    if (count === 1) await delay(230);
    reply(res, req);
  });
  const fetcher = studioOperatorFetch(endpoint, fetch, { concurrency: 1, interval: 0, timeout: 155 });
  const response = await fetcher(endpoint, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'gen_call', params: [], id: 1 }),
  });
  assert.equal((await response.json()).result, '0x1');
  assert.equal(count, 2);
});

test('Studio operator times out uncertain submissions without retrying', async t => {
  let count = 0;
  const endpoint = await serverFor(t, async (req, res) => {
    ++count;
    await delay(240);
    reply(res, req);
  });
  const fetcher = studioOperatorFetch(endpoint, fetch, { concurrency: 1, interval: 0, timeout: 150 });
  await assert.rejects(fetcher(endpoint, {
    method: 'POST', body: JSON.stringify({ method: 'eth_sendRawTransaction', id: 1, params: ['0x00'] }),
  }), { name: 'TimeoutError' });
  assert.equal(count, 1);
});
