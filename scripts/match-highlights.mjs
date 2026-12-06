function highlightEvents(keyEvents, commentary, limit) {
  // Commentary can repeat a play (for example a foul and its free kick).
  const plays = new Map();
  const recent = Array.isArray(commentary) ? commentary.slice(-limit * 2).map(item => item?.play) : [];
  const key = Array.isArray(keyEvents) ? keyEvents.slice(-limit) : [];
  for (const play of [...recent, ...key]) {
    if (typeof play?.id !== 'string' || typeof play.type?.text !== 'string') continue;
    plays.set(play.id, { ...plays.get(play.id), ...play });
  }
  return [...plays.values()].sort((left, right) => {
    const a = Date.parse(left.wallclock);
    const b = Date.parse(right.wallclock);
    return Number.isFinite(a) && Number.isFinite(b) ? a - b : (left.clock?.value ?? 0) - (right.clock?.value ?? 0);
  }).slice(-limit).map(play => ({
    id: play.id,
    type: { text: play.type.text, type: play.type.type },
    shortText: play.shortText,
    clock: play.clock,
    team: play.team && { id: play.team.id, displayName: play.team.displayName },
    players: Array.isArray(play.participants) ? play.participants.slice(0, 3)
      .map(person => person?.athlete?.displayName).filter(name => typeof name === 'string') : [],
    fieldPositionX: play.fieldPositionX,
    fieldPositionY: play.fieldPositionY,
    fieldPosition2X: play.fieldPosition2X,
    fieldPosition2Y: play.fieldPosition2Y,
    shootout: play.shootout === true,
    ownGoal: play.ownGoal === true,
  }));
}

export const archiveDay = timestamp => new Date(Number(timestamp) * 1000).toISOString().slice(0, 10).replaceAll('-', '');

export async function fetchHighlights(league, event, limit = 24, fetcher = fetch) {
  const upstream = await fetcher(`https://site.api.espn.com/apis/site/v2/sports/soccer/${league}/summary?event=${event}`, {
    signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' },
  });
  if (!upstream.ok) throw new Error('Upstream feed unavailable.');
  const { header, keyEvents, commentary } = await upstream.json();
  if (String(header?.id) !== event || header?.league?.slug !== league || header.competitions?.length !== 1) {
    throw new Error('Upstream fixture identity differs.');
  }
  return { header, keyEvents: highlightEvents(keyEvents, commentary, limit) };
}
