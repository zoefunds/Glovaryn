import { expect, test } from '@playwright/test';
import { createPublicClient, createWalletClient, defineChain, http, keccak256, stringToHex } from 'viem';
import { artifact } from '../../scripts/litvm.mjs';

const rpc = 'http://127.0.0.1:18545';
const chain = defineChain({ id: 4441, name: 'Local', rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, transport: http() });
const hub = { address: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512', abi: artifact('SportsHub').abi };
const token = { address: '0x5FbDB2315678afecb367f032d93F642f64180aa3', abi: artifact('ZUSD').abi };

test('connects, claims, creates a combo, approves, bets and redeems', async ({ page }) => {
  const [, , signer, bettor, agreeing, opposing] = await wallet.getAddresses();
  let connected = false;
  await page.exposeFunction('localWalletRequest', async ({ method, params }) => {
    if (method === 'eth_requestAccounts') connected = true;
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return connected ? [bettor] : [];
    if (method === 'eth_chainId') return '0x1159';
    if (method === 'eth_sendTransaction' && params?.[0]?.from?.toLowerCase() === bettor.toLowerCase()) {
      return client.request({ method, params });
    }
    throw new Error(`Unsupported local wallet request: ${method}`);
  });
  await page.addInitScript(() => {
    window.ethereum = { request: input => window.localWalletRequest(input), on() {}, removeListener() {} };
  });
  await page.goto('/#/faucet');
  await page.getByRole('heading', { name: 'zUSDC faucet' }).waitFor();
  await page.locator('main').getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('button', { name: 'Claim 1,000 zUSDC' })).toBeEnabled();
  await page.getByRole('button', { name: 'Claim 1,000 zUSDC' }).click();
  await expect(page.getByRole('status')).toContainText('Confirmed on LitVM.');
  await expect(page.getByRole('button', { name: 'Claim 1,000 zUSDC' })).toBeDisabled();

  await page.goto('/#/sports/1');
  await expect(page.getByRole('button', { name: 'Build combo' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Harbor FC to win (No stakes|Open pool)$/ }).click();
  await page.getByRole('button', { name: 'Over 2.5 goals' }).click();
  await page.getByRole('button', { name: 'Both teams to score', exact: false }).click();
  await expect(page.getByText('3 / 3 legs')).toBeVisible();
  await expect(page.getByRole('button', { name: /Harbor FC or draw/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Open combo ticket' }).click();
  await expect(page).toHaveURL(/sports\/1\/4$/);
  const slip = page.locator('#bet-ticket');
  await expect(slip.getByRole('heading')).toContainText('Harbor FC to win + Over 2.5 goals + Both teams to score');
  await slip.getByRole('button', { name: '25', exact: true }).click();
  await slip.getByRole('button', { name: 'Review approval' }).click();
  await slip.getByRole('button', { name: 'Approve in wallet' }).click();
  await expect(page.getByRole('status')).toContainText('Confirmed on LitVM.');
  await slip.getByRole('button', { name: 'Review YES bet' }).click();
  await slip.getByRole('button', { name: 'Place bet in wallet' }).click();
  await expect(page.getByRole('status')).toContainText('Confirmed on LitVM.');
  await expect(slip.getByText('Your stakes')).toBeVisible();

  // The local test supplies an authenticated result at the Studio-to-LitVM boundary.
  for (const [account, side] of [[agreeing, true], [opposing, false]]) {
    for (const [target, functionName, args] of [
      [token, 'claim', []],
      [token, 'approve', [hub.address, 25_000_000n]],
      [hub, 'stake', [4n, side, 25_000_000n]],
    ]) {
      const hash = await wallet.writeContract({ ...target, account, functionName, args });
      await client.waitForTransactionReceipt({ hash });
    }
  }
  const fixture = await client.readContract({ ...hub, functionName: 'fixture', args: [1n] });
  const latest = await client.getBlock();
  await client.request({ method: 'evm_increaseTime', params: [Number(fixture.kickoff + 7200n - latest.timestamp)] });
  await client.request({ method: 'evm_mine', params: [] });
  const rules = await client.readContract({ ...hub, functionName: 'fixtureHash', args: [1n] });
  const hash = await wallet.writeContract({
    ...hub, account: signer, functionName: 'certifyFixture',
    args: [1n, rules, 1, 2, 1, keccak256(stringToHex('isolated browser test result'))],
  });
  await client.waitForTransactionReceipt({ hash });

  await page.reload();
  await slip.getByRole('button', { name: 'Apply result' }).click();
  await expect(page.getByRole('status')).toContainText('Confirmed on LitVM.');
  await expect(slip).toContainText('37.5');
  await slip.getByRole('button', { name: 'Redeem' }).click();
  await expect(slip).toContainText('Redeemed 37.5');
  await page.getByRole('link', { name: 'My bets' }).click();
  await expect(page.getByRole('heading', { name: 'My bets' })).toBeVisible();
  await expect(page.getByText('Paid 37.5')).toBeVisible();
});

test('mobile board and ticket fit the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Match board' })).toBeVisible();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.locator('.fixture-card').first().click();
  await page.getByRole('heading', { name: 'Betting markets' }).waitFor();
  const single = page.getByRole('button', { name: 'Single bet' });
  if (await single.isVisible()) await single.click();
  await page.getByRole('button', { name: /^Harbor FC to win (No stakes|Open pool)$/ }).click();
  await expect(page.locator('#bet-ticket').getByRole('heading')).toContainText('Harbor FC to win');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await expect(page.locator('header .brand-mark')).toBeVisible();
});
