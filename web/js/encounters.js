// Hostile encounters on a lane. This is the decision layer of the R-Type leg
// rather than the shooting: what a lane costs is legible before you fly it, the
// same seed puts the same hull in the same lane at the same jump, and the only
// variable is what you choose to do about it.

import { GOOD_BY_ID, GOODS } from './data.js';
import { chance, makeRng, pick, randInt } from './rng.js';

const RAIDER_LINES = [
  'A raider hull matches your course and cuts across your nose.',
  'Two fighter-grade drives light up off the port bow. They are not asking politely.',
  'A stripped hull drops out of the dark ahead and holds the lane.',
];

const PATROL_LINES = [
  'Kesh outriders bracket you before the drive has cooled. A boarding request follows.',
  'A Kesh patrol sweeps the lane and finds your transponder wanting.',
  'A Kesh gunship hails once. The second message is a targeting tone.',
];

// Every balance number in one place, so a change can be measured rather than
// guessed at. `terms()` shows these to the player and the resolutions apply
// them, so the card cannot promise something the fight does not do.
export const TUNING = {
  tollBase: 90,
  tollPerStrength: 50,
  tollPerValue: 0.15,
  leanTollBase: 80,
  leanTollPerStrength: 40,
  extortBase: 1,
  extortPerUnit: 0.08,
  escapeBase: 0.86,
  escapePerStrength: 0.1,
  escapePerUnit: 0.028,
  escapePerHull: 0.0016,
  escapeFloor: 0.12,
  escapeCeil: 0.9,
  failHullBase: 9,
  failHullPerStrength: 3,
  grabCap: 5,
  grabDivisor: 2,
  runFuelBase: 8,
  runFuelPerStrength: 2,
  runHullBase: 2,
  runHullPerStrength: 1,
  winBase: 0.35,
  winPerHull: 1 / 220,
  winPerStrength: 0.1,
  salvageBase: 65,
  salvagePerStrength: 65,
  fightHullBase: 4,
  fightHullPerStrength: 2,
  lossHullBase: 10,
  lossHullPerStrength: 4,
  lossShare: 0.55,
  lossCap: 8,
};

export function cargoUnits(state) {
  return Object.values(state.cargo).reduce((a, b) => a + b, 0);
}

export function cargoValue(state) {
  return Object.entries(state.cargo).reduce((sum, [id, units]) => sum + units * GOOD_BY_ID[id].base, 0);
}

// What the frontier thinks you are worth, which is what decides how hard it
// leans on you. Derived from the run rather than counted up as a separate
// number, so it can never disagree with the credits and cargo on screen: a
// captain carrying a retirement's worth of cargo is worth taking, and every
// hull in the sky knows it.
// `escape` is what being known costs you when you run: they are not chasing a
// stranger any more, they have your drive signature and a hull waiting in the
// next system. It is what stops running from becoming the safe answer again
// once the frontier starts taking you seriously.
// The ceilings are sized against the retirement stake, the same way the stake is:
// `tools/balance.mjs` plays every seed with a plain mine-and-haul policy against
// these prices, fuel and rules. At the 6,000 stake its runs spend 28% of their
// jumps below 3,000 worth, 27% below 4,000, 34% below 5,400, and the last 11%
// hunted — so the frontier leans hardest on the final leg instead of after the
// run is already winnable, which is what the old 2,000/5,000/8,000 ladder did: it
// never put a single jump in HUNTED. That pressure has a price, and it is
// measured: the same 40 seeds retire 15 runs here against 21 on the old ladder,
// with median tolls of 1,520 CR against 828. A careful trader retires 35 of 40,
// so the ladder is pressure a good run can carry rather than a wall.
export const ATTENTION = [
  { id: 'quiet', label: 'QUIET', ceiling: 3000, risk: 0, strength: 0, escape: 0, note: 'nobody out here is looking for you' },
  { id: 'noticed', label: 'NOTICED', ceiling: 4000, risk: 0.05, strength: 0, escape: 0.03, note: 'your transponder is being read at every gate' },
  { id: 'watched', label: 'WATCHED', ceiling: 5400, risk: 0.1, strength: 1, escape: 0.07, note: 'word of a full hold has gone down the lanes ahead of you' },
  { id: 'hunted', label: 'HUNTED', ceiling: Infinity, risk: 0.16, strength: 1, escape: 0.12, note: 'the Kesh have your hull on a list and they are not the only ones' },
];

export function attention(state) {
  const worth = state.credits + cargoValue(state);
  const band = ATTENTION.find((b) => worth < b.ceiling) || ATTENTION[ATTENTION.length - 1];
  return { ...band, worth };
}

export function attentionRank(id) {
  return ATTENTION.findIndex((b) => b.id === id);
}

// How worked-over a lane is, and how to say so on the chart. An empty hold is
// nearly safe anywhere; a valuable one is noticed nearly everywhere.
export function laneRisk(from, to, state) {
  const value = cargoValue(state);
  let risk = 0.1 + Math.min(0.18, value / 900) + attention(state).risk;
  if (to.role === 'wild' || from.role === 'wild') risk += 0.1;
  if (to.raceId === 'kesh' || from.raceId === 'kesh') risk += 0.1;
  if (to.station && to.role === 'capital') risk -= 0.05;
  if (value < 60) risk -= 0.06;
  risk = Math.max(0.04, Math.min(0.62, risk));

  const note = risk < 0.1
    ? 'patrolled — an empty hold is not worth the fuel'
    : risk < 0.22
      ? 'open — nothing out here but you'
      : risk < 0.34
        ? 'worked over — somebody is listening'
        : 'raider traffic — a hold this valuable will be noticed';
  return { risk, note };
}

// Rolled once, on arrival. `state.jumps` makes the stream reproducible, so a
// route you have already flown is a route you can read.
export function maybeAmbush(state, galaxy, from, to) {
  const key = `${from.id}:${to.id}:${state.jumps}`;
  const rng = makeRng(`${galaxy.seed}|${key}`);
  const band = attention(state);
  const { risk } = laneRisk(from, to, state);
  if (!chance(rng, risk)) return null;

  // At the top of the ladder the law goes looking for you off its own lanes:
  // a captain worth this much is worth the fuel.
  const hunted = chance(rng, band.id === 'hunted' ? 0.35 : 0);
  const kesh = to.raceId === 'kesh' || from.raceId === 'kesh' || hunted;
  const strength = Math.min(4, randInt(rng, 1, 3) + band.strength);

  return {
    key,
    seed: galaxy.seed,
    kind: kesh ? 'patrol' : 'raiders',
    name: kesh ? 'Kesh outriders' : 'Raiders',
    strength,
    line: pick(rng, kesh ? PATROL_LINES : RAIDER_LINES),
    demand: demandFor(state, strength, kesh),
  };
}

// What they want. A patrol is a shakedown priced off what they can see; raiders
// take a share of the hold itself, so a full hull is asked for more than a light
// one and paying stays in proportion to what is at risk.
export function demandFor(state, strength, kesh) {
  if (kesh) {
    return {
      credits: TUNING.tollBase
        + strength * TUNING.tollPerStrength
        + Math.round(cargoValue(state) * TUNING.tollPerValue),
    };
  }
  const best = bestHold(state);
  if (!best) return { credits: TUNING.leanTollBase + strength * TUNING.leanTollPerStrength };
  const share = Math.round(cargoUnits(state) * TUNING.extortPerUnit);
  return { goodId: best.id, qty: Math.min(state.cargo[best.id], TUNING.extortBase + strength + share) };
}

function bestHold(state) {
  return GOODS.filter((g) => (state.cargo[g.id] || 0) > 0).sort((a, b) => b.base - a.base)[0] || null;
}

// What a loss takes out of the hold. A big hold loses more of itself, so
// fighting is a cheap gamble only when there is little to lose.
function holdLoss(state) {
  const best = bestHold(state);
  if (!best) return null;
  const share = Math.ceil(cargoUnits(state) * TUNING.lossShare);
  return { good: best, qty: Math.min(TUNING.lossCap, share, state.cargo[best.id]) };
}

// A failed run is a grapple, not a mauling: a lighter grab from the same hold.
function grabLoss(state) {
  const best = bestHold(state);
  if (!best) return null;
  const share = Math.ceil(cargoUnits(state) / TUNING.grabDivisor);
  return { good: best, qty: Math.min(TUNING.grabCap, share, state.cargo[best.id]) };
}

// Running is the cheap option only while you are light. A loaded hold takes
// longer to spool up, so the escape is a bet: it costs fuel either way, and
// being caught costs more hull and part of the cargo that slowed you down.
function escapeChance(state, enc) {
  const p = TUNING.escapeBase
    - enc.strength * TUNING.escapePerStrength
    - cargoUnits(state) * TUNING.escapePerUnit
    + state.hull * TUNING.escapePerHull
    - attention(state).escape;
  return Math.max(TUNING.escapeFloor, Math.min(TUNING.escapeCeil, p));
}

function escapeLabel(state, enc) {
  const p = escapeChance(state, enc);
  if (p > 0.72) return 'you will outrun them';
  if (p > 0.48) return 'even odds at the burn';
  return 'they will catch you';
}

function winChance(state, enc) {
  const p = TUNING.winBase + state.hull * TUNING.winPerHull - enc.strength * TUNING.winPerStrength;
  return Math.max(0.08, Math.min(0.9, p));
}

function oddsLabel(state, enc) {
  const p = winChance(state, enc);
  if (p > 0.65) return 'you have the edge';
  if (p > 0.45) return 'close to even';
  return 'they are heavier than you';
}

// Every number the player is shown: what paying, fighting and running cost, so
// the card is a decision instead of a dice show.
export function terms(state, enc) {
  return {
    hold: holdLoss(state),
    demandLabel: enc.demand.credits
      ? `${enc.demand.credits} CR`
      : `${enc.demand.qty} ${GOOD_BY_ID[enc.demand.goodId].name}`,
    canPay: enc.demand.credits ? state.credits >= enc.demand.credits : true,
    odds: oddsLabel(state, enc),
    salvage: TUNING.salvageBase + enc.strength * TUNING.salvagePerStrength,
    winHull: TUNING.fightHullBase + enc.strength * TUNING.fightHullPerStrength,
    lossHull: TUNING.lossHullBase + enc.strength * TUNING.lossHullPerStrength,
    runFuel: TUNING.runFuelBase + enc.strength * TUNING.runFuelPerStrength,
    runHull: TUNING.runHullBase + enc.strength * TUNING.runHullPerStrength,
    escape: escapeLabel(state, enc),
    failHull: TUNING.failHullBase + enc.strength * TUNING.failHullPerStrength,
    grab: grabLoss(state),
  };
}

function takeCargo(state, goodId, qty) {
  const taken = Math.min(state.cargo[goodId] || 0, qty);
  if (!taken) return 0;
  state.cargo[goodId] -= taken;
  if (state.cargo[goodId] === 0) delete state.cargo[goodId];
  return taken;
}

// Losing never ends the run: it empties the hold and leaves the hull at one
// point, which is expensive to fix and stops any hazardous landing until it is.
function mauled(state, enc, damage) {
  state.hull = Math.max(1, state.hull - damage);
  const cut = holdLoss(state);
  if (cut) {
    const taken = takeCargo(state, cut.good.id, cut.qty);
    return `${enc.name} leave you venting and take ${taken} ${cut.good.name}. ${damage} hull gone.`;
  }
  const fine = Math.min(state.credits, 150 + enc.strength * 50);
  state.credits -= fine;
  return `${enc.name} leave you venting and bill you ${fine} CR for the trouble. ${damage} hull gone.`;
}

export function payOff(state, enc) {
  if (enc.demand.credits) {
    const paid = Math.min(state.credits, enc.demand.credits);
    state.credits -= paid;
    return { tone: 'bad', text: `${enc.name} take ${paid} CR and clear the lane.` };
  }
  const taken = takeCargo(state, enc.demand.goodId, enc.demand.qty);
  return { tone: 'bad', text: `${enc.name} take ${taken} ${GOOD_BY_ID[enc.demand.goodId].name} and go.` };
}

export function openFire(state, enc) {
  const t = terms(state, enc);
  const rng = makeRng(`${enc.seed}|${enc.key}|fight`);
  if (rng() < winChance(state, enc)) {
    state.credits += t.salvage;
    state.hull = Math.max(1, state.hull - t.winHull);
    return { tone: 'good', text: `Two passes and they break. ${t.salvage} CR of salvage, ${t.winHull} hull gone.` };
  }
  return { tone: 'bad', text: mauled(state, enc, t.lossHull) };
}

export function breakForIt(state, enc) {
  const t = terms(state, enc);
  const rng = makeRng(`${enc.seed}|${enc.key}|run`);
  const clear = rng() < escapeChance(state, enc);
  state.fuel = Math.max(0, state.fuel - t.runFuel);

  if (clear) {
    state.hull = Math.max(1, state.hull - t.runHull);
    return { tone: 'info', text: `You burn clear: ${t.runFuel} fuel, ${t.runHull} hull from the parting shot.` };
  }

  state.hull = Math.max(1, state.hull - t.failHull);
  const taken = t.grab ? takeCargo(state, t.grab.good.id, t.grab.qty) : 0;
  const stolen = taken ? `, and ${taken} ${t.grab.good.name} dragged out of the hold` : '';
  return { tone: 'bad', text: `They catch you before the drive spools: ${t.runFuel} fuel, ${t.failHull} hull${stolen}.` };
}
