// Balance measurement, kept in the repo so the numbers quoted in the code can be
// re-run rather than taken on trust. Run it from `web/`:
//
//   node tools/balance.mjs
//   node tools/balance.mjs --seeds=200 --stake=6000
//   node tools/balance.mjs --policy=trader
//
// What it does: plays `--seeds` galaxies to an ending, with the real generator,
// price model, market recovery, fuel, hull and encounter code — no copies of the
// rules, so a tuning change moves these numbers too.
//
// Two policies, because one number cannot say both things:
//   hauler (default) — mines the best seam it can reach, sells it to the highest
//                      bidder, refuels and repairs at stations. It never buys to
//                      resell and never works the commission board. The floor.
//   trader           — the same mining plus buying for resale between stations,
//                      and taking a commission when the board wants what is
//                      already in the hold. A careful captain, not an oracle.
//
// Both play the whole win condition. Clearing the stake is not retiring: the
// captain also has to be trusted at a homeworld, so once the money is there the
// policy goes and earns the permit, then hands the licence back. The report keeps
// the two apart and counts the runs that had the money and could not stop.

import { pathToFileURL } from 'node:url';
import {
  RETIRE_STAKE, generateGalaxy, hasPermit, nearestPermitted,
} from '../js/galaxy.js';
import { GOOD_BY_ID, GOODS } from '../js/data.js';
import {
  advanceMarket, referenceFor, unitBuyPrice, unitSellPrice, trade,
} from '../js/market.js';
import {
  ATTENTION, breakForIt, cargoValue, maybeAmbush, openFire, payOff, terms,
} from '../js/encounters.js';

const START_CREDITS = 1400;
const CAP = 20;
const FUEL_MAX = 100;
const REFUEL = 7;
const REPAIR = 10;
const MINE_CYCLE = 4;
const MAX_JUMPS = 120;

// The ladder as it was before it was sized against the stake, for comparison.
const OLD_CEILINGS = [2000, 5000, 8000, Infinity];

const argList = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argList.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const SEEDS = Number(flag('seeds', 40));
const STAKE = Number(flag('stake', RETIRE_STAKE));
const POLICIES = flag('policy', 'both');

const seedName = (i) => `frontier-${String(i + 1).padStart(2, '0')}`;

function setCeilings(ceilings) {
  ATTENTION.forEach((band, i) => { band.ceiling = ceilings[i]; });
}

const ceilings = () => ATTENTION.map((b) => b.ceiling);

function raceAt(galaxy, system) {
  return system && system.raceId ? galaxy.races.find((r) => r.id === system.raceId) : null;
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

// The route a captain can fly by topping up at every station on the way. The
// tank is the only thing `pathTo` above refuses to cross, but a station is a
// refuel, so a long haul is a long haul, not an impossible one.
function routeTo(galaxy, from, toId) {
  const queue = [[from, [from], 0]];
  const seen = new Set([from.id]);
  while (queue.length) {
    const [node, path, used] = queue.shift();
    if (node.id === toId) return { path, fuel: used };
    for (const link of node.links) {
      const next = galaxy.systems.find((s) => s.id === link.to);
      if (seen.has(next.id)) continue;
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

// One encounter, resolved the way a cautious captain would: pay if the toll is
// small against the purse, fight only from a sound hull and fair odds, run
// otherwise.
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

export function simulate(seed, stake, policy = 'hauler') {
  const galaxy = generateGalaxy(seed);
  const start = galaxy.systems.find((s) => s.raceId === 'drift' && s.station)
    || galaxy.systems.find((s) => s.station)
    || galaxy.systems[0];
  const state = {
    seed, galaxy, credits: START_CREDITS, fuel: FUEL_MAX, hull: 100, hullMax: 100,
    cargo: {}, cargoCap: CAP, jumps: 0, current: start, commission: null,
  };

  const stats = {
    ambushes: 0, tollPaid: 0, mined: 0, trips: 0, trades: 0, commissions: 0, permitRuns: 0,
  };
  let retired = false;
  let retiredJumps = null;
  let retiredCredits = null;
  let crossing = null;
  // The good the captain is carrying to open a homeworld. It is not sold at
  // every station along the way, which is the mistake that turns a permit run
  // into an endless buy-and-dump loop.
  let permitGood = null;
  const worthByJump = [];
  const bands = new Map();

  const fly = (to) => {
    const route = routeTo(galaxy, state.current, to.id);
    if (!route) return false;
    for (let i = 1; i < route.path.length; i += 1) {
      const from = route.path[i - 1];
      const next = route.path[i];
      const link = from.links.find((l) => l.to === next.id);
      if (state.fuel < link.fuel) {
        // A station or a gas giant on the way is a stop, not a dead end.
        service();
        if (state.fuel < link.fuel) return false;
      }
      state.fuel -= link.fuel;
      state.jumps += 1;
      state.current = next;
      advanceMarket(galaxy);

      const enc = maybeAmbush(state, galaxy, from, next);
      if (enc) {
        stats.ambushes += 1;
        if (enc.demand.credits) stats.tollPaid += Math.min(state.credits, enc.demand.credits);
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

  const sellAll = (only) => {
    if (!state.current.station) return 0;
    let total = 0;
    for (const goodId of Object.keys(state.cargo)) {
      if (only && only !== goodId) continue;
      total += trade(state, galaxy, state.current, goodId, 'sell', state.cargo[goodId]).total;
    }
    return total;
  };

  // Everything except the one good a permit run is carrying.
  const sellOthers = (skip) => {
    if (!state.current.station) return;
    for (const goodId of Object.keys(state.cargo)) {
      if (goodId === skip) continue;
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

  // A standing commission is free money when the board wants something already
  // in the hold: accept and deliver without undocking.
  const takeEasyCommission = () => {
    if (policy !== 'trader' || !state.current.station) return;
    const comm = state.current.commission;
    if (!comm || comm.status !== 'posted' || state.commission) return;
    const held = state.cargo[comm.goodId] || 0;
    if (held < comm.qty) return;

    comm.status = 'active';
    comm.due = state.jumps + comm.window;
    comm.stationId = state.current.id;
    comm.stationName = state.current.name;
    state.cargo[comm.goodId] = held - comm.qty;
    if (state.cargo[comm.goodId] === 0) delete state.cargo[comm.goodId];
    state.credits += comm.reward;
    comm.status = 'paid';
    const race = raceAt(galaxy, state.current);
    if (race) race.trust += 2;
    stats.commissions += 1;
  };

  // The best seam worth the most per jump, sold at its best buyer.
  const bestMiningJob = () => {
    if (CAP - Object.values(state.cargo).reduce((a, b) => a + b, 0) <= 0) return null;
    let best = null;
    for (const system of galaxy.systems) {
      if (!hasPermit(galaxy, system)) continue;
      for (const planet of system.planets) {
        if (!planet.landable) continue;
        // The same rule the mine button uses: an atmosphere the lander cannot
        // survive is not a seam.
        if (planet.hazard >= state.hull) continue;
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
            best = { kind: 'mine', system, planet, deposit, units, buyer, score };
          }
        }
      }
    }
    return best;
  };

  // Buy low at one station, fly it to another, sell high. Only counts if the
  // margin survives the fuel, which is what stops it from being free money.
  const bestTradeJob = () => {
    if (policy !== 'trader') return null;
    if (CAP - Object.values(state.cargo).reduce((a, b) => a + b, 0) <= 0) return null;
    const stations = galaxy.systems.filter((s) => s.station);
    let best = null;
    for (const seller of stations) {
      const toSeller = pathTo(galaxy, state.current, seller.id);
      if (!toSeller) continue;
      for (const good of GOODS) {
        if (seller.stock[good.id] <= 1) continue;
        const ref = referenceFor(galaxy, good.id);
        let cost = 0;
        let units = 0;
        while (units < CAP) {
          if (seller.stock[good.id] - units <= 1) break;
          const price = unitBuyPrice(good, seller.stock[good.id] - units, ref);
          if (cost + price > state.credits) break;
          cost += price;
          units += 1;
        }
        if (units < 4) continue;

        for (const buyer of stations) {
          if (buyer.id === seller.id) continue;
          const toBuyer = pathTo(galaxy, seller, buyer.id);
          if (!toBuyer) continue;
          const jumps = (toSeller.path.length - 1) + (toBuyer.path.length - 1);
          if (jumps === 0) continue;
          const fuelCost = (toSeller.fuel + toBuyer.fuel) * REFUEL;
          const profit = sellValue(galaxy, buyer, good.id, units) - cost - fuelCost;
          if (profit < 80) continue;
          const score = profit / jumps;
          if (!best || score > best.score) {
            best = { kind: 'trade', seller, buyer, goodId: good.id, units, score };
          }
        }
      }
    }
    return best;
  };

  // Where a shortage can be loaded cheapest, for the permit run. A capital that
  // wants something has it in stock far below normal, so this is usually the
  // station with the deepest surplus.
  const cheapestSeller = (from, goodId, units) => {
    const good = GOOD_BY_ID[goodId];
    const ref = referenceFor(galaxy, goodId);
    let best = null;
    for (const station of galaxy.systems) {
      if (!station.station || station.stock[goodId] <= 1) continue;
      if (!routeTo(galaxy, from, station.id)) continue;
      let cost = 0;
      let n = 0;
      while (n < units && station.stock[goodId] - n > 1) {
        cost += unitBuyPrice(good, station.stock[goodId] - n, ref);
        n += 1;
      }
      if (!n) continue;
      const per = cost / n;
      if (!best || per < best.per) best = { station, per, cost };
    }
    return best;
  };

  // The licence has a queue in front of it that money cannot jump: a race lets
  // you down only after you have moved what it is short of. This is the second
  // half of the win condition, and why "cleared the stake" is not "retired".
  const tryRetire = () => {
    const holding = Boolean(permitGood && (state.cargo[permitGood] || 0) > 0);
    if (state.credits < stake && !holding) return false;

    const here = nearestPermitted(galaxy, state.current);
    if (here) {
      permitGood = null;
      if (here.jumps === 0) {
        retired = true;
        retiredJumps = state.jumps;
        retiredCredits = state.credits;
        return true;
      }
      return fly(here.system);
    }

    const gates = galaxy.systems
      .filter((s) => s.gated && !hasPermit(galaxy, s))
      .map((system) => ({ system, race: raceAt(galaxy, system) }))
      .filter((t) => t.race && t.race.needs);
    if (!gates.length) return false;

    // Finish the load that is already in the hold, otherwise feed the race that
    // is closest to letting you in and then the nearest.
    let target = holding ? gates.find((t) => t.race.needs === permitGood) : null;
    if (!target) {
      target = gates
        .map((t) => {
          const route = routeTo(galaxy, state.current, t.system.id);
          return { ...t, hops: route ? route.path.length - 1 : Infinity };
        })
        .sort((a, b) => (b.race.trust - a.race.trust) || (a.hops - b.hops))[0];
    }
    if (!target || target.hops === Infinity) return false;

    const goodId = target.race.needs;
    const held = state.cargo[goodId] || 0;
    if (target.system.id === state.current.id) {
      if (!held) return false;
      // The sale is what the board remembers; market.trade() adds the trust.
      permitGood = goodId;
      sellAll(goodId);
      return true;
    }
    if (held) {
      permitGood = goodId;
      return fly(target.system);
    }

    const source = cheapestSeller(state.current, goodId, CAP);
    if (!source) return false;
    permitGood = goodId;
    if (source.station.id !== state.current.id) return fly(source.station);
    const bought = trade(state, galaxy, state.current, goodId, 'buy', CAP).units;
    if (bought) stats.permitRuns += 1;
    else permitGood = null;
    return bought > 0;
  };

  for (let guard = 0; guard < 400 && state.jumps < MAX_JUMPS && !retired; guard += 1) {
    service();
    takeEasyCommission();

    // Once the money is there, the licence is the only job left. It comes before
    // selling up, so a permit load is not dumped at the next dock along the way.
    if (tryRetire()) {
      if (retired) break;
      continue;
    }
    sellOthers(permitGood);

    const mining = bestMiningJob();
    const trading = bestTradeJob();
    const job = !trading || (mining && mining.score >= trading.score) ? mining : trading;
    if (!job) break;

    if (job.kind === 'mine') {
      if (!fly(job.system)) break;
      const cycles = Math.ceil(job.units / MINE_CYCLE);
      for (let c = 0; c < cycles; c += 1) {
        const free = CAP - Object.values(state.cargo).reduce((a, b) => a + b, 0);
        const units = Math.min(MINE_CYCLE, job.deposit.remaining, free);
        if (units <= 0) break;
        job.deposit.remaining -= units;
        state.cargo[job.deposit.goodId] = (state.cargo[job.deposit.goodId] || 0) + units;
        stats.mined += units;
        if (job.planet.hazard > 0) state.hull = Math.max(1, state.hull - job.planet.hazard);
        if (state.hull <= 3) break;
      }
      if (!fly(job.buyer.station)) break;
      takeEasyCommission();
      sellOthers(permitGood);
      stats.trips += 1;
    } else {
      if (!fly(job.seller)) break;
      const bought = trade(state, galaxy, job.seller, job.goodId, 'buy', job.units).units;
      if (!bought) break;
      if (!fly(job.buyer)) break;
      takeEasyCommission();
      sellAll(job.goodId);
      stats.trades += 1;
    }
  }

  return {
    seed,
    stake,
    policy,
    credits: state.credits,
    jumps: state.jumps,
    retired,
    retiredJumps,
    retiredCredits,
    crossing,
    // Ended with the money and still did not stop: the licence is a formality
    // somebody else has to complete, and this is the run that found that out.
    permitBlocked: !retired && state.credits >= stake,
    // Had the stake at some point and burned back below it on the lanes.
    overstayed: !retired && crossing !== null && state.credits < stake,
    permitted: Boolean(nearestPermitted(galaxy, state.current)),
    ...stats,
    worthByJump,
    bands,
    trust: Math.max(0, ...galaxy.races.map((r) => r.trust)),
  };
}

function pct(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function runAll(stake, policy) {
  const rows = [];
  for (let i = 0; i < SEEDS; i += 1) rows.push(simulate(seedName(i), stake, policy));
  return rows;
}

function report(label, rows, stake) {
  const retired = rows.filter((r) => r.retired);
  const reached = rows.filter((r) => r.credits >= stake);
  const blocked = rows.filter((r) => r.permitBlocked);
  const over = rows.filter((r) => r.overstayed);
  const jumps = rows.reduce((a, r) => a + r.jumps, 0);
  const ambushes = rows.reduce((a, r) => a + r.ambushes, 0);
  const worth = rows.flatMap((r) => r.worthByJump);
  const bands = new Map();
  for (const row of rows) for (const [id, n] of row.bands) bands.set(id, (bands.get(id) || 0) + n);
  const bandText = ATTENTION.map((b) => {
    const n = bands.get(b.id) || 0;
    return `${b.label} ${jumps ? Math.round((n / jumps) * 100) : 0}%`;
  }).join(' · ');

  console.log(`\n── ${label} — ${SEEDS} seeds, stake ${stake}`);
  console.log(`  retired: ${retired.length}/${SEEDS} · median ${pct(retired.map((r) => r.retiredJumps), 0.5)} jumps · median ${Math.round(pct(retired.map((r) => r.retiredCredits), 0.5))} CR clear`);
  console.log(`  cleared the stake: ${reached.length}/${SEEDS} · median ${pct(reached.map((r) => r.crossing), 0.5)} jumps to it`);
  console.log(`  non-retirements: ${blocked.length} ended solvent but did not stop (${blocked.filter((r) => r.permitted).length} holding a permit) · ${over.length} crossed the stake and lost it`);
  console.log(`  income: ${pct(rows.map((r) => r.trips), 0.5)} mining trips · ${pct(rows.map((r) => r.trades), 0.5)} cargo runs · ${pct(rows.map((r) => r.commissions), 0.5)} commissions · ${pct(rows.map((r) => r.permitRuns), 0.5)} permit loads`);
  console.log(`  final credits: median ${Math.round(pct(rows.map((r) => r.credits), 0.5))} · worth p50 ${Math.round(pct(worth, 0.5))} · p90 ${Math.round(pct(worth, 0.9))}`);
  console.log(`  band coverage: ${bandText}`);
  console.log(`  ambushes ${(ambushes / Math.max(1, jumps) * 100).toFixed(1)}% of jumps · tolls median ${Math.round(pct(rows.map((r) => r.tollPaid), 0.5))} CR/run`);
  return rows;
}

// Only run the report when this file is the command. Imported, it is just the
// simulation, which is how a single seed can be picked apart by hand.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`balance.mjs — ${SEEDS} seeds, stake ${STAKE}, real prices, market recovery and encounters`);

  const shipped = ceilings();
  const hauler = POLICIES === 'trader' ? [] : report('hauler — the floor', runAll(STAKE, 'hauler'), STAKE);
  if (POLICIES !== 'hauler') report('trader — a careful captain', runAll(STAKE, 'trader'), STAKE);
  if (POLICIES !== 'trader') report('hauler at 8,000 — headroom', runAll(8000, 'hauler'), 8000);
  if (POLICIES !== 'trader') {
    setCeilings(OLD_CEILINGS);
    report('hauler on the old ladder, for comparison', runAll(STAKE, 'hauler'), STAKE);
    setCeilings(shipped);
  }

  if (hauler.length) {
    const crossingWorth = hauler
      .filter((r) => r.credits >= STAKE && r.crossing)
      .map((r) => r.worthByJump[Math.max(0, r.crossing - 1)]);
    console.log(`\nworth at the jump the stake is first cleared: median ${Math.round(pct(crossingWorth, 0.5))} CR (hold sold, so this sits near the stake)`);
    console.log(`worth while hauling: p50 ${Math.round(pct(hauler.flatMap((r) => r.worthByJump), 0.5))}, p90 ${Math.round(pct(hauler.flatMap((r) => r.worthByJump), 0.9))}`);
  }
}
