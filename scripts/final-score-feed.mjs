import leagues from '../shared/leagues.json' with { type: 'json' };

const source = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const voidStatuses = new Set(['STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_ABANDONED']);

function resultOf(match, fixture) {
  if (!match || String(match.id) !== String(fixture.eventId) || match.competitors?.length !== 2) return null;
  const home = match.competitors.find(team => team?.homeAway === 'home');
  const away = match.competitors.find(team => team?.homeAway === 'away');
  if (String(home?.team?.id) !== String(fixture.homeId) || String(away?.team?.id) !== String(fixture.awayId)) return null;
  const status = match.status?.type;
  const kickoff = Date.parse(match.date) / 1000;
  if (!status || !Number.isSafeInteger(kickoff) || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(match.date)) return null;
  if (voidStatuses.has(status.name) || BigInt(kickoff) !== fixture.kickoff) return { kickoff, kind: 'void', home: 0, away: 0 };
  if (status.name !== 'STATUS_FULL_TIME' || status.state !== 'post' || status.completed !== true ||
      home.shootoutScore != null || away.shootoutScore != null ||
      ![home.score, away.score].every(score => /^\d{1,2}$/.test(String(score)))) return null;
  return { kickoff, kind: 'full-time', home: Number(home.score), away: Number(away.score) };
}

const dateKey = timestamp => new Date(timestamp * 1000).toISOString().slice(0, 10).replaceAll('-', '');

export async function confirmedFootballResult(fixture, fetcher = fetch) {
  const slug = leagues[fixture.league]?.slug;
  if (!slug) throw new Error('Unsupported fixture league.');
  async function load(path) {
    const response = await fetcher(`${source}${slug}/${path}`, { signal: AbortSignal.timeout(6500) });
    if (!response.ok) throw new Error(`Football feed returned HTTP ${response.status}.`);
    return response.json();
  }
  const { header } = await load(`summary?event=${fixture.eventId}`);
  if (header?.league?.slug !== slug || header.league.isTournament !== false ||
      String(header.id) !== String(fixture.eventId) || header.competitions?.length !== 1) return null;
  const reported = resultOf(header.competitions[0], fixture);
  if (!reported) return null;

  for (const offset of [0, -86400, 86400]) {
    const board = await load(`scoreboard?dates=${dateKey(reported.kickoff + offset)}`);
    if (!board.leagues?.some(league => league.slug === slug) || !Array.isArray(board.events)) return null;
    const events = board.events.filter(event => String(event.id) === String(fixture.eventId));
    if (!events.length) continue;
    if (events.length !== 1 || events[0].competitions?.length !== 1) return null;
    const second = resultOf(events[0].competitions[0], fixture);
    return second?.kickoff === reported.kickoff && second.kind === reported.kind && second.home === reported.home &&
      second.away === reported.away ? reported : null;
  }
  return null;
}
