import leagues from '../shared/leagues.json' with { type: 'json' };

const supportedLeagues = new Set(leagues.map(league => league.slug));

export default async function handler(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return response.status(405).end();
  }
  const { league, event } = request.query;
  if (!supportedLeagues.has(league) || typeof event !== 'string' || !/^[0-9]{1,20}$/.test(event)) {
    return response.status(400).json({ error: 'Invalid fixture.' });
  }

  try {
    const upstream = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${league}/summary?event=${event}`, {
      signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' },
    });
    if (!upstream.ok) throw new Error('Upstream feed unavailable.');
    const { header, keyEvents } = await upstream.json();
    if (String(header?.id) !== event || header?.league?.slug !== league || header.competitions?.length !== 1) {
      throw new Error('Upstream fixture identity differs.');
    }
    response.setHeader('Cache-Control', 'public, max-age=0, s-maxage=20');
    return response.status(200).json({ header, keyEvents: Array.isArray(keyEvents) ? keyEvents.slice(-24) : [] });
  } catch {
    return response.status(502).json({ error: 'Match feed temporarily unavailable.' });
  }
}
