// One run is small enough to keep whole. The galaxy is reproducible from its
// seed, but the run against it — stock, worked-out seams, trust, the commission
// clock — only exists in memory, so a refresh would throw all of it away.

const KEY = 'frontier.run.v1';

export function saveRun(state) {
  if (!state.galaxy) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({
      v: 1,
      seed: state.galaxy.seed,
      credits: state.credits,
      startCredits: state.startCredits,
      fuel: state.fuel,
      hull: state.hull,
      hullMax: state.hullMax,
      cargo: state.cargo,
      cargoCap: state.cargoCap,
      jumps: state.jumps,
      currentId: state.currentId,
      selectedId: state.selectedId,
      view: state.view,
      seq: state.seq,
      log: state.log,
      encounter: state.encounter,
      encounters: state.encounters,
      retired: state.retired,
      galaxy: state.galaxy,
    }));
  } catch {
    // Private mode or a full quota. The run just will not survive a refresh.
  }
}

export function loadRun() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const run = JSON.parse(raw);
    if (run && run.v === 1 && run.galaxy && Array.isArray(run.galaxy.systems)) return run;
  } catch {
    // A corrupt save is not worth surviving.
  }
  return null;
}
