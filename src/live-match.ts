import { leagues, type Fixture } from './sports-data';
import { useQuery } from './hooks';

export type EventPoint = { x: number; y: number };
export type MatchIncident = {
  id: string;
  clock: string;
  title: string;
  kind: string;
  description: string;
  player?: string;
  side: 'home' | 'away' | null;
  from?: EventPoint;
  to?: EventPoint;
};
export type MatchTracker = {
  state: 'pre' | 'in' | 'post' | 'void' | 'paused';
  clock: string;
  halftime: boolean;
  archived: boolean;
  home?: number;
  away?: number;
  event?: MatchIncident;
  events: MatchIncident[];
};

type FeedTeam = { team?: { id?: string; displayName?: string; shortDisplayName?: string }; homeAway?: string; score?: string };
type FeedEvent = {
  id?: string;
  clock?: { displayValue?: string };
  type?: { text?: string; type?: string };
  shortText?: string;
  team?: { id?: string; displayName?: string };
  players?: string[];
  ownGoal?: boolean;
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
  archived?: boolean;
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

function incidentDescription(kind: string, player: string, team: string, alternate?: string) {
  if (kind === 'goal' || kind.startsWith('goal-')) return `${player} scores for ${team}.`;
  if (kind === 'shot-on-target') return `${player} puts a shot on target.`;
  if (kind === 'shot-off-target') return `${player} misses the target.`;
  if (kind === 'shot-blocked') return `${player}'s shot is blocked.`;
  if (kind === 'foul') return `${player} commits a foul.`;
  if (kind === 'substitution' && alternate) return `${team} substitution involving ${player} and ${alternate}.`;
  return `${player} · ${team}`;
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
  const names = [home.team.displayName, home.team.shortDisplayName, fixture.home];
  const awayNames = [away.team.displayName, away.team.shortDisplayName, fixture.away];
  const events: MatchIncident[] = [];
  for (const play of Array.isArray(data.keyEvents) ? data.keyEvents : []) {
    const label = play.type?.text;
    if (typeof play.id !== 'string' || typeof label !== 'string' || play.shootout) continue;
    const team = play.team?.displayName;
    const side = play.team?.id === String(fixture.homeId) || team && names.includes(team) ? 'home'
      : play.team?.id === String(fixture.awayId) || team && awayNames.includes(team) ? 'away' : null;
    const club = side === 'home' ? fixture.home : side === 'away' ? fixture.away : undefined;
    const [player, alternate] = Array.isArray(play.players) ? play.players.filter(name => typeof name === 'string' && name.length < 90) : [];
    const kind = typeof play.type?.type === 'string' ? play.type.type : label.toLowerCase().replaceAll(' ', '-');
    events.push({
      id: play.id, side, clock: play.clock?.displayValue ?? '', kind,
      title: (play.shortText || label).slice(0, 120),
      description: play.ownGoal && player ? `Own goal · ${player}` : player && club ? incidentDescription(kind, player, club, alternate) : label,
      player,
      from: point(play.fieldPositionX, play.fieldPositionY),
      to: point(play.fieldPosition2X, play.fieldPosition2Y),
    });
  }
  const stoppage = stopped.get(name);
  const halftime = name === 'STATUS_HALFTIME' || type?.shortDetail === 'HT';
  const waiting = paused.has(name) || state === 'post' && (!ended.has(name) || type?.completed !== true);
  return {
    state: stoppage ? 'void' : waiting ? 'paused' : state, home: goals(home.score), away: goals(away.score), halftime, archived: data.archived === true,
    clock: stoppage ?? (waiting ? 'Match paused' : halftime ? 'Half time' : type?.shortDetail || record?.status?.displayClock || ''),
    events: events.reverse(),
    event: events.find(event => event.side && (event.from || event.kind === 'substitution')) ?? events[0],
  };
}

export function readTracker(fixture: Fixture) {
  const slug = leagues[fixture.league].slug;
  const day = fixture.result ? new Date(Number(fixture.kickoff) * 1000).toISOString().slice(0, 10).replaceAll('-', '') : '';
  const key = `${slug}/${fixture.eventId}${day ? `?day=${day}` : ''}`;
  const existing = cache.get(key);
  if (existing && existing.expires > Date.now()) return existing.promise;
  const expires = Date.now() + 30_000;
  const promise = (async () => {
    const response = await fetch(`/match-feed/${key}`, {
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

export function useMatchTracker(fixture: Fixture | undefined, now: number, showArchived = false) {
  const kickoff = Number(fixture?.kickoff ?? 0n);
  const watching = fixture !== undefined && !fixture.result && now >= kickoff - 300 && now < kickoff + 4 * 3600;
  const archived = Boolean(showArchived && fixture?.result);
  const available = watching || archived;
  const query = useQuery(`pitch-${fixture?.league}-${fixture?.eventId}-${available}`, () => available && fixture ? readTracker(fixture) : Promise.resolve(undefined),
    archived ? 1 : 0, watching ? 35000 : 0);
  const match = query.data;
  const staleClock = match?.state === 'in' && !match.halftime && Date.now() - match.changedAt >= 120_000;
  return { match, watching, delayed: watching && now >= kickoff && (Boolean(query.error) || staleClock) };
}
