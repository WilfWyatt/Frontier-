// A retired run leaves one number behind: the best you have done on that seed.
// It is the only reason to go back to a map you already know, and the only
// thing that survives starting a new run over the old one.

const KEY = 'frontier.records.v1';

export function loadRecords() {
  try {
    const raw = localStorage.getItem(KEY);
    const all = raw ? JSON.parse(raw) : null;
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
}

export function bestFor(seed) {
  const best = loadRecords()[seed];
  return best && typeof best.credits === 'number' ? best : null;
}

// Credits decide it; jumps break the tie, which is what makes a fast run on a
// known map different from a slow one that got there in the end.
export function recordRun(seed, { credits, jumps }) {
  const all = loadRecords();
  const previous = all[seed] || null;
  const beat = !previous
    || credits > previous.credits
    || (credits === previous.credits && jumps < previous.jumps);

  if (beat) all[seed] = { credits: Math.round(credits), jumps };
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // A run still counts; it just will not be remembered.
  }
  return { previous, best: all[seed], beat };
}
