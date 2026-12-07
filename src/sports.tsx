import { useMemo, useState } from 'react';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, CircleDot, Clock3, ExternalLink, Layers3, Search, ShieldCheck } from 'lucide-react';
import { readActivity, studioExplorer } from './data';
import { useQuery } from './hooks';
import { dateLabel, duration, errorMessage, explorer, poolShare, total } from './network';
import { fixturePhase, leagues, legLabel, matchPath, readCertificationDelay, readFixture, readFixtures, readFootballDecision, readOffer, sportSourceLink, sportsHub, type Fixture, type Market } from './sports-data';
import { BetTicket } from './ticket';
import { bothHalvesAvailable, decimalOdds, firstHalfMarketsAvailable, fixturePrices, inPlaySportsbook, liveFixturePrices, readHalfTimeResult, readMarketOffers, selectionKey, supportsInPlay, type Selection } from './book-data';
import { normalizePeriodSelection, selectionPeriod } from './football-periods';
import { useSlip } from './betslip';
import { MatchPitch } from './match-pitch';
import { useMatchTracker } from './live-match';
import { OddsHistory } from './odds-history';
import { readSettlementReceipt } from './settlement-receipts';
import { Amount, BrandMark, ClubCrest, Empty, ErrorBox, Loading, State, type Session } from './ui';
import { activeCompetitionCount } from '../shared/football-competitions.mjs';

function Team({ name, id, away = false }: { name: string; id: number; away?: boolean }) {
  return <span className="team"><ClubCrest key={id} name={name} id={id} away={away} /><strong>{name}</strong></span>;
}

function Score({ fixture, live }: { fixture: Fixture; live?: { home: number; away: number } }) {
  const score = live ?? (fixture.result === 1 ? { home: fixture.homeGoals, away: fixture.awayGoals } : undefined);
  return <span className="score-pair" aria-label={score ? `${live ? 'Live' : 'Final'} score ${score.home} to ${score.away}` : 'Versus'}>{score ? `${score.home} : ${score.away}` : 'VS'}</span>;
}


const resultNames = ['Home', 'Draw', 'Away'];
const resultShort = ['1', 'X', '2'];
const boardPageSize = 24;
const fixtureWindow = 192;
const boardDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const utcDay = (kickoff: bigint) => new Date(Number(kickoff) * 1000).toISOString().slice(0, 10);
const searchText = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const fixtureFilters = inPlaySportsbook ? ['Upcoming', 'In play', 'Awaiting score', 'Final', 'All'] : ['Upcoming', 'Awaiting score', 'Final', 'All'];
const inPlayWindow = (fixture: Fixture, now: number) => Boolean(inPlaySportsbook && !fixture.result &&
  now >= Number(fixture.kickoff) && now < Number(fixture.kickoff) + 7200);
const fixtureTabs = [
  { label: 'Popular', families: [1, 2, 3, 5] },
  { label: 'First half', families: [8, 9, 10, 11, 12, 13, 14] },
  { label: 'Second half', families: [15, 16, 17, 18, 19, 20, 21] },
  { label: 'Team goals', families: [6, 7] },
  { label: 'Correct score', families: [4] },
];

function pickedOffer(fixture: Fixture, selection: number, price: number, inPlay = false): Selection {
  return {
    fixtureId: fixture.id.toString(), selection, price,
    label: legLabel(selection, fixture),
    match: `${fixture.home} vs ${fixture.away}`,
    kickoff: Number(fixture.kickoff),
    live: inPlay ? true : undefined,
  };
}

export function SportsBoard({ session }: { session: Session }) {
  const [pageIndex, setPage] = useState(0);
  const [limit, setLimit] = useState(fixtureWindow);
  const [retry, setRetry] = useState(0);
  const [filter, setFilter] = useState('Upcoming');
  const [league, setLeague] = useState('');
  const [day, setDay] = useState('');
  const [search, setSearch] = useState('');
  const slip = useSlip();
  const query = useQuery(`sports-window-${limit}`, () => readFixtures(limit), session.refresh + retry, 60000);
  const ordered = useMemo(() => [...query.data?.rows ?? []]
    .sort((a, b) => Number(a.kickoff - b.kickoff))
    .map(fixture => ({ fixture, day: utcDay(fixture.kickoff), search: searchText(`${fixture.home} vs ${fixture.away} ${leagues[fixture.league].name}`) })), [query.data]);
  const open = ordered.find(({ fixture }) => fixturePhase(fixture, session.now) === 'Open');
  const playing = ordered.find(({ fixture }) => !fixture.result && session.now >= Number(fixture.kickoff) &&
    session.now < Number(fixture.kickoff) + 3 * 3600);
  const featured = playing?.fixture ?? open?.fixture ?? ordered.at(-1)?.fixture;
  const tracker = useMatchTracker(featured, session.now);
  const terms = searchText(search.trim()).split(/\s+/);
  const matches = ordered.filter(({ fixture: f, day: fixtureDay, search: name }) => {
    const status = fixturePhase(f, session.now);
    return (!league || f.league === Number(league)) && (!day || fixtureDay === day) && terms.every(term => name.includes(term)) &&
      (filter === 'All' || (filter === 'Upcoming' && status === 'Open') || (filter === 'Final' && !!f.result) ||
        (filter === 'In play' && inPlayWindow(f, session.now)) ||
        (filter === 'Awaiting score' && !f.result && session.now >= Number(f.kickoff)));
  });
  if (filter === 'Final') matches.reverse();
  const days = [...new Set([...ordered.map(row => row.day), ...(day ? [day] : [])])].sort();
  const visibleLeagues = new Set(ordered.map(({ fixture }) => fixture.league));
  const pageCount = Math.max(1, Math.ceil(matches.length / boardPageSize));
  const page = Math.min(pageIndex, pageCount - 1);
  const visible = matches.slice(page * boardPageSize, (page + 1) * boardPageSize);
  const pricedIds = visible.filter(({ fixture }) => fixturePhase(fixture, session.now) === 'Open').map(({ fixture }) => fixture.id);
  const prices = useQuery(`board-odds-${slip.kind}-${pricedIds.join(',')}`, async () => {
    const odds = pricedIds.length ? await fixturePrices(pricedIds, slip.kind) : [];
    return new Map(pricedIds.map((id, index) => [id, odds[index]]));
  }, session.refresh + retry, pricedIds.length ? 60000 : 0);
  const liveIds = supportsInPlay(slip.kind) && (filter === 'In play' || filter === 'All')
    ? visible.filter(({ fixture }) => inPlayWindow(fixture, session.now)).map(({ fixture }) => fixture.id) : [];
  const livePrices = useQuery(`board-live-${slip.kind}-${liveIds.join(',')}`, () => liveIds.length ? liveFixturePrices(liveIds, slip.kind) : Promise.resolve(undefined),
    session.refresh + retry, liveIds.length ? 10000 : 0);
  const hasOlder = query.data && query.data.count > BigInt(query.data.rows.length);
  return <>
    <section className="hero sports-hero">
      <div className="hero-copy">
        <div className="section-label"><BrandMark /> Football sportsbook</div>
        <h1>Read the game.<br /><em>Make your play.</em></h1>
        <p>Tap the odds to add a selection. Place Singles, build a Multiple, or split one zUSDC stake across System combinations.</p>
        <div className="hero-actions"><a className="primary" href="#match-board" onClick={event => { event.preventDefault(); document.getElementById('match-board')?.scrollIntoView({ behavior: 'smooth' }); }}>Browse fixtures <ArrowDownRight size={17} /></a><a className="secondary" href="/faucet">Get test funds <ArrowRight size={16} /></a></div>
      </div>
      <MatchPitch fixture={featured} tracker={tracker} error={Boolean(query.error)} />
    </section>
    <section id="match-board" className="board" aria-labelledby="board-heading">
      <div className="section-heading"><div><h2 id="board-heading">Match board</h2><p>Bet on the full-time result or open a fixture to see goal lines and other available markets.</p></div>{query.data && <div className="board-count"><b>{query.data.count.toString()}</b> registered fixtures</div>}</div>
      <div className="toolbar">
        <div className="filter-tabs" role="group" aria-label="Fixture status">{fixtureFilters.map(item => <button type="button" key={item} className={filter === item ? 'selected' : ''} onClick={() => { setFilter(item); setPage(0); }} aria-pressed={filter === item}>{item}</button>)}</div>
        <div className="filter-inputs">
          <label className="search"><Search size={15} /><input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} placeholder="Find a team" aria-label="Find a team" /></label>
          <select aria-label="League" value={league} onChange={event => { setLeague(event.target.value); setPage(0); }}><option value="">All leagues</option>{leagues.map((item, index) =>
            (index < activeCompetitionCount || visibleLeagues.has(index)) && <option key={item.slug} value={index}>{item.name}</option>)}</select>
          <select aria-label="Kickoff date (UTC)" value={day} onChange={event => { setDay(event.target.value); setPage(0); }}><option value="">All dates</option>
            {days.map(date => <option key={date} value={date}>{boardDate.format(new Date(date))}</option>)}
          </select>
        </div>
      </div>
      {query.error ? <ErrorBox>{errorMessage(query.error)} <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {prices.error ? <ErrorBox>Couldn’t load prices for these matches. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {livePrices.error ? <ErrorBox>Couldn’t load in-play prices. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
      {!query.data && !query.error ? <Loading /> : null}
      {query.data && !matches.length && <Empty kind="search" title="No matching fixtures"><p>Try another team, league, date, or status.</p></Empty>}
      <div className="card-grid">{visible.map(({ fixture }) => {
        const live = livePrices.error ? undefined : livePrices.data?.get(fixture.id);
        const inPlay = inPlayWindow(fixture, session.now);
        const activeQuote = inPlay && live?.open && live.until > session.now ? live : undefined;
        const status = inPlay ? activeQuote ? 'In play' : 'Check in-play markets' : fixturePhase(fixture, session.now);
        const odds = activeQuote?.prices ?? (prices.error ? undefined : prices.data?.get(fixture.id)) ?? [0, 0, 0];
        return <article className="market-card fixture-card" key={fixture.id}>
          <div className="card-header"><span>{leagues[fixture.league].name}</span><State status={status} /></div>
          <a className="fixture-card-teams" href={matchPath(fixture.id)} aria-label={`${fixture.home} vs ${fixture.away} markets`}>
            <Team name={fixture.home} id={fixture.homeId} /><Score fixture={fixture} live={activeQuote} /><Team name={fixture.away} id={fixture.awayId} away />
          </a>
          {(status === 'Open' || activeQuote) && <div className="match-odds" aria-label={activeQuote ? 'In-play full-time result' : 'Full-time result'}>{odds.map((price, index) => {
            const pick = pickedOffer(fixture, 100 + index, price, Boolean(activeQuote));
            const active = slip.picks.some(old => selectionKey(old) === selectionKey(pick));
            return <button className={active ? 'odd chosen' : 'odd'} key={resultShort[index]} disabled={price === 0}
              aria-label={`${fixture.home} vs ${fixture.away} ${resultNames[index]} ${price ? decimalOdds(price) : 'unpriced'}`}
              aria-pressed={active} onClick={() => slip.toggle(pick)}>
              <span>{resultShort[index]}</span><strong>{price ? decimalOdds(price) : 'N/A'}</strong>
            </button>;
          })}</div>}
          <a className="card-footer" href={matchPath(fixture.id)}><span className="date"><Clock3 size={13} /> {activeQuote ? `${Math.floor(activeQuote.elapsed / 60)}′` : dateLabel(fixture.kickoff)}</span><span className="card-market-link">Markets <ArrowUpRight size={15} /></span></a>
        </article>;
      })}</div>
      {pageCount > 1 && <div className="pagination"><button className="secondary" onClick={() => setPage(page - 1)} disabled={page === 0}>Previous</button><span>Page {page + 1} of {pageCount}</span><button className="secondary" onClick={() => setPage(page + 1)} disabled={page + 1 >= pageCount}>Next</button></div>}
      {hasOlder && <div className="pagination"><span>{ordered.length} fixtures searched</span><button className="secondary" onClick={() => { setLimit(limit + fixtureWindow); setPage(0); }}>Include older fixtures</button></div>}
    </section>
  </>;
}

export function FixturePage({ id, selected, session }: { id: bigint; selected?: bigint; session: Session }) {
  const query = useQuery(`fixture-${id}`, () => readFixture(id), session.refresh, 30000);
  if (!query.data && query.error) return <Empty title="Fixture unavailable" kind="warning"><p>{errorMessage(query.error)}</p><a href="/" className="text-link">Back to match board <ArrowRight size={15} /></a></Empty>;
  if (!query.data) return <Loading count={1} />;
  return <FixtureContent key={id} fixture={query.data} selected={selected} session={session} />;
}

function FixtureContent({ fixture, selected, session }: { fixture: Fixture; selected?: bigint; session: Session }) {
  const [retry, setRetry] = useState(0);
  const [marketTab, setMarketTab] = useState('Popular');
  const slip = useSlip();
  const tracker = useMatchTracker(fixture, session.now, true);
  const matchPhase = tracker.match?.state;
  const upcoming = fixturePhase(fixture, session.now) === 'Open';
  const inPlay = inPlayWindow(fixture, session.now) && (matchPhase === undefined || matchPhase === 'in');
  const earlierEdit = inPlay && !supportsInPlay(slip.kind);
  const offers = useQuery(`listed-odds-${slip.kind}-${inPlay}-${fixture.id}`, () => earlierEdit ? Promise.resolve(undefined) : readMarketOffers(fixture.id, slip.kind, inPlay), session.refresh + retry,
    inPlay && !earlierEdit ? 8000 : upcoming ? 30000 : 0);
  const live = offers.data?.live;
  const canBet = inPlay ? Boolean(live?.open && live.until > session.now)
    : upcoming && (matchPhase === undefined || matchPhase === 'pre');
  const marketStatus = inPlay ? canBet ? 'In play' : 'Waiting for in-play odds'
    : matchPhase === 'in' ? 'Match in progress' : matchPhase === 'paused' ? 'Match paused'
      : matchPhase === 'void' ? 'Awaiting void confirmation' : fixturePhase(fixture, session.now);
  const legacy = useQuery(`legacy-${fixture.id}-${selected}`, async () => {
    if (selected === undefined) return;
    const offer = await readOffer(selected);
    if (offer.fixtureId !== fixture.id) throw new Error('This legacy pool belongs to a different match.');
    return offer;
  }, session.refresh, selected !== undefined ? 18000 : 0);
  const groups = new Map<number, { family: number; line?: number; prices: { selection: number; price: number }[] }>();
  (offers.data?.offers ?? []).forEach(offer => {
    const family = Math.floor(offer.selection / 100);
    const baseFamily = Math.floor(normalizePeriodSelection(offer.selection) / 100);
    const line = [2, 6, 7].includes(baseFamily) ? offer.selection % 10 - 0.5 : undefined;
    const key = family * 100 + (line === undefined ? 0 : line + 0.5);
    const group = groups.get(key) ?? { family, line, prices: [] };
    group.prices.push(offer);
    groups.set(key, group);
  });
  const titles = ['Full-time result', 'Over / Under', 'Both teams to score', 'Correct score', 'Double chance', 'Home goals', 'Away goals'];
  const periodTitles: Record<number, string> = { 8: 'Half-time result', 9: 'First-half goals', 15: 'Second-half result', 16: 'Second-half goals' };
  const families = new Set([...groups.values()].map(group => group.family));
  const availableTabs = fixtureTabs.filter(tab => tab.families.some(family => families.has(family)));
  const activeTab = availableTabs.find(tab => tab.label === marketTab) ?? availableTabs[0];
  const hasPeriodMarkets = offers.data?.offers.some(({ selection }) => selectionPeriod(selection) !== 0) ?? false;
  return <div className="workspace">
    <a className="breadcrumb" href="/">Match board <ArrowRight size={14} /> {leagues[fixture.league].name}</a>
    <div className="panel fixture-title">
      <div className="section-label"><BrandMark /> {leagues[fixture.league].name}</div>
      <div className="match-heading"><ClubCrest key={fixture.homeId} name={fixture.home} id={fixture.homeId} />
        <h1>{fixture.home} <em>vs</em> {fixture.away}</h1><ClubCrest key={fixture.awayId} name={fixture.away} id={fixture.awayId} away /></div>
      <div className="fixture-title-meta"><span className="date"><Clock3 size={14} /> {dateLabel(fixture.kickoff)}</span><State status={marketStatus} />
        {upcoming && <span className="date">Odds close in {duration(Number(fixture.kickoff) - 300 - session.now)}</span>}
        {fixture.result === 1 && <Score fixture={fixture} />}</div>
    </div>
    <div className={legacy.data ? 'detail-grid has-ticket' : 'fixed-odds-layout'}>
      <div className="detail-main">
        <section className="panel football-markets">
          <div className="section-heading"><div><div className="section-label">{inPlay ? 'In-play · Full time' : 'Pre-match'}</div><h2>Betting markets</h2></div>{canBet && <button className="secondary" onClick={() => slip.setOpen(true)}>Bet slip · {slip.picks.length}</button>}</div>
          {offers.error ? <ErrorBox>Couldn’t load latest odds. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
          {!earlierEdit && !offers.data && !offers.error ? <p className="muted">Loading priced selections…</p> : null}
          {offers.data && inPlay && !canBet && <p className="muted">Trading is paused until fresh in-play odds arrive.</p>}
          {offers.data && !inPlay && !groups.size && <p className="muted">There are no published odds for this match.</p>}
          {live && canBet && <p className="muted">{live.home}–{live.away} at {Math.floor(live.elapsed / 60)}′ · Modeled odds</p>}
          {earlierEdit && <p className="muted">Finish editing your earlier ticket to add in-play odds.</p>}
          {availableTabs.length > 1 && <div className="filter-tabs" role="group" aria-label="Market type">
            {availableTabs.map(tab => <button type="button" key={tab.label} aria-pressed={tab === activeTab} className={tab === activeTab ? 'selected' : ''} onClick={() => setMarketTab(tab.label)}>{tab.label}</button>)}
          </div>}
          {[...groups].filter(([, group]) => activeTab?.families.includes(group.family)).sort(([first], [next]) => first - next).map(([key, group]) => <div key={key} className="offer-group">
            <h3>{periodTitles[group.family] ?? titles[(group.family - 1) % titles.length]}{group.line !== undefined ? ` · ${group.line}` : ''}</h3><div className="offer-choices odds-choices">{group.prices.map(({ selection, price }) => {
              const pick = pickedOffer(fixture, selection, price, inPlay);
              const active = slip.picks.some(old => selectionKey(old) === selectionKey(pick));
              return <button className={active ? 'offer-choice chosen' : 'offer-choice'} aria-pressed={active} disabled={!canBet || !!offers.error}
                key={selection} onClick={() => slip.toggle(pick)}><span>{pick.label}</span><strong>{decimalOdds(price)}</strong></button>;
            })}</div>
          </div>)}
          {!inPlay && families.has(2) && <p className="muted">Glovaryn models derivative markets and same-match Multiples from the listed odds.</p>}
        </section>
        <OddsHistory id={fixture.id} book={slip.kind} key={slip.kind} />
        <MatchPitch fixture={fixture} tracker={tracker} standalone />
        <Settlement fixture={fixture} tracker={tracker} session={session} hasPeriodMarkets={hasPeriodMarkets} />
        {legacy.data && <ActivityFeed market={legacy.data} session={session} />}
      </div>
      {legacy.data ? <BetTicket market={legacy.data} fixture={fixture} key={`${selected}-${session.account}`} session={session} title={legacy.data.legs.map(leg => legLabel(leg, fixture)).join(' + ')} /> : null}
    </div>
  </div>;
}
function Settlement({ fixture, tracker, session, hasPeriodMarkets }: {
  fixture: Fixture; tracker: ReturnType<typeof useMatchTracker>; session: Session; hasPeriodMarkets: boolean;
}) {
  const [periodRetry, setPeriodRetry] = useState(0);
  const ready = session.now >= Number(fixture.kickoff) + 5400;
  const phase = tracker.match?.state;
  const providerFinal = phase === 'post' || phase === 'void';
  const checking = ready && !fixture.result && (providerFinal || !tracker.watching || tracker.delayed && !phase);
  const decision = useQuery(`football-score-${fixture.id}-${checking}`, () => checking ? readFootballDecision(fixture) : Promise.resolve(null), session.refresh, checking ? 45000 : 0);
  const checkHalfTime = firstHalfMarketsAvailable && fixture.result === 1;
  const periodDeadlinePassed = session.now >= Number(fixture.kickoff) + 604800;
  const halfTime = useQuery(`half-time-${fixture.id}-${checkHalfTime}`, async () => checkHalfTime ? await readHalfTimeResult(fixture.id) ?? null : null,
    session.refresh + periodRetry, checkHalfTime && !periodDeadlinePassed ? 60000 : 0);
  const awaitingCertification = Boolean(decision.data && !fixture.result);
  const delay = useQuery(`certification-delay-${awaitingCertification}`, () => awaitingCertification ? readCertificationDelay() : Promise.resolve(undefined), session.refresh);
  const opens = delay.data === undefined ? undefined : fixture.kickoff + delay.data;
  const litvm = fixture.result === 1 ? `${fixture.homeGoals}–${fixture.awayGoals} certified` : fixture.result === 2 ? 'Void certified'
    : opens !== undefined && Number(opens) > session.now ? `Certification opens ${dateLabel(opens)}`
      : awaitingCertification ? 'Waiting for certification' : 'Waiting for GenLayer';
  const result = fixture.result === 1 ? `${fixture.homeGoals}–${fixture.awayGoals} finalized` : fixture.result === 2 ? 'Void finalized'
    : decision.data?.status === 1 ? `${decision.data.home}–${decision.data.away} finalized` : decision.data?.status === 2 ? 'Void finalized'
      : phase === 'void' ? 'Checking reported interruption' : phase === 'post' ? 'Checking full-time result'
        : tracker.delayed && !phase ? 'Waiting for match feed' : 'Awaiting full time';
  return <section className="panel evidence-panel" aria-label="Settlement"><div className="section-label"><ShieldCheck size={16} /> Adjudication</div><h2>Settlement</h2>
    <p>Full-time bets use the regulation score including stoppage time. GenLayer compares the match summary and league scoreboard. Interruption reports are rechecked before a void is certified. An unresolved match becomes refundable after seven days.</p>
    <dl className="data-list"><div><dt>Fixture source</dt><dd><a className="text-link" href={sportSourceLink(fixture)} target="_blank" rel="noreferrer">ESPN match record <ExternalLink size={13} /></a></dd></div>
      <div><dt>GenLayer</dt><dd>{decision.error && !fixture.result ? 'Unable to refresh score' : result}</dd></div>
      <div><dt>LitVM</dt><dd>{litvm}</dd></div>
      {fixture.result !== 0 && <div><dt>LitVM receipt</dt><dd><SettlementReceipt certificate={{
        address: sportsHub.address, fixtureId: fixture.id, resolutionTx: fixture.resolutionTx, result: fixture.result,
        home: fixture.homeGoals, away: fixture.awayGoals,
      }} label="View LitVM certification" /></dd></div>}
      {checkHalfTime && hasPeriodMarkets && !halfTime.data && <div><dt>Half markets</dt><dd>
        {halfTime.error ? <button className="link-button" onClick={() => setPeriodRetry(value => value + 1)}>Retry period score lookup</button>
          : halfTime.data === undefined ? 'Checking period score…'
            : periodDeadlinePassed ? 'Unresolved half selections are void' : 'Waiting for period certification'}
      </dd></div>}
      {halfTime.data && <div><dt>Half-time score</dt><dd><a className="text-link" href={`${studioExplorer}/tx/${halfTime.data.transaction}`} target="_blank" rel="noreferrer">
        {halfTime.data.home}–{halfTime.data.away} certified <ExternalLink size={13} /></a></dd></div>}
      {halfTime.data && bothHalvesAvailable && <div><dt>Second-half score</dt><dd>
        {fixture.homeGoals - halfTime.data.home}–{fixture.awayGoals - halfTime.data.away}</dd></div>}
      {halfTime.data && <div><dt>Half-time LitVM receipt</dt><dd><SettlementReceipt certificate={{
        address: halfTime.data.address, fixtureId: fixture.id, resolutionTx: halfTime.data.transaction, regulationTx: fixture.resolutionTx,
        home: halfTime.data.home, away: halfTime.data.away,
      }} label="View first-half LitVM certification" /></dd></div>}</dl>
    {fixture.result !== 0 && <><p><a className="text-link" href="/portfolio">View payouts in My bets <ArrowRight size={13} /></a></p>
      <a className="text-link" href={`${studioExplorer}/tx/${fixture.resolutionTx}`} target="_blank" rel="noreferrer">View GenLayer transaction <ExternalLink size={13} /></a></>}
  </section>;
}

function SettlementReceipt({ certificate, label }: { certificate: Parameters<typeof readSettlementReceipt>[0]; label: string }) {
  const [retry, setRetry] = useState(0);
  const receipt = useQuery(`${certificate.address}-${certificate.fixtureId}-${certificate.resolutionTx}`,
    () => readSettlementReceipt(certificate), retry);
  if (receipt.data) return <a className="text-link" href={`${explorer}/tx/${receipt.data}`} target="_blank" rel="noreferrer">{label} <ExternalLink size={13} /></a>;
  if (receipt.error) return <button className="link-button" onClick={() => setRetry(count => count + 1)}>Retry receipt lookup</button>;
  return <span className="muted">Looking up receipt…</span>;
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
