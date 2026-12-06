import { leagues, type Fixture } from './sports-data';

type EventPoint = { x: number; y: number };
export type MatchIncident = {
  id: string;
  clock: string;
  title: string;
  side: 'home' | 'away' | null;
  from?: EventPoint;
  to?: EventPoint;
};
export type MatchTracker = {
  state: 'pre' | 'in' | 'post';
  clock: string;
  home?: number;
  away?: number;
  event?: MatchIncident;
};

type FeedTeam = { team?: { id?: string }; homeAway?: string; score?: string };
type FeedEvent = {
  id?: string;
  clock?: { displayValue?: string };
  type?: { text?: string };
  shortText?: string;
  team?: { id?: string };
  fieldPositionX?: number;
  fieldPositionY?: number;
  fieldPosition2X?: number;
  fieldPosition2Y?: number;
  shootout?: boolean;
};
type Feed = {
  header?: {
    id?: string;
    league?: { slug?: string };
    competitions?: { competitors?: FeedTeam[]; status?: { displayClock?: string; type?: { state?: string; shortDetail?: string } } }[];
  };
  keyEvents?: FeedEvent[];
};
const cache = new Map<string, { expires: number; promise: Promise<MatchTracker> }>();

const goals = (score?: string) => /^\d{1,2}$/.test(score ?? '') ? Number(score) : undefined;

function point(x: unknown, y: unknown): EventPoint | undefined {
  if (typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 100 || y < 0 || y > 100 || (!x && !y)) return;
  return { x, y };
}

export function normalizeTracker(data: Feed, fixture: Fixture): MatchTracker {
  const record = data.header?.competitions?.[0];
  const state = record?.status?.type?.state;
  const home = record?.competitors?.find(team => team.homeAway === 'home');
  const away = record?.competitors?.find(team => team.homeAway === 'away');
  if (data.header?.id !== String(fixture.eventId) || data.header.league?.slug !== leagues[fixture.league].slug ||
      home?.team?.id !== String(fixture.homeId) || away?.team?.id !== String(fixture.awayId) ||
      (state !== 'pre' && state !== 'in' && state !== 'post')) {
    throw new Error('Match feed does not match this fixture.');
  }
  const event = [...(Array.isArray(data.keyEvents) ? data.keyEvents : [])].reverse().find(item =>
    typeof item.id === 'string' && item.shootout !== true && (item.shortText || item.type?.text));
  const side = event?.team?.id === String(fixture.homeId) ? 'home' : event?.team?.id === String(fixture.awayId) ? 'away' : null;
  return {
    state, home: goals(home.score), away: goals(away.score),
    clock: record?.status?.type?.shortDetail || record?.status?.displayClock || '',
    ...(event ? { event: {
      id: event.id!, side, clock: event.clock?.displayValue ?? '',
      title: (event.shortText || event.type?.text || '').slice(0, 120),
      from: point(event.fieldPositionX, event.fieldPositionY),
      to: point(event.fieldPosition2X, event.fieldPosition2Y),
    } } : {}),
  };
}

export function readTracker(fixture: Fixture) {
  const slug = leagues[fixture.league].slug;
  const key = `${slug}/${fixture.eventId}`;
  const existing = cache.get(key);
  if (existing && existing.expires > Date.now()) return existing.promise;
  const promise = (async () => {
    const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/summary?event=${fixture.eventId}`, {
      signal: AbortSignal.timeout(6500),
    });
    if (!response.ok) throw new Error('Match feed temporarily unavailable.');
    return normalizeTracker(await response.json(), fixture);
  })();
  for (const [id, entry] of cache) if (entry.expires <= Date.now()) cache.delete(id);
  cache.set(key, { expires: Date.now() + 40_000, promise });
  return promise;
}
