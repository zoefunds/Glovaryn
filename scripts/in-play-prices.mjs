import leagues from '../shared/leagues.json' with { type: 'json' };
import { competitionHeaderMatches } from '../shared/football-competitions.mjs';

export const regulationSeconds = 90 * 60;
export const quoteSeconds = 45;
const marginScale = 925_000n;
const minimumPrice = 1_010_000n;
const maximumPrice = 100_000_000n;
const phases = new Set(['STATUS_FIRST_HALF', 'STATUS_SECOND_HALF']);

function clockSeconds(clock) {
  const text = typeof clock === 'string' ? clock.trim() : '';
  const precise = /^(\d{1,2}):([0-5]\d)$/.exec(text);
  if (precise) return Number(precise[1]) * 60 + Number(precise[2]);
  const minutes = /^(\d{1,2})['’′]$/.exec(text);
  return minutes ? Number(minutes[1]) * 60 : undefined;
}

function matchObservation(record, fixture) {
  if (!record || String(record.id) !== String(fixture.eventId) || record.competitors?.length !== 2 ||
      Date.parse(record.date) / 1000 !== Number(fixture.kickoff)) return null;
  const home = record.competitors.find(team => team.homeAway === 'home');
  const away = record.competitors.find(team => team.homeAway === 'away');
  if (String(home?.team?.id) !== String(fixture.homeId) || String(away?.team?.id) !== String(fixture.awayId)) return null;
  const phase = record.status?.type?.name;
  if (record.status?.type?.state !== 'in' || !phases.has(phase) ||
      home.shootoutScore != null || away.shootoutScore != null) return null;
  if (![home.score, away.score].every(score => /^\d{1,2}$/.test(String(score)))) return null;

  // Stop placing bets in stoppage time, when the remaining clock is unknown.
  if (/\+\d/.test(record.status.type.shortDetail ?? '')) return null;
  const elapsed = clockSeconds(record.status.displayClock) ?? clockSeconds(record.status.type.shortDetail);
  if (elapsed === undefined || elapsed >= regulationSeconds ||
      (phase === 'STATUS_FIRST_HALF' && elapsed >= 2700) || (phase === 'STATUS_SECOND_HALF' && elapsed < 2700)) return null;
  return { phase, elapsed, homeGoals: Number(home.score), awayGoals: Number(away.score) };
}

export function corroborateInPlayScore(summary, scoreboard, fixture) {
  const slug = leagues[fixture.league]?.slug;
  const header = summary?.header;
  if (!competitionHeaderMatches(fixture.league, header?.league) ||
      String(header.id) !== String(fixture.eventId) || header.competitions?.length !== 1 ||
      !scoreboard?.leagues?.some(league => league.slug === slug)) return null;
  const events = scoreboard.events?.filter(event => String(event.id) === String(fixture.eventId));
  if (events?.length !== 1 || events[0].competitions?.length !== 1) return null;
  const first = matchObservation(header.competitions[0], fixture);
  const second = matchObservation(events[0].competitions[0], fixture);
  if (!first || !second || first.phase !== second.phase || first.homeGoals !== second.homeGoals ||
      first.awayGoals !== second.awayGoals || Math.abs(first.elapsed - second.elapsed) > 60) return null;
  return { ...first, elapsed: Math.max(first.elapsed, second.elapsed) };
}

function weights(mean) {
  const values = [1_000_000_000_000n];
  for (let goals = 1; goals <= 16; goals++) {
    values.push(values[goals - 1] * BigInt(mean) / BigInt(1000 * goals));
  }
  return values;
}

function selectionWins(selection, home, away) {
  const family = Math.floor(selection / 100);
  const outcome = selection % 100;
  const result = home > away ? 0 : home === away ? 1 : 2;
  if (family === 1) return result === outcome;
  if (family === 3) return (home > 0 && away > 0) === (outcome === 0);
  if (family === 4) return home === Math.floor(outcome / 10) && away === outcome % 10;
  if (family === 5) return result !== outcome;
  const goals = family === 2 ? home + away : family === 6 ? home : away;
  return outcome < 10 ? goals >= outcome : goals < outcome - 10;
}

const mainSelections = [100, 101, 102, 300, 301, 500, 501, 502,
  ...[200, 600, 700].flatMap(base => Array.from({ length: 5 }, (_, line) => [base + line + 1, base + line + 11])),
];
const exactScores = Array.from({ length: 7 }, (_, home) => Array.from({ length: 7 }, (_, away) => 400 + 10 * home + away)).flat();

export function modelInPlayPrices(baseline, observation) {
  const { elapsed, homeGoals, awayGoals } = observation;
  if (!Number.isInteger(elapsed) || elapsed < 0 || elapsed >= regulationSeconds ||
      ![homeGoals, awayGoals].every(goals => Number.isInteger(goals) && goals >= 0 && goals <= 99) ||
      !baseline || ![baseline.home, baseline.away].every(mean => Number.isInteger(mean) && mean > 0) ||
      baseline.home + baseline.away > 8000) return null;
  const remaining = regulationSeconds - elapsed;
  const model = {
    home: Math.max(1, Math.floor(baseline.home * remaining / regulationSeconds)),
    away: Math.max(1, Math.floor(baseline.away * remaining / regulationSeconds)),
  };
  const home = weights(model.home);
  const away = weights(model.away);
  const outcomes = home.flatMap((h, homeIndex) => away.map((a, awayIndex) => ({
    home: homeGoals + homeIndex, away: awayGoals + awayIndex, weight: h * a,
  }))).filter(score => score.weight > 0n);
  const scale = outcomes.reduce((total, score) => total + score.weight, 0n) * marginScale;

  function quote(selections) {
    return selections.flatMap(selection => {
      const winning = outcomes.reduce((total, score) => total + (selectionWins(selection, score.home, score.away) ? score.weight : 0n), 0n);
      if (!winning) return [];
      const price = scale / winning;
      if (price < minimumPrice) return [];
      return [{ selection, price: Number(price > maximumPrice ? maximumPrice : price) }];
    });
  }

  const primary = quote(mainSelections);
  const scores = quote(exactScores).sort((a, b) => a.price - b.price).slice(0, 64 - primary.length);
  const offers = [...primary, ...scores].sort((a, b) => a.selection - b.selection);
  return offers.length ? { offers, model } : null;
}
