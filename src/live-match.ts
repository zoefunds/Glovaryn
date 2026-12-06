import { leagues, type Fixture } from './sports-data';
import { useQuery } from './hooks';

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
  state: 'pre' | 'in' | 'post' | 'void' | 'paused';
  clock: string;
  halftime: boolean;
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
    competitions?: { competitors?: FeedTeam[]; status?: { displayClock?: string; type?: {
      name?: string; state?: string; shortDetail?: string; completed?: boolean;
    } } }[];
  };
  keyEvents?: FeedEvent[];
};
const ended = new Set(['STATUS_FULL_TIME', 'STATUS_FINAL_AET', 'STATUS_FINAL_PEN']);
const stopped = new Map([
  ['STATUS_ABANDONED', 'Abandoned'],
  ['STATUS_CANCELED', 'Cancelled'],
  ['STATUS_CANCELLED', 'Cancelled'],
  ['STATUS_POSTPONED', 'Postponed'],
]);
const paused = new Set(['STATUS_DELAYED', 'STATUS_SUSPENDED', 'STATUS_INTERRUPTED']);
type Snapshot = MatchTracker & { changedAt: number; signature: string };
const cache = new Map<string, { expires: number; promise: Promise<Snapshot>; last?: Snapshot }>();

const goals = (score?: string) => /^\d{1,2}$/.test(score ?? '') ? Number(score) : undefined;

function point(x: unknown, y: unknown): EventPoint | undefined {
  if (typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 100 || y < 0 || y > 100 || (!x && !y)) return;
  return { x, y };
}

export function normalizeTracker(data: Feed, fixture: Fixture): MatchTracker {
  const record = data.header?.competitions?.[0];
  const type = record?.status?.type;
  const state = type?.state;
  const name = type?.name ?? '';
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
  const stoppage = stopped.get(name);
  const halftime = name === 'STATUS_HALFTIME' || type?.shortDetail === 'HT';
  const waiting = paused.has(name) || state === 'post' && (!ended.has(name) || type?.completed !== true);
  return {
    state: stoppage ? 'void' : waiting ? 'paused' : state, home: goals(home.score), away: goals(away.score), halftime,
    clock: stoppage ?? (waiting ? 'Match paused' : halftime ? 'Half time' : type?.shortDetail || record?.status?.displayClock || ''),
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
  const expires = Date.now() + 40_000;
  const promise = (async () => {
    const response = await fetch(`/match-feed/${slug}/${fixture.eventId}`, {
      signal: AbortSignal.timeout(6500),
    });
    if (!response.ok) throw new Error('Match feed temporarily unavailable.');
    const tracker = normalizeTracker(await response.json(), fixture);
    const signature = JSON.stringify([tracker.state, tracker.clock, tracker.home, tracker.away, tracker.event?.id]);
    const changedAt = existing?.last?.signature === signature ? existing.last.changedAt : Date.now();
    return { ...tracker, signature, changedAt };
  })();
  for (const [id, entry] of cache) if (entry.expires + 600_000 <= Date.now()) cache.delete(id);
  const entry = { expires, promise, last: existing?.last };
  cache.set(key, entry);
  void promise.then(latest => { entry.last = latest; }, () => undefined);
  return promise;
}

export function useMatchTracker(fixture: Fixture | undefined, now: number) {
  const kickoff = Number(fixture?.kickoff ?? 0n);
  const watching = fixture !== undefined && fixture.result === 0 && now >= kickoff - 300 && now < kickoff + 4 * 3600;
  const query = useQuery(`pitch-${fixture?.eventId}-${watching}`, () => watching && fixture ? readTracker(fixture) : Promise.resolve(undefined),
    0, watching ? 45000 : 0);
  const match = query.data;
  const staleClock = match?.state === 'in' && !match.halftime && Date.now() - match.changedAt >= 120_000;
  return { match, watching, delayed: watching && now >= kickoff && (Boolean(query.error) || staleClock) };
}
