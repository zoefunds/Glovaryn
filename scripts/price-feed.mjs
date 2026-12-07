const ONE = 1_000_000;
const MAX_PRICE = 100 * ONE;

// The live scoreboard uses American odds. Round down to millionths of a
// decimal multiplier so the app and contract use precisely the same price.
export function decimalPrice(value) {
  const text = String(value ?? '').trim().replace('−', '-').toUpperCase();
  if (text === 'EVEN' || text === 'EV') return 2 * ONE;
  if (!/^[-+]\d{2,5}$/.test(text)) return 0;
  const american = Number(text);
  if (Math.abs(american) < 100) return 0;
  const decimal = ONE + Math.floor(american > 0 ? american * ONE / 100 : 100 * ONE / -american);
  return decimal >= 1_010_000 && decimal <= MAX_PRICE ? decimal : 0;
}

function halfGoal(code, prefix) {
  if (typeof code !== 'string' || !new RegExp(`^${prefix}[0-4]\\.5$`, 'i').test(code)) return 0;
  return Number(code.slice(1, 2)) + 1;
}

function goalTail(mean, minimum) {
  let probability = Math.exp(-mean);
  let cumulative = probability;
  for (let goals = 1; goals < minimum; ++goals) {
    probability *= mean / goals;
    cumulative += probability;
  }
  return 1 - cumulative;
}

function inferTotal(line, over, under) {
  const margin = ONE / over + ONE / under;
  if (!(margin >= .98 && margin <= 1.25)) return null;
  const fairOver = (ONE / over) / margin;
  let low = .05;
  let high = 10;
  for (let i = 0; i < 40; ++i) {
    const middle = (low + high) / 2;
    if (goalTail(middle, line) < fairOver) low = middle;
    else high = middle;
  }
  return { mean: (low + high) / 2, margin: Math.max(1, margin) };
}

function fillAlternateTotals(offers, line, over, under) {
  const total = inferTotal(line, over, under);
  if (!total) return;
  for (let item = 1; item <= 5; ++item) {
    if (item === line) continue;
    const p = goalTail(total.mean, item);
    const highPrice = Math.floor(ONE / (total.margin * p));
    const lowPrice = Math.floor(ONE / (total.margin * (1 - p)));
    if (highPrice < 1_010_000 || highPrice > MAX_PRICE || lowPrice < 1_010_000 || lowPrice > MAX_PRICE) continue;
    offers.set(200 + item, highPrice);
    offers.set(210 + item, lowPrice);
  }
}

function decisiveHomeShare(homeMean, awayMean) {
  let home = Math.exp(-homeMean);
  let win = 0;
  let tie = 0;
  for (let h = 0; h < 17; ++h) {
    let away = Math.exp(-awayMean);
    for (let a = 0; a <= h; ++a) {
      if (h > a) win += home * away;
      else tie += home * away;
      away *= awayMean / (a + 1);
    }
    home *= homeMean / (h + 1);
  }
  return win / (1 - tie);
}

export function inferGoalModel(offers) {
  const prices = new Map(offers.map(offer => [offer.selection, offer.price]));
  const home = prices.get(100);
  const away = prices.get(102);
  if (!home || !away || !prices.has(101)) return null;
  for (const line of [3, 2, 4, 1, 5]) {
    const total = inferTotal(line, prices.get(200 + line), prices.get(210 + line));
    if (!total || total.mean <= .1 || total.mean > 8) continue;
    const target = away / (home + away);
    let low = .05;
    let high = total.mean - .05;
    for (let i = 0; i < 26; ++i) {
      const mean = (low + high) / 2;
      if (decisiveHomeShare(mean, total.mean - mean) < target) low = mean;
      else high = mean;
    }
    const combined = Math.round(total.mean * 1000);
    const estimatedHome = Math.round((low + high) * 500);
    return { home: estimatedHome, away: combined - estimatedHome };
  }
  return null;
}

export function addModeledMarkets(listedOffers, model) {
  const offers = new Map(listedOffers.map(offer => [offer.selection, offer.price]));
  const resultWeights = [100, 101, 102].map(code => ONE / offers.get(code));
  const resultTotal = resultWeights.reduce((sum, weight) => sum + weight, 0);
  function add(code, probability) {
    if (offers.has(code)) return;
    const price = Math.floor(925_000 / probability);
    if (price >= 1_010_000 && price <= MAX_PRICE) offers.set(code, price);
  }
  resultWeights.forEach((weight, index) => add(500 + index, 1 - weight / resultTotal));
  const home = model.home / 1000;
  const away = model.away / 1000;
  const bothScore = (1 - Math.exp(-home)) * (1 - Math.exp(-away));
  add(300, bothScore);
  add(301, 1 - bothScore);

  for (const [family, mean] of [[600, home], [700, away]]) {
    for (let line = 1; line <= 3; ++line) {
      const over = goalTail(mean, line);
      add(family + line, over);
      add(family + 10 + line, 1 - over);
    }
  }

  let homeProbability = Math.exp(-home);
  const scorePrices = [];
  for (let h = 0; h <= 6; ++h) {
    let awayProbability = Math.exp(-away);
    for (let a = 0; a <= 6; ++a) {
      const selection = 400 + h * 10 + a;
      const price = Math.floor(925_000 / (homeProbability * awayProbability));
      if (!offers.has(selection) && price >= 1_010_000 && price <= MAX_PRICE) scorePrices.push({ selection, price });
      awayProbability *= away / (a + 1);
    }
    homeProbability *= home / (h + 1);
  }
  for (const score of scorePrices.sort((first, next) => first.price - next.price).slice(0, 64 - offers.size)) {
    offers.set(score.selection, score.price);
  }
  return [...offers].sort(([first], [next]) => first - next).map(([selection, price]) => ({ selection, price }));
}

function modeledPeriodOffers(means, offset, extended) {
  const scale = 925_000;
  const distribution = mean => {
    const weights = [Math.exp(-mean)];
    for (let score = 1; score <= 16; ++score) weights.push(weights[score - 1] * mean / score);
    return weights;
  };
  const outcomes = [0, 0, 0];
  const home = distribution(means[0]);
  const away = distribution(means[1]);
  for (let h = 0; h < home.length; ++h) {
    for (let a = 0; a < away.length; ++a) outcomes[h > a ? 0 : h === a ? 1 : 2] += home[h] * away[a];
  }
  const total = outcomes.reduce((sum, probability) => sum + probability, 0);
  const markets = [];
  function add(selection, probability) {
    const price = Math.floor(scale / probability);
    if (price >= 1_010_000 && price <= MAX_PRICE) markets.push({ selection: selection + offset, price });
  }
  outcomes.forEach((probability, side) => add(100 + side, probability / total));
  for (let line = 1; line <= 3; ++line) {
    const over = goalTail(means[0] + means[1], line);
    add(200 + line, over);
    add(210 + line, 1 - over);
  }
  if (extended) {
    const bothScore = (1 - home[0]) * (1 - away[0]);
    add(300, bothScore);
    add(301, 1 - bothScore);
    outcomes.forEach((probability, side) => add(500 + side, 1 - probability / total));
  }
  return markets;
}

export function addPeriodMarkets(offers, model, bothHalves = false) {
  const means = [model.home, model.away];
  const first = means.map(mean => Math.floor(mean * 45 / 100));
  const markets = modeledPeriodOffers(first.map(mean => mean / 1000), 700, bothHalves);
  if (bothHalves) markets.push(...modeledPeriodOffers(means.map((mean, index) => (mean - first[index]) / 1000), 1400, true));
  const supported = offers.filter(offer => offer.selection < 400 || offer.selection >= 500);
  const scores = offers.filter(offer => offer.selection >= 400 && offer.selection < 500).sort((a, b) => a.price - b.price);
  const added = markets.slice(0, Math.max(0, 64 - supported.length));
  return [...supported, ...added, ...scores.slice(0, Math.max(0, 64 - supported.length - added.length))].sort((a, b) => a.selection - b.selection);
}

export function readListedOdds(items, { currentOnly = false, requireThreeWay = false } = {}) {
  if (!Array.isArray(items)) return [];
  const latest = side => side?.close ?? (currentOnly ? undefined : side?.open);
  const moneylinePrice = side => decimalPrice(side?.close?.odds ?? (currentOnly ? undefined : side?.open?.odds));
  for (const odds of items) {
    if (!odds?.provider?.id) continue;
    const offered = new Map();
    const home = moneylinePrice(odds.moneyline?.home);
    const draw = moneylinePrice(odds.moneyline?.draw) || moneylinePrice(odds.drawOdds);
    const away = moneylinePrice(odds.moneyline?.away);
    if (requireThreeWay && !(home && draw && away)) continue;
    if (home && draw && away) {
      offered.set(100, home);
      offered.set(101, draw);
      offered.set(102, away);
    }
    const over = latest(odds.total?.over);
    const under = latest(odds.total?.under);
    const line = halfGoal(over?.line, 'o');
    if (line && line === halfGoal(under?.line, 'u')) {
      const high = decimalPrice(over.odds);
      const low = decimalPrice(under.odds);
      if (high && low) {
        offered.set(200 + line, high);
        offered.set(210 + line, low);
        fillAlternateTotals(offered, line, high, low);
      }
    }
    const homeHandicap = latest(odds.pointSpread?.home);
    const awayHandicap = latest(odds.pointSpread?.away);
    if (Number(homeHandicap?.line) === -0.5 && Number(awayHandicap?.line) === 0.5) {
      const value = decimalPrice(awayHandicap.odds);
      if (value) offered.set(500, value);
    }
    if (Number(awayHandicap?.line) === -0.5 && Number(homeHandicap?.line) === 0.5) {
      const value = decimalPrice(homeHandicap.odds);
      if (value) offered.set(502, value);
    }
    if (offered.size) {
      return [...offered].sort(([a], [b]) => a - b).map(([selection, price]) => ({ selection, price }));
    }
  }
  return [];
}
