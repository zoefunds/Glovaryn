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
  if (voidStatuses.has(status.name) || BigInt(kickoff) !== fixture.kickoff) {
    const phase = status.name === 'STATUS_CANCELLED' ? 'STATUS_CANCELED' : voidStatuses.has(status.name) ? status.name : 'RESCHEDULED';
    return { kickoff, kind: 'void', phase, home: 0, away: 0 };
  }
  if (!finalStatuses.has(status.name) || status.state !== 'post' || status.completed !== true ||
      ![home.score, away.score].every(validScore)) return null;
  const shootout = [home.shootoutScore, away.shootoutScore];
  if (status.name === penalties ? !shootout.every(validScore) || Number(shootout[0]) === Number(shootout[1])
    : shootout.some(score => score != null)) return null;
  return { kickoff, kind: 'full-time', phase: status.name, home: Number(home.score), away: Number(away.score),
    penalties: status.name === penalties ? shootout.map(Number).join('-') : undefined, homeTeam: home, awayTeam: away };
}

function scoringPeriods(team, final, phase) {
  const periods = team.linescores;
  const counts = phase === extraTime ? [4] : [3, 5];
  if (!Array.isArray(periods) || !counts.includes(periods.length)) return undefined;
  const values = [];
  for (const period of periods) {
    const value = period?.displayValue === undefined ? period?.value : period.displayValue;
    if (!validScore(value) || ('value' in period && (!validScore(period.value) || Number(period.value) !== Number(value)))) return undefined;
    values.push(Number(value));
  }
  if (phase === penalties && values.pop() !== Number(team.shootoutScore)) return undefined;
  return values.reduce((total, goals) => total + goals, 0) === final ? values : undefined;
}

function corroboratesPeriods(team, final, phase, expected) {
  if (team.linescores == null || Array.isArray(team.linescores) && team.linescores.length === 0) return true;
  const periods = scoringPeriods(team, final, phase);
  return periods?.length === expected.length && periods.every((value, index) => value === expected[index]);
}

const dateKey = timestamp => new Date(timestamp * 1000).toISOString().slice(0, 10).replaceAll('-', '');

async function readFootballSummary(fixture, fetcher, includeExtraTime) {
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
  return { slug, reported, load };
}

export async function footballResultHint(fixture, fetcher = fetch, { includeExtraTime = true } = {}) {
  const summary = await readFootballSummary(fixture, fetcher, includeExtraTime);
  if (!summary) return null;
  const { kickoff, kind, phase } = summary.reported;
  return { kickoff, kind, ...(kind === 'void' ? { reason: phase } : {}) };
}

export async function confirmedFootballResult(fixture, fetcher = fetch, { includeExtraTime = true } = {}) {
  const summary = await readFootballSummary(fixture, fetcher, includeExtraTime);
  if (!summary) return null;
  const { slug, reported, load } = summary;
  const { kickoff, kind, phase, home: homeFinal, away: awayFinal } = reported;
  const knockout = phase === extraTime || phase === penalties;
  const homePeriods = knockout ? scoringPeriods(reported.homeTeam, homeFinal, phase) : undefined;
  const awayPeriods = knockout ? scoringPeriods(reported.awayTeam, awayFinal, phase) : undefined;
  if (knockout && (!homePeriods || !awayPeriods)) return null;
  const home = homePeriods ? homePeriods[0] + homePeriods[1] : homeFinal;
  const away = awayPeriods ? awayPeriods[0] + awayPeriods[1] : awayFinal;

  for (const offset of [0, -86400, 86400]) {
    const board = await load(`scoreboard?dates=${dateKey(reported.kickoff + offset)}`);
    if (!board.leagues?.some(league => league.slug === slug) || !Array.isArray(board.events)) return null;
    const events = board.events.filter(event => String(event.id) === String(fixture.eventId));
    if (!events.length) continue;
    if (events.length !== 1 || events[0].competitions?.length !== 1) return null;
    const second = resultOf(events[0].competitions[0], fixture);
    if (second?.kickoff !== kickoff || second.phase !== phase || second.home !== homeFinal ||
        second.away !== awayFinal || second.penalties !== reported.penalties) return null;
    if (homePeriods && awayPeriods && (!corroboratesPeriods(second.homeTeam, homeFinal, phase, homePeriods) ||
        !corroboratesPeriods(second.awayTeam, awayFinal, phase, awayPeriods))) return null;
    return { kickoff, kind, home, away, ...(kind === 'void' ? { reason: phase } : {}) };
  }
  return null;
}
