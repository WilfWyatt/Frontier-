// Wiring. Owns the run state (credits, fuel, hull, cargo), applies player
// actions, and hands the result to the renderer.

import { GOOD_BY_ID } from './data.js';
import { attention, attentionRank, breakForIt, maybeAmbush, openFire, payOff } from './encounters.js';
import { generateGalaxy, hasPermit, raceForSystem, RETIRE_STAKE } from './galaxy.js';
import { advanceMarket, cargoFree, portrait, trade } from './market.js';
import { recordRun } from './records.js';
import { loadRun, saveRun } from './save.js';
import { render } from './ui.js';

const START_CREDITS = 1400;
const CARGO_CAP = 20;
const FUEL_MAX = 100;
const HULL_MAX = 100;
const REFUEL_PRICE = 7;
const REPAIR_PRICE = 10;
const MINE_CYCLE = 4;
const DISTRESS_COST = 250;
const DISTRESS_FUEL = 45;
const DEFAULT_SEED = 'frontier-01';

const state = {
  seed: DEFAULT_SEED,
  galaxy: null,
  view: 'chart',
  selectedId: null,
  currentId: null,
  credits: START_CREDITS,
  startCredits: START_CREDITS,
  fuel: FUEL_MAX,
  hull: HULL_MAX,
  hullMax: HULL_MAX,
  cargo: {},
  cargoCap: CARGO_CAP,
  log: [],
  seq: 0,
  jumps: 0,
  encounter: null,
  commission: null,
  encounters: 0,
  attentionId: null,
  retired: null,
};

state.current = () => state.galaxy.systems.find((s) => s.id === state.currentId);

// Every change paints and then saves, through one place, so what a refresh
// resumes is exactly what is on screen.
const draw = () => {
  watchAttention();
  render(state);
  saveRun(state);
};

// The frontier prices you by what you are worth, so a band change is an event
// and gets said once. The first draw only records where the run stands, which
// is also what keeps a resumed save from announcing itself on every refresh.
function watchAttention() {
  const band = attention(state);
  const previous = state.attentionId;
  if (previous === band.id) return;
  state.attentionId = band.id;
  if (previous === null) return;
  if (attentionRank(band.id) <= attentionRank(previous)) return;
  log(`Attention: ${band.label} — ${band.note}.`, band.id === 'hunted' ? 'bad' : 'info');
}

// Stranded means: no station, no gas giant, and not enough fuel to take any
// lane out. That is the one state the game must never leave you in.
state.stranded = () => {
  const system = state.current();
  if (!system || system.station || system.hasScoop) return false;
  const cheapest = Math.min(...system.links.map((l) => l.fuel));
  return state.fuel < cheapest;
};

// ---------------------------------------------------------------- logging

function log(text, tone = 'info') {
  state.seq += 1;
  state.log.push({ text, tone, seq: state.seq });
  if (state.log.length > 40) state.log.shift();
}

// Every action that cannot proceed logs why and repaints. One shape, rather
// than a log/render/return triple copied through a dozen branches.
function fail(text) {
  log(text, 'bad');
  draw();
}

// ---------------------------------------------------------------- galaxy

function snapshot(system) {
  return portrait(state.galaxy, system).map((p) => ({ id: p.id, buy: p.buy, sell: p.sell }));
}

function newGalaxy(seed) {
  state.seed = seed;
  state.galaxy = generateGalaxy(seed);
  state.view = 'chart';
  state.credits = START_CREDITS;
  state.startCredits = START_CREDITS;
  state.fuel = FUEL_MAX;
  state.hull = HULL_MAX;
  state.cargo = {};
  state.log = [];
  state.seq = 0;
  state.jumps = 0;
  state.encounter = null;
  state.commission = null;
  state.encounters = 0;
  state.attentionId = null;
  state.retired = null;

  const systems = state.galaxy.systems;
  const start = systems.find((s) => s.raceId === 'drift' && s.station)
    || systems.find((s) => s.station)
    || systems[0];

  state.currentId = start.id;
  state.selectedId = start.id;
  start.visited = true;
  start.lastKnown = snapshot(start);

  log(`Seed "${seed}" — ${systems.length} systems, ${state.galaxy.races.length} races logged.`, 'info');
  log(`Docked at ${start.name}. ${start.raceName} runs a rendezvous here and answers to nobody.`, 'info');

  if (location.hash !== `#seed=${encodeURIComponent(seed)}`) {
    history.replaceState(null, '', `#seed=${encodeURIComponent(seed)}`);
  }
  draw();
}

// ---------------------------------------------------------------- actions

function select(id) {
  state.selectedId = id;
  draw();
}

function jump(id) {
  if (state.encounter) return fail('Deal with the interception before you jump.');
  const from = state.current();
  const to = state.galaxy.systems.find((s) => s.id === id);
  const link = from.links.find((l) => l.to === id);

  if (!link) return fail(`No charted lane from ${from.name} to there.`);
  if (state.fuel < link.fuel) return fail(`Not enough fuel: ${link.fuel} needed, ${state.fuel} in the tanks.`);

  state.fuel -= link.fuel;
  state.currentId = to.id;
  state.selectedId = to.id;
  state.view = 'chart';
  state.jumps += 1;
  lapseCommission();
  // Time passes in every system, not just the one you left: stations restock
  // while you fly, which is what makes a route worth working twice.
  advanceMarket(state.galaxy);

  if (!to.visited) {
    to.visited = true;
    log(`Jumped to ${to.name} — ${link.fuel} fuel. First entry logged.`, 'info');
  } else {
    log(`Jumped to ${to.name} — ${link.fuel} fuel.`, 'info');
  }

  if (to.raceId === 'sixth') {
    log('The archive lists a race in this system. There is nothing here.', 'bad');
  }

  const ambush = maybeAmbush(state, state.galaxy, from, to);
  if (ambush) {
    state.encounter = ambush;
    state.view = 'encounter';
    log(`${ambush.name} intercept you in ${to.name}.`, 'bad');
  }
  draw();
}

// An interdiction is resolved in one step: the choice is the decision, so
// nothing else is available while one is open.
function resolveEncounter(resolve) {
  const encounter = state.encounter;
  if (!encounter) return;
  const report = resolve(state, encounter);
  state.encounter = null;
  state.view = 'chart';
  state.encounters += 1;
  log(report.text, report.tone);
  draw();
}

// On a stacked (narrow) layout the trade table sits above the dossier, so
// opening it while scrolled past it would look like nothing happened.
function revealLeftPane() {
  if (window.innerWidth > 1080) return;
  const pane = document.getElementById('pane-left');
  if (pane && pane.getBoundingClientRect().top < 0) pane.scrollIntoView({ block: 'start' });
}

function dock() {
  if (state.encounter) return fail('No docking until the interception is settled.');
  const system = state.current();
  if (!system.station) return fail('No station in this system. Nothing to dock with.');
  system.lastKnown = snapshot(system);
  system.visited = true;
  state.view = 'market';
  log(`Docked at ${system.name}. Demand board read, prices live.`, 'info');
  draw();
  revealLeftPane();
}

function chart() {
  state.view = 'chart';
  draw();
  revealLeftPane();
}

// Capital worlds are shut until the race trusts you enough to let you down.
function clearedForLandfall(system) {
  if (hasPermit(state.galaxy, system)) return true;
  fail(`${system.raceName} has not cleared you for landfall.`);
  return false;
}

function scan(planetId) {
  const system = state.current();
  if (!clearedForLandfall(system)) return;
  const planet = system.planets.find((p) => p.id === planetId);
  if (!planet || planet.scanned) return;
  planet.scanned = true;
  const found = planet.resources.length
    ? planet.resources.map((r) => `${GOOD_BY_ID[r.goodId].name} ${r.remaining}`).join(', ')
    : 'no extractable deposits';
  log(`Scanned ${planet.name}: ${planet.typeLabel.toLowerCase()}, ${planet.atmosphere.toLowerCase()} atmosphere. ${found}.`, 'info');
  draw();
}

function sweep() {
  const system = state.current();
  if (!clearedForLandfall(system)) return;
  const fresh = system.planets.filter((p) => !p.scanned);
  if (!fresh.length) return fail('Every body in this system is already surveyed.');
  for (const planet of fresh) planet.scanned = true;
  log(`Sensor sweep in ${system.name}: ${fresh.length} bod${fresh.length === 1 ? 'y' : 'ies'} surveyed.`, 'good');
  draw();
}

function mine(planetId, goodId) {
  const system = state.current();
  if (!clearedForLandfall(system)) return;
  const planet = system.planets.find((p) => p.id === planetId);
  if (!planet || !planet.scanned) return fail('No survey data for that body.');
  if (!planet.landable) return fail(`${planet.name} has no surface to put a lander on.`);
  const deposit = planet.resources.find((r) => r.goodId === goodId);
  if (!deposit || deposit.remaining <= 0) return fail('That seam is worked out.');
  if (cargoFree(state) === 0) return fail('Cargo hold is full.');
  if (planet.hazard >= state.hull) {
    return fail(`${planet.name}'s atmosphere would take the lander apart. Repair the hull before you go back down.`);
  }

  const units = Math.min(MINE_CYCLE, deposit.remaining, cargoFree(state));
  const good = GOOD_BY_ID[goodId];
  deposit.remaining -= units;
  state.cargo[goodId] = (state.cargo[goodId] || 0) + units;
  if (planet.hazard > 0) state.hull = Math.max(1, state.hull - planet.hazard);

  log(
    `Extracted ${units} ${good.name} from ${planet.name}.${planet.hazard > 0 ? ` Hull −${planet.hazard}.` : ' No hull cost.'}`,
    planet.hazard > 0 ? 'info' : 'good',
  );
  if (deposit.remaining === 0) log(`${planet.name}: ${good.name} seam exhausted.`, 'bad');
  draw();
}

function buy(goodId, qty) {
  const system = state.current();
  if (!system.station) return fail('No market here.');
  const report = trade(state, state.galaxy, system, goodId, 'buy', qty);

  if (report.units === 0) {
    if (cargoFree(state) === 0) return fail('Cargo hold is full.');
    if (system.stock[goodId] <= 1) return fail(`They will not sell the last of their ${report.good}.`);
    return fail(`Not enough credits for a single unit of ${report.good}.`);
  }

  const walk = walked(report);
  log(`Bought ${report.units} ${report.good} ${walk} — ${report.total} CR.`, 'info');
  if (report.units < qty) log('Stopped early: out of credits, stock or hold space.', 'bad');
  draw();
}

function sell(goodId, qty) {
  const system = state.current();
  if (!system.station) return fail('No market here.');
  const race = raceForSystem(state.galaxy, system);
  const report = trade(state, state.galaxy, system, goodId, 'sell', qty);

  if (report.units === 0) return fail(`No ${report.good} in the hold.`);

  const walk = walked(report);
  let note = '';
  let tone = 'info';
  if (race && race.needs === goodId) {
    // The trust itself is applied by market.trade(), which is where every sale
    // happens; this branch only puts it in the log.
    note = ` ${race.short} will remember that.`;
    tone = 'good';
  } else if (race && race.surplus === goodId) {
    note = ` ${race.short} already makes this. Bad price, as expected.`;
  }
  log(`Sold ${report.units} ${report.good} ${walk} — +${report.total} CR.${note}`, tone);
  draw();
}

// "12→9" is the point of the trade: the price walked because you moved the
// stock. Returns a plain "@ 12" when the market never moved.
function walked(report) {
  return report.first === report.last ? `@ ${report.first}` : `${report.first}→${report.last}`;
}

// How many units of something the current credits cover.
function affordable(cost, wanted) {
  return Math.min(wanted, Math.floor(state.credits / cost));
}

function refuel() {
  const system = state.current();
  if (state.fuel >= FUEL_MAX) return fail('Tanks are already full.');
  if (system.hasScoop) {
    state.fuel = FUEL_MAX;
    log('Scooped a full load out of the gas giant. No charge, no station, no questions.', 'good');
    draw();
    return;
  }
  if (!system.station) return fail('No station and no gas giant. Nothing here to refuel from.');

  const units = affordable(REFUEL_PRICE, FUEL_MAX - state.fuel);
  if (units <= 0) return fail('Not enough credits for fuel.');

  state.credits -= units * REFUEL_PRICE;
  state.fuel += units;
  log(`Refuelled ${units}% for ${units * REFUEL_PRICE} CR.`, 'info');
  draw();
}

function repair() {
  const system = state.current();
  if (!system.station) return fail('No dockyard here. Hobbling back with a bad hull is the job.');
  if (state.hull >= state.hullMax) return fail('Hull is already sound.');
  const points = affordable(REPAIR_PRICE, state.hullMax - state.hull);
  if (points <= 0) return fail('Not enough credits for a single point of hull.');
  state.credits -= points * REPAIR_PRICE;
  state.hull += points;
  log(`Patched ${points} hull for ${points * REPAIR_PRICE} CR.`, 'info');
  draw();
}

function nearestStation(fromId) {
  const seen = new Set([fromId]);
  const queue = [fromId];
  while (queue.length) {
    const id = queue.shift();
    const system = state.galaxy.systems.find((s) => s.id === id);
    if (system.station) return system;
    for (const link of system.links) {
      if (!seen.has(link.to)) {
        seen.add(link.to);
        queue.push(link.to);
      }
    }
  }
  return null;
}

// The escape hatch for an empty tank in an empty system. It costs, loudly.
function distress() {
  if (!state.stranded()) return fail('You are not stranded. Save the call.');
  const from = state.current();
  const target = nearestStation(from.id);
  if (!target) return fail('No station answers. That is a problem.');
  const jettisoned = Object.values(state.cargo).reduce((a, b) => a + b, 0);
  state.cargo = {};
  state.credits = Math.max(0, state.credits - DISTRESS_COST);
  state.fuel = DISTRESS_FUEL;
  state.currentId = target.id;
  state.selectedId = target.id;
  state.view = 'chart';
  log(`A hauler answers out of ${target.name}. ${DISTRESS_COST} CR and ${jettisoned} units of cargo to be towed clear.`, 'bad');
  draw();
}

// ---------------------------------------------------------------- commission

// The clock is jumps, not seconds: a commission is a route, not a wait.
function lapseCommission() {
  const comm = state.commission;
  if (!comm || state.jumps <= comm.due) return;
  comm.status = 'lapsed';
  state.commission = null;
  const station = state.galaxy.systems.find((s) => s.id === comm.stationId);
  const race = station ? raceForSystem(state.galaxy, station) : null;
  if (race) race.trust = Math.max(0, race.trust - 1);
  log(`The commission at ${comm.stationName} lapsed. ${comm.qty} ${GOOD_BY_ID[comm.goodId].name} never arrived.`, 'bad');
}

function acceptCommission() {
  const system = state.current();
  const comm = system.commission;
  if (!comm || comm.status !== 'posted') return fail('Nothing on this board to take.');
  if (state.commission) return fail('Finish the commission you already have.');

  comm.status = 'active';
  comm.due = state.jumps + comm.window;
  comm.stationId = system.id;
  comm.stationName = system.name;
  state.commission = comm;
  log(`Commission taken: ${comm.qty} ${GOOD_BY_ID[comm.goodId].name} to ${system.name} inside ${comm.window} jumps.`, 'good');
  draw();
}

function deliverCommission() {
  const system = state.current();
  const comm = state.commission;
  if (!comm) return fail('No commission active.');
  if (comm.stationId !== system.id) return fail(`The board that posted it is at ${comm.stationName}.`);

  const good = GOOD_BY_ID[comm.goodId];
  const held = state.cargo[comm.goodId] || 0;
  if (held < comm.qty) return fail(`The board wants ${comm.qty} ${good.name}; you have ${held}.`);

  state.cargo[comm.goodId] = held - comm.qty;
  if (state.cargo[comm.goodId] === 0) delete state.cargo[comm.goodId];
  state.credits += comm.reward;
  comm.status = 'paid';
  state.commission = null;

  const race = raceForSystem(state.galaxy, system);
  if (race) race.trust += 2;
  log(`Commission met. ${comm.reward} CR from ${system.raceName}, and they will remember it.`, 'good');
  draw();
}

// The end of a run. A homeworld that has let you down and enough credits that
// stopping is a choice, not a wreck — the two halves of the arc, checked
// together, so the licence is only ever handed back to a captain who arrived.
function retire() {
  if (state.encounter) return fail('Settle the interception first.');
  const system = state.current();
  if (!system.gated) return fail('Retirement is a homeworld formality. There is no board here to take a licence.');
  if (!hasPermit(state.galaxy, system)) {
    return fail(`${system.raceName} has not cleared you for landfall, let alone retirement.`);
  }
  if (state.credits < RETIRE_STAKE) {
    return fail(`The board wants ${RETIRE_STAKE} CR clear to take the licence. You have ${Math.round(state.credits)}.`);
  }

  const record = recordRun(state.seed, { credits: state.credits, jumps: state.jumps });
  state.retired = {
    seed: state.seed,
    credits: Math.round(state.credits),
    jumps: state.jumps,
    hull: state.hull,
    encounters: state.encounters,
    trust: Math.max(...state.galaxy.races.map((r) => r.trust)),
    systemName: system.name,
    raceName: system.raceName,
    record,
  };
  state.view = 'retired';
  log(`Retired at ${system.name}. ${Math.round(state.credits)} CR clear and ${state.jumps} jumps flown. The board takes the licence.`, 'good');
  draw();
}

function regenerate() {
  const input = document.getElementById('seed-input');
  const raw = (input && input.value.trim()) || DEFAULT_SEED;
  newGalaxy(raw);
}

function randomise() {
  const seed = `f-${Math.random().toString(36).slice(2, 8)}`;
  const input = document.getElementById('seed-input');
  if (input) input.value = seed;
  newGalaxy(seed);
}

// ---------------------------------------------------------------- events

function activate(element) {
  const { action, id, good, planet, qty } = element.dataset;
  switch (action) {
    case 'select': select(id); break;
    case 'jump': jump(id); break;
    case 'buy': buy(good, Number(qty) || 1); break;
    case 'sell': sell(good, Number(qty) || 1); break;
    case 'scan': scan(planet); break;
    case 'mine': mine(planet, good); break;
    case 'sweep': sweep(); break;
    case 'dock': dock(); break;
    case 'chart': chart(); break;
    case 'refuel': refuel(); break;
    case 'repair': repair(); break;
    case 'distress': distress(); break;
    case 'accept': acceptCommission(); break;
    case 'deliver': deliverCommission(); break;
    case 'pay': resolveEncounter(payOff); break;
    case 'fight': resolveEncounter(openFire); break;
    case 'run': resolveEncounter(breakForIt); break;
    case 'retire': retire(); break;
    case 'again': newGalaxy(state.seed); break;
    case 'newseed': randomise(); break;
    case 'regen': regenerate(); break;
    case 'randomise': randomise(); break;
    default: break;
  }
}

document.addEventListener('click', (event) => {
  const element = event.target.closest('[data-action]');
  if (!element || element.disabled) return;
  activate(element);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const element = event.target.closest ? event.target.closest('[data-action]') : null;
  // A real button already turns Enter and Space into a click; handling the key
  // here as well would fire the action twice.
  if (!element || element.tagName === 'BUTTON' || element.tagName === 'INPUT') return;
  event.preventDefault();
  activate(element);
});

const seedInput = document.getElementById('seed-input');
if (seedInput) {
  seedInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      regenerate();
    }
  });
}

// ---------------------------------------------------------------- boot

function seedFromHash() {
  const match = /seed=([^&]+)/.exec(location.hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]) || null;
  } catch {
    return null;
  }
}

function resume(run) {
  state.galaxy = run.galaxy;
  state.seed = run.seed;
  state.credits = run.credits;
  state.startCredits = run.startCredits || START_CREDITS;
  state.fuel = run.fuel;
  state.hull = run.hull;
  state.hullMax = run.hullMax;
  state.cargo = run.cargo || {};
  state.cargoCap = run.cargoCap;
  state.jumps = run.jumps;
  state.currentId = run.currentId;
  state.selectedId = run.selectedId;
  state.log = run.log || [];
  state.seq = run.seq || 0;
  state.encounter = run.encounter || null;
  state.encounters = run.encounters || 0;
  state.retired = run.retired || null;
  // Silent on the first paint: a resumed run should not announce its band.
  state.attentionId = null;
  state.view = ['chart', 'market', 'encounter'].includes(run.view) ? run.view : 'chart';
  if (state.retired) state.view = 'retired';
  // The commission lives inside the generated record, so it is re-linked by
  // status rather than duplicated in the save. Its clock comes back with it.
  state.commission = state.galaxy.systems.map((s) => s.commission).find((c) => c && c.status === 'active') || null;

  if (location.hash !== `#seed=${encodeURIComponent(run.seed)}`) {
    history.replaceState(null, '', `#seed=${encodeURIComponent(run.seed)}`);
  }
  draw();
}

// A save resumes unless the link names a different galaxy, so opening a shared
// seed still starts that galaxy from the beginning.
const saved = loadRun();
const wanted = seedFromHash();
if (saved && (!wanted || wanted === saved.seed) && saved.galaxy.systems.some((s) => s.id === saved.currentId)) {
  resume(saved);
} else {
  newGalaxy(wanted || DEFAULT_SEED);
}

// Exposed so the slice can be poked at from the console during review.
window.FRONTIER = { state, newGalaxy, GOOD_BY_ID, render };
