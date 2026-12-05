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

export function cargoUnits(state) {
  return Object.values(state.cargo).reduce((a, b) => a + b, 0);
}

export function cargoValue(state) {
  return Object.entries(state.cargo).reduce((sum, [id, units]) => sum + units * GOOD_BY_ID[id].base, 0);
}

// How worked-over a lane is, and how to say so on the chart. An empty hold is
// nearly safe anywhere; a valuable one is noticed nearly everywhere.
export function laneRisk(from, to, state) {
  const value = cargoValue(state);
  let risk = 0.1 + Math.min(0.18, value / 900);
  if (to.role === 'wild' || from.role === 'wild') risk += 0.1;
  if (to.raceId === 'kesh' || from.raceId === 'kesh') risk += 0.1;
  if (to.station && to.role === 'capital') risk -= 0.05;
  if (value < 60) risk -= 0.06;
  risk = Math.max(0.04, Math.min(0.5, risk));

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
  const { risk } = laneRisk(from, to, state);
  if (!chance(rng, risk)) return null;

  const kesh = to.raceId === 'kesh' || from.raceId === 'kesh';
  const strength = randInt(rng, 1, 3) + (cargoValue(state) > 1500 ? 1 : 0);

  return {
    key,
    seed: galaxy.seed,
    kind: kesh ? 'patrol' : 'raiders',
    name: kesh ? 'Kesh outriders' : 'Raiders',
    strength,
    line: pick(rng, kesh ? PATROL_LINES : RAIDER_LINES),
    demand: kesh ? { credits: 120 + strength * 60 } : extortion(state, strength),
  };
}

function extortion(state, strength) {
  const held = GOODS.filter((g) => (state.cargo[g.id] || 0) > 0).sort((a, b) => b.base - a.base);
  if (!held.length) return { credits: 80 + strength * 40 };
  const best = held[0];
  return { goodId: best.id, qty: Math.min(state.cargo[best.id], 1 + strength) };
}

// What a loss actually costs out of the hold: half of it, up to six units, from
// the most valuable good aboard.
function holdLoss(state) {
  const best = GOODS.filter((g) => (state.cargo[g.id] || 0) > 0).sort((a, b) => b.base - a.base)[0];
  return best
    ? { good: best, qty: Math.min(6, Math.ceil(cargoUnits(state) / 2), state.cargo[best.id]) }
    : null;
}

// Every number the player is shown, and the same numbers the resolution uses,
// so the card can never promise something the fight does not do.
export function terms(state, enc) {
  return {
    hold: holdLoss(state),
    demandLabel: enc.demand.credits
      ? `${enc.demand.credits} CR`
      : `${enc.demand.qty} ${GOOD_BY_ID[enc.demand.goodId].name}`,
    canPay: enc.demand.credits ? state.credits >= enc.demand.credits : true,
    odds: oddsLabel(state, enc),
    salvage: 60 + enc.strength * 60,
    winHull: 4 + enc.strength * 2,
    lossHull: 10 + enc.strength * 4,
    runFuel: 8 + enc.strength * 2,
    runHull: 2 + enc.strength,
  };
}

function winChance(state, enc) {
  return Math.max(0.08, Math.min(0.9, 0.35 + state.hull / 220 - enc.strength * 0.1));
}

function oddsLabel(state, enc) {
  const p = winChance(state, enc);
  if (p > 0.65) return 'you have the edge';
  if (p > 0.45) return 'close to even';
  return 'they are heavier than you';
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
  state.fuel = Math.max(0, state.fuel - t.runFuel);
  state.hull = Math.max(1, state.hull - t.runHull);
  return { tone: 'info', text: `You burn clear: ${t.runFuel} fuel, ${t.runHull} hull from the parting shot.` };
}
