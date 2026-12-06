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

const marketPrice = side => decimalPrice(side?.close?.odds ?? side?.open?.odds);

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

function fillAlternateTotals(offers, line, over, under) {
  const margin = ONE / over + ONE / under;
  if (!(margin >= .98 && margin <= 1.25)) return;
  const fairOver = (ONE / over) / margin;
  let low = .05;
  let high = 10;
  for (let i = 0; i < 40; ++i) {
    const middle = (low + high) / 2;
    if (goalTail(middle, line) < fairOver) low = middle;
    else high = middle;
  }
  for (let item = 1; item <= 5; ++item) {
    if (item === line) continue;
    const p = goalTail((low + high) / 2, item);
    const highPrice = Math.floor(ONE / (Math.max(1, margin) * p));
    const lowPrice = Math.floor(ONE / (Math.max(1, margin) * (1 - p)));
    if (highPrice < 1_010_000 || highPrice > MAX_PRICE || lowPrice < 1_010_000 || lowPrice > MAX_PRICE) continue;
    offers.set(200 + item, highPrice);
    offers.set(210 + item, lowPrice);
  }
}

export function readListedOdds(items) {
  if (!Array.isArray(items)) return [];
  for (const odds of items) {
    if (!odds?.provider?.id) continue;
    const offered = new Map();
    const home = marketPrice(odds.moneyline?.home);
    const draw = marketPrice(odds.moneyline?.draw) || marketPrice(odds.drawOdds);
    const away = marketPrice(odds.moneyline?.away);
    if (home && draw && away) {
      offered.set(100, home);
      offered.set(101, draw);
      offered.set(102, away);
    }
    const over = odds.total?.over?.close ?? odds.total?.over?.open;
    const under = odds.total?.under?.close ?? odds.total?.under?.open;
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
    const homeHandicap = odds.pointSpread?.home?.close ?? odds.pointSpread?.home?.open;
    const awayHandicap = odds.pointSpread?.away?.close ?? odds.pointSpread?.away?.open;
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
