import leagues from '../shared/leagues.json' with { type: 'json' };
import { fetchHighlights } from '../scripts/match-highlights.mjs';
import { readHighlightsArchive } from '../scripts/highlights-archive.mjs';

const supportedLeagues = new Set(leagues.map(league => league.slug));

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).end();
  }
  const { league, event, day } = request.query;
  if (!supportedLeagues.has(league) || typeof event !== 'string' || !/^[0-9]{1,20}$/.test(event) ||
      (day !== undefined && (typeof day !== 'string' || !/^\d{8}$/.test(day)))) {
    return response.status(400).json({ error: 'Invalid fixture.' });
  }

  try {
    const archived = day && await readHighlightsArchive(day, league, event).catch(() => undefined);
    if (archived) {
      response.setHeader('Cache-Control', 'public, max-age=1800, s-maxage=86400');
      return response.status(200).json(archived);
    }
    const highlights = await fetchHighlights(league, event, day ? 240 : 24);
    response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=20');
    return response.status(200).json(highlights);
  } catch {
    return response.status(502).json({ error: 'Match feed temporarily unavailable.' });
  }
}
