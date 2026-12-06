import type { CSSProperties } from 'react';
import { ArrowUpRight, CircleDot, Clock3 } from 'lucide-react';
import { dateLabel } from './network';
import { leagues, type Fixture } from './sports-data';
import type { MatchIncident, useMatchTracker } from './live-match';
import { BrandMark, ClubCrest } from './ui';

function Incident({ event }: { event: MatchIncident }) {
  const color = event.side === 'away' ? 'away' : 'home';
  return <>
    <div aria-hidden="true" className={`incident-plot ${color}`} key={event.id}>
      {event.from && <i className="incident-origin" style={{ left: `${event.from.x}%`, top: `${event.from.y}%` }} />}
      {event.to && <i className="incident-target" style={{ left: `${event.to.x}%`, top: `${event.to.y}%` }} />}
      {event.from && event.to && <i className="incident-motion" style={{
        '--start-x': `${event.from.x}%`, '--start-y': `${event.from.y}%`,
        '--end-x': `${event.to.x}%`, '--end-y': `${event.to.y}%`,
      } as CSSProperties} />}
    </div>
    <div className="incident-caption" role="status"><span>{event.clock || 'Latest'}</span><strong>{event.title}</strong></div>
  </>;
}

export function MatchPitch({ fixture, tracker, error, standalone }: {
  fixture?: Fixture; tracker: ReturnType<typeof useMatchTracker>; error?: boolean; standalone?: boolean;
}) {
  const { match: current, delayed } = tracker;
  const live = current?.state === 'in';
  const final = fixture?.result === 1 || current?.state === 'post';
  const interrupted = current?.state === 'void' || current?.state === 'paused';
  const showScore = live || final || interrupted;
  const home = fixture?.result === 1 ? fixture.homeGoals : current?.home;
  const away = fixture?.result === 1 ? fixture.awayGoals : current?.away;
  const score = showScore && home !== undefined && away !== undefined ? `${home} : ${away}` : 'VS';
  const clock = fixture?.result === 2 ? 'Void' : final ? 'Full time' : live || interrupted ? current?.clock || 'Live'
    : delayed ? 'Awaiting feed' : 'Kickoff';
  const event = current?.event;
  return <section className={`signal-panel match-pitch ${standalone ? 'standalone' : ''}`} aria-label="Match tracker">
    <div className="signal-top"><span><CircleDot size={14} /> {live && !delayed ? 'LIVE MATCH TRACKER' : showScore || delayed || fixture?.result === 2 ? 'MATCH TRACKER' : standalone ? 'MATCH PREVIEW' : 'FEATURED MATCH'}</span><span className="signal-source">{fixture ? leagues[fixture.league].name : 'Football'}</span></div>
    <div className="pitch-stage">
      <div className="pitch-art" aria-hidden="true"><span className="pitch-mid" /><BrandMark className="pitch-watermark" /><span className="pitch-box left" /><span className="pitch-box right" /></div>
      {fixture ? <div className="pitch-scoreboard">
        <div className="pitch-club"><ClubCrest key={fixture.homeId} id={fixture.homeId} name={fixture.home} /><strong>{fixture.home}</strong></div>
        <div className="pitch-score"><strong>{score}</strong><span>{clock}</span></div>
        <div className="pitch-club"><ClubCrest key={fixture.awayId} id={fixture.awayId} name={fixture.away} away /><strong>{fixture.away}</strong></div>
      </div> : <p className="pitch-empty">{error ? 'Fixture feed unavailable' : 'Awaiting match fixtures'}</p>}
      {event && showScore && <Incident event={event} />}
    </div>
    <div className="signal-bottom">
      {fixture ? <span><Clock3 size={14} /> {delayed ? score === 'VS' ? 'Feed delayed' : 'Feed delayed · Last reported score'
        : live || interrupted ? 'Latest reported event' : dateLabel(fixture.kickoff)}</span> : <span>Football fixtures</span>}
      {fixture && !standalone ? <a href={`/sports/${fixture.id}`}>View match <ArrowUpRight size={15} /></a> : fixture && <span>{fixture.result ? 'LitVM certified' : showScore || delayed ? 'ESPN event feed' : 'Prematch'}</span>}
    </div>
  </section>;
}
