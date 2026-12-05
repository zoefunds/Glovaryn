import { useState } from 'react';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, CircleDot, Clock3, ExternalLink, Layers3, Search, ShieldCheck, X } from 'lucide-react';
import { encodeFunctionData } from 'viem';
import { readActivity, studioExplorer } from './data';
import { useQuery } from './hooks';
import { dateLabel, duration, errorMessage, explorer, poolShare, total } from './network';
import { fixturePhase, fixturesOffers, leagues, legLabel, lookupOffer, offerGroups, readFixture, readFixtures, readFootballDecision, readOffer, sportsHub, sportSourceLink, type Fixture, type Market } from './sports-data';
import { BetTicket } from './ticket';
import { Amount, BrandMark, ClubCrest, Empty, ErrorBox, Loading, State, WalletGate, type Session } from './ui';

function Team({ name, id, away = false }: { name: string; id: number; away?: boolean }) {
  return <span className="team"><ClubCrest key={id} name={name} id={id} away={away} /><strong>{name}</strong></span>;
}

function Score({ fixture }: { fixture: Fixture }) {
  return <span className="score-pair" aria-label={fixture.result === 1 ? `Final score ${fixture.homeGoals} to ${fixture.awayGoals}` : 'Versus'}>{fixture.result === 1 ? `${fixture.homeGoals} : ${fixture.awayGoals}` : 'VS'}</span>;
}

export function SportsBoard({ session }: { session: Session }) {
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [filter, setFilter] = useState('Upcoming');
  const [league, setLeague] = useState('');
  const [search, setSearch] = useState('');
  const query = useQuery(`sports-page-${page}`, () => readFixtures(page), session.refresh + retry, 60000);
  const ordered = [...query.data?.rows ?? []].sort((a, b) => a.kickoff < b.kickoff ? -1 : a.kickoff > b.kickoff ? 1 : 0);
  const open = ordered.filter(f => fixturePhase(f, session.now) === 'Open');
  const featured = open[0] ?? ordered.at(-1);
  const visible = ordered.filter(f => {
    const status = fixturePhase(f, session.now);
    return (!league || f.league === Number(league)) &&
      `${f.home} ${f.away} ${leagues[f.league].name}`.toLowerCase().includes(search.trim().toLowerCase()) &&
      (filter === 'All' || (filter === 'Upcoming' && status === 'Open') ||
        (filter === 'Final' && !!f.result) || (filter === 'Awaiting score' && !f.result && status !== 'Open'));
  });
  return <>
    <section className="hero sports-hero">
      <div className="hero-copy">
        <div className="section-label"><BrandMark /> Football sportsbook</div>
        <h1>Read the game.<br /><em>Make your play.</em></h1>
        <p>Explore match results, goal lines and same-match combinations. Every supported selection settles from the official score verified on GenLayer.</p>
        <div className="hero-actions"><a className="primary" href="#match-board" onClick={event => { event.preventDefault(); document.getElementById('match-board')?.scrollIntoView({ behavior: 'smooth' }); }}>Browse fixtures <ArrowDownRight size={17} /></a><a className="secondary" href="#/faucet">Get test funds <ArrowRight size={16} /></a></div>
      </div>
      <div className="signal-panel pitch-panel">
        <div className="signal-top"><span><CircleDot size={14} /> NEXT ON THE PITCH</span><span className="signal-source">{featured ? leagues[featured.league].name : 'Football'}</span></div>
        <div className="pitch-art" aria-hidden="true"><span className="pitch-mid" /><BrandMark className="pitch-watermark" /><span className="pitch-box left" /><span className="pitch-box right" /></div>
        <div className="pitch-center">{featured ? <><Team name={featured.home} id={featured.homeId} /><Score fixture={featured} /><Team name={featured.away} id={featured.awayId} away /></> : <p>{query.error ? 'Fixture feed unavailable' : query.data ? 'No fixtures published yet' : 'Loading fixtures…'}</p>}</div>
        <div className="signal-bottom">{featured ? <><span><Clock3 size={14} /> {dateLabel(featured.kickoff)}</span><a href={`#/sports/${featured.id}`}>View match <ArrowUpRight size={15} /></a></> : <span>Awaiting fixture listings</span>}</div>
      </div>
    </section>
    <section id="match-board" className="board" aria-labelledby="board-heading">
      <div className="section-heading"><div><h2 id="board-heading">Match board</h2><p>Choose a fixture to explore its markets or build a same-match combination.</p></div><div className="board-count"><b>{query.data?.count.toString() ?? '—'}</b> registered fixtures</div></div>
      <div className="toolbar">
        <div className="filter-tabs" aria-label="Fixture status">{['Upcoming', 'Awaiting score', 'Final', 'All'].map(item => <button type="button" key={item} className={filter === item ? 'selected' : ''} onClick={() => setFilter(item)} aria-pressed={filter === item}>{item}</button>)}</div>
        <div className="filter-inputs">
          <label className="search"><Search size={15} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a team" aria-label="Find a team on this page" /></label>
          <select aria-label="League" value={league} onChange={event => setLeague(event.target.value)}><option value="">All leagues</option>{leagues.map((item, index) => <option key={item.slug} value={index}>{item.name}</option>)}</select>
        </div>
      </div>
      {query.error ? <ErrorBox>{errorMessage(query.error)} <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {!query.data && !query.error ? <Loading /> : null}
      {query.data && !visible.length && <Empty kind="search" title="No fixtures in this view"><p>Try another league, status, or page.</p></Empty>}
      <div className="card-grid">{visible.map(fixture => <a className="market-card fixture-card" key={fixture.id} href={`#/sports/${fixture.id}`}>
        <div className="card-header"><span>{leagues[fixture.league].name}</span><State status={fixturePhase(fixture, session.now)} /></div>
        <div className="fixture-card-teams"><Team name={fixture.home} id={fixture.homeId} /><Score fixture={fixture} /><Team name={fixture.away} id={fixture.awayId} away /></div>
        <div className="card-footer"><span className="date"><Clock3 size={13} /> {dateLabel(fixture.kickoff)}</span><ArrowUpRight size={16} /></div>
      </a>)}</div>
      {query.data && (page > 0 || query.data.count > 24n) && <div className="pagination"><button className="secondary" onClick={() => setPage(page - 1)} disabled={page === 0}>Previous</button><span>Page {page + 1}</span><button className="secondary" onClick={() => setPage(page + 1)} disabled={query.data.count <= BigInt(page + 1) * 24n}>Next</button></div>}
    </section>
  </>;
}

export function FixturePage({ id, selected, session }: { id: bigint; selected?: bigint; session: Session }) {
  const query = useQuery(`fixture-${id}`, () => readFixture(id), session.refresh, 30000);
  if (!query.data && query.error) return <Empty title="Fixture unavailable" kind="warning"><p>{errorMessage(query.error)}</p><a href="#/" className="text-link">Back to match board <ArrowRight size={15} /></a></Empty>;
  if (!query.data) return <Loading count={1} />;
  return <FixtureContent key={id} fixture={query.data} selected={selected} session={session} />;
}

function FixtureContent({ fixture, selected, session }: { fixture: Fixture; selected?: bigint; session: Session }) {
  const [page, setPage] = useState(0);
  const [modeOverride, setMode] = useState<'browse' | 'combo'>();
  const [legs, setLegs] = useState<number[]>([]);
  const [homeScore, setHomeScore] = useState('1');
  const [awayScore, setAwayScore] = useState('0');
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const offers = useQuery(`offer-list-${fixture.id}-${page}`, () => fixturesOffers(fixture.id, page), session.refresh);
  const chosen = useQuery(`offer-${fixture.id}-${selected}`, async () => {
    if (selected === undefined) return;
    const offer = await readOffer(selected);
    if (offer.fixtureId !== fixture.id) throw new Error('This offer belongs to a different match.');
    return offer;
  }, session.refresh, selected === undefined ? 0 : 18000);
  const upcoming = fixturePhase(fixture, session.now) === 'Open';
  const mode = upcoming && (modeOverride ?? (selected ? 'browse' : 'combo')) === 'combo' ? 'combo' : 'browse';
  const canCreate = session.confirmed !== undefined && session.now < Number(fixture.kickoff) - 900;
  const listed = offers.data?.offers ?? [];
  const byLeg = (leg: number) => listed.find(offer => offer.legs.length === 1 && offer.legs[0] === leg);
  const extra = listed.filter(offer => offer.legs.length > 1 || !offerGroups.some(group => group.legs.includes(offer.legs[0])));
  const openTicket = (id: bigint) => {
    window.location.hash = `/sports/${fixture.id}/${id}`;
    setMode(undefined);
  };
  const check = async (selection: number[]) => {
    if (opening) return;
    setOpening(true);
    setError('');
    try {
      const sorted = [...selection].sort((a, b) => a - b);
      const prior = await lookupOffer(fixture.id, sorted);
      if (prior) return openTicket(prior);
      if (!canCreate) throw new Error('Offer creation has closed for this match.');
      if (!session.ready) return session.walletAction();
      const ok = await session.send('Open betting pool', sportsHub.address, encodeFunctionData({ abi: sportsHub.abi, functionName: 'createOffer', args: [fixture.id, sorted] }));
      if (!ok) return;
      const newId = await lookupOffer(fixture.id, sorted);
      if (!newId) throw new Error('Pool confirmed. Refresh this match to open the ticket.');
      openTicket(newId);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setOpening(false);
    }
  };
  const toggle = (leg: number) => {
    const family = Math.floor(leg / 100);
    setError('');
    if (legs.includes(leg)) return setLegs(legs.filter(value => value !== leg));
    const otherLegs = legs.filter(value => Math.floor(value / 100) !== family);
    if (otherLegs.length === 3) return setError('A same-match combination supports up to three legs.');
    setLegs([...otherLegs, leg]);
  };
  return <div className="workspace">
    <a className="breadcrumb" href="#/">Match board <ArrowRight size={14} /> {leagues[fixture.league].name}</a>
    <div className="panel fixture-title">
      <div className="section-label"><BrandMark /> {leagues[fixture.league].name}</div>
      <div className="match-heading">
        <ClubCrest key={fixture.homeId} name={fixture.home} id={fixture.homeId} />
        <h1>{fixture.home} <em>vs</em> {fixture.away}</h1>
        <ClubCrest key={fixture.awayId} name={fixture.away} id={fixture.awayId} away />
      </div>
      <div className="fixture-title-meta"><span className="date"><Clock3 size={14} /> {dateLabel(fixture.kickoff)}</span><State status={fixturePhase(fixture, session.now)} />
        {upcoming && <span className="date">Staking closes in {duration(Number(fixture.kickoff) - 300 - session.now)}</span>}
        {fixture.result === 1 && <Score fixture={fixture} />}</div>
    </div>
    <div className={`detail-grid ${selected || mode === 'combo' ? 'has-ticket' : ''}`}>
      <div className="detail-main">
        <section className="panel football-markets">
          <div className="section-heading"><div><div className="section-label"><Layers3 size={15} /> Full time</div><h2>Betting markets</h2></div>
            {upcoming && <div className="filter-tabs" role="group" aria-label="Bet mode">
              <button className={mode === 'browse' ? 'selected' : ''} aria-pressed={mode === 'browse'} onClick={() => { setMode('browse'); setError(''); }}>Single bet</button>
              <button className={mode === 'combo' ? 'selected' : ''} aria-pressed={mode === 'combo'} onClick={() => { setMode('combo'); setError(''); }}>Build combo</button>
            </div>}</div>
          {mode === 'combo' && <p className="muted">Pick two or three compatible selections from separate groups. YES pays only if every selection passes.</p>}
          {error && <ErrorBox>{error}</ErrorBox>}
          {offers.error ? <ErrorBox>{errorMessage(offers.error)}</ErrorBox> : null}
          <div className="offer-list">{offerGroups.map(group => <div key={group.title} className="offer-group">
            <h3>{group.title}</h3><div className="offer-choices">{group.legs.filter(leg => upcoming || byLeg(leg)).map(leg => {
              const offer = byLeg(leg);
              const share = offer ? poolShare(offer) : null;
              const groupFilled = legs.some(selectedLeg => Math.floor(selectedLeg / 100) === Math.floor(leg / 100));
              const atLimit = mode === 'combo' && legs.length === 3 && !groupFilled;
              const hint = mode === 'combo'
                ? legs.includes(leg) ? 'Added' : atLimit ? 'Ticket full' : 'Add leg'
                : offer ? share === null ? 'No stakes' : `${share}% YES pool` : offers.data ? 'Open pool' : 'Loading pool';
              return <button type="button" className={(mode === 'combo' ? legs.includes(leg) : selected !== undefined && selected === offer?.id) ? 'offer-choice chosen' : 'offer-choice'} key={leg} aria-pressed={mode === 'combo' ? legs.includes(leg) : selected !== undefined && selected === offer?.id} title={atLimit ? 'Remove a leg to add this market group.' : undefined} disabled={atLimit || opening || (mode !== 'combo' && !offer && (!offers.data || !canCreate))}
                onClick={() => mode === 'combo' ? toggle(leg) : offer ? openTicket(offer.id) : void check([leg])}>
                <span>{legLabel(leg, fixture)}</span><small>{hint}</small>
              </button>;
            })}</div>
          </div>)}</div>
          {mode === 'browse' && upcoming && <div className="offer-group exact-score"><h3>Correct score</h3><div><label>{fixture.home}<select value={homeScore} onChange={e => setHomeScore(e.target.value)}>{[0, 1, 2, 3, 4, 5, 6].map(x => <option key={x}>{x}</option>)}</select></label><label>{fixture.away}<select value={awayScore} onChange={e => setAwayScore(e.target.value)}>{[0, 1, 2, 3, 4, 5, 6].map(x => <option key={x}>{x}</option>)}</select></label><button className="secondary" disabled={opening} onClick={() => check([400 + Number(homeScore) * 10 + Number(awayScore)])}>Open ticket <ArrowUpRight size={14} /></button></div></div>}
          {!!extra.length && <div className="offer-group"><h3>Score & combination pools</h3><div className="offer-choices">{extra.map(offer => <button key={offer.id} className="offer-choice" onClick={() => openTicket(offer.id)}><span>{offer.legs.map(leg => legLabel(leg, fixture)).join(' + ')}</span><small><Amount value={total(offer)} /></small></button>)}</div></div>}
          {offers.data && offers.data.count > 28n && <div className="pagination"><button className="secondary" onClick={() => setPage(page - 1)} disabled={page === 0}>Previous</button><span>Page {page + 1}</span><button className="secondary" onClick={() => setPage(page + 1)} disabled={offers.data.count <= BigInt(page + 1) * 28n}>Next</button></div>}
        </section>
        <Settlement fixture={fixture} session={session} />
        {chosen.data && <ActivityFeed market={chosen.data} session={session} />}
      </div>
      {mode === 'combo' ? <aside className="panel ticket"><div className="ticket-top"><div className="section-label"><BrandMark /> Building combo</div><span className="state">{legs.length} / 3 legs</span></div><h2>{legs.length ? `${legs.length} selections` : 'Build your ticket'}</h2>
        <div className="combo-legs">{legs.map(leg => <div key={leg}><span>{legLabel(leg, fixture)}</span><button className="icon-button" aria-label={`Remove ${legLabel(leg, fixture)}`} onClick={() => toggle(leg)}><X size={15} /></button></div>)}</div>
        {!legs.length && <p className="muted">Add selections from the match markets.</p>}
        {!session.ready && legs.length >= 2 ? <WalletGate session={session} /> : <button className="primary full" disabled={legs.length < 2 || opening || session.busy} onClick={() => check(legs)}>Open combo ticket <ArrowRight size={16} /></button>}
      </aside> : chosen.error ? <ErrorBox>{errorMessage(chosen.error)}</ErrorBox>
        : chosen.data ? <BetTicket market={chosen.data} fixture={fixture} key={`${selected}-${session.account}`} session={session} title={chosen.data.legs.map(leg => legLabel(leg, fixture)).join(' + ')} />
        : <aside className="panel ticket"><div className="section-label"><Layers3 size={16} /> Bet slip</div><h2>{selected ? 'Loading ticket…' : 'Select a market'}</h2><p className="muted">Choose a single selection or combine up to three in one pool.</p></aside>}
    </div>
  </div>;
}

function Settlement({ fixture, session }: { fixture: Fixture; session: Session }) {
  const ready = session.now >= Number(fixture.kickoff) + 7200;
  const decision = useQuery(`football-score-${fixture.id}-${ready}-${fixture.result}`, () => ready ? readFootballDecision(fixture) : Promise.resolve(null), session.refresh, ready && !fixture.result ? 60000 : 0);
  return <section className="panel evidence-panel"><div className="section-label"><ShieldCheck size={16} /> Adjudication</div><h2>Settlement</h2>
    <p>Bets use the full-time score after regulation and stoppage time. GenLayer compares the match summary and league scoreboard. A certified void refunds all stakes. An unresolved match becomes refundable after seven days.</p>
    <dl className="data-list"><div><dt>Fixture source</dt><dd><a className="text-link" href={sportSourceLink(fixture)} target="_blank" rel="noreferrer">ESPN match record <ExternalLink size={13} /></a></dd></div>
      <div><dt>GenLayer</dt><dd>{decision.error ? 'Unable to refresh score' : decision.data?.status === 1 ? `${decision.data.home}–${decision.data.away} finalized` : decision.data?.status === 2 ? 'Void finalized' : ready ? 'Waiting for finalized score' : 'Awaiting full time'}</dd></div>
      <div><dt>LitVM</dt><dd>{fixture.result === 1 ? `${fixture.homeGoals}–${fixture.awayGoals} certified` : fixture.result === 2 ? 'Void certified' : 'Awaiting settlement'}</dd></div></dl>
    {fixture.result !== 0 && <a className="text-link" href={`${studioExplorer}/tx/${fixture.resolutionTx}`} target="_blank" rel="noreferrer">View GenLayer transaction <ExternalLink size={13} /></a>}
  </section>;
}

function ActivityFeed({ market, session }: { market: Market; session: Session }) {
  const [retry, setRetry] = useState(0);
  const activity = useQuery(`stakes-${market.id}`, () => readActivity(market.id), session.refresh + retry, 45000);
  const events = activity.data?.events ?? [];
  const points = events.map((event, i) => [events.length > 1 ? i * 600 / (events.length - 1) : 0, 140 - (poolShare({ yes: event.args.yesPool, no: event.args.noPool }) ?? 0) * 1.4]);
  return <section className="panel activity-panel"><div className="section-label"><Activity size={16} /> LitVM activity</div><h2>Pool movement</h2>
    {activity.error ? <ErrorBox>Recent LitVM activity couldn’t be loaded. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
    {points.length > 1 ? <div className="chart-wrap"><div className="chart-axis"><span>100%</span><span>50%</span><span>0%</span></div>
      <svg className="chart" viewBox="0 -4 600 148" preserveAspectRatio="none" role="img" aria-label="YES share after each recorded stake">
        <polyline points={points.map(pair => pair.join(',')).join(' ')} fill="none" stroke="#b7f9cc" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg></div> : !activity.error && <p className="muted">{!activity.data ? 'Loading recent stakes…' : points.length === 1 ? 'Pool movement appears after two stakes.' : activity.data.partial ? 'No recent stakes in the available history.' : 'No stakes have been placed in this pool yet.'}</p>}
    {activity.data?.partial && <p className="muted">Activity covers the last 25,000 LiteForge blocks.</p>}
    {[...events].reverse().slice(0, 8).map(event => <div className="activity" key={`${event.transactionHash}-${event.logIndex}`}><span className={event.args.yes ? 'yes' : 'no'}>{event.args.yes ? 'YES' : 'NO'}</span><span><Amount value={event.args.amount} /></span><a href={`${explorer}/tx/${event.transactionHash}`} target="_blank" rel="noreferrer">{event.args.wallet.slice(0, 6)}…{event.args.wallet.slice(-4)} <ExternalLink size={12} /></a></div>)}
  </section>;
}
