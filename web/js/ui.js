// Rendering only. Everything here reads state and produces markup; nothing
// here mutates the galaxy.

import { GOOD_BY_ID } from './data.js';
import { attention, cargoValue, laneRisk, terms } from './encounters.js';
import {
  hasPermit, nearestGated, nearestPermitted, PERMIT_TRUST, raceForSystem, RETIRE_STAKE,
} from './galaxy.js';
import { buyersOf, cargoFree, cargoTotal, portrait } from './market.js';

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const amount = (n) => Math.round(n).toLocaleString('en-US');

const goodName = (id) => (GOOD_BY_ID[id] ? GOOD_BY_ID[id].name : id);

// A region is only written when its markup actually changed. Replacing innerHTML
// on every action reset the chart's pan and the dossier's scroll and made the
// browser re-lay-out the whole document, which is what made it feel jumpy.
const painted = new Map();

function paint(id, html) {
  const el = document.getElementById(id);
  if (!el || painted.get(id) === html) return;
  const { scrollTop, scrollLeft } = el;
  painted.set(id, html);
  el.innerHTML = html;
  el.scrollTop = scrollTop;
  el.scrollLeft = scrollLeft;
}

// Is the lane from the current system to `other` inside the tanks?
function inRange(state, current, other) {
  const link = current.links.find((l) => l.to === other.id);
  return Boolean(link) && state.fuel >= link.fuel;
}

function subLabel(system) {
  if (system.role === 'empty') return 'NO SIGNAL';
  if (system.role === 'wild') return 'UNCLAIMED';
  if (system.role === 'anchorage') return 'ANCHORAGE';
  return 'HOMEWORLD';
}

// ---------------------------------------------------------------- top bar

export function renderTop(state) {
  const credits = document.getElementById('stat-credits');
  const fuel = document.getElementById('stat-fuel');
  const hull = document.getElementById('stat-hull');
  const cargo = document.getElementById('stat-cargo');
  const system = document.getElementById('stat-system');
  if (!credits) return;

  credits.textContent = `${amount(state.credits)} CR`;
  fuel.textContent = `${state.fuel}%`;
  fuel.classList.toggle('warn', state.fuel < 20);
  hull.textContent = `${state.hull}/${state.hullMax}`;
  hull.classList.toggle('warn', state.hull < 40);
  cargo.textContent = `${cargoTotal(state)}/${state.cargoCap}`;
  cargo.classList.toggle('warn', cargoFree(state) === 0);
  system.textContent = state.galaxy ? state.current().name : '—';

  // How hard the frontier is leaning on you, which is a function of what the
  // run is worth — so it climbs on its own as the hold fills up.
  const att = document.getElementById('stat-attention');
  if (att) {
    const band = attention(state);
    att.textContent = band.label;
    att.className = `band band-${band.id}`;
    att.title = band.note;
  }
}

// The run's one standing goal, visible from the first jump whatever view you
// are in: what stopping costs, and what is left between you and it. The pace
// line is the run's own earnings per jump, so it corrects itself if you spend a
// leg mining instead of trading.
export function renderGoal(state) {
  const goal = document.getElementById('goal');
  const text = document.getElementById('goal-text');
  const fill = document.getElementById('goal-fill');
  if (!goal || !text || !fill) return;

  goal.hidden = Boolean(state.retired);
  if (state.retired) return;

  const credits = state.credits;
  const ready = credits >= RETIRE_STAKE;
  const filled = Math.max(0, Math.min(1, credits / RETIRE_STAKE));
  fill.style.width = `${(filled * 100).toFixed(1)}%`;
  goal.classList.remove('goal-ready', 'goal-held');

  // Where to spend it, not just that it can be spent: retirement is a homeworld
  // formality, so the line names the nearest one that has cleared you.
  if (ready) {
    const here = nearestPermitted(state.galaxy, state.current());
    if (!here) {
      // The money is there and the permit is not. That is the one ending the
      // slice must not leave hanging, so the line names the race, the shortage
      // that opens it and how far along that is.
      goal.classList.add('goal-held');
      const gate = nearestGated(state.galaxy, state.current());
      const race = gate ? raceForSystem(state.galaxy, gate.system) : null;
      text.innerHTML = race && race.needs
        ? `<b>${amount(credits)} CR</b> — no homeworld has cleared you: sell <b>${esc(goodName(race.needs))}</b> to ${esc(race.name)}, ${race.trust}/${PERMIT_TRUST} trust`
        : `<b>${amount(credits)} CR</b> — no homeworld has cleared you for landfall yet`;
      return;
    }
    goal.classList.add('goal-ready');
    const where = here.jumps === 0
      ? 'the board here will take the licence'
      : `hand it back at ${here.system.name} · ${here.jumps} jump${here.jumps === 1 ? '' : 's'}`;
    text.innerHTML = `<b>${amount(credits)} CR</b> — ${where}`;
    return;
  }

  const short = RETIRE_STAKE - credits;
  const earned = credits + cargoValue(state) - (state.startCredits ?? credits);
  const pace = state.jumps > 2 && earned > 0
    ? ` <span class="goal-pace">· ≈${Math.ceil(short / (earned / state.jumps))} jumps at this pace</span>`
    : '';
  text.innerHTML = `<b>${amount(credits)} / ${amount(RETIRE_STAKE)} CR</b> · ${amount(short)} to go${pace}`;
}

// ---------------------------------------------------------------- chart

export function renderChart(state) {
  const galaxy = state.galaxy;
  const current = state.current();

  const lanes = galaxy.lanes.map((lane) => {
    const a = galaxy.systems[lane.a];
    const b = galaxy.systems[lane.b];
    const touchesCurrent = a.id === current.id || b.id === current.id;

    let cls = 'lane';
    if (touchesCurrent) {
      cls = inRange(state, current, a.id === current.id ? b : a) ? 'lane lane-active' : 'lane lane-unreachable';
    }
    return `<line class="${cls}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>`;
  }).join('');

  const nodes = galaxy.systems.map((system) => {
    const isCurrent = system.id === current.id;
    const isSelected = system.id === state.selectedId;
    const cls = [
      'node-hit',
      isCurrent ? 'node-current' : '',
      isSelected && !isCurrent ? 'node-selected' : '',
    ].filter(Boolean).join(' ');

    const tick = system.station
      ? `<line class="station-tick" x1="${system.x - 4}" y1="${system.y - 22}" x2="${system.x + 4}" y2="${system.y - 22}"></line>`
      : '';

    return `
      <g class="${cls}" data-action="select" data-id="${esc(system.id)}" role="button" tabindex="0"
         aria-label="${esc(system.name)} — ${esc(system.raceName || 'unclaimed')}">
        ${tick}
        <circle class="node-ring" cx="${system.x}" cy="${system.y}" r="15"></circle>
        <circle class="node-core" cx="${system.x}" cy="${system.y}" r="4" style="fill:${esc(system.colour)}"></circle>
        <text class="node-label" x="${system.x}" y="${system.y + 31}">${esc(system.name)}</text>
        <text class="node-sub" x="${system.x}" y="${system.y + 45}">${subLabel(system)}</text>
      </g>`;
  }).join('');

  paint('map-wrap', `
    <svg id="map" viewBox="0 0 ${galaxy.width} ${galaxy.height}" preserveAspectRatio="xMidYMid meet"
         role="img" aria-label="Chart of ${galaxy.systems.length} systems">
      <g>${lanes}</g>
      <g>${nodes}</g>
    </svg>`);
}

export function renderDemandBoard(state) {
  paint('demand-board', state.galaxy.races.map((race) => {
    const need = race.needs ? goodName(race.needs) : null;
    const premium = race.premium ? goodName(race.premium) : null;
    const demand = need
      ? `needs <b>${esc(need)}</b>${premium ? ` · pays over for ${esc(premium)}` : ''}`
      : 'no demand board';
    const trust = race.trust > 0 ? `<span class="demand-trust">+${race.trust}</span>` : '';
    return `
      <div class="demand-row">
        <span class="demand-dot" style="background:${esc(race.colour)}"></span>
        <span class="demand-name">${esc(race.short)}</span>
        <span class="demand-need">${demand}</span>
        ${trust}
      </div>`;
  }).join(''));
}

export function renderCommissionStrip(state) {
  const comm = state.commission;
  if (!comm) {
    paint('commission-strip', '');
    return;
  }
  const left = Math.max(0, comm.due - state.jumps);
  paint('commission-strip', `
    <span class="comm-tag">COMMISSION</span>
    <span>${comm.qty} ${esc(goodName(comm.goodId))} → ${esc(comm.stationName)}</span>
    <b class="comm-left">${left} jump${left === 1 ? '' : 's'} left · ${amount(comm.reward)} CR</b>`);
}

// ---------------------------------------------------------------- planets

function planetBlock(planet, isCurrent, state, denied) {
  if (denied) {
    return `
      <div class="planet planet-unknown">
        <div class="planet-head">${esc(planet.name)} <span class="denied">ENTRY DENIED</span></div>
        <div class="planet-surface">No permit for this world. The surface is not yours to walk on.</div>
      </div>`;
  }

  if (!planet.scanned) {
    return `
      <div class="planet planet-unknown">
        <div class="planet-head">${esc(planet.name)} <span>UNSURVEYED</span></div>
        <div class="planet-surface">No survey data. Long-range return is a body of indeterminate class.</div>
        <div class="res-list">
          <button class="btn btn-small" data-action="scan" data-planet="${esc(planet.id)}"
            ${isCurrent ? '' : 'disabled'}>SCAN</button>
        </div>
      </div>`;
  }

  const deposits = planet.resources.length
    ? planet.resources.map((res) => {
      const name = goodName(res.goodId);
      if (res.remaining <= 0) {
        return `<div class="dep"><span class="dep-name">${esc(name)}</span><span class="dep-left">seam exhausted</span></div>`;
      }
      const full = cargoFree(state) === 0;
      const tooHurt = state.hull <= planet.hazard;
      const blocked = !isCurrent || !planet.landable || full || tooHurt;
      const reason = !isCurrent ? 'jump here first'
        : !planet.landable ? 'no landing'
          : full ? 'hold full'
            : tooHurt ? 'hull too low' : '';
      return `
        <div class="dep">
          <span class="dep-name">${esc(name)}</span>
          <span class="dep-left">${res.remaining} left</span>
          <button class="btn btn-small" data-action="mine" data-planet="${esc(planet.id)}"
            data-good="${esc(res.goodId)}" ${blocked ? 'disabled' : ''}>MINE</button>
          ${reason ? `<span class="dep-done">${esc(reason)}</span>` : ''}
        </div>`;
    }).join('')
    : '<div class="dep"><span class="dep-done">no extractable deposits</span></div>';

  const hasWork = planet.resources.some((r) => r.remaining > 0);
  let hazard = '';
  if (planet.landable && hasWork) {
    hazard = planet.hazard > 0
      ? `<div class="hazard">${esc(planet.atmosphere)} atmosphere — each extraction costs ${planet.hazard} hull</div>`
      : '<div class="hazard hazard-safe">Sealed-suit landing — no hull cost</div>';
  }

  return `
    <div class="planet">
      <div class="planet-head">${esc(planet.name)} <span>${esc(planet.typeLabel)}</span></div>
      <div class="planet-surface">${esc(planet.surface)}. ${esc(planet.atmosphere)} atmosphere, ${planet.gravity}g.</div>
      <div class="deposits">${deposits}</div>
      ${hazard}
    </div>`;
}

// ---------------------------------------------------------------- dossier

export function renderDossier(state) {
  const pane = document.getElementById('pane-right');
  if (!pane) return;

  // A retired run has no business offering lanes: the whole pane is the note
  // on the door.
  if (state.retired) {
    paint('pane-right', `
      <div class="dossier-title">
        <h2>${esc(state.retired.systemName)}</h2>
        <span class="tag tag-station">CLOSED</span>
      </div>
      <p class="lede">The licence is handed back. No board to trade with, no lane worth the fuel, and nothing left aboard to sell.</p>`);
    return;
  }

  const galaxy = state.galaxy;
  const current = state.current();
  const system = galaxy.systems.find((s) => s.id === state.selectedId) || current;
  const race = system.raceId ? galaxy.races.find((r) => r.id === system.raceId) : null;
  const isCurrent = system.id === current.id;
  const link = current.links.find((l) => l.to === system.id);

  const stationTag = system.station
    ? '<span class="tag tag-station">STATION</span>'
    : system.role === 'empty'
      ? '<span class="tag tag-empty">NO SIGNAL</span>'
      : '<span class="tag tag-wild">NO MARKET</span>';

  const raceLine = race
    ? `<div class="kv"><span>Authority</span><b style="color:${esc(race.colour)}">${esc(race.name)}</b></div>`
    : '<div class="kv"><span>Authority</span><b>None recorded</b></div>';

  const permitted = hasPermit(galaxy, system);

  // A capital's answer to you depends on whether they have let you in.
  let access = null;
  if (race) {
    access = system.gated
      ? permitted
        ? { text: 'Permit held. The surface is open to your survey.', colour: 'var(--green)' }
        : { text: `${race.offLimits} ${race.trust}/${PERMIT_TRUST} trust.`, colour: 'var(--red)' }
      : { text: race.offLimits, colour: 'var(--dim)' };
  }

  const demandRows = system.demandBoard ? [
    system.demandBoard.needs
      ? `<div class="kv"><span>Short of</span><b style="color:var(--amber)">${esc(goodName(system.demandBoard.needs))}</b></div>` : '',
    system.demandBoard.premium
      ? `<div class="kv"><span>Overpays for</span><b style="color:var(--violet)">${esc(goodName(system.demandBoard.premium))}</b></div>` : '',
    system.demandBoard.surplus
      ? `<div class="kv"><span>Produces</span><b style="color:var(--green)">${esc(goodName(system.demandBoard.surplus))}</b></div>` : '',
  ].join('') : '';

  const unscanned = system.planets.filter((p) => !p.scanned).length;
  const planets = system.planets.map((planet) => planetBlock(planet, isCurrent, state, !permitted)).join('');

  const lastKnown = system.lastKnown && system.station && !isCurrent
    ? `<div class="section-label">LAST KNOWN PRICES</div>
       <div class="price-grid">${system.lastKnown.map((p) => `
         <div><span>${esc(goodName(p.id))}</span><b>${p.buy}</b></div>`).join('')}</div>`
    : '';

  let travel;
  if (isCurrent) {
    travel = system.station
      ? '<button class="btn btn-primary" data-action="dock">DOCK &amp; TRADE</button>'
      : '<button class="btn" disabled>NO STATION HERE</button>';
  } else if (link) {
    const canJump = state.fuel >= link.fuel;
    travel = `<button class="btn btn-primary" data-action="jump" data-id="${esc(system.id)}" ${canJump ? '' : 'disabled'}>
      JUMP — ${link.fuel} FUEL${canJump ? '' : ' (SHORT)'}</button>`;
  } else {
    travel = '<button class="btn" disabled>NO DIRECT LANE</button>';
  }

  const stranded = state.stranded();
  if (stranded) {
    travel += '<button class="btn btn-small" data-action="distress" style="border-color:var(--red);color:var(--red)">DISTRESS CALL</button>';
  }

  // The endgame, stated only where it can actually be reached: a homeworld that
  // has let you down is the one place a licence can be handed back.
  let retireNote = '';
  if (isCurrent && system.gated && permitted) {
    const short = RETIRE_STAKE - state.credits;
    retireNote = short > 0
      ? `<div class="retire-note">The board here would take a licence from a captain with <b>${amount(RETIRE_STAKE)} CR</b> clear. You are <b>${amount(short)} CR</b> short.</div>`
      : `<div class="retire-note retire-ready">
           <span>You could stop here: <b>${amount(state.credits)} CR</b> clear, and the board would take the hull and the licence without a word.</span>
           <button class="btn btn-primary" data-action="retire">RETIRE</button>
         </div>`;
  }

  const fuelNote = system.hasScoop
    ? '<p class="lede" style="color:var(--amber)">Gas giant present — fuel can be scooped here without a station.</p>'
    : '';

  const trafficNote = link && !isCurrent
    ? `<p class="lede" style="color:var(--dim)">Lane traffic: ${esc(laneRisk(current, system, state).note)}.</p>`
    : '';

  const surveyNote = !isCurrent
    ? '<p class="lede" style="color:var(--dim)">Sensors are local. Jump here to survey the bodies.</p>'
    : '';

  const previousKey = pane.dataset.systemKey;
  paint('pane-right', `
    <div class="dossier-title">
      <h2>${esc(system.name)}</h2>
      ${stationTag}
    </div>
    ${raceLine}
    <p class="lede">${esc(system.note)}</p>
    ${race ? `<p class="lede" style="color:var(--text)">${esc(race.doctrine)}</p>` : ''}
    ${access ? `<div class="kv kv-block"><span>Homeworld access</span><b style="color:${access.colour}">${esc(access.text)}</b></div>` : ''}

    ${demandRows ? `<div class="section-label">DEMAND BOARD</div>${demandRows}` : ''}

    <div class="section-label survey-head">
      <span>SURVEY — ${system.planets.length} BOD${system.planets.length === 1 ? 'Y' : 'IES'}</span>
      <button class="btn btn-small" data-action="sweep" ${isCurrent && permitted && unscanned ? '' : 'disabled'}>SENSOR SWEEP</button>
    </div>
    ${surveyNote}
    ${planets}

    ${lastKnown}
    ${fuelNote}
    ${trafficNote}

    <div class="actions">${travel}</div>
    ${retireNote}
  `);

  // Selecting a different system should start its dossier at the top, but
  // mining the same planet repeatedly should not yank the panel around.
  const key = `${galaxy.seed}:${system.id}`;
  pane.dataset.systemKey = key;
  if (previousKey !== key) pane.scrollTop = 0;
}

// ---------------------------------------------------------------- market

// The station's own board: one offer, one delivery, one shot at it per run.
function commissionBlock(state, system) {
  const comm = system.commission;
  if (!comm) return '';

  const good = goodName(comm.goodId);
  const held = state.cargo[comm.goodId] || 0;
  const head = '<div class="section-label">STANDING COMMISSION</div>';

  if (comm.status === 'paid') {
    return `<div class="commission">${head}
      <p class="comm-line">Met. ${amount(comm.reward)} CR paid, and the board remembers it.</p></div>`;
  }
  if (comm.status === 'lapsed') {
    return `<div class="commission">${head}
      <p class="comm-line">The board has moved on. This one lapsed.</p></div>`;
  }
  if (comm.status === 'active') {
    const left = Math.max(0, comm.due - state.jumps);
    const enough = held >= comm.qty;
    return `<div class="commission">${head}
      <p class="comm-line"><b>${left} jump${left === 1 ? '' : 's'} left</b> · ${held} of ${comm.qty} ${esc(good)} aboard · <b>${amount(comm.reward)} CR</b> on delivery.</p>
      <button class="btn btn-small ${enough ? 'btn-primary' : ''}" data-action="deliver" ${enough ? '' : 'disabled'}>DELIVER</button>
    </div>`;
  }

  const busy = Boolean(state.commission);
  return `<div class="commission">${head}
    <p class="comm-line">Bring <b>${comm.qty} ${esc(good)}</b> here inside <b>${comm.window} jumps</b>. The board pays <b>${amount(comm.reward)} CR</b>.</p>
    <button class="btn btn-small" data-action="accept" ${busy ? 'disabled' : ''}>ACCEPT</button>
    ${busy ? '<span class="comm-note">Finish the commission you have first.</span>' : ''}
  </div>`;
}

export function renderMarket(state) {
  const title = document.getElementById('market-title');
  if (!title) return;

  const system = state.current();
  title.textContent = system.station ? `${system.name.toUpperCase()} MARKET` : `${system.name.toUpperCase()} — NO STATION`;

  if (!system.station) {
    paint('market-body', '<p class="empty-note">There is no station in this system. Nothing to trade with but rock, and the rock does not haggle.</p>');
    return;
  }

  const rows = portrait(state.galaxy, system).map((row) => {
    const held = state.cargo[row.id] || 0;
    const buyers = buyersOf(state.galaxy, row.id);
    const buyerText = buyers.length
      ? buyers.map((b) => `${esc(b.name)}${b.premium ? ' (pays over)' : ''}`).join(', ')
      : '—';
    const tag = row.tag ? `<span class="mtag mtag-${row.tag}">${row.tag.toUpperCase()}</span>` : '';
    const canBuy = system.stock[row.id] > 1 && cargoFree(state) > 0 && state.credits >= row.buy;

    return `
      <div class="mrow">
        <div class="mcell mname" title="${esc(GOOD_BY_ID[row.id].note)}">${esc(row.name)}${tag}</div>
        <div class="mcell mnum mstock"><i class="mlabel">STOCK</i>${system.stock[row.id]}</div>
        <div class="mcell mnum mbuy"><i class="mlabel">BUY</i>${row.buy}</div>
        <div class="mcell mnum msell"><i class="mlabel">SELL</i>${row.sell}</div>
        <div class="mcell mnum ${held ? 'mhold' : 'mzero'}"><i class="mlabel">HOLD</i>${held}</div>
        <div class="mcell mbuyers"><i class="mlabel">BUYERS</i>${buyerText}</div>
        <div class="mcell mbuttons">
          <button class="btn btn-small" data-action="buy" data-good="${row.id}" data-qty="1" ${canBuy ? '' : 'disabled'}>+1</button>
          <button class="btn btn-small" data-action="buy" data-good="${row.id}" data-qty="5" ${canBuy ? '' : 'disabled'}>+5</button>
          <button class="btn btn-small" data-action="sell" data-good="${row.id}" data-qty="1" ${held ? '' : 'disabled'}>−1</button>
          <button class="btn btn-small" data-action="sell" data-good="${row.id}" data-qty="${held}" ${held ? '' : 'disabled'}>ALL</button>
        </div>
      </div>`;
  }).join('');

  // #market-view is the scroller and #market-body is what gets rebuilt, so the
  // list holds its place when the last row's trade changes the numbers.
  const view = document.getElementById('market-view');
  const top = view ? view.scrollTop : 0;
  paint('market-body', `
    <div class="mtable">
      <div class="mhead">
        <div class="mh">GOOD</div>
        <div class="mh mnum">STOCK</div>
        <div class="mh mnum">BUY</div>
        <div class="mh mnum">SELL</div>
        <div class="mh mnum">HOLD</div>
        <div class="mh">BUYERS</div>
        <div class="mh"></div>
      </div>
      ${rows}
    </div>
    ${commissionBlock(state, system)}
    <div class="market-foot">
      <span>${esc(system.raceName)} · ${cargoFree(state)} holds free · ${amount(state.credits)} CR</span>
      <span class="foot-buttons">
        <button class="btn btn-small" data-action="refuel">REFUEL</button>
        <button class="btn btn-small" data-action="repair" ${state.hull >= state.hullMax ? 'disabled' : ''}>REPAIR HULL</button>
        <button class="btn btn-small" data-action="chart">← Chart</button>
      </span>
    </div>`);
  if (view) view.scrollTop = top;
}

// ---------------------------------------------------------------- interdiction

export function renderEncounter(state) {
  const title = document.getElementById('encounter-title');
  if (!title) return;

  const enc = state.encounter;
  if (!enc) {
    paint('encounter-body', '');
    return;
  }

  const t = terms(state, enc);
  title.textContent = `INTERDICTION — ${enc.name.toUpperCase()}`;

  paint('encounter-body', `
    <p class="inter-line">${esc(enc.line)}</p>
    <div class="inter-kv">
      <div class="kv"><span>Their hull</span><b>${enc.strength} of 4</b></div>
      <div class="kv"><span>They want</span><b style="color:var(--amber)">${esc(t.demandLabel)}</b></div>
      <div class="kv"><span>Your hull</span><b>${state.hull}/${state.hullMax}</b></div>
      <div class="kv"><span>Your hold</span><b>${cargoTotal(state)} units · ${amount(cargoValue(state))} CR</b></div>
    </div>
    <div class="choices">
      <button class="choice" data-action="pay" ${t.canPay ? '' : 'disabled'}>
        <span class="choice-name">PAY</span>
        <em>${t.canPay ? `hand over ${esc(t.demandLabel)}` : 'you cannot cover it'}</em>
      </button>
      <button class="choice" data-action="fight">
        <span class="choice-name">FIGHT</span>
        <em>${esc(t.odds)} · ${t.salvage} CR salvage if you win, ${t.lossHull} hull and ${t.hold ? `${t.hold.qty} ${t.hold.good.name}` : 'a fine'} if you do not</em>
      </button>
      <button class="choice" data-action="run">
        <span class="choice-name">RUN</span>
        <em>${esc(t.escape)} · ${t.runFuel} fuel either way, then ${t.runHull} hull${t.grab ? ` or ${t.failHull} hull and ${t.grab.qty} ${t.grab.good.name}` : ` or ${t.failHull} hull`}</em>
      </button>
    </div>`);
}

// ---------------------------------------------------------------- retirement

export function renderRetired(state) {
  const run = state.retired;
  if (!run) {
    paint('retired-body', '');
    return;
  }
  const { record } = run;
  paint('retired-body', `
    <p class="lede retired-lede">You brought <b>${amount(run.credits)} CR</b> into ${esc(run.systemName)} and did not undock again. ${esc(run.raceName)} takes the licence, the hull and the charts. Behind you, a seam is still worked out and a board still wants six units of something.</p>
    <div class="kv"><span>Seed</span><b>${esc(run.seed)}</b></div>
    <div class="kv"><span>Jumps flown</span><b>${run.jumps}</b></div>
    <div class="kv"><span>Credits clear</span><b style="color:var(--green)">${amount(run.credits)} CR</b></div>
    <div class="kv"><span>Interdictions</span><b>${run.encounters}</b></div>
    <div class="kv"><span>Hull at the end</span><b>${run.hull}</b></div>
    <div class="kv"><span>Best trust</span><b>${run.trust}</b></div>
    <div class="record">
      <span class="record-tag">${record.beat ? 'NEW BEST ON THIS SEED' : 'BEST ON THIS SEED'}</span>
      <b>${amount(record.best.credits)} CR in ${record.best.jumps} jumps</b>
      ${record.previous && record.beat ? `<em>was ${amount(record.previous.credits)} CR in ${record.previous.jumps}</em>` : ''}
    </div>
    <div class="actions">
      <button class="btn btn-primary" data-action="again">FLY ${esc(run.seed)} AGAIN</button>
      <button class="btn" data-action="newseed">NEW SEED</button>
    </div>`);
}

// ---------------------------------------------------------------- log

export function renderLog(state) {
  paint('log', state.log.slice().reverse().map((entry) => `
    <div class="log-line log-${entry.tone || 'info'}">
      <time>${String(entry.seq).padStart(2, '0')}</time>${esc(entry.text)}
    </div>`).join(''));
}

export function render(state) {
  renderTop(state);
  renderGoal(state);
  renderChart(state);
  renderDemandBoard(state);
  renderCommissionStrip(state);
  renderDossier(state);
  renderMarket(state);
  renderEncounter(state);
  renderRetired(state);
  renderLog(state);

  document.getElementById('map-view').hidden = state.view !== 'chart';
  document.getElementById('market-view').hidden = state.view !== 'market';
  document.getElementById('encounter-view').hidden = state.view !== 'encounter';
  document.getElementById('retired-view').hidden = state.view !== 'retired';
  const seedInput = document.getElementById('seed-input');
  if (seedInput && document.activeElement !== seedInput) seedInput.value = state.galaxy.seed;
}
