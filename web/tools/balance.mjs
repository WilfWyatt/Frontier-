// Balance measurement, kept in the repo so the numbers quoted in the code can be
// re-run rather than taken on trust. Run it from `web/`:
//
//   node tools/balance.mjs
//   node tools/balance.mjs --seeds=200 --stake=6000
//
// What it does: plays `--seeds` galaxies with one fixed, deliberately simple
// policy, using the real generator, price model, fuel, hull and encounter code —
// no copies of the rules, so a tuning change moves these numbers too.
//
// The policy: sweep and mine every seam it can reach, sell the hold at the best
// buyer (paying the walked price, one unit at a time), refuel and repair at
// stations, and top the tank before a long leg. It never buys goods to resell and
// never takes a commission. Treat its income as a floor for a real captain: it
// answers "can the map fund the stake for someone playing competently", not "what
// does the best possible run pay".
//
// It ignores permits when choosing where to mine (it only mines where it would
// be allowed to land), and it never counts the homeworld formality, so its
// `reached` figure is about money, not about retiring.

import { RETIRE_STAKE, generateGalaxy, hasPermit } from '../js/galaxy.js';
import { GOOD_BY_ID } from '../js/data.js';
import { referenceFor, unitSellPrice, trade } from '../js/market.js';
import { ATTENTION, breakForIt, cargoValue, maybeAmbush, openFire, payOff, terms } from '../js/encounters.js';

const START_CREDITS = 1400;
const CAP = 20;
const FUEL_MAX = 100;
const REFUEL = 7;
const REPAIR = 10;
const MINE_CYCLE = 4;
const MAX_JUMPS = 120;

// The ladder as it was before it was sized against the stake, for comparison.
const OLD_CEILINGS = [2000, 5000, 8000, Infinity];

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, Number(value)];
}));
const SEEDS = args.seeds || 40;
const STAKE = args.stake || RETIRE_STAKE;

const seedName = (i) => `frontier-${String(i + 1).padStart(2, '0')}`;

function setCeilings(ceilings) {
  ATTENTION.forEach((band, i) => { band.ceiling = ceilings[i]; });
}

const ceilings = () => ATTENTION.map((b) => b.ceiling);

function raceAt(galaxy, system) {
  return system.raceId ? galaxy.races.find((r) => r.id === system.raceId) : null;
}

// Fewest-hop path whose total fuel fits one tank, because that is all the game
// lets a captain fly between stations.
function pathTo(galaxy, from, toId) {
  const queue = [[from, [from], 0]];
  const seen = new Set([from.id]);
  while (queue.length) {
    const [node, path, used] = queue.shift();
    if (node.id === toId) return { path, fuel: used };
    for (const link of node.links) {
      const next = galaxy.systems.find((s) => s.id === link.to);
      if (seen.has(next.id) || used + link.fuel > FUEL_MAX) continue;
      seen.add(next.id);
      queue.push([next, [...path, next], used + link.fuel]);
    }
  }
  return null;
}

// Selling `units` one at a time, priced exactly as the game prices it.
function sellValue(galaxy, station, goodId, units) {
  const good = GOOD_BY_ID[goodId];
  const ref = referenceFor(galaxy, goodId);
  const race = raceAt(galaxy, station);
  let revenue = 0;
  for (let i = 0; i < units; i += 1) {
    revenue += unitSellPrice(good, station.stock[goodId] + i, race, ref);
  }
  return revenue;
}

function bestBuyer(galaxy, goodId, units) {
  let best = null;
  for (const station of galaxy.systems) {
    if (!station.station) continue;
    const value = sellValue(galaxy, station, goodId, units);
    if (!best || value > best.value) best = { station, value };
  }
  return best;
}

function resolve(state, enc) {
  const t = terms(state, enc);
  if (enc.demand.credits && state.credits >= enc.demand.credits && enc.demand.credits <= state.credits * 0.25) {
    payOff(state, enc);
  } else if (state.hull >= 45 && t.odds !== 'they are heavier than you') {
    openFire(state, enc);
  } else {
    breakForIt(state, enc);
  }
}

export function simulate(seed, stake) {
  const galaxy = generateGalaxy(seed);
  const start = galaxy.systems.find((s) => s.raceId === 'drift' && s.station)
    || galaxy.systems.find((s) => s.station)
    || galaxy.systems[0];
  const state = {
    seed, galaxy, credits: START_CREDITS, fuel: FUEL_MAX, hull: 100, hullMax: 100,
    cargo: {}, cargoCap: CAP, jumps: 0, current: start,
  };

  let ambushes = 0;
  let tollPaid = 0;
  let mined = 0;
  let trips = 0;
  let crossing = null;
  const worthByJump = [];
  const bands = new Map();

  const fly = (to) => {
    const route = pathTo(galaxy, state.current, to.id);
    if (!route) return false;
    for (let i = 1; i < route.path.length; i += 1) {
      const from = route.path[i - 1];
      const next = route.path[i];
      const link = from.links.find((l) => l.to === next.id);
      if (state.fuel < link.fuel) return false;
      state.fuel -= link.fuel;
      state.jumps += 1;
      state.current = next;
      const enc = maybeAmbush(state, galaxy, from, next);
      if (enc) {
        ambushes += 1;
        if (enc.demand.credits) tollPaid += Math.min(state.credits, enc.demand.credits);
        resolve(state, enc);
      }
      const worth = state.credits + cargoValue(state);
      worthByJump.push(worth);
      const band = ATTENTION.find((b) => worth < b.ceiling) || ATTENTION[ATTENTION.length - 1];
      bands.set(band.id, (bands.get(band.id) || 0) + 1);
      if (worth >= stake && crossing === null) crossing = state.jumps;
    }
    return true;
  };

  const sellAll = () => {
    if (!state.current.station) return;
    for (const goodId of Object.keys(state.cargo)) {
      trade(state, galaxy, state.current, goodId, 'sell', state.cargo[goodId]);
    }
  };

  const service = () => {
    if (state.current.station) {
      if (state.fuel < FUEL_MAX && state.credits > 300) {
        const want = Math.min(FUEL_MAX - state.fuel, Math.floor((state.credits - 250) / REFUEL));
        state.fuel += want;
        state.credits -= want * REFUEL;
      }
      if (state.hull < 75 && state.credits > 600) {
        const want = Math.min(100 - state.hull, Math.floor((state.credits - 500) / REPAIR));
        state.hull += want;
        state.credits -= want * REPAIR;
      }
    } else if (state.current.hasScoop) {
      state.fuel = FUEL_MAX;
    }
  };

  for (let guard = 0; guard < 400 && state.jumps < MAX_JUMPS && state.credits < stake; guard += 1) {
    sellAll();
    service();

    // Pick the seam worth the most per jump, sold at its best buyer.
    let best = null;
    for (const system of galaxy.systems) {
      if (!hasPermit(galaxy, system)) continue;
      for (const planet of system.planets) {
        if (!planet.landable) continue;
        for (const deposit of planet.resources) {
          if (deposit.remaining <= 0) continue;
          const units = Math.min(CAP, deposit.remaining);
          const buyer = bestBuyer(galaxy, deposit.goodId, units);
          if (!buyer) continue;
          const toSeam = pathTo(galaxy, state.current, system.id);
          const toBuyer = pathTo(galaxy, system, buyer.station.id);
          if (!toSeam || !toBuyer) continue;
          const jumps = (toSeam.path.length - 1) + (toBuyer.path.length - 1);
          if (jumps === 0) continue;
          const fuelCost = (toSeam.fuel + toBuyer.fuel) * REFUEL;
          const cycles = Math.ceil(units / MINE_CYCLE);
          const hullCost = cycles * planet.hazard * REPAIR;
          const score = (buyer.value - fuelCost - hullCost) / jumps;
          if (!best || score > best.score) {
            best = { system, planet, deposit, units, buyer, score };
          }
        }
      }
    }
    if (!best || best.score <= 0) break;

    if (!fly(best.system)) break;
    const cycles = Math.ceil(best.units / MINE_CYCLE);
    for (let c = 0; c < cycles; c += 1) {
      const free = CAP - Object.values(state.cargo).reduce((a, b) => a + b, 0);
      const units = Math.min(MINE_CYCLE, best.deposit.remaining, free);
      if (units <= 0) break;
      best.deposit.remaining -= units;
      state.cargo[best.deposit.goodId] = (state.cargo[best.deposit.goodId] || 0) + units;
      mined += units;
      if (best.planet.hazard > 0) state.hull = Math.max(1, state.hull - best.planet.hazard);
      if (state.hull <= 3) break;
    }
    if (!fly(best.buyer.station)) break;
    sellAll();
    trips += 1;
    if (state.credits >= stake && crossing === null) crossing = state.jumps;
    if (state.jumps >= MAX_JUMPS) break;
  }

  return {
    seed, stake, credits: state.credits, jumps: state.jumps, crossing, ambushes, tollPaid,
    mined, trips, worthByJump, bands,
  };
}

function pct(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function runAll(stake) {
  const rows = [];
  for (let i = 0; i < SEEDS; i += 1) rows.push(simulate(seedName(i), stake));
  return rows;
}

function report(label, rows, stake) {
  const reached = rows.filter((r) => r.credits >= stake);
  const crossings = rows.map((r) => r.crossing).filter((n) => n !== null);
  const jumps = rows.reduce((a, r) => a + r.jumps, 0);
  const ambushes = rows.reduce((a, r) => a + r.ambushes, 0);
  const worth = rows.flatMap((r) => r.worthByJump);
  const bands = new Map();
  for (const row of rows) for (const [id, n] of row.bands) bands.set(id, (bands.get(id) || 0) + n);
  const bandText = ATTENTION.map((b) => {
    const n = bands.get(b.id) || 0;
    return `${b.label} ${jumps ? Math.round((n / jumps) * 100) : 0}%`;
  }).join(' · ');

  console.log(`\n── ${label} — ceilings ${ceilings().map((c) => (c === Infinity ? '∞' : c)).join('/')}, stake ${stake}`);
  console.log(`  reached the stake: ${reached.length}/${SEEDS} seeds`);
  console.log(`  jumps to it: median ${pct(crossings, 0.5)} · p10 ${pct(crossings, 0.1)} · p90 ${pct(crossings, 0.9)}`);
  console.log(`  docks with a full hold: median ${pct(rows.map((r) => r.trips), 0.5)} trips · ${Math.round(pct(rows.map((r) => r.mined), 0.5))} units mined`);
  console.log(`  final credits: median ${Math.round(pct(rows.map((r) => r.credits), 0.5))}`);
  console.log(`  worth across jumps: p25 ${Math.round(pct(worth, 0.25))} · p50 ${Math.round(pct(worth, 0.5))} · p75 ${Math.round(pct(worth, 0.75))} · p90 ${Math.round(pct(worth, 0.9))}`);
  console.log(`  band coverage: ${bandText}`);
  console.log(`  ambushes ${(ambushes / Math.max(1, jumps) * 100).toFixed(1)}% of jumps · tolls median ${Math.round(pct(rows.map((r) => r.tollPaid), 0.5))} CR/run`);
  return rows;
}

console.log(`balance.mjs — ${SEEDS} seeds, simple mine-and-haul policy, real prices and encounters`);

const shipped = ceilings();
const atStake = report('shipped ladder at the stake', runAll(STAKE), STAKE);
report('the same ladder at 8,000', runAll(8000), 8000);
setCeilings(OLD_CEILINGS);
report('the old ladder for comparison', runAll(STAKE), STAKE);
setCeilings(shipped);

const crossingWorth = atStake
  .filter((r) => r.credits >= STAKE && r.crossing)
  .map((r) => r.worthByJump[Math.max(0, r.crossing - 1)]);
console.log(`\nworth at the jump the stake is first cleared: median ${Math.round(pct(crossingWorth, 0.5))} CR (hold sold, so this sits near the stake)`);
console.log(`worth while hauling: p50 ${Math.round(pct(atStake.flatMap((r) => r.worthByJump), 0.5))}, p90 ${Math.round(pct(atStake.flatMap((r) => r.worthByJump), 0.9))}`);

