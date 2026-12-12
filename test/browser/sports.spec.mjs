import { expect, test } from '@playwright/test';
import { bytesToHex, createPublicClient, createWalletClient, custom, defineChain, getContractAddress, http, keccak256, parseEventLogs, stringToHex, toFunctionSelector } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { abi as studioAbi } from 'genlayer-js';
import { studioDevnet } from 'genlayer-js/chains';
import { artifact } from '../../scripts/litvm.mjs';
import { applyInPlayObservation, inPlayObservations } from '../../scripts/in-play-publisher.mjs';
import { syncPrematchPrices } from '../../scripts/fixture-pricing.mjs';
import { relaySettlementTransaction } from '../../scripts/settlement-core.mjs';
import { scanAutoCashout } from '../../scripts/auto-cashout.mjs';

const rpc = 'http://127.0.0.1:18545';
const chain = defineChain({ id: 4441, name: 'Local', rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, transport: http() });
const hub = { address: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512', abi: artifact('SportsHub').abi };
const old = { address: '0x5FbDB2315678afecb367f032d93F642f64180aa3', abi: artifact('ZUSD').abi };
const token = { address: '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0', abi: artifact('ReserveZUSD').abi };
const book = { address: '0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9', abi: artifact('Sportsbook').abi };

async function connectTestWallet(page, account, submitted = () => {}) {
  let connected = false;
  await page.exposeFunction('localWalletRequest', async ({ method, params }) => {
    if (method === 'eth_requestAccounts') connected = true;
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return connected ? [account] : [];
    if (method === 'eth_chainId') return '0x1159';
    if (method === 'eth_sendTransaction' && params?.[0]?.from?.toLowerCase() === account.toLowerCase()) {
      const hash = await client.request({ method, params });
      submitted(hash);
      return hash;
    }
    throw new Error(`Unsupported local wallet request: ${method}`);
  });
  await page.addInitScript(() => {
    window.ethereum = { request: input => window.localWalletRequest(input), on() {}, removeListener() {} };
  });
}

test('a submitted claim stays pending during receipt timeouts and resumes after reload', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const bettor = (await wallet.getAddresses())[9];
  try {
    const submitted = [];
    let reads = 0;
    await connectTestWallet(page, bettor, hash => submitted.push(hash));
    await page.clock.install();
    const hideReceipt = async route => {
      if (route.request().method() === 'POST') {
        const request = route.request().postDataJSON();
        if (request.method === 'eth_getTransactionReceipt' && request.params[0] === submitted[0]) {
          reads++;
          return route.fulfill({ json: { jsonrpc: '2.0', id: request.id, result: null } });
        }
      }
      await route.continue();
    };
    await page.route(rpc + '/', hideReceipt);
    await page.goto('/faucet');
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    const claim = page.getByRole('button', { name: 'Claim 1,000 zUSDC' });
    await claim.click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.clock.fastForward(23_000);
    await expect(page.locator('.toast')).toContainText('Confirmation is taking longer than usual.');
    await expect(claim).toBeDisabled();
    await page.unroute(rpc + '/', hideReceipt);
    await page.reload();
    await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
    await expect(page.locator('.toast').getByRole('link', { name: 'View transaction' })).toHaveAttribute('href', new RegExp(submitted[0] + '$'));
    expect(submitted).toHaveLength(1);
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(1_000_000_000n);
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('a wallet cancellation is never reported as a successful claim', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const bettor = (await wallet.getAddresses())[9];
  try {
    const submitted = Promise.withResolvers();
    await connectTestWallet(page, bettor, submitted.resolve);
    await page.goto('/faucet');
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    await client.request({ method: 'evm_setAutomine', params: [false] });
    await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
    const original = await client.getTransaction({ hash: await submitted.promise });
    await expect(page.locator('.toast')).toContainText('Waiting for confirmation');
    await expect.poll(() => page.evaluate(key => JSON.parse(sessionStorage.getItem(key))?.nonce,
      `glovaryn-submitted-4441-${token.address.toLowerCase()}`)).toBe(original.nonce);
    const cancellation = await wallet.sendTransaction({ account: bettor, to: bettor, nonce: original.nonce, value: 0n,
      maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 10_000_000_000n });
    await client.request({ method: 'evm_mine', params: [] });
    expect((await client.getTransactionReceipt({ hash: cancellation })).status).toBe('success');
    await expect(page.locator('.toast')).toContainText('The wallet replaced or cancelled this request.', { timeout: 15000 });
    await expect(page.locator('.toast').getByRole('link', { name: 'View transaction' })).toHaveAttribute('href', new RegExp(cancellation + '$'));
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(0n);
  } finally {
    await client.request({ method: 'evm_setAutomine', params: [true] });
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('the current deployment rejects an earlier booking and starts with an empty slip', async ({ page }) => {
  await page.addInitScript(address => {
    localStorage.setItem('glovaryn-odds-slip-v1', JSON.stringify([{
      fixtureId: '1', selection: 100, price: 2000000, label: 'Earlier pick', match: 'Earlier match', kickoff: 1900000000,
    }]));
    sessionStorage.setItem('glovaryn-submitted-4441', JSON.stringify({
      label: 'Earlier claim', hash: `0x${'3'.repeat(64)}`, from: address, to: address, input: '0x',
    }));
  }, token.address);
  await page.goto('/');
  await expect(page).toHaveTitle('Glovaryn Football Sportsbook');
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Glovaryn Football Sportsbook');
  const mark = page.getByRole('link', { name: 'Glovaryn home' }).first().locator('img');
  await expect(mark).toHaveAttribute('src', '/brand/glovaryn-mark.webp');
  await expect.poll(() => mark.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Bet slip (0)' })).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.goto('/sports/ffffffffffff-1');
  await expect(page.getByRole('heading', { name: 'Page unavailable' })).toBeVisible();
  await page.goto('/booking/Z1S-1.100');
  await expect(page.getByRole('heading', { name: 'Invalid booking code' })).toBeVisible();
});

test('clean URLs support legacy bookmarks, page reloads and browser history', async ({ page }) => {
  const poolSelectors = ['market(uint256)', 'legsFor(uint256)', 'fixtureOf(uint256)', 'positionCount(address)'].map(toFunctionSelector);
  const poolRequests = [];
  await page.route(`${rpc}/`, route => {
    const input = route.request().method() === 'POST' ? route.request().postDataJSON() : undefined;
    if (input?.method === 'eth_call' && poolSelectors.includes(input.params[0]?.data?.slice(0, 10))) poolRequests.push(input.params[0].data);
    return route.continue();
  });
  await connectTestWallet(page, (await wallet.getAddresses())[4]);
  await page.goto('/#/?source=bookmark');
  await expect(page).toHaveURL(/\/\?source=bookmark$/);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Faucet' }).click();
  await expect(page).toHaveURL(/\/faucet$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'zUSDC faucet' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Match board' })).toBeVisible();

  await page.goto('/#/sports/2');
  await expect(page).toHaveURL(/\/sports\/2$/);
  await expect(page.getByRole('button', { name: 'Westport to win 2.00' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Sports' }).click();
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(page.getByRole('heading', { name: 'Match board' })).toBeVisible();

  await page.goto(`/sports/${hub.address.slice(-12).toLowerCase()}-2/1`);
  await expect(page.getByRole('button', { name: 'Westport to win 2.00' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My bets' }).click();
  await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('heading', { name: 'No fixed-odds bets yet' })).toBeVisible();
  expect(poolRequests).toEqual([]);
});

test('odds history reads published prices when opened and links to the LitVM transaction', async ({ page }) => {
  const [, registrar] = await wallet.getAddresses();
  const snapshot = await client.request({ method: 'evm_snapshot' });
  try {
    const hash = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices', args: [1n, [
      { selection: 100, price: 2_100_000 }, { selection: 101, price: 3_150_000 }, { selection: 102, price: 3_600_000 },
    ]] });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
    const ranges = [];
    await page.route(`${rpc}/`, async route => {
      if (route.request().method() === 'POST') {
        const request = route.request().postDataJSON();
        if (request.method === 'eth_getLogs') ranges.push(request.params[0]);
      }
      await route.continue();
    });
    await page.goto('/sports/1');
    await expect(page.getByRole('button', { name: 'Harbor FC to win 2.10' })).toBeVisible();
    expect(ranges).toHaveLength(0);
    await page.getByText('Odds history', { exact: true }).click();
    const table = page.getByRole('table', { name: 'Published full-time result odds' });
    const latest = table.locator('tbody tr').first();
    await expect(latest.locator('td')).toHaveText(['2.10', '3.15', '3.60']);
    await expect(latest.getByRole('link')).toHaveAttribute('href', `https://explorer.testnet.liteforge.zeeve.net/tx/${hash}`);
    await expect(table.locator('tbody tr').nth(1).locator('td')).toHaveText(['2.00', '3.20', '3.75']);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.length).toBeLessThanOrEqual(2);
    expect(ranges.every(range => BigInt(range.toBlock) - BigInt(range.fromBlock) < 3000n)).toBeTruthy();
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('a wallet can convert earlier zUSDC to the reserve-backed token at face value', async ({ page }) => {
  const bettor = (await wallet.getAddresses())[5];
  await connectTestWallet(page, bettor);
  await page.goto('/faucet');
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByLabel('Amount to convert').fill('250');
  await page.getByRole('button', { name: 'Approve earlier zUSDC' }).click();
  await page.getByRole('button', { name: 'Convert zUSDC' }).click();
  await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
  expect(await client.readContract({ ...old, functionName: 'balanceOf', args: [bettor] })).toBe(750_000_000n);
  expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(250_000_000n);
  expect(await client.readContract({ ...book, functionName: 'freeReserve' })).toBe(2_000_000_000_000_000n);
});

test('earlier payouts use the original match when a replacement registry reuses a fixture ID', async ({ page }) => {
  const [, , signer, , , , , , , bettor] = await wallet.getAddresses();
  const snapshot = await client.request({ method: 'evm_snapshot' });
  async function write(contract, account, functionName, args) {
    const hash = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
  }
  try {
    await write(token, bettor, 'claim', []);
    await write(token, bettor, 'approve', [book.address, 1_000_000n]);
    await write(book, bettor, 'placeSingles', [[{ fixtureId: 1n, selection: 100, price: 2_000_000 }], 1_000_000n, false]);
    const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [1n] });
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [1n] });
    const head = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(fixture.kickoff + 5400n - head.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    await write(hub, signer, 'certifyFixture', [1n, rules, 1, 2, 1, keccak256(stringToHex('original registry result'))]);

    await connectTestWallet(page, bettor);
    const expanded = 'http://127.0.0.1:15175';
    await page.goto(`${expanded}/sports/1`);
    await expect(page.getByRole('heading', { name: 'Colombe vs Simba SC' })).toBeVisible();
    await page.goto(`${expanded}/portfolio`);
    await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
    await page.getByRole('button', { name: 'Earlier tickets' }).click();
    const earlier = page.locator('.history-group').filter({ hasText: 'Harbor FC vs Northbridge' });
    await expect(earlier.getByRole('link', { name: 'Harbor FC vs Northbridge' })).toHaveAttribute('href', /gameId\/10001$/);
    await expect(page.locator('.history-group').filter({ hasText: 'Colombe vs Simba SC' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Claim all wins' }).click();
    await expect(earlier.getByText('Paid')).toBeVisible();
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(1_001_000_000n);
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('total stake is split into three priced Singles and GenLayer-certified results pay correctly', async ({ page }) => {
  const [, , signer, bettor] = await wallet.getAddresses();
  await connectTestWallet(page, bettor);
  await page.goto('/faucet');
  await page.getByRole('heading', { name: 'zUSDC faucet' }).waitFor();
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
  await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
  await expect(page.getByRole('button', { name: 'Claim 1,000 zUSDC' })).toBeDisabled();
  await page.goto('/sports/1');
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await page.getByRole('button', { name: 'Harbor FC to win 2.00' }).click();
  await page.getByRole('button', { name: 'Draw 3.20' }).click();
  await expect(slip.getByRole('button', { name: 'Remove Draw' })).toBeVisible();
  await expect(slip.getByRole('button', { name: 'Remove Harbor FC to win' })).toHaveCount(0);
  await slip.getByRole('button', { name: 'Remove all' }).click();
  await page.getByRole('button', { name: 'Over 2.5 goals 1.90' }).click();
  await page.getByRole('button', { name: 'Under 4.5 goals 1.23' }).click();
  await page.getByRole('button', { name: 'Over 3.5 goals 2.15' }).click();
  await page.getByRole('button', { name: 'Under 2.5 goals 2.44' }).click();
  await expect(slip.getByRole('button', { name: 'Remove Over 2.5 goals' })).toHaveCount(0);
  await expect(slip.getByRole('button', { name: 'Singles' })).toHaveAttribute('aria-pressed', 'true');
  const quoteIssue = slip.getByRole('alert').filter({ hasText: 'These picks can’t all win together.' });
  const marked = slip.locator('.slip-pick').filter({ hasText: 'Conflicts in this Multiple' });
  const resumeRpc = Promise.withResolvers();
  const quoteSelector = toFunctionSelector('matchQuote(uint64,uint16[])');
  let quoteReads = 0;
  const pauseRpc = async route => {
    if (route.request().method() === 'POST') {
      const request = route.request().postDataJSON();
      if (request.method === 'eth_call' && request.params[0]?.data?.startsWith(quoteSelector)) ++quoteReads;
      await resumeRpc.promise;
    }
    await route.continue();
  };
  await page.route(rpc + '/', pauseRpc);
  try {
    await slip.getByRole('button', { name: 'Multiple' }).click();
    await expect(quoteIssue).toContainText('Harbor FC vs Northbridge');
    await expect(quoteIssue).toContainText('Over 3.5 goals');
    await expect(quoteIssue).toContainText('Under 2.5 goals');
    await expect(quoteIssue).not.toContainText('Under 4.5 goals');
    await expect(marked).toHaveCount(2);
    await expect(marked.filter({ hasText: 'Over 3.5 goals' })).toHaveCount(1);
    await expect(marked.filter({ hasText: 'Under 2.5 goals' })).toHaveCount(1);
    await expect(slip.getByRole('button', { name: 'Book bet' })).toHaveCount(0);
    await expect(slip.getByText('Available sportsbook reserve')).toHaveCount(0);
    resumeRpc.resolve();
    await expect(slip.getByText('Available sportsbook reserve')).toBeVisible();
    expect(quoteReads).toBe(0);
  } finally {
    resumeRpc.resolve();
    await page.unroute(rpc + '/', pauseRpc);
  }
  await quoteIssue.getByRole('button', { name: 'switch to Singles' }).click();
  await expect(slip.getByRole('button', { name: 'Singles', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(marked).toHaveCount(0);

  await slip.locator('#book-stake').fill('100');
  await expect(slip.getByRole('definition').first()).toContainText('100 zUSDC');
  await expect(slip.getByText('Stake 33.333334', { exact: false })).toHaveCount(1);
  await expect(slip.getByText('Stake 33.333333', { exact: false })).toHaveCount(2);
  await slip.getByRole('button', { name: 'Per selection' }).click();
  await expect(slip.getByRole('definition').first()).toContainText('300 zUSDC');
  await slip.getByRole('button', { name: 'Total stake' }).click();
  await expect(slip.getByRole('definition').first()).toContainText('100 zUSDC');

  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
  await slip.getByRole('button', { name: 'Place bet' }).click();
  await expect(slip).toContainText('Your bet is booked.');
  expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(900_000_000n);
  const [count, , entries] = await client.readContract({ ...book, functionName: 'myBets', args: [bettor, 0n, 8n] });
  expect(count).toBe(3n);
  expect(entries.map(entry => entry.stake)).toEqual([33_333_333n, 33_333_333n, 33_333_334n]);

  // Test the wallet-to-payout lifecycle using an authenticated score at the relay boundary.
  const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [1n] });
  const latest = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(fixture.kickoff + 7200n - latest.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [1n] });
  const hash = await wallet.writeContract({
    ...hub, account: signer, functionName: 'certifyFixture',
    args: [1n, rules, 1, 3, 1, keccak256(stringToHex('isolated sportsbook browser test'))],
  });
  await client.waitForTransactionReceipt({ hash });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My bets' }).click();
  await expect(page.getByRole('heading', { name: 'Bet history' })).toBeVisible();
  await expect(slip).toHaveCount(0);
  const group = page.locator('.history-group').filter({ hasText: 'Harbor FC vs Northbridge' });
  const expand = group.getByRole('button', { name: 'Expand Harbor FC vs Northbridge' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(group.locator('.history-group-summary')).toContainText('100 zUSDC');
  await expect(group.locator('.book-history-entry')).toHaveCount(0);
  const detailsId = await expand.getAttribute('aria-controls');
  await expect(page.locator(`#${detailsId}`)).toBeHidden();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expand.press('Enter');
  const collapse = group.getByRole('button', { name: 'Collapse Harbor FC vs Northbridge' });
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(group.locator('.book-history-entry')).toHaveCount(3);
  const lost = group.locator('.book-history-entry').filter({ hasText: 'Under 2.5 goals' });
  await expect(lost.getByText('Lost', { exact: true })).toBeVisible();
  await expect(lost.getByText('Payout', { exact: true }).locator('..').locator('dd')).toHaveText('0 zUSDC');
  await expect(lost.getByRole('button', { name: 'Receive payout' })).toHaveCount(0);
  await collapse.click();
  await expect(group.locator('.book-history-entry')).toHaveCount(0);
  await page.getByRole('button', { name: 'Claim all wins' }).click();
  await expand.click();
  await expect(group.getByText('Paid', { exact: true })).toHaveCount(2);
  const payoutLink = await page.locator('.toast').getByRole('link', { name: 'View transaction' }).getAttribute('href');
  const receipt = await client.getTransactionReceipt({ hash: payoutLink.split('/').at(-1) });
  const paid = parseEventLogs({ abi: book.abi, eventName: 'BetSettled', logs: receipt.logs });
  expect(paid).toHaveLength(2);
  expect(paid.every(event => event.args.grade === 1)).toBeTruthy();
  const returned = paid.reduce((sum, row) => sum + row.args.payout, 0n);
  expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(900_000_000n + returned);
});

test('mobile slip remembers picks across fixtures and quotes an uncapped Multiple', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 620 });
  await page.goto('/sports/2');
  await page.getByRole('button', { name: 'Westport to win 2.00' }).click();
  await page.goto('/sports/3');
  await page.getByRole('button', { name: 'Milltown to win 2.00' }).click();
  await page.goto('/sports/4');
  await page.getByRole('button', { name: 'Eastgate to win 2.00' }).click();
  await page.getByRole('button', { name: 'Bet slip (3)' }).click();
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await slip.getByRole('button', { name: 'Multiple' }).click();
  await slip.locator('#book-stake').fill('100');
  await expect(slip.getByText('8.00', { exact: true })).toBeVisible();
  await expect(slip.getByText('800 zUSDC')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const body = slip.locator('.site-slip-body');
  expect(await body.evaluate(el => el.scrollHeight > el.clientHeight)).toBeTruthy();
  const close = slip.getByRole('button', { name: 'Close bet slip' });
  const before = await close.boundingBox();
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await close.boundingBox()).toEqual(before);
  await expect(close).toBeInViewport();
  await expect(page.locator('header .brand-mark')).toBeVisible();
});

test('System and compatible same-match Multiple selections can be placed on-chain', async ({ page }) => {
  const bettor = (await wallet.getAddresses())[4];
  await connectTestWallet(page, bettor);
  await page.goto('/faucet');
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
  await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
  for (const [id, name] of [[2, 'Westport'], [3, 'Milltown'], [4, 'Eastgate']]) {
    await page.goto(`/sports/${id}`);
    await page.getByRole('button', { name: `${name} to win 2.00` }).click();
  }
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await slip.getByRole('button', { name: 'System' }).click();
  await expect(slip.getByLabel('System size')).toHaveValue('2');
  await slip.locator('#book-stake').fill('10');
  await expect(slip.getByText('40 zUSDC', { exact: true })).toBeVisible();
  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await slip.getByRole('button', { name: 'Place bet' }).click();
  await expect(slip).toContainText('Your bet is booked.');

  await page.goto('/sports/2');
  await page.getByRole('button', { name: 'Westport to win 2.00' }).click();
  await page.getByRole('button', { name: 'Under 2.5 goals 2.44' }).click();
  await slip.getByRole('button', { name: 'Multiple' }).click();
  await expect(slip.getByText('Westport vs Kingsgate · 2 picks')).toBeVisible();
  await slip.locator('#book-stake').fill('10');
  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await slip.getByRole('button', { name: 'Place bet' }).click();
  await expect(slip).toContainText('Your bet is booked.');

  const [count, ids, tickets] = await client.readContract({ ...book, functionName: 'myBets', args: [bettor, 0n, 2n] });
  expect(count).toBe(2n);
  expect(tickets.every(ticket => ticket.stake === 10_000_000n)).toBeTruthy();
  const [, size, groups] = await client.readContract({ ...book, functionName: 'ticketDetails', args: [ids[0]] });
  expect(size).toBe(0);
  expect(groups).toEqual([[100, 213]]);
  const [, systemSize] = await client.readContract({ ...book, functionName: 'ticketDetails', args: [ids[1]] });
  expect(systemSize).toBe(2);

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copied = async heading => {
    await page.goto('/portfolio');
    const ticket = page.locator('.history-group').filter({ has: page.getByRole('heading', { name: heading }) });
    await ticket.getByRole('button', { name: `Expand ${heading}` }).click();
    await ticket.getByRole('button', { name: 'Copy booking code' }).click();
    await expect(ticket.getByRole('status')).toHaveText('Booking code copied.');
    const code = await page.evaluate(() => navigator.clipboard.readText());
    expect(code).toMatch(/^GT1-[0-9a-f]{40}-\d+$/);
    await page.goto(`/booking/${code}`);
  };
  await copied('Multiple · Same match');
  await expect(page.locator('.booking-header').getByRole('heading', { name: 'Multiple', exact: true })).toBeVisible();
  await expect(page.locator('.booking-header')).toContainText('2 selections');
  await expect(page.locator('.booking-pick')).toHaveCount(2);
  await copied('System · 2 of 3');
  await expect(page.locator('.booking-header').getByRole('heading', { name: 'System 2 of 3' })).toBeVisible();
  await expect(page.locator('.booking-header')).toContainText('3 selections');
  await expect(page.locator('.booking-pick')).toHaveCount(3);
});

test('a Banker System keeps the fixed selection in draft bookings and the on-chain ticket', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const bettor = (await wallet.getAddresses())[9];
  try {
    await connectTestWallet(page, bettor);
    await page.goto('/faucet');
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
    await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
    for (const [id, name] of [[4, 'Eastgate'], [2, 'Westport'], [3, 'Milltown']]) {
      await page.goto(`/sports/${id}`);
      await page.getByRole('button', { name: `${name} to win 2.00` }).click();
    }
    const slip = page.getByRole('complementary', { name: 'Bet slip' });
    await slip.getByRole('button', { name: 'System' }).click();
    const banker = slip.getByRole('button', { name: /^Banker for Milltown to win/ });
    await banker.click();
    await expect(banker).toHaveAttribute('aria-pressed', 'true');
    await expect(slip.getByLabel('System size').locator('option:checked')).toContainText('2 combinations');
    await slip.getByRole('button', { name: 'Book bet' }).click();
    const link = await slip.getByLabel('Booking link').inputValue();
    expect(link).toMatch(/-3\.100B(?:-|$)/);
    await page.goto(link);
    await expect(page.locator('.booking-pick').filter({ hasText: 'Milltown to win' })).toContainText('Banker');
    await page.getByRole('button', { name: 'Replace current slip' }).click();
    await expect(banker).toHaveAttribute('aria-pressed', 'true');
    await slip.locator('#book-stake').fill('10');
    await expect(slip.getByText('40 zUSDC', { exact: true })).toBeVisible();
    await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
    await slip.getByRole('button', { name: 'Place bet' }).click();
    await expect(slip).toContainText('Your bet is booked.');

    const [count, ids, tickets] = await client.readContract({ ...book, functionName: 'myBets', args: [bettor, 0n, 1n] });
    expect(count).toBe(1n);
    expect(tickets[0].stake).toBe(10_000_000n);
    const [legs, size, , bankers] = await client.readContract({ ...book, functionName: 'ticketDetails', args: [ids[0]] });
    expect(size).toBe(2);
    expect(bankers).toBe(2);
    expect(legs.map(leg => leg.fixtureId)).toEqual([2n, 3n, 4n]);
    await page.goto('/portfolio');
    await page.getByRole('button', { name: 'Expand System · 2 of 3' }).click();
    await expect(page.locator('.history-leg').filter({ hasText: 'Milltown to win' })).toContainText('Banker');
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('Flexi shares its saved threshold and pays the fixed return when two of three picks win', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, , signer, , , , , , , bettor] = await wallet.getAddresses();
  const flexiBook = { address: getContractAddress({ from: owner, nonce: 16n }), abi: artifact('FlexiSportsbook').abi };
  const site = 'http://127.0.0.1:15180';
  const submissions = [];
  try {
    await connectTestWallet(page, bettor, hash => submissions.push(hash));
    await page.goto(`${site}/faucet`);
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
    await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
    for (const [id, name] of [[4, 'Eastgate'], [2, 'Westport'], [3, 'Milltown']]) {
      await page.goto(`${site}/sports/${id}`);
      await page.getByRole('button', { name: `${name} to win 2.00` }).click();
    }
    const slip = page.getByRole('complementary', { name: 'Bet slip' });
    await slip.getByRole('button', { name: 'Flexi' }).click();
    await slip.getByLabel('Correct picks needed').selectOption('1');
    await slip.getByLabel('Correct picks needed').selectOption('2');
    await slip.getByRole('button', { name: 'Book bet' }).click();
    const link = await slip.getByLabel('Booking link').inputValue();
    expect(link).toMatch(/F2-/);
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Flexi · At least 2 of 3' })).toBeVisible();
    await page.getByRole('button', { name: 'Replace current slip' }).click();
    await expect(slip.getByLabel('Correct picks needed')).toHaveValue('2');
    await slip.locator('#book-stake').fill('10');
    await expect(slip.getByText('20 zUSDC', { exact: true })).toBeVisible();
    await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
    await slip.getByRole('button', { name: 'Place bet' }).click();
    await expect(slip).toContainText('Your bet is booked.');
    const placement = await client.getTransaction({ hash: submissions.at(-1) });
    expect(placement.to.toLowerCase()).toBe(flexiBook.address.toLowerCase());
    expect(await client.readContract({ ...flexiBook, functionName: 'flexiRequired', args: [1n] })).toBe(2);

    const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [3n] });
    const latest = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(fixture.kickoff + 7200n - latest.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    for (const id of [2n, 3n]) {
      const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
      const hash = await wallet.writeContract({ ...hub, account: signer, functionName: 'certifyFixture',
        args: [id, rules, 1, 2, 1, keccak256(stringToHex(`Flexi browser test ${id}`))] });
      expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
    }
    await page.goto(`${site}/portfolio`);
    await page.getByRole('button', { name: 'Claim all wins' }).click();
    await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
    await page.getByRole('button', { name: 'Expand Flexi · At least 2 of 3' }).click();
    await expect(page.getByText('Paid', { exact: true })).toBeVisible();
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(1_010_000_000n);
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('a bettor can partially cash out, edit the remaining ticket, and cash out the replacement', async ({ page }) => {
  const bettor = (await wallet.getAddresses())[6];
  await connectTestWallet(page, bettor);
  await page.goto('/faucet');
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
  await expect(page.locator('.toast')).toContainText('Confirmed on LitVM.');
  await page.goto('/sports/2');
  await page.getByRole('button', { name: 'Westport to win 2.00' }).click();
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await slip.locator('#book-stake').fill('10');
  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await slip.getByRole('button', { name: 'Place bet' }).click();
  await expect(slip).toContainText('Your bet is booked.');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My bets' }).click();

  const ticket = page.locator('.book-history-entry').filter({ hasText: 'Westport to win' });
  const group = page.locator('.history-group').filter({ has: ticket });
  const historyStatus = page.getByRole('group', { name: 'Bet history status' });
  const view = name => historyStatus.getByRole('button', { name, exact: true }).click();
  await view('Cashout');
  await expect(group.locator('.history-group-summary')).toContainText('9.7 zUSDC');

  const [, registrar] = await wallet.getAddresses();
  const [offers, goals] = await Promise.all(['offersFor', 'goalModel'].map(functionName =>
    client.readContract({ ...book, functionName, args: [2n] })));
  const publish = async prices => {
    const hash = await wallet.writeContract({ ...book, functionName: 'publishModeledPrices', account: registrar, args: [2n, prices, goals] });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
  };
  await publish([]);
  try {
    await view('Open');
    await expect(ticket).toBeVisible();
    await view('Cashout');
    await expect(page.getByText('No cashout offers on this page', { exact: true })).toBeVisible();
  } finally {
    await publish(offers);
  }
  await view('Open');
  await view('Cashout');
  await ticket.getByRole('button', { name: 'Cashout', exact: true }).click();
  await ticket.getByLabel('Share to cash out').selectOption('5000');
  await expect(ticket.getByText('4.85 zUSDC', { exact: true })).toBeVisible();
  await ticket.getByRole('button', { name: 'Confirm cashout' }).click();
  await expect(ticket).toContainText('Already cashed out');
  await ticket.getByRole('button', { name: 'Edit bet' }).click();
  await expect(slip).toContainText('Edit ticket');
  await page.getByRole('link', { name: 'Milltown vs River Rovers markets' }).click();
  await expect(page).toHaveURL(/\/sports\/[a-f0-9]{12}-3$/);
  await page.getByRole('button', { name: 'Milltown to win 2.00' }).click();
  await expect(slip).toContainText('Cashout credit');
  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await slip.getByRole('button', { name: 'Confirm edit' }).click();

  await expect(page.getByText(/Edited · #/)).toBeVisible();
  const replacement = page.locator('.history-group').filter({ hasText: 'Multiple · 2 matches' });
  await replacement.getByRole('button', { name: 'Expand Multiple · 2 matches' }).click();
  await replacement.getByRole('button', { name: 'Cashout', exact: true }).click();
  await expect(replacement.getByText('9.7 zUSDC', { exact: true })).toBeVisible();
  await replacement.getByRole('button', { name: 'Confirm cashout' }).click();
  await expect(replacement).toContainText('Cashed out');
  expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(999_400_000n);
  await page.setViewportSize({ width: 320, height: 700 });
  await view('Cashout');
  await expect(page.getByText('No cashout offers on this page', { exact: true })).toBeVisible();
  expect(await historyStatus.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await historyStatus.evaluate(element => element.clientWidth));
});

test('a booked Multiple opens in a new browser at current odds without a stake', async ({ page, browser }) => {
  await page.goto('/sports/2');
  await page.getByRole('button', { name: 'Westport to win 2.00' }).click();
  await page.goto('/sports/3');
  await page.getByRole('button', { name: 'Milltown to win 2.00' }).click();
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await slip.getByRole('button', { name: 'Multiple' }).click();
  await slip.locator('#book-stake').fill('100');
  await slip.getByRole('button', { name: 'Book bet' }).click();
  const link = await slip.getByLabel('Booking link').inputValue();
  expect(new URL(link).pathname).toMatch(/^\/booking\/G2-/);
  expect(new URL(link).hash).toBe('');
  const [, registrar] = await wallet.getAddresses();
  const hash = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices',
    args: [2n, [{ selection: 100, price: 2_100_000 }]],
  });
  await client.waitForTransactionReceipt({ hash });

  const recipient = await browser.newPage();
  try {
    await recipient.goto(link);
    await expect(recipient.getByRole('heading', { name: 'Booked slip' })).toBeVisible();
    await expect(recipient.getByText('2.10', { exact: true })).toBeVisible();
    await recipient.getByRole('button', { name: 'Load into bet slip' }).click();
    const opened = recipient.getByRole('complementary', { name: 'Bet slip' });
    await expect(opened.getByRole('button', { name: 'Multiple' })).toHaveAttribute('aria-pressed', 'true');
    await expect(opened.locator('#book-stake')).toHaveValue('');
    await expect(opened.getByText('4.20', { exact: true })).toBeVisible();
    await opened.getByText('Load booking', { exact: true }).click();
    await opened.getByLabel('Booking code or link').fill('Z1S-2.100-2.101');
    await opened.getByRole('button', { name: 'Review' }).click();
    await expect(opened.getByRole('alert')).toContainText('Enter a valid Glovaryn booking code or link.');
    await opened.getByLabel('Booking code or link').fill(link.replace('/booking/', '/#/booking/'));
    await opened.getByRole('button', { name: 'Review' }).click();
    await expect(recipient).toHaveURL(link);
    await expect(recipient.getByRole('heading', { name: 'Booked slip' })).toBeVisible();
    await recipient.goto(link.replace('/booking/G2-', '/booking/Z2-'));
    await expect(recipient.getByRole('heading', { name: 'Booked slip' })).toBeVisible();
    await expect(recipient.getByText('2.10', { exact: true })).toBeVisible();
  } finally {
    await recipient.close();
  }
});

test('club crests stay compact on the match board at desktop and mobile widths', async ({ page }) => {
  await page.goto('/');
  const crest = page.locator('.fixture-card .team-mark').first();
  await expect(crest).toHaveCSS('width', '40px');
  await expect(crest).toHaveCSS('height', '40px');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(crest).toHaveCSS('width', '34px');
  await expect(crest).toHaveCSS('height', '34px');
});

test('tracker keeps a late live match out of settlement and distinguishes an abandoned match', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  try {
    const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [2n] });
    const latest = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(fixture.kickoff + 5500n - latest.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    let status = { name: 'STATUS_SECOND_HALF', state: 'in', shortDetail: "84'" };
    let studioReads = 0;
    await page.clock.install();
    await page.route(studioDevnet.rpcUrls.default.http[0], async route => {
      studioReads += 1;
      await route.fulfill({ json: { jsonrpc: '2.0', id: route.request().postDataJSON().id, result: bytesToHex(studioAbi.calldata.encode('')) } });
    });
    await page.route('**/match-feed/eng.1/10002*', route =>
      route.fulfill({
        json: {
          archived: new URL(route.request().url()).searchParams.has('day'),
          header: { id: '10002', league: { slug: 'eng.1' }, competitions: [{
            status: { type: status },
            competitors: [
              { homeAway: 'home', team: { id: '103' }, score: '1' },
              { homeAway: 'away', team: { id: '104' }, score: '0' },
            ],
          }] },
          keyEvents: [
            { id: '6', type: { text: 'Substitution' }, clock: { displayValue: "6'" },
              team: { id: '104' }, players: ['Riley King', 'Alex Jones'] },
            { id: '10', type: { text: 'Goal' }, clock: { displayValue: "10'" },
              team: { id: '103' }, players: ['Sam Taylor'], fieldPositionX: 88, fieldPositionY: 51, fieldPosition2X: 100, fieldPosition2Y: 49 },
          ],
        },
      }));
    await page.goto('/sports/2');
    const tracker = page.getByRole('region', { name: 'Match tracker' });
    await expect(tracker).toContainText('LIVE MATCH TRACKER');
    await expect(tracker).toContainText('1 : 0');
    await expect(tracker).toContainText('Goal');
    await expect(tracker.locator('.incident-origin')).toHaveAttribute('style', /left: 88%;/);
    await expect(tracker.locator('.pitch-player')).toHaveCount(3);
    await expect(tracker.locator('.incident-motion')).toHaveCount(1);
    const highlights = page.getByRole('complementary', { name: 'Match highlights' });
    await expect(highlights).toContainText('Sam Taylor scores for Westport.');
    const [pitchBox, highlightsBox] = await Promise.all([tracker.boundingBox(), highlights.boundingBox()]);
    expect(highlightsBox.x).toBeGreaterThanOrEqual(pitchBox.x + pitchBox.width);
    await highlights.getByRole('button', { name: /Substitution/ }).click();
    await expect(tracker).toContainText('Schematic movement');
    await expect(tracker.locator('.incident-motion')).toHaveCount(0);
    await highlights.getByRole('button', { name: 'Latest' }).click();
    await expect(tracker.locator('.incident-motion')).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    const [mobilePitch, mobileHighlights] = await Promise.all([tracker.boundingBox(), highlights.boundingBox()]);
    expect(mobileHighlights.y).toBeGreaterThanOrEqual(mobilePitch.y + mobilePitch.height);
    const settlement = page.getByRole('region', { name: 'Settlement' });
    await expect(settlement).toContainText('Awaiting full time');
    expect(studioReads).toBe(0);
    await page.clock.fastForward(125_000);
    await expect(tracker).toContainText('Feed delayed');
    await expect(tracker).toContainText("84'");
    await expect(settlement).toContainText('Awaiting full time');
    expect(studioReads).toBe(0);

    status = { name: 'STATUS_ABANDONED', state: 'post', shortDetail: 'ABN' };
    await page.reload();
    await expect(tracker).toContainText('Abandoned');
    await expect(tracker).not.toContainText('Full time');
    await expect(settlement).toContainText('Checking reported interruption');
    await expect.poll(() => studioReads).toBe(1);

    status = { name: 'STATUS_FULL_TIME', state: 'post', shortDetail: 'FT', completed: true };
    await page.reload();
    await expect(tracker).toContainText('Full time');
    await expect(settlement).toContainText('Checking full-time result');
    await expect.poll(() => studioReads).toBe(2);

    const [, , signer] = await wallet.getAddresses();
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [2n] });
    const hash = await wallet.writeContract({ ...hub, account: signer, functionName: 'certifyFixture',
      args: [2n, rules, 1, 1, 0, keccak256(stringToHex('archived highlights'))] });
    await client.waitForTransactionReceipt({ hash });
    await client.request({ method: 'evm_increaseTime', params: [5 * 86400] });
    await client.request({ method: 'evm_mine', params: [] });
    await page.reload();
    await expect(tracker).toContainText('Saved highlights');
    await expect(highlights).toContainText('Sam Taylor scores for Westport.');
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('desktop bet slip stays in its right column while the fixture scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 700 });
  await page.goto('/sports/3');
  await page.getByRole('button', { name: 'Milltown to win 2.00' }).click();
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await expect(slip).toHaveCSS('position', 'sticky');
  const main = await page.locator('main').boundingBox();
  const before = await slip.boundingBox();
  expect(before.x).toBeGreaterThanOrEqual(main.x + main.width);
  await page.evaluate(() => window.scrollTo(0, 180));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(120);
  await expect.poll(async () => Math.round((await slip.boundingBox()).y)).toBe(16);
});

test('a missing joint price is explained without marking compatible picks as a conflict', async ({ page }) => {
  const [, registrar] = await wallet.getAddresses();
  const offers = await client.readContract({ ...book, functionName: 'offersFor', args: [4n] });
  const hash = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices', args: [4n, offers] });
  await client.waitForTransactionReceipt({ hash });

  await page.goto('/sports/4');
  await page.getByRole('button', { name: 'Eastgate to win 2.00' }).click();
  await page.getByRole('button', { name: 'Under 2.5 goals 2.44' }).click();
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  await slip.getByRole('button', { name: 'Multiple' }).click();
  const issue = slip.getByRole('alert').filter({ hasText: 'Combined odds are unavailable for these picks.' });
  await expect(issue).toContainText('Eastgate vs Forest Athletic');
  await expect(issue).not.toContainText('can’t all win');
  await expect(slip.getByText('Combined odds', { exact: true }).locator('..').locator('dd')).toHaveText('Unavailable');
  await expect(slip.getByText('Potential win').locator('..').locator('dd')).toHaveText('Unavailable');
});

test('Claimable finds a payout behind newer open bets and moves it to Settled after claiming', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  try {
    const [, registrar, signer, , , , , bettor] = await wallet.getAddresses();
    const fixtureCount = await client.readContract({ ...hub, functionName: 'fixtureCount' });
    const oldMatch = fixtureCount + 1n;
    const newMatch = fixtureCount + 2n;
    const kickoff = (await client.getBlock()).timestamp + 3600n;
    const price = 2_000_000;
    const newer = [100, 201, 202, 203, 204, 205, 300, 400, 500].map(selection => ({ selection, price }));
    async function send(contract, account, functionName, args) {
      const hash = await wallet.writeContract({ ...contract, account, functionName, args });
      expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
    }

    await send(hub, registrar, 'registerFixture', [0, 10101n, kickoff, 101, 102, 'Harbor FC', 'Northbridge']);
    await send(hub, registrar, 'registerFixture', [0, 10102n, kickoff + 86400n, 103, 104, 'Westport', 'Kingsgate']);
    await send(book, registrar, 'publishPrices', [oldMatch, [{ selection: 100, price }]]);
    await send(book, registrar, 'publishPrices', [newMatch, newer]);
    const extra = [];
    for (let i = 1; i <= 19; ++i) {
      const fixtureId = newMatch + BigInt(i);
      const offer = { selection: 100, price };
      await send(hub, registrar, 'registerFixture', [0, BigInt(18200 + i), kickoff + 86400n, 103, 104, `County ${i}`, 'Rovers']);
      await send(book, registrar, 'publishPrices', [fixtureId, [offer]]);
      extra.push({ fixtureId, ...offer });
    }
    await send(token, bettor, 'claim', []);
    await send(token, bettor, 'approve', [book.address, 29_000_000n]);
    await send(book, bettor, 'placeSingles', [[{ fixtureId: oldMatch, selection: 100, price }], 1_000_000n, false]);
    await send(book, bettor, 'placeSingles', [[...newer.map(offer => ({ fixtureId: newMatch, ...offer })), ...extra], 1_000_000n, false]);
    const beforeResult = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 7200n - beforeResult.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [oldMatch] });
    await send(hub, signer, 'certifyFixture', [oldMatch, rules, 1, 2, 1, keccak256(stringToHex('older eligible payout'))]);

    await connectTestWallet(page, bettor);
    await page.goto('/portfolio');
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    await expect(page.locator('.history-group')).toHaveCount(20);
    await page.getByRole('button', { name: 'Expand Westport vs Kingsgate' }).click();
    await expect(page.locator('.book-history-entry')).toHaveCount(28);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.locator('.history-group')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Harbor FC vs Northbridge' })).toBeVisible();
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
    await expect(page.locator('.history-group')).toHaveCount(20);
    await expect(page.getByRole('button', { name: 'Receive payout' })).toHaveCount(0);
    const views = page.getByRole('group', { name: 'Bet history status' });
    await views.getByRole('button', { name: 'Claimable' }).click();
    await expect(page.locator('.book-history-entry')).toHaveCount(1);
    const totals = page.locator('.claimable-total');
    await expect(totals).toContainText('Wins on this page');
    await expect(totals).toContainText('2 zUSDC');
    await page.setViewportSize({ width: 320, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const [filtersBox, summaryBox] = await Promise.all([views.boundingBox(), totals.boundingBox()]);
    expect(summaryBox.y).toBeGreaterThanOrEqual(filtersBox.y + filtersBox.height);
    await views.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('button', { name: 'Claim all wins' }).click();
    await expect.poll(() => client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(973_000_000n);
    await views.getByRole('button', { name: 'Claimable' }).click();
    await expect(page.getByRole('heading', { name: 'No claimable payouts on this page' })).toBeVisible();
    await views.getByRole('button', { name: 'Settled' }).click();
    await expect(page.locator('.book-history-entry')).toHaveCount(1);
    await expect(page.locator('.book-history-entry')).toContainText('Paid');
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(973_000_000n);

    const newest = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 86400n + 5400n - newest.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    const newerRules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [newMatch] });
    await send(hub, signer, 'certifyFixture', [newMatch, newerRules, 2, 0, 0, keccak256(stringToHex('voided fixture refund'))]);
    await views.getByRole('button', { name: 'Claimable' }).click();
    const refundable = page.locator('.book-history-entry').first();
    await expect(totals).toContainText('Refunds on this page');
    await expect(totals).not.toContainText('Wins on this page');
    await expect(refundable.locator('dt').filter({ hasText: /^Refund$/ })).toBeVisible();
    await refundable.getByRole('button', { name: 'Claim refund' }).click();
    await expect.poll(() => client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(974_000_000n);
    await views.getByRole('button', { name: 'Settled' }).click();
    await expect(page.locator('.book-history-entry').first()).toContainText('Refunded');
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('fixture discovery filters beyond the newest 24 registrations and loads the matching odds', async ({ page }) => {
  const [, registrar] = await wallet.getAddresses();
  const earliestId = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const kickoff = (await client.getBlock()).timestamp + 3600n;
  for (let i = 0; i <= 24; i++) {
    const first = i === 0;
    const clubs = first ? ['Atlético Norte', 'Bayside'] : [`Daybreak ${i}`, 'South City'];
    const hash = await wallet.writeContract({ ...hub, account: registrar, functionName: 'registerFixture',
      args: [first ? 1 : 0, BigInt(10200 + i), first ? kickoff : kickoff + 86400n, 101, 102, ...clubs],
    });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
  }
  const odds = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices',
    args: [earliestId, [{ selection: 100, price: 2_000_000 }]],
  });
  await client.waitForTransactionReceipt({ hash: odds });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const board = page.getByRole('region', { name: 'Match board' });
  await expect(board.getByRole('link', { name: 'Atlético Norte vs Bayside markets' })).toBeVisible();
  await board.getByRole('button', { name: 'Next', exact: true }).click();
  await board.getByRole('searchbox', { name: 'Find a team' }).fill('bayside atletico');
  await expect(board.locator('.fixture-card')).toHaveCount(1);
  await expect(board.getByRole('button', { name: 'Atlético Norte vs Bayside Home 2.00' })).toBeEnabled();
  const date = board.getByLabel('Kickoff date (UTC)');
  await date.selectOption(new Date(Number(kickoff + 86400n) * 1000).toISOString().slice(0, 10));
  await expect(board.getByRole('heading', { name: 'No matching fixtures' })).toBeVisible();
  await date.selectOption(new Date(Number(kickoff) * 1000).toISOString().slice(0, 10));
  await board.getByLabel('League', { exact: true }).selectOption({ label: 'La Liga' });
  await expect(board.locator('.fixture-card')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('50-selection bookings, slips and history keep RPC reads bounded', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [, registrar, , , , , , , , bettor] = await wallet.getAddresses();
  const first = await client.readContract({ ...hub, functionName: 'fixtureCount' }) + 1n;
  const kickoff = (await client.getBlock()).timestamp + 7200n;
  const picks = [];
  const priceSelector = toFunctionSelector('price(uint64,uint16)').slice(2);
  const offersSelector = toFunctionSelector('offersFor(uint64)');
  const reads = [];
  try {
    for (let i = 0; i < 50; i++) {
      const id = first + BigInt(i);
      const price = i === 1 ? 1_300_000 : 1_100_000;
      const register = await wallet.writeContract({ ...hub, account: registrar, functionName: 'registerFixture',
        args: [0, BigInt(15100 + i), kickoff, 101, 102, `North ${i}`, `South ${i}`],
      });
      expect((await client.waitForTransactionReceipt({ hash: register })).status).toBe('success');
      const publish = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices',
        args: [id, [{ selection: 100, price }]],
      });
      expect((await client.waitForTransactionReceipt({ hash: publish })).status).toBe('success');
      picks.push(`${id}.100`);
    }
    page.on('request', request => {
      if (request.url() !== rpc + '/' || request.method() !== 'POST') return;
      const body = request.postDataJSON();
      const data = body.method === 'eth_call' ? body.params[0].data : undefined;
      if (data?.includes(priceSelector) || data?.startsWith(offersSelector)) reads.push(body.params);
    });
    await page.goto(`/booking/G2-${hub.address.slice(2).toLowerCase()}-S-${picks.join('-')}`);
    await expect(page.locator('.booking-pick')).toHaveCount(50);
    expect(reads).toHaveLength(3);
    expect(new Set(reads.map(([, block]) => block)).size).toBe(1);
    expect(reads.every(([call, block]) => !call.to && block !== 'latest')).toBe(true);

    const publish = await wallet.writeContract({ ...book, account: registrar, functionName: 'publishPrices',
      args: [first + 1n, [{ selection: 100, price: 1_350_000 }]],
    });
    expect((await client.waitForTransactionReceipt({ hash: publish })).status).toBe('success');
    reads.length = 0;
    await page.getByRole('button', { name: 'Load into bet slip' }).click();
    const accept = page.getByRole('button', { name: 'Accept updated odds' });
    await expect(accept).toBeVisible();
    expect(reads).toHaveLength(3);
    expect(new Set(reads.map(([, block]) => block)).size).toBe(1);
    expect(reads.every(([call, block]) => !call.to && block !== 'latest')).toBe(true);
    await accept.click();
    const selection = page.locator('.slip-pick').filter({ hasText: /^North 1 to win/ });
    await expect(selection).toContainText('1.35');
    await expect(accept).not.toBeVisible();

    async function send(target, functionName, args) {
      const hash = await wallet.writeContract({ ...target, account: bettor, functionName, args });
      expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
    }
    if (!await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })) await send(token, 'claim', []);
    await send(token, 'approve', [book.address, 4_000_000n]);
    const legs = picks.map((_, index) => ({ fixtureId: first + BigInt(index), selection: 100, price: index === 1 ? 1_350_000 : 1_100_000 }));
    for (let i = 0; i < 4; ++i) await send(book, 'placeMultiple', [legs, 1_000_000n]);

    const detailsSelector = toFunctionSelector('ticketDetails(uint256)').slice(2);
    const detailsReads = [];
    page.on('request', request => {
      if (request.url() !== rpc + '/' || request.method() !== 'POST') return;
      const body = request.postDataJSON();
      const data = body.method === 'eth_call' ? body.params[0].data : undefined;
      if (data?.includes(detailsSelector)) detailsReads.push(data.split(detailsSelector).length - 1);
    });
    await connectTestWallet(page, bettor);
    await page.goto('/portfolio');
    await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
    const groups = page.locator('.history-group');
    await expect(groups).toHaveCount(4);
    expect(detailsReads).toEqual([2, 2]);
    await groups.first().getByRole('button', { name: 'Expand Multiple · 50 matches' }).click();
    await expect(groups.first().locator('.history-leg')).toHaveCount(50);
    await expect(groups.first().getByText('North 49 to win')).toBeVisible();
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('the in-play worker publishes from agreeing observations and pauses on a goal before reopening', async () => {
  const [owner, registrar, signer, , , , , , publisher, bettor] = await wallet.getAddresses();
  const liveArtifact = artifact('LiveSportsbook');
  const hash = await wallet.deployContract({ account: owner, abi: liveArtifact.abi, bytecode: liveArtifact.bytecode.object,
    args: [hub.address, token.address, publisher, owner] });
  const deployment = await client.waitForTransactionReceipt({ hash });
  expect(deployment.status).toBe('success');
  const live = { address: deployment.contractAddress, abi: liveArtifact.abi };
  const liveWallet = createWalletClient({ account: publisher, chain, transport: http() });
  async function send(contract, account, functionName, args) {
    const tx = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash: tx })).status).toBe('success');
  }

  const kickoff = (await client.getBlock()).timestamp + 3600n;
  const id = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  await send(hub, registrar, 'registerFixture', [0, 10800n, kickoff, 42, 77, 'Northbridge', 'South City']);
  await send(book, registrar, 'publishModeledPrices', [id, [{ selection: 100, price: 2_000_000 }], { home: 1400, away: 1100 }]);
  await send(token, owner, 'claim', []);
  await send(token, owner, 'approve', [live.address, 1_000_000_000n]);
  await send(live, owner, 'depositReserve', [1_000_000_000n]);
  await send(token, bettor, 'claim', []);
  await send(token, bettor, 'approve', [live.address, 100_000_000n]);
  const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [id] });
  const baseline = await client.readContract({ ...book, functionName: 'goalModel', args: [id] });

  async function update(elapsed, homeGoals, boardGoals = homeGoals) {
    const observedAt = (await client.getBlock()).timestamp;
    const match = goals => ({ id: '10800', date: new Date(Number(kickoff) * 1000).toISOString(),
      competitors: [{ homeAway: 'home', team: { id: '42' }, score: String(goals) }, { homeAway: 'away', team: { id: '77' }, score: '0' }],
      status: { type: { name: 'STATUS_FIRST_HALF', state: 'in', shortDetail: `${elapsed / 60}'` }, displayClock: `${elapsed / 60}:00` },
    });
    const observe = inPlayObservations(async url => url.includes('/summary?')
      ? Response.json({ header: { id: '10800', league: { slug: 'eng.1', isTournament: false }, competitions: [match(homeGoals)] } })
      : Response.json({ leagues: [{ slug: 'eng.1' }], events: [{ id: '10800', competitions: [match(boardGoals)] }] }));
    const observation = await observe(fixture);
    const state = await client.readContract({ ...live, functionName: 'liveState', args: [id] });
    return applyInPlayObservation({ client, wallet: liveWallet, contract: live, id, observedAt, state, observation, baseline });
  }

  const current = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 1810n - current.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  expect(await update(1800, 1)).toBe('published');
  const odds = await client.readContract({ ...live, functionName: 'price', args: [id, 100] });
  expect(odds).toBeGreaterThan(1_010_000);
  await send(live, bettor, 'placeSingles', [[{ fixtureId: id, selection: 100, price: odds }], 10_000_000n, false]);

  await client.request({ method: 'evm_increaseTime', params: [60] });
  await client.request({ method: 'evm_mine', params: [] });
  expect(await update(1860, 2, 1)).toBe('suspended');
  expect(await client.readContract({ ...live, functionName: 'liveOpen', args: [id] })).toBe(false);
  await client.request({ method: 'evm_increaseTime', params: [30] });
  await client.request({ method: 'evm_mine', params: [] });
  expect(await update(1800, 2)).toBe('clock unchanged');
  expect(await client.readContract({ ...live, functionName: 'liveOpen', args: [id] })).toBe(false);
  expect(await update(1860, 2)).toBe('published');
  expect(await client.readContract({ ...live, functionName: 'liveOpen', args: [id] })).toBe(true);
  expect((await client.readContract({ ...live, functionName: 'liveState', args: [id] }))[2]).toBe(2);

  const beforeResult = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 7200n - beforeResult.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
  await send(hub, signer, 'certifyFixture', [id, rules, 1, 2, 1, keccak256(stringToHex('in-play test score'))]);
  await send(live, bettor, 'settle', [1n]);
  expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(990_000_000n + BigInt(odds) * 10n);
});

test('one Multiple pays across betting phases and earlier tickets remain claimable', async ({ page }) => {
  const [owner, registrar, signer, , , , , , publisher, bettor] = await wallet.getAddresses();
  const live = { address: getContractAddress({ from: owner, nonce: 4n }), abi: artifact('LiveSportsbook').abi };
  const liveWallet = createWalletClient({ account: publisher, chain, transport: http() });
  async function send(contract, account, functionName, args) {
    const tx = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash: tx })).status).toBe('success');
  }

  const kickoff = (await client.getBlock()).timestamp + 3600n;
  const first = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  await send(hub, registrar, 'registerFixture', [0, 10801n, kickoff, 52, 82, 'Union FC', 'Redbridge']);
  await send(hub, registrar, 'registerFixture', [0, 10802n, kickoff + 86400n, 53, 83, 'County', 'Riverside']);
  const upcoming = first + 1n;
  await send(book, registrar, 'publishModeledPrices', [upcoming, [{ selection: 100, price: 2_000_000 }], { home: 1350, away: 900 }]);
  const copy = { contract: live, wallet: liveWallet, client, source: book };
  expect(await syncPrematchPrices(upcoming, copy)).toBe('updated');
  expect(await syncPrematchPrices(upcoming, copy)).toBe('unchanged');
  expect(await client.readContract({ ...live, functionName: 'goalModel', args: [upcoming] })).toEqual({ home: 1350, away: 900 });
  await send(token, publisher, 'claim', []);
  await send(token, publisher, 'approve', [live.address, 1_000_000_000n]);
  await send(live, publisher, 'depositReserve', [1_000_000_000n]);
  if (!(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] }))) await send(token, bettor, 'claim', []);
  await send(token, bettor, 'approve', [book.address, 5_000_000n]);
  await send(book, bettor, 'placeSingles', [[{ fixtureId: upcoming, selection: 100, price: 2_000_000 }], 5_000_000n, false]);

  const block = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 1810n - block.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  async function postPrice(elapsed) {
    const observation = { elapsed, homeGoals: 1, awayGoals: 0 };
    const state = await client.readContract({ ...live, functionName: 'liveState', args: [first] });
    expect(await applyInPlayObservation({ client, wallet: liveWallet, contract: live, id: first,
      observedAt: (await client.getBlock()).timestamp, state, observation, baseline: { home: 1400, away: 1100 } })).toBe('published');
  }
  await postPrice(1800);
  const submitted = [];
  await connectTestWallet(page, bettor, hash => submitted.push(hash));
  const unified = 'http://127.0.0.1:15174';
  await page.goto(`${unified}/sports/${upcoming}`);
  await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'County to win 2.00' }).click();

  await page.goto(`${unified}/`);
  await page.getByRole('button', { name: 'In play', exact: true }).click();
  const card = page.locator('.fixture-card').filter({ has: page.getByRole('link', { name: 'Union FC vs Redbridge markets' }) });
  await expect(card.getByLabel('Live score 1 to 0')).toBeVisible();
  await expect(card).toContainText('30′');
  const slip = page.getByRole('complementary', { name: 'Bet slip' });
  const livePick = slip.locator('.slip-pick').filter({ hasText: 'Union FC to win' });
  const priceSelector = toFunctionSelector('price(uint64,uint16)').slice(2);
  const resumePrices = Promise.withResolvers();
  const waitForPrices = async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      if (body.method === 'eth_call' && body.params[0].data?.includes(priceSelector)) await resumePrices.promise;
    }
    await route.continue();
  };
  await page.route(rpc + '/', waitForPrices);
  try {
    await card.getByRole('button', { name: /^Union FC vs Redbridge Home/ }).click();
    await expect(livePick).toContainText('Checking…');
    await expect(livePick).not.toContainText('Closed');
    await expect(slip.getByRole('button', { name: 'Book bet' })).toHaveCount(0);
  } finally {
    resumePrices.resolve();
    await page.unroute(rpc + '/', waitForPrices);
  }
  await expect(slip.getByRole('button', { name: 'Remove County to win' })).toBeVisible();
  await expect(livePick).toContainText('In-play');
  await slip.getByRole('button', { name: 'Multiple', exact: true }).click();
  await slip.getByRole('button', { name: 'Book bet' }).click();
  await page.goto(await slip.getByLabel('Booking link').inputValue());
  await expect(page.locator('.booking-header').getByRole('heading', { name: 'Multiple', exact: true })).toBeVisible();
  await expect(page.locator('.booking-header')).toContainText('2 selections');
  await expect(page.locator('.booking-pick').filter({ hasText: 'Union FC to win' })).toContainText('In-play');
  await page.getByRole('button', { name: 'Replace current slip' }).click();
  await slip.locator('#book-stake').fill('10');

  await client.request({ method: 'evm_increaseTime', params: [50] });
  await client.request({ method: 'evm_mine', params: [] });
  await expect(slip.getByText('Waiting for fresh odds on one or more selections.')).toBeVisible({ timeout: 20000 });
  await expect(slip.getByRole('button', { name: 'Approve zUSDC' })).toBeDisabled();
  await postPrice(1860);
  await expect(slip.getByRole('button', { name: 'Accept updated odds' })).toBeVisible({ timeout: 20000 });
  await slip.getByRole('button', { name: 'Accept updated odds' }).click();
  await slip.getByRole('button', { name: 'Approve zUSDC' }).click();
  await slip.getByRole('button', { name: 'Place bet' }).click();
  await expect(slip).toContainText('Your bet is booked.');
  const [count, ids, tickets] = await client.readContract({ ...live, functionName: 'myBets', args: [bettor, 0n, 8n] });
  expect(count).toBe(1n);
  const [legs] = await client.readContract({ ...live, functionName: 'ticketDetails', args: [ids[0]] });
  expect(legs.map(leg => leg.fixtureId)).toEqual([first, upcoming]);
  expect(tickets[0].potentialReturn).toBe(BigInt(legs[0].price) * 20n);

  const now = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 5400n - now.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [first] });
  await send(hub, signer, 'certifyFixture', [first, rules, 1, 2, 0, keccak256(stringToHex('in-play UI payout'))]);
  await slip.getByRole('link', { name: 'My bets' }).click();
  await expect(page.getByRole('button', { name: 'Current sportsbook' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Expand Multiple · 2 matches' }).click();
  await expect(page.locator('.book-history-entry')).toContainText('County to win');
  await expect(page.getByRole('button', { name: 'Receive payout' })).toHaveCount(0);
  const current = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 86400n + 5400n - current.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  const laterRules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [upcoming] });
  await send(hub, signer, 'certifyFixture', [upcoming, laterRules, 1, 1, 0, keccak256(stringToHex('pre-match UI payout'))]);
  await page.getByRole('button', { name: 'Claimable', exact: true }).click();
  const countBeforeClaim = submitted.length;
  await page.getByRole('button', { name: 'Claim all wins' }).click();
  await page.getByRole('button', { name: 'Settled', exact: true }).click();
  await expect(page.locator('.book-history-entry')).toContainText('Paid');
  expect(await client.readContract({ ...live, functionName: 'reserved' })).toBe(0n);
  await page.getByRole('button', { name: 'Earlier tickets' }).click();
  await expect(page.locator('.book-history-entry')).toContainText('Paid');
  expect(submitted.length).toBe(countBeforeClaim + 1);
  const { logs } = await client.getTransactionReceipt({ hash: submitted.at(-1) });
  const settlements = parseEventLogs({ abi: book.abi, eventName: 'BetSettled', logs });
  expect(settlements.map(log => log.address.toLowerCase()).sort()).toEqual([book.address.toLowerCase(), live.address.toLowerCase()].sort());
  await page.getByRole('button', { name: 'Claim all wins' }).click();
  await expect(page.getByText('No wins are ready to claim.')).toBeVisible();
  expect(submitted.length).toBe(countBeforeClaim + 1);
});

test('fixtures show the verified crests when ESPN has no image', async ({ page }) => {
  const [, registrar] = await wallet.getAddresses();
  const kickoff = (await client.getBlock()).timestamp + 3600n;
  const id = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const hash = await wallet.writeContract({ ...hub, account: registrar, functionName: 'registerFixture',
    args: [37, 401932176n, kickoff, 132911, 19414, 'Colombe', 'Simba SC'] });
  await client.waitForTransactionReceipt({ hash });
  await page.route('https://a.espncdn.com/**', route => route.abort());
  await page.goto(`/sports/${id}`);
  for (const name of ['Colombe', 'Simba SC']) {
    const crest = page.locator('.match-heading').getByRole('img', { name: `${name} crest` });
    await expect(crest).toBeVisible();
    await expect.poll(() => crest.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await expect(crest).toHaveCSS('object-fit', 'contain');
  }
});

test('both halves book and settle a mixed-period Multiple through the normal slip', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, registrar, signer, , , , , , publisher, bettor] = await wallet.getAddresses();
  const results = { address: getContractAddress({ from: owner, nonce: 8n }), abi: artifact('HalfTimeResults').abi };
  const period = { address: getContractAddress({ from: owner, nonce: 10n }), abi: artifact('PeriodSportsbook').abi };
  const kickoff = (await client.getBlock()).timestamp + 3600n;
  const id = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const before = await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] });
  async function send(contract, account, functionName, args) {
    const hash = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
    return hash;
  }
  try {
    await send(hub, registrar, 'registerFixture', [0, 16401n, kickoff, 42, 77, 'Orchard FC', 'Seaside']);
    await send(book, registrar, 'publishModeledPrices', [id, [{ selection: 100, price: 2e6 }, { selection: 211, price: 7e6 }], { home: 1400, away: 1100 }]);
    const operator = { contract: period, wallet: createWalletClient({ account: publisher, chain, transport: http() }), client, source: book, periods: true, bothHalves: true };
    expect(await syncPrematchPrices(id, operator, false)).toBe('updated');
    expect((await client.readContract({ ...period, functionName: 'offersFor', args: [id] })).every(offer => offer.selection < 800)).toBe(true);
    const failedQueue = async () => { throw new Error('First-half queue unavailable'); };
    await expect(syncPrematchPrices(id, operator, true, failedQueue)).rejects.toThrow('First-half queue unavailable');
    expect(await client.readContract({ ...period, functionName: 'price', args: [id, 800] })).toBe(0);
    let scheduled = 0;
    expect(await syncPrematchPrices(id, operator, true, async () => { ++scheduled; })).toBe('updated');
    expect(scheduled).toBe(1);
    expect(await syncPrematchPrices(id, operator)).toBe('unchanged');
    if (!before) await send(token, bettor, 'claim', []);
    await send(token, bettor, 'approve', [period.address, 110e6]);
    await send(period, bettor, 'depositReserve', [100e6]);
    await connectTestWallet(page, bettor);
    const staged = 'http://127.0.0.1:15176';
    await page.goto(`${staged}/sports/${id}`);
    await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
    const tabs = page.getByRole('group', { name: 'Market type' });
    await tabs.getByRole('button', { name: 'First half', exact: true }).click();
    await page.getByRole('button', { name: /^Draw at half time / }).click();
    await page.getByRole('button', { name: /^Orchard FC to lead at half time / }).click();
    const slip = page.getByRole('complementary', { name: 'Bet slip' });
    await expect(slip.getByRole('button', { name: 'Remove Draw at half time' })).toHaveCount(0);
    await tabs.getByRole('button', { name: 'Popular', exact: true }).click();
    await page.getByRole('button', { name: /^Under 0.5 goals / }).click();
    await slip.getByRole('button', { name: 'Multiple', exact: true }).click();
    await expect(slip).toContainText('These picks can’t all win together.');
    await slip.getByRole('button', { name: 'Remove Under 0.5 goals' }).click();
    await page.getByRole('button', { name: /^Orchard FC to win / }).click();
    await tabs.getByRole('button', { name: 'Second half', exact: true }).click();
    await page.getByRole('button', { name: /^Draw in the second half / }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Bet slip (3)' }).click();
    await expect(slip.getByRole('button', { name: 'Remove Draw in the second half' })).toBeVisible();
    await slip.getByRole('button', { name: 'Multiple', exact: true }).click();
    await slip.getByRole('button', { name: 'Book bet' }).click();
    await page.goto(await slip.getByLabel('Booking link').inputValue());
    await expect(page.locator('.booking-pick')).toHaveCount(3);
    await expect(page.locator('.booking-pick').filter({ hasText: 'Orchard FC to lead at half time' })).toBeVisible();
    await expect(page.locator('.booking-pick').filter({ hasText: 'Draw in the second half' })).toBeVisible();
    await page.getByRole('button', { name: 'Replace current slip' }).click();
    await slip.locator('#book-stake').fill('10');
    await slip.getByRole('button', { name: 'Place bet' }).click();
    await expect(slip).toContainText('Your bet is booked.');

    const now = await client.getBlock();
    await client.request({ method: 'evm_increaseTime', params: [Number(kickoff + 5400n - now.timestamp)] });
    await client.request({ method: 'evm_mine', params: [] });
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
    const regulationHash = await send(hub, signer, 'certifyFixture', [id, rules, 1, 2, 1, keccak256(stringToHex('period browser regulation'))]);
    expect(await client.readContract({ ...period, functionName: 'currentGrade', args: [1n] })).toEqual([0, 0n]);
    await page.goto(`${staged}/sports/${id}`);
    const evidence = page.getByRole('region', { name: 'Settlement' });
    await expect(evidence.getByText('Waiting for period certification', { exact: true })).toBeVisible();
    const halfTimeHash = keccak256(stringToHex('period browser half time'));
    const account = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 2 });
    expect(account.address).toBe(signer);
    const submitted = [];
    const relay = createWalletClient({ account, chain, transport: custom({ async request(input) {
      const result = await client.request(input, { retryCount: 0 });
      if (input.method !== 'eth_sendRawTransaction') return result;
      submitted.push(result);
      await client.request({ method: 'evm_mine' });
      throw new Error('LiteForge accepted the transaction but the request timed out');
    } }, { retryCount: 0 }) });
    const { request } = await client.simulateContract({ ...results, account, functionName: 'certify', args: [id, rules, 1, 0, 2, 1, halfTimeHash] });
    const { transactionHash: firstHalfCertification } = await relaySettlementTransaction(client, relay, request);
    expect(submitted).toEqual([firstHalfCertification]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(evidence.getByRole('link', { name: '1–0 certified' })).toHaveAttribute('href', new RegExp(`${halfTimeHash}$`));
    await expect(evidence.getByText('Waiting for period certification', { exact: true })).toHaveCount(0);
    await expect(evidence.getByText('Second-half score', { exact: true }).locator('..')).toContainText('1–1');
    await expect(evidence.getByRole('link', { name: 'View LitVM certification', exact: true })).toHaveAttribute('href', new RegExp(`${regulationHash}$`));
    await expect(evidence.getByRole('link', { name: 'View first-half LitVM certification', exact: true })).toHaveAttribute('href', new RegExp(`${firstHalfCertification}$`));
    await page.goto(`${staged}/portfolio`);
    await page.getByRole('button', { name: 'Claimable', exact: true }).click();
    await page.getByRole('button', { name: 'Claim all wins' }).click();
    await page.getByRole('button', { name: 'Settled', exact: true }).click();
    await page.getByRole('button', { name: 'Expand Multiple · Same match' }).click();
    await expect(page.locator('.book-history-entry').first()).toContainText('Paid');
    expect(await client.readContract({ ...period, functionName: 'reserved' })).toBe(0n);
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('draft links from the earlier in-play sportsbook load at the current price after a cutover', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, registrar, , , , , , , publisher] = await wallet.getAddresses();
  const earlier = getContractAddress({ from: owner, nonce: 4n });
  const period = { address: getContractAddress({ from: owner, nonce: 10n }), abi: artifact('PeriodSportsbook').abi };
  const id = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const current = await client.getBlock();
  const kickoff = current.timestamp + 3600n;
  try {
    const registered = await wallet.writeContract({ ...hub, account: registrar, functionName: 'registerFixture',
      args: [0, 16402n, kickoff, 52, 82, 'Pine City', 'Southport'] });
    expect((await client.waitForTransactionReceipt({ hash: registered })).status).toBe('success');
    await client.request({ method: 'evm_increaseTime', params: [3660] });
    await client.request({ method: 'evm_mine', params: [] });
    const block = await client.getBlock();
    const price = await wallet.writeContract({ ...period, account: publisher, functionName: 'publishLivePrices',
      args: [id, block.timestamp, 60, 0, 0, [{ selection: 100, price: 2_250_000 }], { home: 1400, away: 1100 }] });
    expect((await client.waitForTransactionReceipt({ hash: price })).status).toBe('success');

    const namespace = hub.address.slice(2).toLowerCase();
    await page.goto(`http://127.0.0.1:15176/booking/G2L-${namespace}-${earlier.slice(2)}-S-${id}.100`);
    await expect(page.locator('.booking-pick')).toContainText('2.25');
    await page.goto(`http://127.0.0.1:15176/booking/G3-${namespace}-${earlier.slice(2)}-S-${id}.100L`);
    await expect(page.locator('.booking-pick')).toContainText('In-play');
    await expect(page.locator('.booking-pick')).toContainText('2.25');
    await page.getByRole('button', { name: 'Load into bet slip' }).click();
    const slip = page.getByRole('complementary', { name: 'Bet slip' });
    await expect(slip.locator('.slip-pick')).toContainText('Pine City to win');
    await expect(slip.locator('#book-stake')).toHaveValue('');
    await slip.getByRole('button', { name: 'Book bet' }).click();
    const booking = await slip.getByLabel('Booking link').inputValue();
    expect(booking.toLowerCase()).toContain(period.address.slice(2).toLowerCase());

    await page.goto(`http://127.0.0.1:15176/booking/G3-${'f'.repeat(40)}-${earlier.slice(2)}-S-${id}.100L`);
    await expect(page.getByRole('heading', { name: 'Invalid booking code' })).toBeVisible();
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('all three sportsbook histories keep their routes, edit earlier tickets and claim together', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, registrar, signer, , bettor, , , , publisher] = await wallet.getAddresses();
  const original = { address: getContractAddress({ from: owner, nonce: 4n }), abi: artifact('LiveSportsbook').abi };
  const active = { address: getContractAddress({ from: owner, nonce: 10n }), abi: artifact('PeriodSportsbook').abi };
  const earlier = { ...active, address: getContractAddress({ from: owner, nonce: 11n }) };
  const results = { address: getContractAddress({ from: owner, nonce: 8n }), abi: artifact('HalfTimeResults').abi };
  const claims = { address: getContractAddress({ from: owner, nonce: 7n }), abi: artifact('MultiBookWinClaims').abi };
  const kickoff = (await client.getBlock()).timestamp + 3600n;
  const id = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const match = 'Oakfield vs Lakeside';
  const venue = 'http://127.0.0.1:15177';
  const submitted = [];
  const amount = 10_000_000n;
  const sportsbookList = [active, earlier, original];
  const reserveBefore = await Promise.all(sportsbookList.map(target => client.readContract({ ...target, functionName: 'reserved' })));
  async function send(contract, account, functionName, args) {
    const hash = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success');
  }
  try {
    await send(hub, registrar, 'registerFixture', [0, 16802n, kickoff, 62, 94, 'Oakfield', 'Lakeside']);
    await send(book, owner, 'withdrawReserve', [300_000_000n]);
    if ((await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })) < 40_000_000n) await send(token, bettor, 'claim', []);
    for (const [target, selection, price] of [[active, 1502, 4_000_000], [earlier, 100, 2_000_000], [original, 100, 2_000_000]]) {
      await send(token, owner, 'approve', [target.address, 100_000_000n]);
      await send(target, owner, 'depositReserve', [100_000_000n]);
      await send(target, publisher, 'publishModeledPrices', [id, [{ selection, price }], { home: 1400, away: 1100 }]);
      await send(token, bettor, 'approve', [target.address, target === active ? 50_000_000n : amount]);
      await send(target, bettor, 'placeSingles', [[{ fixtureId: id, selection, price }], amount, false]);
    }

    await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${(kickoff + 360n).toString(16)}`] });
    await client.request({ method: 'evm_mine', params: [] });
    await send(earlier, publisher, 'publishLivePrices', [id, (await client.getBlock()).timestamp, 360, 0, 0,
      [{ selection: 100, price: 2_000_000 }], { home: 1300, away: 1000 }]);

    await connectTestWallet(page, bettor, hash => submitted.push(hash));
    await page.goto(`${venue}/portfolio`);
    await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
    const tabs = page.getByRole('group', { name: 'Bet history markets' });
    await tabs.getByRole('button', { name: 'Original tickets' }).click();
    await expect(page).toHaveURL(`${venue}/portfolio/original`);
    await tabs.getByRole('button', { name: 'Earlier tickets', exact: true }).click();
    await expect(page).toHaveURL(`${venue}/portfolio/earlier`);
    await page.goBack();
    await expect(tabs.getByRole('button', { name: 'Original tickets' })).toHaveAttribute('aria-pressed', 'true');
    await page.goForward();
    await expect(tabs.getByRole('button', { name: 'Earlier tickets', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const group = page.locator('.history-group').filter({ has: page.getByRole('heading', { name: match, exact: true }) });
    await page.getByRole('group', { name: 'Bet history status' }).getByRole('button', { name: 'Cashout', exact: true }).click();
    await expect(group.locator('.history-group-summary')).toContainText('9.7 zUSDC');
    await group.getByRole('button', { name: 'Cashout', exact: true }).click();
    await group.getByRole('button', { name: 'Edit bet', exact: true }).click();
    const slip = page.getByRole('complementary', { name: 'Bet slip' });
    await expect(slip.locator('.slip-pick')).toContainText('In-play');
    await slip.getByRole('button', { name: 'Approve zUSDC', exact: true }).click();
    await slip.getByRole('button', { name: 'Confirm edit', exact: true }).click();
    await expect(page).toHaveURL(`${venue}/portfolio/earlier`);
    expect(await client.readContract({ ...earlier, functionName: 'betCount' })).toBe(2n);
    expect((await client.getTransaction({ hash: submitted[1] })).to.toLowerCase()).toBe(earlier.address.toLowerCase());
    expect(await client.readContract({ ...active, functionName: 'betCount' })).toBe(1n);

    await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${(kickoff + 5400n).toString(16)}`] });
    await client.request({ method: 'evm_mine', params: [] });
    const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [id] });
    await send(hub, signer, 'certifyFixture', [id, rules, 1, 2, 1, keccak256(stringToHex('three books regulation'))]);
    await send(results, signer, 'certify', [id, rules, 2, 0, 2, 1, keccak256(stringToHex('three books half time'))]);
    const balanceBefore = await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] });
    await page.reload();
    await page.getByRole('button', { name: 'Claim all wins', exact: true }).click();
    await expect.poll(async () => client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(balanceBefore + 80_000_000n);
    expect(submitted).toHaveLength(3);
    expect((await client.getTransaction({ hash: submitted[2] })).to.toLowerCase()).toBe(claims.address.toLowerCase());
    const receipt = await client.getTransactionReceipt({ hash: submitted[2] });
    const settled = parseEventLogs({ abi: active.abi, eventName: 'BetSettled', logs: receipt.logs });
    expect(settled.map(event => event.address.toLowerCase()).sort()).toEqual(sportsbookList.map(target => target.address.toLowerCase()).sort());
    expect(await Promise.all(sportsbookList.map(target => client.readContract({ ...target, functionName: 'reserved' })))).toEqual(reserveBefore);
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('football registry cutover preserves claims, archived replays and earlier bookings', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, registrar, signer, , , bettor, , , publisher] = await wallet.getAddresses();
  const abi = artifact('PeriodSportsbook').abi;
  const football = { address: getContractAddress({ from: owner, nonce: 12n }), abi: artifact('FootballRegistry').abi };
  const current = { address: getContractAddress({ from: owner, nonce: 14n }), abi };
  const originals = [book, ...[4n, 10n, 11n].map(nonce => ({ address: getContractAddress({ from: owner, nonce }), abi }))];
  const claims = getContractAddress({ from: owner, nonce: 7n });
  const originalResults = { address: getContractAddress({ from: owner, nonce: 8n }), abi: artifact('HalfTimeResults').abi };
  const oldId = (await client.readContract({ ...hub, functionName: 'fixtureCount' })) + 1n;
  const venue = 'http://127.0.0.1:15178';
  const submitted = [];
  const stake = 1_000_000n;

  async function send(contract, account, functionName, args) {
    const hash = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash })).status, functionName).toBe('success');
    return hash;
  }

  try {
    const start = (await client.getBlock()).timestamp + 3600n;
    await send(hub, registrar, 'registerFixture', [0, 22003n, start, 103, 104, 'Westport', 'Kingsgate']);
    await send(football, registrar, 'registerFixture', [0, 22001n, start, 61, 62, 'Stonebridge', 'Highfield']);
    await send(football, registrar, 'registerFixture', [0, 22002n, start, 63, 64, 'Riverside', 'Vale Town']);
    await send(football, registrar, 'registerFixture', [0, 22003n, start, 103, 104, 'Westport', 'Kingsgate']);
    await send(book, owner, 'withdrawReserve', [500_000_000n]);
    if ((await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })) < 5n * stake) await send(token, bettor, 'claim', []);
    for (const target of [...originals, current]) {
      if (target !== book) {
        await send(token, owner, 'approve', [target.address, 100_000_000n]);
        await send(target, owner, 'depositReserve', [100_000_000n]);
      }
      const selection = target === current ? 102 : 100;
      const price = target === current ? 2_400_000 : 2_000_000;
      const fixtureId = target === current ? 2n : oldId;
      await send(target, target === book ? registrar : publisher, 'publishModeledPrices', [fixtureId, [{ selection, price }], { home: 1400, away: 1100 }]);
      await send(token, bettor, 'approve', [target.address, stake]);
      await send(target, bettor, 'placeSingles', [[{ fixtureId, selection, price }], stake, false]);
    }
    await send(current, publisher, 'publishModeledPrices', [3n, [{ selection: 100, price: 2_800_000 }], { home: 1400, away: 1100 }]);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: venue });
    await connectTestWallet(page, bettor, hash => submitted.push(hash));
    await page.goto(`${venue}/portfolio`);
    await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
    await expect(page.getByRole('heading', { name: 'Riverside vs Vale Town' })).toBeVisible();
    const times = page.getByRole('group', { name: 'Bet history markets' });
    await expect(times.getByRole('button')).toHaveCount(5);
    await times.getByRole('button', { name: 'Previous two-half tickets' }).click();
    await expect(page).toHaveURL(`${venue}/portfolio/both-halves`);
    await expect(page.getByRole('heading', { name: 'Westport vs Kingsgate' })).toBeVisible();
    await page.getByRole('button', { name: 'Copy booking code' }).click();
    const code = await page.evaluate(() => navigator.clipboard.readText());
    expect(code.toLowerCase()).toContain(originals[2].address.slice(2).toLowerCase());
    await page.goto(`${venue}/booking/${code}`);
    await expect(page.locator('.booking-pick')).toContainText('Westport to win');
    await expect(page.locator('.booking-pick')).toContainText('2.80');
    await expect(page.locator('.booking-pick')).not.toContainText('Riverside');

    await client.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${(start + 5400n).toString(16)}`] });
    await client.request({ method: 'evm_mine', params: [] });
    const originalRules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [oldId] });
    const currentRules = await client.readContract({ ...football, functionName: 'fixtureHash', args: [2n] });
    const originalReceipt = await send(hub, signer, 'certifyFixture', [oldId, originalRules, 1, 2, 1, originalRules]);
    await send(football, signer, 'certifyFixture', [2n, currentRules, 1, 0, 2, currentRules]);
    const halfStudioHash = keccak256(stringToHex('Old registry half-time result'));
    const originalHalfReceipt = await send(originalResults, signer, 'certify', [oldId, originalRules, 1, 0, 2, 1, halfStudioHash]);

    const day = new Date(Number(start) * 1_000).toISOString().slice(0, 10).replaceAll('-', '');
    await page.route(`**/match-feed/eng.1/22003?day=${day}`, route => route.fulfill({
      json: {
        archived: true,
        header: { id: '22003', league: { slug: 'eng.1' }, competitions: [{
          status: { type: { name: 'STATUS_FULL_TIME', state: 'post', completed: true } },
          competitors: [{ homeAway: 'home', team: { id: '103' }, score: '2' },
            { homeAway: 'away', team: { id: '104' }, score: '1' }],
        }] },
        keyEvents: [{ id: '1', type: { text: 'Goal' }, clock: { displayValue: "43'" },
          players: ['Jamie Field'], team: { id: '103' }, fieldPositionX: 87, fieldPositionY: 55,
          fieldPosition2X: 100, fieldPosition2Y: 50 }],
      },
    }));
    await page.goto(`${venue}/portfolio/both-halves`);
    await page.getByRole('link', { name: 'Westport vs Kingsgate' }).click();
    await expect(page).toHaveURL(`${venue}/sports/${hub.address.slice(-12).toLowerCase()}-${oldId}`);
    await expect(page.getByRole('heading', { name: 'Westport vs Kingsgate' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Betting markets' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Match tracker' })).toContainText('Saved highlights');
    await expect(page.getByRole('complementary', { name: 'Match highlights' })).toContainText('Jamie Field scores for Westport.');
    await expect(page.getByRole('link', { name: 'View LitVM certification' })).toHaveAttribute('href', new RegExp(originalReceipt + '$'));
    await expect(page.getByRole('link', { name: 'View first-half LitVM certification' })).toHaveAttribute('href', new RegExp(originalHalfReceipt + '$'));

    const balanceBefore = await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] });
    await page.goto(`${venue}/portfolio/earlier`);
    await page.getByRole('button', { name: 'Claim all wins' }).click();
    await expect.poll(async () => client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(balanceBefore + 10_400_000n);
    expect(submitted).toHaveLength(1);
    const receipt = await client.getTransactionReceipt({ hash: submitted[0] });
    expect(receipt.to?.toLowerCase()).toBe(claims.toLowerCase());
    const settled = parseEventLogs({ abi, eventName: 'BetSettled', logs: receipt.logs });
    expect(settled.map(event => event.address.toLowerCase()).sort()).toEqual([...originals, current].map(target => target.address.toLowerCase()).sort());
  } finally {
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});

test('Auto Cashout pays the bettor through the hosted scan after the quote reaches the saved threshold', async ({ page }) => {
  const snapshot = await client.request({ method: 'evm_snapshot' });
  const [owner, registrar, , , , , , , publisher, bettor] = await wallet.getAddresses();
  const football = { address: getContractAddress({ from: owner, nonce: 12n }), abi: artifact('FootballRegistry').abi };
  const auto = { address: getContractAddress({ from: owner, nonce: 15n }), abi: artifact('AutoCashoutSportsbook').abi };
  const beforeAddress = process.env.AUTO_CASHOUT_SPORTSBOOK;
  const config = { registry: football.address, currency: token.address };
  const job = { address: auto.address, auto: true, slot: 1, offset: '0' };
  const account = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 7 });
  const operator = createWalletClient({ account, chain, transport: custom({ async request(input) {
    const result = await client.request(input, { retryCount: 0 });
    if (input.method === 'eth_sendRawTransaction') await client.request({ method: 'evm_mine' });
    return result;
  } }, { retryCount: 0 }) });
  async function send(contract, account, functionName, args) {
    const hash = await wallet.writeContract({ ...contract, account, functionName, args });
    expect((await client.waitForTransactionReceipt({ hash })).status, functionName).toBe('success');
  }
  try {
    process.env.AUTO_CASHOUT_SPORTSBOOK = auto.address;
    const start = (await client.getBlock()).timestamp + 3600n;
    const id = (await client.readContract({ ...football, functionName: 'fixtureCount' })) + 1n;
    await send(football, registrar, 'registerFixture', [0, 22020n, start, 70, 71, 'Audit City', 'River FC']);
    await send(book, owner, 'withdrawReserve', [100_000_000n]);
    await send(token, owner, 'approve', [auto.address, 100_000_000n]);
    await send(auto, owner, 'depositReserve', [100_000_000n]);
    if ((await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })) < 10_000_000n) {
      await send(token, bettor, 'claim', []);
    }
    await send(auto, publisher, 'publishPrices', [id, [{ selection: 100, price: 2_000_000 }]]);
    await send(token, bettor, 'approve', [auto.address, 10_000_000n]);
    await send(auto, bettor, 'placeSingles', [[{ fixtureId: id, selection: 100, price: 2_000_000 }], 10_000_000n, false]);
    const balance = await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] });

    await connectTestWallet(page, bettor);
    await page.goto('http://127.0.0.1:15179/portfolio', { waitUntil: 'domcontentloaded' });
    await page.locator('header').getByRole('button', { name: 'Connect wallet' }).click();
    const group = page.locator('.history-group').filter({ hasText: 'Audit City vs River FC' });
    await group.getByRole('button', { name: 'Cashout', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Auto Cashout' });
    await panel.getByLabel('Threshold in zUSDC').fill('12');
    await panel.getByRole('button', { name: 'Set rule' }).click();
    await expect(panel.getByRole('status')).toContainText('At or above 12');
    expect(await scanAutoCashout(job, client, operator, config)).toBeUndefined();
    expect(await client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(balance);

    await send(auto, publisher, 'publishPrices', [id, [{ selection: 100, price: 1_600_000 }]]);
    expect(await scanAutoCashout(job, client, operator, config)).toBeUndefined();
    await expect.poll(() => client.readContract({ ...token, functionName: 'balanceOf', args: [bettor] })).toBe(balance + 12_125_000n);
    expect(await client.readContract({ ...auto, functionName: 'reserved' })).toBe(0n);
    await expect(group.getByText('Cashed out', { exact: true })).toBeVisible({ timeout: 40_000 });
  } finally {
    if (beforeAddress === undefined) delete process.env.AUTO_CASHOUT_SPORTSBOOK;
    else process.env.AUTO_CASHOUT_SPORTSBOOK = beforeAddress;
    await client.request({ method: 'evm_revert', params: [snapshot] });
  }
});
