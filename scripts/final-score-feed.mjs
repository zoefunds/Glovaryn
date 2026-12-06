import leagues from '../shared/leagues.json' with { type: 'json' };
import { competitionHeaderMatches } from '../shared/football-competitions.mjs';

const source = 'https://site.api.espn.com/apis/site/v2/sports/soccer/';
const voidStatuses = new Set(['STATUS_POSTPONED', 'STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_ABANDONED']);
const regulation = 'STATUS_FULL_TIME';
const extraTime = 'STATUS_FINAL_AET';
const penalties = 'STATUS_FINAL_PEN';
const finalStatuses = new Set([regulation, extraTime, penalties]);
const validScore = value => /^\d{1,2}$/.test(String(value));

function resultOf(match, fixture) {
  if (!match || String(match.id) !== String(fixture.eventId) || match.competitors?.length !== 2) return null;
  const home = match.competitors.find(team => team?.homeAway === 'home');
  const away = match.competitors.find(team => team?.homeAway === 'away');
  if (String(home?.team?.id) !== String(fixture.homeId) || String(away?.team?.id) !== String(fixture.awayId)) return null;
  const status = match.status?.type;
  const kickoff = Date.parse(match.date) / 1000;
  if (!status || !Number.isSafeInteger(kickoff) || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(match.date)) return null;
  if (voidStatuses.has(status.name) || BigInt(kickoff) !== fixture.kickoff) return { kickoff, kind: 'void', phase: 'void', home: 0, away: 0 };
  if (!finalStatuses.has(status.name) || status.state !== 'post' || status.completed !== true ||
      ![home.score, away.score].every(validScore)) return null;
  const shootout = [home.shootoutScore, away.shootoutScore];
  if (status.name === penalties ? !shootout.every(validScore) || Number(shootout[0]) === Number(shootout[1])
    : shootout.some(score => score != null)) return null;
  return { kickoff, kind: 'full-time', phase: status.name, home: Number(home.score), away: Number(away.score),
    penalties: status.name === penalties ? shootout.map(Number).join('-') : undefined, homeTeam: home, awayTeam: away };
}

function regulationGoals(team, final, phase) {
  if (phase === regulation) return final;
  const periods = team.linescores;
  const counts = phase === extraTime ? [4] : [3, 5];
  if (!Array.isArray(periods) || !counts.includes(periods.length) || !periods.every(period => validScore(period?.displayValue))) return undefined;
  const values = periods.map(period => Number(period.displayValue));
  if (phase === penalties && values.pop() !== Number(team.shootoutScore)) return undefined;
  return values.reduce((total, goals) => total + goals, 0) === final ? values[0] + values[1] : undefined;
}

const dateKey = timestamp => new Date(timestamp * 1000).toISOString().slice(0, 10).replaceAll('-', '');

export async function confirmedFootballResult(fixture, fetcher = fetch, { includeExtraTime = true } = {}) {
  const slug = leagues[fixture.league]?.slug;
  if (!slug) throw new Error('Unsupported fixture league.');
  async function load(path) {
    const response = await fetcher(`${source}${slug}/${path}`, { signal: AbortSignal.timeout(6500) });
    if (!response.ok) throw new Error(`Football feed returned HTTP ${response.status}.`);
    return response.json();
  }
  const { header } = await load(`summary?event=${fixture.eventId}`);
  if (!competitionHeaderMatches(fixture.league, header?.league) ||
      String(header.id) !== String(fixture.eventId) || header.competitions?.length !== 1) return null;
  const reported = resultOf(header.competitions[0], fixture);
  if (!reported || (!includeExtraTime && (reported.phase === extraTime || reported.phase === penalties))) return null;
  const { kickoff, kind, phase } = reported;
  const home = kind === 'void' ? 0 : regulationGoals(reported.homeTeam, reported.home, phase);
  const away = kind === 'void' ? 0 : regulationGoals(reported.awayTeam, reported.away, phase);
  if (home === undefined || away === undefined) return null;

  for (const offset of [0, -86400, 86400]) {
    const board = await load(`scoreboard?dates=${dateKey(reported.kickoff + offset)}`);
    if (!board.leagues?.some(league => league.slug === slug) || !Array.isArray(board.events)) return null;
    const events = board.events.filter(event => String(event.id) === String(fixture.eventId));
    if (!events.length) continue;
    if (events.length !== 1 || events[0].competitions?.length !== 1) return null;
    const second = resultOf(events[0].competitions[0], fixture);
    return second?.kickoff === kickoff && second.phase === phase && second.home === reported.home &&
      second.away === reported.away && second.penalties === reported.penalties ? { kickoff, kind, home, away } : null;
  }
  return null;
}
