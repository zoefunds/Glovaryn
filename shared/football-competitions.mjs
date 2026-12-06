import catalog from './leagues.json' with { type: 'json' };
import registry from '../deployments/sports.json' with { type: 'json' };
import resolver from '../deployments/football-studio.json' with { type: 'json' };

export const activeCompetitionCount = Math.min(registry.competitionCount, resolver.competitionCount, catalog.length);
export const fixtureGroups = [...new Set(catalog.map(competition => competition.group))];

export function competitionHeaderMatches(league, header) {
  const competition = catalog[league];
  return Boolean(competition && header?.slug === competition.slug && header.isTournament === Boolean(competition.tournament));
}
