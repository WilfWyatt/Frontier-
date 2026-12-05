// The generator. One seed in, one galaxy record out. Nothing downstream is
// allowed to invent data: markets, dossiers and routes all read from here.

import { chance, makeRng, pick, randInt, range, shuffle } from './rng.js';
import {
  FRONTIER_SYLLABLES,
  GOOD_BY_ID,
  GOODS,
  PLANET_TYPES,
  RACES,
  ROMAN,
  SURFACE_PHRASES,
  WEATHER_PHRASES,
} from './data.js';

const MAP_W = 1000;
const MAP_H = 620;
const MIN_NODE_GAP = 148;

// What a landing costs a hull, per extraction cycle. Vacuum and thin air are
// survivable in a sealed lander; anything corrosive eats it.
const HAZARD_BY_ATMOSPHERE = {
  None: 0,
  Thin: 0,
  Breathable: 0,
  Toxic: 7,
  Corrosive: 9,
  Crushing: 12,
};

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// "Normal supply" for a good is the median stock across this galaxy's stations.
// That means every seed balances itself rather than inheriting a hand-tuned
// table that only works for one map.
function buildReference(systems) {
  const reference = {};
  const stations = systems.filter((s) => s.station);
  for (const good of GOODS) {
    const stocks = stations.map((s) => s.stock[good.id]).filter((n) => n > 0);
    reference[good.id] = Math.max(2, median(stocks) || good.typical);
  }
  return reference;
}

// ---------------------------------------------------------------- names

function syllabicName(rng, syllables, parts) {
  const count = parts || randInt(rng, 2, 3);
  let raw = '';
  let last = null;
  for (let i = 0; i < count; i += 1) {
    let syllable = pick(rng, syllables);
    if (syllable === last) syllable = pick(rng, syllables);
    last = syllable;
    raw += syllable;
  }
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function uniqueName(rng, syllables, taken) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const name = syllabicName(rng, syllables);
    if (!taken.has(name)) {
      taken.add(name);
      return name;
    }
  }
  // Forty draws from a twelve-syllable alphabet effectively always lands. This
  // exists so a pathological seed yields a legal map instead of a loop.
  const fallback = `${syllabicName(rng, syllables, 3)} ${ROMAN[taken.size % ROMAN.length]}`;
  taken.add(fallback);
  return fallback;
}

// ---------------------------------------------------------------- layout

function layoutPoints(rng, count) {
  const pts = [];
  let attempts = 0;
  while (pts.length < count && attempts < 6000) {
    attempts += 1;
    const p = {
      x: 80 + rng() * (MAP_W - 160),
      y: 70 + rng() * (MAP_H - 140),
    };
    if (pts.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > MIN_NODE_GAP)) pts.push(p);
  }
  // Deterministic fallback so a bad seed can never produce a broken map.
  while (pts.length < count) {
    pts.push({ x: 110 + pts.length * 100, y: MAP_H / 2 });
  }
  return pts;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Prim's MST guarantees the map is navigable, then a couple of short extra
// lanes give it loops so there is more than one way around.
function buildLanes(points) {
  const edgeKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const edges = new Map();

  const inTree = new Set([0]);
  while (inTree.size < points.length) {
    let best = null;
    for (const i of inTree) {
      for (let j = 0; j < points.length; j += 1) {
        if (inTree.has(j)) continue;
        const d = distance(points[i], points[j]);
        if (!best || d < best.d) best = { i, j, d };
      }
    }
    if (!best) break;
    inTree.add(best.j);
    edges.set(edgeKey(best.i, best.j), best.d);
  }

  const treeDists = [...edges.values()];
  const meanTree = treeDists.reduce((a, b) => a + b, 0) / Math.max(treeDists.length, 1);

  const spares = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      if (edges.has(edgeKey(i, j))) continue;
      const d = distance(points[i], points[j]);
      if (d < meanTree * 1.4) spares.push({ i, j, d });
    }
  }
  spares.sort((a, b) => a.d - b.d);
  for (const spare of spares.slice(0, 4)) edges.set(edgeKey(spare.i, spare.j), spare.d);

  return [...edges.entries()].map(([key, d]) => {
    const [a, b] = key.split(':').map(Number);
    return {
      a,
      b,
      d: Math.round(d),
      fuel: Math.round(d / 28) + 5,
    };
  });
}

// ---------------------------------------------------------------- planets

function makePlanet(rng, systemName, index, bias, homeworld) {
  let pool = PLANET_TYPES;
  if (bias && index === 0) {
    pool = PLANET_TYPES.filter((t) => bias.includes(t.id));
    if (!pool.length) pool = PLANET_TYPES;
  }
  const type = pick(rng, pool);

  const resources = [];
  for (const [goodId, weight] of Object.entries(type.yield)) {
    if (chance(rng, 0.55 + weight * 0.12)) {
      const richness = randInt(rng, 1, 3);
      // A finite seam. Once it is worked out, it stays worked out — which is
      // what pushes a captain further out rather than camping one planet.
      resources.push({ goodId, richness, remaining: richness * 9 });
    }
  }

  // The one good reason to be trusted: a homeworld is the richest ground in
  // the galaxy, and you only see it once the race has let you in.
  if (homeworld) {
    resources.length = 0;
    for (const goodId of Object.keys(type.yield)) {
      resources.push({ goodId, richness: 3, remaining: 27 });
    }
  }

  const atmosphere = pick(rng, type.atmo);
  const surfaces = SURFACE_PHRASES[type.id] || ['an unremarkable surface'];
  const surface = `${pick(rng, surfaces)}, and ${pick(rng, WEATHER_PHRASES)}`;

  return {
    id: `${systemName}-${index}`,
    name: `${systemName} ${ROMAN[index]}`,
    typeId: type.id,
    typeLabel: type.label,
    atmosphere,
    gravity: Math.round(range(rng, 0.28, 1.94) * 100) / 100,
    landable: type.id !== 'gas',
    hazard: HAZARD_BY_ATMOSPHERE[atmosphere] || 0,
    scanned: false,
    surface,
    resources,
  };
}

// Stock is production minus local appetite. This is the only place a market
// gets its numbers, so a printed price is always traceable to a planet.
function buildStock(rng, planets, race) {
  const stock = {};
  for (const good of GOODS) stock[good.id] = randInt(rng, 2, 6);

  for (const planet of planets) {
    for (const res of planet.resources) {
      stock[res.goodId] += res.richness * 9;
    }
  }

  if (race) {
    if (race.surplus) stock[race.surplus] += 34;
    if (race.needs) stock[race.needs] = Math.max(1, stock[race.needs] - 26);
  }

  for (const good of GOODS) stock[good.id] = Math.max(1, Math.round(stock[good.id]));
  return stock;
}

// ---------------------------------------------------------------- galaxy

const SYSTEM_SPEC = [
  { raceId: 'commonwealth', role: 'capital' },
  { raceId: 'helix', role: 'capital' },
  { raceId: 'veyran', role: 'capital' },
  { raceId: 'kesh', role: 'capital' },
  { raceId: 'sixth', role: 'empty' },
  { raceId: 'drift', role: 'anchorage' },
  { raceId: null, role: 'wild' },
  { raceId: null, role: 'wild' },
];

const ROLE_NOTE = {
  capital: 'Homeworld orbit. A station, a demand board, and a planetary surface you are not cleared to see.',
  anchorage: 'A Drift rendezvous. No fixed authority, no customs, and every hull for sale.',
  empty: 'The archive lists a race here. The system has no station, no traffic and no signal.',
  wild: 'Unclaimed. No market, no traffic, no one to ask permission from.',
};

export function generateGalaxy(seed) {
  const rng = makeRng(seed);
  const races = RACES.map((r) => ({ ...r, trust: 0 }));
  const raceById = Object.fromEntries(races.map((r) => [r.id, r]));

  const specs = shuffle(rng, SYSTEM_SPEC);
  const points = layoutPoints(rng, specs.length);
  const lanes = buildLanes(points);

  const taken = new Set();
  const systems = specs.map((spec, index) => {
    const race = spec.raceId ? raceById[spec.raceId] : null;
    const syllables = race ? race.syllables : FRONTIER_SYLLABLES;
    const name = uniqueName(rng, syllables, taken);

    const planetCount = spec.role === 'wild'
      ? randInt(rng, 1, 3)
      : randInt(rng, 2, 4);
    const bias = race ? race.homeBias : null;
    // A capital's worlds are closed to unsponsored hulls; the permit is earned.
    const gated = spec.role === 'capital';
    const planets = [];
    for (let i = 0; i < planetCount; i += 1) {
      planets.push(makePlanet(rng, name, i, bias, gated && i === 0));
    }

    // A gas giant gives a hull somewhere to scoop fuel for free.
    const hasScoop = planets.some((p) => p.typeId === 'gas');
    // Only capitals and the anchorage are worth docking at, which gives the
    // chart its shape: markets you work, and wilderness you cross.
    const station = spec.role === 'capital' || spec.role === 'anchorage';

    // A standing commission from this station's demand board, once per run.
    // It is the only thing in the slice that puts a clock on a destination.
    let commission = null;
    if (station && race && race.needs) {
      const qty = randInt(rng, 4, 8);
      commission = {
        goodId: race.needs,
        qty,
        window: randInt(rng, 10, 16),
        reward: Math.round(qty * GOOD_BY_ID[race.needs].base * 1.7) + 160,
        status: 'posted',
      };
    }

    return {
      id: `sys-${index}`,
      index,
      name,
      x: Math.round(points[index].x),
      y: Math.round(points[index].y),
      raceId: spec.raceId,
      raceName: race ? race.name : null,
      colour: race ? race.colour : '#5d7d92',
      role: spec.role,
      note: ROLE_NOTE[spec.role],
      planets,
      station,
      gated,
      commission,
      demandBoard: race && (race.needs || race.premium || race.surplus) ? {
        needs: race.needs,
        premium: race.premium,
        surplus: race.surplus,
      } : null,
      stock: buildStock(rng, planets, station ? race : null),
      hasScoop,
      links: [],
      lastKnown: null,
      visited: false,
    };
  });

  // What each market looks like before a captain has moved anything through it.
  // Stations drift back toward this level every jump (market.js), which is what
  // stops a worked route from staying wrung out for the rest of the run.
  for (const system of systems) system.stockBase = { ...system.stock };

  for (const lane of lanes) {
    const a = systems[lane.a];
    const b = systems[lane.b];
    a.links.push({ to: b.id, fuel: lane.fuel, distance: lane.d });
    b.links.push({ to: a.id, fuel: lane.fuel, distance: lane.d });
  }

  const galaxy = {
    seed,
    width: MAP_W,
    height: MAP_H,
    systems,
    lanes,
    races,
    reference: {},
  };

  // Prices are relative to this galaxy's own supply levels, not a fixed table.
  galaxy.reference = buildReference(systems);
  return galaxy;
}

// The race that sets the tone of trade here. Wilderness has no authority.
export function raceForSystem(galaxy, system) {
  if (!system || !system.station || !system.raceId) return null;
  return galaxy.races.find((r) => r.id === system.raceId) || null;
}

// Trust is earned by moving what a race is short of, and it is what opens their
// homeworld. Nothing else in the slice asks you to be reliable twice.
export const PERMIT_TRUST = 6;

// What it takes to hand the licence back: enough credits that stopping is a
// choice. Sized by measurement rather than feel, with the tool that ships in
// `tools/balance.mjs`: it plays every seed with the real prices, market recovery,
// fuel, hull and encounters, and with the whole ending — stake, homeworld permit,
// retirement. At 6,000 the plain mine-and-haul policy retires 15 of 40 seeds in a
// median of 19 jumps; buying for resale and taking the odd commission retires 35
// of 40, so the stake sits between a floor and a ceiling rather than at either.
// At 5,000 the plain hauler retires 26 of 40; at 8,000, seven. The 5,000 this used
// to carry was sized against a map that ran dry before the money did: once
// stations started restoring their stock, the last third of every run stopped
// being a search for a price that was gone, and the stake went back up with it.
// Pushing past 6,000 is still worth doing: the per-seed record keeps the credits
// you stopped with.
export const RETIRE_STAKE = 6000;

export function hasPermit(galaxy, system) {
  if (!system || !system.gated) return true;
  const race = raceForSystem(galaxy, system);
  return Boolean(race) && race.trust >= PERMIT_TRUST;
}

// Breadth-first, because a hop is a jump whatever the lane costs in fuel: what
// the tanks allow is the jump button's business, not the goal line's.
function firstByJump(galaxy, from, test) {
  if (!galaxy || !from) return null;
  const byId = new Map(galaxy.systems.map((s) => [s.id, s]));
  const seen = new Set([from.id]);
  const queue = [[from, 0]];
  while (queue.length) {
    const [system, jumps] = queue.shift();
    if (test(system)) return { system, jumps };
    for (const link of system.links) {
      if (seen.has(link.to)) continue;
      seen.add(link.to);
      const next = byId.get(link.to);
      if (next) queue.push([next, jumps + 1]);
    }
  }
  return null;
}

// Where the licence can actually be handed back, and how many jumps away it is.
export function nearestPermitted(galaxy, from) {
  return firstByJump(galaxy, from, (system) => system.gated && hasPermit(galaxy, system));
}

// The nearest homeworld that could be opened to you, permit or no permit. The
// goal line uses it to turn "nobody will take the licence" into a destination
// and a shortage to move, which is the only way the last leg is a plan.
export function nearestGated(galaxy, from) {
  return firstByJump(galaxy, from, (system) => system.gated);
}
