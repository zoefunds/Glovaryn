import { createWalletClient, encodeAbiParameters, isAddressEqual, keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import registrarAbi from '../shared/registrar-abi.json' with { type: 'json' };
import sports from '../deployments/sports.json' with { type: 'json' };
import leagues from '../shared/leagues.json' with { type: 'json' };
import prices from '../deployments/sportsbook.json' with { type: 'json' };
import priceAbi from '../shared/price-abi.json' with { type: 'json' };
import { addModeledMarkets, inferGoalModel, readListedOdds } from './price-feed.mjs';
import { chain, publicClient, transport } from './litvm.mjs';

const hub = { address: sports.market.address, abi: registrarAbi };
const sportsbook = { address: prices.address, abi: priceAbi };
const espn = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const headers = { Accept: 'application/json', 'User-Agent': 'curl/8.5.0 (Z-Market registrar)' };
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
  return { league, eventId: BigInt(event.id), kickoff: BigInt(kickoff), homeId: Number(home.id), awayId: Number(away.id), names, offers: readListedOdds(match.odds) };
}

export async function importFixtures({ privateKey, group = 'all', dryRun = false, max = 60, deadline = Date.now() + 270_000, onFixture }) {
  const chainId = await publicClient.getChainId();
  if (chainId !== chain.id || sports.chainId !== chain.id) throw new Error('Expected LiteForge chain 4441.');
  let wallet;
  if (!dryRun) {
    if (!privateKey) throw new Error('Set REGISTRAR_KEY to the dedicated registrar key.');
    const account = privateKeyToAccount(privateKey);
    const current = await publicClient.readContract({ ...hub, functionName: 'fixtureRegistrar' });
    const publisher = await publicClient.readContract({ ...sportsbook, functionName: 'publisher' });
    if (!isAddressEqual(account.address, current) || !isAddressEqual(account.address, publisher)) throw new Error('Wrong registrar account.');
    wallet = createWalletClient({ account, chain, transport });
  }
  const start = (await publicClient.getBlock()).timestamp;
  const end = start + 172800n;
  // A fixture within the UTC window can appear on an adjacent local-date scoreboard.
  const days = [start - 86400n, start, start + 86400n, end, end + 86400n].map(utcDay);
  const supported = leagues.map((league, id) => ({ ...league, id })).filter(league => group === 'all' || (group === 'a' ? league.id < 5 : league.id >= 5));
  const found = new Map();
  const errors = [];
  for (const day of days) {
    const results = await Promise.allSettled(supported.map(async ({ id, slug }) => {
      const response = await fetch(`${espn}${slug}/scoreboard?dates=${day}`, { headers, signal: AbortSignal.timeout(8500) });
      if (!response.ok) throw new Error(`${slug} ${day}: HTTP ${response.status}`);
      const data = await response.json();
      if (!data.leagues?.some(league => league.slug === slug) || !Array.isArray(data.events)) {
        throw new Error(`${slug} ${day}: unexpected scoreboard schema`);
      }
      for (const event of data.events) {
        const fixture = extractFixture(id, event);
        if (!fixture || fixture.kickoff < start + 1200n || fixture.kickoff > end) continue;
        found.set(fixtureKey(id, fixture.eventId), fixture);
      }
    }));
    for (const result of results) if (result.status === 'rejected') errors.push(String(result.reason));
  }
  const fixtures = [...found.entries()].sort((a, b) => a[1].kickoff < b[1].kickoff ? -1 : a[1].kickoff > b[1].kickoff ? 1 : 0);
  const report = { discovered: fixtures.length, published: 0, pricesUpdated: 0, unpriced: 0, completed: 0, checked: 0, deferred: 0, errors };
  if (dryRun) return { ...report, fixtures: fixtures.slice(0, max).map(([, f]) => ({
    ...f, eventId: String(f.eventId), kickoff: new Date(Number(f.kickoff) * 1000).toISOString(),
  })) };

  async function send(contract, functionName, args) {
    const { request } = await publicClient.simulateContract({ ...contract, functionName, args, account: wallet.account });
    const hash = await wallet.writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000, pollingInterval: 900 });
    if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
    console.log(functionName, hash);
  }

  for (const [key, f] of fixtures) {
    if (report.checked >= max || Date.now() > deadline - 20_000) break;
    ++report.checked;
    try {
      let id = await publicClient.readContract({ ...hub, functionName: 'existingFixture', args: [key] });
      if (!id) {
        await send(hub, 'registerFixture', [f.league, f.eventId, f.kickoff, f.homeId, f.awayId, ...f.names]);
        id = await publicClient.readContract({ ...hub, functionName: 'existingFixture', args: [key] });
        ++report.published;
      }
      const saved = await publicClient.readContract({ ...hub, functionName: 'fixture', args: [id] });
      if (saved.kickoff !== f.kickoff || saved.homeId !== f.homeId || saved.awayId !== f.awayId) {
        errors.push(`Event ${f.eventId}: fixture identity changed after registration`);
        continue;
      }
      onFixture?.({ id, kickoff: saved.kickoff });
      const model = prices.models ? inferGoalModel(f.offers) : null;
      const listed = model ? addModeledMarkets(f.offers, model) : f.offers;
      const [existing, currentModel] = await Promise.all([
        publicClient.readContract({ ...sportsbook, functionName: 'offersFor', args: [id] }),
        prices.models ? publicClient.readContract({ ...sportsbook, functionName: 'goalModel', args: [id] }) : undefined,
      ]);
      const updated = existing.length !== listed.length ||
        existing.some((offer, i) => offer.selection !== listed[i].selection || offer.price !== listed[i].price) ||
        Boolean(currentModel && (currentModel.home !== (model?.home ?? 0) || currentModel.away !== (model?.away ?? 0)));
      if (!listed.length) ++report.unpriced;
      if (updated) {
        await (model ? send(sportsbook, 'publishModeledPrices', [id, listed, model]) : send(sportsbook, 'publishPrices', [id, listed]));
        ++report.pricesUpdated;
      }
      ++report.completed;
    } catch (cause) {
      const details = cause.walk?.(error => Number.isInteger(error.status))?.status;
      errors.push(`Event ${f.eventId}: ${cause.shortMessage ?? cause.message}${details ? ` (HTTP ${details})` : ''}`);
      if (/timeout|waiting for transaction/i.test(cause.shortMessage ?? cause.message)) break;
    }
  }
  report.deferred = fixtures.length - report.checked;
  return report;
}
