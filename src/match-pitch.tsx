import { useState } from 'react';
import { ArrowUpRight, CircleDot, Clock3 } from 'lucide-react';
import { dateLabel } from './network';
import { leagues, matchPath, type Fixture } from './sports-data';
import type { useMatchTracker } from './live-match';
import { canReplay, PitchReplay } from './pitch-replay';
import { BrandMark, ClubCrest } from './ui';

export function MatchPitch({ fixture, tracker, error, standalone }: {
  fixture?: Fixture; tracker: ReturnType<typeof useMatchTracker>; error?: boolean; standalone?: boolean;
}) {
  const [replay, setReplay] = useState<{ id: string; count: number }>();
  const { match: current, delayed } = tracker;
  const live = current?.state === 'in';
  const final = fixture?.result === 1 || current?.state === 'post';
  const interrupted = current?.state === 'void' || current?.state === 'paused';
  const showScore = live || final || interrupted;
  const home = fixture?.result === 1 ? fixture.homeGoals : current?.home;
  const away = fixture?.result === 1 ? fixture.awayGoals : current?.away;
  const score = showScore && home !== undefined && away !== undefined ? `${home} : ${away}` : 'VS';
  const clock = final ? 'Full time' : fixture?.result === 2 ? 'Void' : live || interrupted ? current?.clock || 'Live'
    : delayed ? 'Awaiting feed' : 'Kickoff';
  const events = current?.events ?? [];
  const activeReplay = replay && events.find(event => event.id === replay.id);
  const event = activeReplay || current?.event;
  const commentary = Boolean(standalone && fixture && showScore);
  const field = <div className="pitch-art" aria-hidden="true"><span className="pitch-mid" /><BrandMark className="pitch-watermark" /><span className="pitch-box left" /><span className="pitch-box right" /></div>;
  const trackerPanel = <section className={`signal-panel match-pitch ${standalone ? 'standalone' : ''}`} aria-label="Match tracker">
    <div className="signal-top"><span><CircleDot size={14} /> {live && !delayed ? 'LIVE MATCH TRACKER' : showScore || delayed || fixture?.result === 2 ? 'MATCH TRACKER' : standalone ? 'MATCH PREVIEW' : 'FEATURED MATCH'}</span><span className="signal-source">{fixture ? leagues[fixture.league].name : 'Football'}</span></div>
    <div className={`pitch-stage ${commentary ? 'has-commentary' : ''}`}>
      {!commentary && field}
      {fixture ? <div className="pitch-scoreboard">
        <div className="pitch-club"><ClubCrest key={fixture.homeId} id={fixture.homeId} name={fixture.home} /><strong>{fixture.home}</strong></div>
        <div className="pitch-score"><strong>{score}</strong><span>{clock}</span></div>
        <div className="pitch-club"><ClubCrest key={fixture.awayId} id={fixture.awayId} name={fixture.away} away /><strong>{fixture.away}</strong></div>
      </div> : <p className="pitch-empty">{error ? 'Fixture feed unavailable' : 'Awaiting match fixtures'}</p>}
      {commentary ? <div className="pitch-play-surface">
        {field}
        {event && <PitchReplay event={event} key={`${event.id}-${replay?.count ?? 0}`} />}
        {event && <div className="incident-caption" role="status"><span>{event.clock}</span><strong>{event.title}</strong></div>}
      </div> : event && showScore && <div className="incident-caption" role="status"><span>{event.clock}</span><strong>{event.title}</strong></div>}
    </div>
    <div className="signal-bottom">
      {fixture ? <span><Clock3 size={14} /> {delayed ? score === 'VS' ? 'Feed delayed' : 'Feed delayed · Last reported score'
        : live || interrupted ? 'Latest reported event' : dateLabel(fixture.kickoff)}</span> : <span>Football fixtures</span>}
      {fixture && !standalone ? <a href={matchPath(fixture.id)}>View match <ArrowUpRight size={15} /></a> : fixture && <span>{current?.archived ? 'Saved highlights' : fixture.result ? 'LitVM certified' : showScore || delayed ? 'ESPN event feed' : 'Prematch'}</span>}
    </div>
  </section>;
  if (!commentary) return trackerPanel;
  return <div className="live-match-layout"><div className="live-match-grid">
    {trackerPanel}
    <aside className="panel match-commentary" aria-label="Match highlights">
      <div className="match-commentary-heading"><h2>{live && !current?.halftime && !delayed ? 'Live highlights' : 'Match highlights'}</h2>
        {activeReplay && <button className="link-button" type="button" onClick={() => setReplay(undefined)}>Latest</button>}
      </div>
      {events.length ? <ol className="match-commentary-list">
        {events.map(highlight => {
          const content = <><time>{highlight.clock}</time><span><strong>{highlight.title}</strong>
            {highlight.description !== highlight.title && <small>{highlight.description}</small>}</span></>;
          return <li key={highlight.id} data-kind={highlight.kind} data-side={highlight.side ?? undefined}>
            {canReplay(highlight) ? <button type="button" aria-pressed={event?.id === highlight.id}
              onClick={() => setReplay(previous => ({ id: highlight.id, count: (previous?.count ?? 0) + 1 }))}>
              {content}<span className="highlight-replay" aria-label="Replay">↗</span>
            </button> : <div>{content}</div>}
          </li>;
        })}
      </ol> : <p className="muted">{delayed ? 'Waiting for the match feed.' : 'Highlights appear as the feed reports them.'}</p>}
    </aside>
  </div></div>;
}
