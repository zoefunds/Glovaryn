import type { CSSProperties } from 'react';
import type { EventPoint, MatchIncident } from './live-match';

const shot = new Set(['goal', 'own-goal', 'shot-on-target', 'shot-off-target', 'shot-blocked']);

function path(from: EventPoint, to: EventPoint): CSSProperties {
  return { '--start-x': `${from.x}%`, '--start-y': `${from.y}%`, '--end-x': `${to.x}%`, '--end-y': `${to.y}%` } as CSSProperties;
}

export function canReplay(event: MatchIncident) {
  return Boolean(event.from || event.side);
}

export function PitchReplay({ event }: { event: MatchIncident }) {
  if (!canReplay(event)) return null;
  const entering = event.kind === 'substitution';
  const shooting = shot.has(event.kind) || event.kind.startsWith('goal-');
  const orient = ({ x, y }: EventPoint) => event.side === 'away' ? { x: 100 - x, y: 100 - y } : { x, y };
  const start = event.from ?? (entering ? { x: 42, y: 96 } : { x: 56, y: 56 });
  const end = event.to ?? (shooting ? { x: 96, y: 50 } : entering
    ? { x: 42, y: 74 } : { x: Math.min(92, start.x + 9), y: start.y });
  const from = orient(start);
  const to = orient(end);
  const support = orient({ x: Math.max(13, start.x - 16), y: start.y < 50 ? 65 : 35 });
  const defender = orient({ x: Math.min(90, start.x + 12), y: start.y < 48 ? 55 : 44 });
  const finish = entering ? to : orient({ x: Math.max(4, start.x - 2), y: start.y });
  const actor = entering ? from : orient({ x: Math.max(3, start.x - 9), y: start.y });
  const ball = !entering && (event.from || shooting);
  const reported = Boolean(event.from && event.to);
  const initials = event.player?.trim().split(/\s+/).slice(-2).map(word => word[0]).join('') ?? '';
  return <>
    <div aria-hidden="true" className={`incident-plot ${event.side ?? 'home'}`}>
      {ball && event.from && <i className="incident-origin" style={{ left: `${from.x}%`, top: `${from.y}%` }} />}
      {ball && event.to && <i className="incident-target" style={{ left: `${to.x}%`, top: `${to.y}%` }} />}
      <i className="pitch-player support" style={path(support, { ...support, x: support.x + (event.side === 'away' ? -4 : 4) })} />
      <i className="pitch-player defender" style={path(defender, { ...defender, y: defender.y + (defender.y < 50 ? 5 : -5) })} />
      <i className="pitch-player actor" style={path(actor, finish)}><span>{initials}</span></i>
      {ball && <i className="incident-motion" style={path(from, to)} />}
    </div>
    <span className="pitch-replay-source">{reported ? 'Reported ball path · Schematic players' : 'Schematic movement'}</span>
  </>;
}
