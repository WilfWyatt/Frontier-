// The price model. Price is never stored — it is always derived from the stock
// sitting in the system right now, which is why a trade you just made changes
// the number on the next line.
//
// The reference level for each good is not hand-tuned: the generator takes the
// median stock across every station in this galaxy. "Normal supply" is whatever
// normal supply happens to be for the seed you are playing, so every galaxy
// balances itself instead of one seed being a gold rush and the next a bust.

import { GOOD_BY_ID, GOODS } from './data.js';
import { raceForSystem } from './galaxy.js';

const SELL_MARGIN = 0.72;
const WANTED_BONUS = 1.12;
const PREMIUM_BONUS = 1.3;
const SURPLUS_PENALTY = 0.82;
const FACTOR_FLOOR = 0.45;
const FACTOR_CEIL = 2.4;

export function referenceFor(galaxy, goodId) {
  const good = GOOD_BY_ID[goodId];
  const ref = galaxy.reference && galaxy.reference[goodId];
  return Math.max(2, ref || good.typical);
}

// stock at the galactic reference => base price. Half of it => 1.65x.
export function unitBuyPrice(good, stock, reference) {
  const ratio = reference / Math.max(stock, 2);
  const factor = Math.max(FACTOR_FLOOR, Math.min(FACTOR_CEIL, 0.35 + 0.65 * ratio));
  return Math.max(1, Math.round(good.base * factor));
}

export function unitSellPrice(good, stock, race, reference) {
  const buy = unitBuyPrice(good, stock, reference);
  let mult = SELL_MARGIN;
  if (race) {
    if (race.needs === good.id) mult *= WANTED_BONUS;
    else if (race.premium === good.id) mult *= PREMIUM_BONUS;
    else if (race.surplus === good.id) mult *= SURPLUS_PENALTY;
  }
  return Math.max(1, Math.round(buy * mult));
}

export function demandTag(race, goodId) {
  if (!race) return null;
  if (race.needs === goodId) return 'wanted';
  if (race.premium === goodId) return 'premium';
  if (race.surplus === goodId) return 'surplus';
  return null;
}

export function portrait(galaxy, system) {
  const race = raceForSystem(galaxy, system);
  return GOODS.map((good) => {
    const stock = system.stock[good.id];
    const reference = referenceFor(galaxy, good.id);
    return {
      id: good.id,
      name: good.name,
      stock,
      buy: unitBuyPrice(good, stock, reference),
      sell: unitSellPrice(good, stock, race, reference),
      tag: demandTag(race, good.id),
    };
  });
}

export function cargoTotal(state) {
  return Object.values(state.cargo).reduce((a, b) => a + b, 0);
}

export function cargoFree(state) {
  return Math.max(0, state.cargoCap - cargoTotal(state));
}

// Applies a trade unit by unit so the price walks as the stock moves. The
// returned report is what the log prints, which is how the player sees that
// the market reacted to them.
export function trade(state, galaxy, system, goodId, side, qty) {
  const good = GOOD_BY_ID[goodId];
  const race = raceForSystem(galaxy, system);
  const reference = referenceFor(galaxy, goodId);
  const report = { side, units: 0, total: 0, first: 0, last: 0, good: good.name };

  if (side === 'buy') {
    while (report.units < qty) {
      if (system.stock[goodId] <= 1) break;
      if (cargoFree(state) <= 0) break;
      const price = unitBuyPrice(good, system.stock[goodId], reference);
      if (state.credits < price) break;
      state.credits -= price;
      state.cargo[goodId] = (state.cargo[goodId] || 0) + 1;
      system.stock[goodId] -= 1;
      if (report.units === 0) report.first = price;
      report.last = price;
      report.total += price;
      report.units += 1;
    }
  } else {
    while (report.units < qty) {
      const held = state.cargo[goodId] || 0;
      if (held <= 0) break;
      const price = unitSellPrice(good, system.stock[goodId], race, reference);
      state.cargo[goodId] = held - 1;
      state.credits += price;
      system.stock[goodId] += 1;
      if (report.units === 0) report.first = price;
      report.last = price;
      report.total += price;
      report.units += 1;
    }
    if ((state.cargo[goodId] || 0) === 0) delete state.cargo[goodId];
  }

  return report;
}

// Every system that wants this good, for the market's BUYERS column. This is
// the column that turns the map into a plan.
export function buyersOf(galaxy, goodId) {
  const names = [];
  for (const system of galaxy.systems) {
    if (!system.demandBoard) continue;
    const { needs, premium } = system.demandBoard;
    if (needs === goodId || premium === goodId) {
      names.push({ name: system.raceName, premium: premium === goodId });
    }
  }
  return names;
}
