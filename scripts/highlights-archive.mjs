import { get, list, put } from '@vercel/blob';
import { gzipSync, gunzipSync } from 'node:zlib';
import leagues from '../shared/leagues.json' with { type: 'json' };
import sports from '../deployments/sports.json' with { type: 'json' };
import abi from '../shared/settlement-abi.json' with { type: 'json' };
import { publicClient } from './litvm.mjs';
import { archiveDay, fetchHighlights } from './match-highlights.mjs';

const registry = { address: sports.market.address, abi };
const archivePrefix = `highlights/v2/${registry.address.toLowerCase()}`;
const completed = new Set(['STATUS_FULL_TIME', 'STATUS_FINAL_AET', 'STATUS_FINAL_PEN']);
const cancelled = new Set(['STATUS_ABANDONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_POSTPONED']);
export const highlightsArchiveEnabled = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN);
const pathFor = (day, league, event) => `${archivePrefix}/${day}/${league}/${event}.json.gz`;
const pathOf = fixture => pathFor(archiveDay(fixture.kickoff), leagues[fixture.league].slug, String(fixture.eventId));

export async function readHighlightsArchive(day, league, event) {
  if (!highlightsArchiveEnabled()) return;
  const result = await get(pathFor(day, league, event), { access: 'private', abortSignal: AbortSignal.timeout(4000) });
  if (!result || result.statusCode !== 200) return;
  const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
  return JSON.parse(gunzipSync(bytes, { maxOutputLength: 500_000 }).toString('utf8'));
}

export async function archiveFixtureHighlights(id, contract = registry) {
  if (!highlightsArchiveEnabled()) return;
  const fixture = await publicClient.readContract({ ...contract, functionName: 'fixture', args: [id] });
  if (!fixture.result) return;
  const league = leagues[fixture.league].slug;
  const { header, keyEvents } = await fetchHighlights(league, String(fixture.eventId), 240);
  const match = header.competitions[0];
  const [home, away] = ['home', 'away'].map(side => match.competitors?.find(team => team.homeAway === side));
  const providerKickoff = Date.parse(match.date) / 1000;
  const status = match.status?.type;
  const validResult = completed.has(status?.name) && status.completed === true && status.state === 'post';
  const validVoid = cancelled.has(status?.name) || Number.isSafeInteger(providerKickoff) && providerKickoff !== Number(fixture.kickoff);
  if (match.competitors?.length !== 2 || String(home?.team?.id) !== String(fixture.homeId) ||
      String(away?.team?.id) !== String(fixture.awayId) ||
      (fixture.result === 1 ? !validResult || providerKickoff !== Number(fixture.kickoff) : !validVoid && !validResult)) {
    throw new Error('Match highlights do not match the certified fixture.');
  }
  const path = pathOf(fixture);
  const snapshot = gzipSync(JSON.stringify({ header, keyEvents, archived: true }));
  try {
    await put(path, snapshot, {
      access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/gzip',
      cacheControlMaxAge: 31536000, abortSignal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    if (!/already exists|allowOverwrite/i.test(error.message)) throw error;
  }
  return { id: String(id), path, count: keyEvents.length };
}

export async function missingHighlights(contract = registry) {
  if (!highlightsArchiveEnabled()) return [];
  const head = await publicClient.getBlock();
  const cutoff = head.timestamp - 2n * 86400n;
  const count = await publicClient.readContract({ ...contract, functionName: 'fixtureCount', blockNumber: head.number });
  const completedFixtures = [];
  for (let offset = 0n; offset < count && offset < 320n; offset += 32n) {
    const ids = Array.from({ length: Math.min(32, Number(count - offset)) }, (_, index) => count - offset - BigInt(index));
    const fixtures = await publicClient.multicall({
      deployless: true, allowFailure: false, batchSize: 0, blockNumber: head.number,
      contracts: ids.map(id => ({ ...contract, functionName: 'fixture', args: [id] })),
    });
    fixtures.forEach((fixture, index) => {
      if (fixture.result && fixture.kickoff >= cutoff) completedFixtures.push({ id: ids[index], ...fixture });
    });
  }
  const archived = new Set();
  for (const day of new Set(completedFixtures.map(fixture => archiveDay(fixture.kickoff)))) {
    let cursor;
    do {
      const result = await list({ prefix: `${archivePrefix}/${day}/`, cursor, limit: 1000, abortSignal: AbortSignal.timeout(8000) });
      for (const item of result.blobs) archived.add(item.pathname);
      cursor = result.hasMore ? result.cursor : undefined;
    } while (cursor);
  }
  return completedFixtures.filter(fixture => !archived.has(pathOf(fixture))).map(fixture => String(fixture.id));
}
