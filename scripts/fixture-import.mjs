import { createWalletClient, encodeAbiParameters, isAddressEqual, keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import registrarAbi from '../shared/registrar-abi.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import sports from '../deployments/sports.json' with { type: 'json' };
import pricing from '../deployments/sportsbook.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import { activeCompetitionCount } from '../shared/football-competitions.mjs';
import { readListedOdds } from './price-feed.mjs';
import { chain, publicClient, transport } from './litvm.mjs';
import { publishFixturePrices, sendFixtureTransaction } from './fixture-pricing.mjs';

const espn = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const headers = { Accept: 'application/json', 'User-Agent': 'curl/8.5.0 (Glovaryn registrar)' };
const utcDay = seconds => new Date(Number(seconds) * 1000).toISOString().slice(0, 10).replaceAll('-', '');
const fixtureKey = (league, eventId) => keccak256(encodeAbiParameters([{ type: 'uint8' }, { type: 'uint64' }], [league, eventId]));

function extractFixture(league, event) {
  if (event.competitions?.length !== 1) return null;
  const [match] = event.competitions;
  if (match.id !== event.id || !/^\d{1,18}$/.test(match.id)) return null;
  if (match.status?.type?.name !== 'STATUS_SCHEDULED' || match.status.type.state !== 'pre') return null;
  if (match.competitors?.length !== 2) return null;
  const home = match.competitors.find(team => team.homeAway === 'home')?.team;
  const away = match.competitors.find(team => team.homeAway === 'away')?.team;
  const kickoff = Date.parse(match.date) / 1000;
  if (!home || !away || !Number.isSafeInteger(kickoff)) return null;
  if (!/^\d{1,9}$/.test(home.id) || !/^\d{1,9}$/.test(away.id) || home.id === away.id) return null;
  const names = [home, away].map(team => (team.shortDisplayName ?? team.displayName ?? '').trim());
  if (names.some(name => !name || new TextEncoder().encode(name).length > 64)) return null;
  const offers = readListedOdds(match.odds, { requireThreeWay: Boolean(leagues[league].tournament) });
  return { league, eventId: BigInt(event.id), kickoff: BigInt(kickoff), homeId: Number(home.id), awayId: Number(away.id), names, offers };
}

export async function importFixtures({ privateKey, group = 'all', dryRun = false, max = 60, eventId,
  deadline = Date.now() + 270_000, onFixture, registry = sports, priceBook = pricing }) {
  const supported = leagues.slice(0, dryRun ? leagues.length : activeCompetitionCount)
    .map((league, id) => ({ ...league, id })).filter(league => group === 'all' || league.group === group);
  const errors = [];
  const report = { discovered: 0, published: 0, pricesUpdated: 0, unpriced: 0, completed: 0, checked: 0, deferred: 0, errors };
  if (!supported.length) return report;
  if (await publicClient.getChainId() !== chain.id || registry.chainId !== chain.id || priceBook.chainId !== chain.id) {
    throw new Error('Expected LiteForge chain 4441.');
  }
  const hub = { address: registry.market.address, abi: registrarAbi };
  if (!isAddressEqual(priceBook.registry, hub.address)) throw new Error('The pricing sportsbook must use the fixture registry.');
  let wallet;
  if (!dryRun) {
    if (!privateKey) throw new Error('Set REGISTRAR_KEY to the dedicated registrar key.');
    const account = privateKeyToAccount(privateKey);
    const priceTarget = { address: priceBook.address, abi: priceAbi };
    const [current, publisher, pricingRegistry] = await Promise.all([
      publicClient.readContract({ ...hub, functionName: 'fixtureRegistrar' }),
      publicClient.readContract({ ...priceTarget, functionName: 'publisher' }),
      publicClient.readContract({ ...priceTarget, functionName: 'sports' }),
    ]);
    if (!isAddressEqual(pricingRegistry, hub.address)) throw new Error('The deployed pricing sportsbook uses a different fixture registry.');
    if (!isAddressEqual(account.address, current) || !isAddressEqual(account.address, publisher)) throw new Error('Wrong registrar account.');
    wallet = createWalletClient({ account, chain, transport });
  }
  const start = (await publicClient.getBlock()).timestamp;
  const end = start + 172800n;
  // A fixture within the UTC window can appear on an adjacent local-date scoreboard.
  const days = [start - 86400n, start, start + 86400n, end, end + 86400n].map(utcDay);
  const found = new Map();
  const jobs = days.flatMap(day => supported.map(league => ({ day, ...league })));
  for (let offset = 0; offset < jobs.length; offset += 4) {
    const results = await Promise.allSettled(jobs.slice(offset, offset + 4).map(async ({ id, slug, day }) => {
      const response = await fetch(`${espn}${slug}/scoreboard?dates=${day}`, { headers, signal: AbortSignal.timeout(8500) });
      if (!response.ok) throw new Error(`${slug} ${day}: HTTP ${response.status}`);
      const data = await response.json();
      if (!data.leagues?.some(league => league.slug === slug) || !Array.isArray(data.events)) {
        throw new Error(`${slug} ${day}: unexpected scoreboard schema`);
      }
      for (const event of data.events) {
        const fixture = extractFixture(id, event);
        if (!fixture || (eventId !== undefined && fixture.eventId !== eventId) || fixture.kickoff < start + 1200n || fixture.kickoff > end) continue;
        found.set(fixtureKey(id, fixture.eventId), fixture);
      }
    }));
    for (const result of results) if (result.status === 'rejected') errors.push(String(result.reason));
  }
  const fixtures = [...found.entries()].sort((a, b) => a[1].kickoff < b[1].kickoff ? -1 : a[1].kickoff > b[1].kickoff ? 1 : 0);
  report.discovered = fixtures.length;
  if (dryRun) return { ...report, fixtures: fixtures.slice(0, max).map(([, f]) => ({
    ...f, eventId: String(f.eventId), kickoff: new Date(Number(f.kickoff) * 1000).toISOString(),
  })) };

  for (const [key, f] of fixtures) {
    if (report.checked >= max || Date.now() > deadline - 20_000) break;
    ++report.checked;
    try {
      let id = await publicClient.readContract({ ...hub, functionName: 'existingFixture', args: [key] });
      if (!id) {
        await sendFixtureTransaction(wallet, hub, 'registerFixture', [f.league, f.eventId, f.kickoff, f.homeId, f.awayId, ...f.names]);
        id = await publicClient.readContract({ ...hub, functionName: 'existingFixture', args: [key] });
        ++report.published;
      }
      const saved = await publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] });
      if (saved.kickoff !== f.kickoff || saved.homeId !== f.homeId || saved.awayId !== f.awayId) {
        errors.push(`Event ${f.eventId}: fixture identity changed after registration`);
        continue;
      }
      onFixture?.({ id, kickoff: saved.kickoff });
      const priceStatus = await publishFixturePrices(wallet, id, f.offers, false, priceBook);
      if (priceStatus === 'unavailable') ++report.unpriced;
      if (priceStatus === 'updated') ++report.pricesUpdated;
      ++report.completed;
    } catch (cause) {
      const details = cause.walk?.(error => Number.isInteger(error.status))?.status;
      const message = cause.shortMessage ?? cause.message;
      errors.push(`Event ${f.eventId}: ${message}${details ? ` (HTTP ${details})` : ''}`);
      if (/timeout|waiting for transaction|insufficient funds|gas required exceeds allowance/i.test(message)) break;
    }
  }
  report.deferred = fixtures.length - report.checked;
  return report;
}
