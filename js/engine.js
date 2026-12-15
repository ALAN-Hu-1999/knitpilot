// KnitPilot — knitting execution engine (pure, DOM-free, unit-testable).
// State is derived by replaying confirmed operations, so undo is always consistent.

export function createEngine(project) {
  return {
    project,
    sectionIndex: 0,
    completedInSection: 0,
    confirmedOpIds: [],
    finished: false,
    paused: false,
    history: [], // {t, kind, detail}
  };
}

export function totalRowsAll(project) {
  return project.sections.reduce((s, sec) => s + sec.totalRows, 0);
}

export function completedRowsAll(state) {
  const p = state.project;
  let n = 0;
  for (let i = 0; i < state.sectionIndex && i < p.sections.length; i++) n += p.sections[i].totalRows;
  return n + state.completedInSection;
}

export function currentSection(state) {
  return state.project.sections[state.sectionIndex] || null;
}

/** Ops at the current row boundary that await confirmation (in order). */
export function pendingOps(state) {
  if (state.finished) return [];
  const sec = currentSection(state);
  if (!sec) return [];
  const confirmed = new Set(state.confirmedOpIds);
  return sec.operations.filter(
    (op) => op.afterRows === state.completedInSection && !confirmed.has(op.id) && op.requiresConfirmation,
  );
}

/** The next operation coming up (confirmed or not), for "rows remaining" display. */
export function nextOperation(state) {
  if (state.finished) return null;
  const sec = currentSection(state);
  if (!sec) return null;
  const confirmed = new Set(state.confirmedOpIds);
  for (const op of sec.operations) {
    if (op.afterRows < state.completedInSection) continue;
    if (op.afterRows === state.completedInSection && confirmed.has(op.id)) continue;
    return { op, section: sec, rowsUntil: op.afterRows - state.completedInSection };
  }
  // Next section's first op
  const nextSec = state.project.sections[state.sectionIndex + 1];
  if (nextSec && nextSec.operations.length) {
    return { op: nextSec.operations[0], section: nextSec, rowsUntil: sec.totalRows - state.completedInSection };
  }
  return null;
}

/**
 * Active needle set = current section initial + replay of confirmed needle-affecting ops
 * across all sections up to now. Section transitions carry the set over, then the new
 * section's initialNeedles (if non-empty) re-bases it — deterministic and undo-safe.
 */
export function activeNeedles(state) {
  const set = new Set();
  const confirmed = new Set(state.confirmedOpIds);
  const apply = (op) => {
    const n = op.needles || [];
    switch (op.type) {
      case 'castOn': case 'selectNeedles':
        n.forEach((x) => set.add(x)); break;
      case 'increase':
        n.forEach((x) => set.add(x)); break;
      case 'decrease': case 'bindOff':
        n.forEach((x) => set.delete(x)); break;
      case 'transfer':
        n.forEach((x) => set.delete(x));
        (op.toNeedles || []).forEach((x) => set.add(x));
        break;
      default: break;
    }
  };
  state.project.sections.forEach((sec, i) => {
    if (i > state.sectionIndex) return;
    if (i === state.sectionIndex || set.size === 0) {
      if (sec.initialNeedles?.length) {
        set.clear();
        sec.initialNeedles.forEach((x) => set.add(x));
      }
    }
    for (const op of sec.operations) {
      if (confirmed.has(op.id)) apply(op);
    }
  });
  return [...set].sort((a, b) => a - b);
}

/** Needles highlighted for the pending/next operation. */
export function highlightedNeedles(state) {
  const pend = pendingOps(state);
  if (pend.length) return new Set(pend.flatMap((o) => [...(o.needles || []), ...(o.toNeedles || [])]));
  const next = nextOperation(state);
  if (next && next.rowsUntil <= 3) {
    return new Set([...(next.op.needles || []), ...(next.op.toNeedles || [])]);
  }
  return new Set();
}

/**
 * Advance one row.
 * Returns { ok:true } | { ok:false, reason:'checkpoint'|'paused'|'finished'|'sectionEndHandled', pending }
 */
export function advanceRow(state, now = Date.now()) {
  if (state.finished) return { ok: false, reason: 'finished' };
  if (state.paused) return { ok: false, reason: 'paused' };
  const pend = pendingOps(state);
  if (pend.length) return { ok: false, reason: 'checkpoint', pending: pend };

  const sec = currentSection(state);
  state.completedInSection += 1;
  state.history.push({ t: now, kind: 'row', detail: `${sec.id}:${state.completedInSection}` });

  if (state.completedInSection >= sec.totalRows) {
    // Section complete. Ops anchored at totalRows must be confirmed before moving on.
    const endOps = sec.operations.filter(
      (o) => o.afterRows === sec.totalRows && o.requiresConfirmation && !state.confirmedOpIds.includes(o.id),
    );
    if (endOps.length) {
      // Stay in section at boundary; advanceRow will now block on checkpoint.
      return { ok: true, sectionBoundary: true, awaitingEndOps: true };
    }
    moveToNextSection(state, now);
  }
  return { ok: true };
}

function moveToNextSection(state, now) {
  const sec = currentSection(state);
  state.history.push({ t: now, kind: 'sectionComplete', detail: sec.id });
  if (state.sectionIndex + 1 >= state.project.sections.length) {
    state.finished = true;
  } else {
    state.sectionIndex += 1;
    state.completedInSection = 0;
  }
}

/** Confirm the oldest pending op (or a specific one). Applies needle effects via replay. */
export function confirmOperation(state, opId = null, now = Date.now()) {
  const pend = pendingOps(state);
  const target = opId ? pend.find((o) => o.id === opId) : pend[0];
  if (!target) return { ok: false, reason: 'no-pending' };
  state.confirmedOpIds.push(target.id);
  state.history.push({ t: now, kind: 'confirmOp', detail: target.id });

  // If this was an end-of-section op and section is complete, advance section.
  const sec = currentSection(state);
  if (sec && state.completedInSection >= sec.totalRows && pendingOps(state).length === 0) {
    moveToNextSection(state, now);
  }
  return { ok: true, op: target };
}

/**
 * Undo one row. Returns { ok, crossedConfirmedOps:[ids] }.
 * crossedConfirmedOps non-empty ⇒ user must physically reverse those needle operations.
 */
export function undoRow(state, now = Date.now()) {
  if (state.finished) {
    // Undo from finished: step back into last section.
    state.finished = false;
    state.sectionIndex = state.project.sections.length - 1;
    const sec = currentSection(state);
    state.completedInSection = Math.max(0, sec.totalRows - 1);
    state.history.push({ t: now, kind: 'undo', detail: 'from-finished' });
    return { ok: true, crossedConfirmedOps: [] };
  }
  if (state.sectionIndex === 0 && state.completedInSection === 0) {
    return { ok: false, reason: 'at-start' };
  }
  if (state.completedInSection === 0 && state.sectionIndex > 0) {
    // Step back to previous section end.
    state.sectionIndex -= 1;
    const prev = currentSection(state);
    state.completedInSection = Math.max(0, prev.totalRows - 1);
    state.history.push({ t: now, kind: 'undo', detail: 'prev-section' });
    return { ok: true, crossedConfirmedOps: collectCrossed(state) };
  }
  state.completedInSection -= 1;
  state.history.push({ t: now, kind: 'undo', detail: `${currentSection(state).id}:${state.completedInSection}` });
  return { ok: true, crossedConfirmedOps: collectCrossed(state) };
}

function collectCrossed(state) {
  // Any confirmed op anchored strictly after current position (same section) or in later sections
  // crosses the undo point: physical state must be reversed by hand.
  const crossed = [];
  const confirmed = new Set(state.confirmedOpIds);
  state.project.sections.forEach((sec, i) => {
    for (const op of sec.operations) {
      if (!confirmed.has(op.id)) continue;
      const after = i > state.sectionIndex
        || (i === state.sectionIndex && op.afterRows > state.completedInSection);
      if (after) crossed.push(op.id);
    }
  });
  if (crossed.length) {
    state.confirmedOpIds = state.confirmedOpIds.filter((id) => !crossed.includes(id));
  }
  return crossed;
}

/** Serialize engine-progress portion for persistence. */
export function serializeProgress(state) {
  return {
    sectionIndex: state.sectionIndex,
    completedInSection: state.completedInSection,
    confirmedOpIds: [...state.confirmedOpIds],
    finished: state.finished,
    paused: state.paused,
  };
}

export function restoreProgress(project, saved) {
  const state = createEngine(project);
  if (!saved || typeof saved !== 'object') return state;
  const si = Number.isInteger(saved.sectionIndex) ? saved.sectionIndex : 0;
  state.sectionIndex = Math.min(Math.max(0, si), Math.max(0, project.sections.length - 1));
  const sec = currentSection(state);
  const cir = Number.isInteger(saved.completedInSection) ? saved.completedInSection : 0;
  state.completedInSection = sec ? Math.min(Math.max(0, cir), sec.totalRows) : 0;
  state.confirmedOpIds = Array.isArray(saved.confirmedOpIds) ? saved.confirmedOpIds.filter((x) => typeof x === 'string') : [];
  state.finished = Boolean(saved.finished);
  state.paused = Boolean(saved.paused);
  return state;
}
