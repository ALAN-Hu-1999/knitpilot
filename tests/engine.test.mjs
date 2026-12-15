import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateKif, sampleProject, SAMPLE_KIF } from '../js/kif.js';
import {
  createEngine, advanceRow, confirmOperation, undoRow,
  activeNeedles, pendingOps, nextOperation, completedRowsAll, totalRowsAll,
} from '../js/engine.js';

test('sample KIF validates', () => {
  const r = validateKif(JSON.parse(JSON.stringify(SAMPLE_KIF)));
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.project.sections.length, 2);
  assert.equal(r.project.sections[0].initialNeedles.length, 80);
});

test('invalid KIFs produce actionable errors', () => {
  const bad1 = validateKif({ kifVersion: '9.9', sections: [] });
  assert.equal(bad1.ok, false);
  assert.ok(bad1.errors.some((e) => e.includes('kifVersion')));
  const bad2 = validateKif({
    kifVersion: '1.0',
    sections: [{ id: 's', nameZh: 'x', totalRows: 5, initialNeedles: { from: 140, to: 999 }, operations: [] }],
  });
  assert.equal(bad2.ok, false);
  assert.ok(bad2.errors.some((e) => e.includes('超出范围')));
  const bad3 = validateKif({
    kifVersion: '1.0',
    sections: [{ id: 's', nameZh: 'x', totalRows: 5, initialNeedles: { from: 1, to: 10 },
      operations: [{ type: 'fly', afterRows: 1 }] }],
  });
  assert.equal(bad3.ok, false);
  assert.ok(bad3.errors.some((e) => e.includes('不支持')));
});

test('ambiguitiy flag is preserved, not guessed', () => {
  const r = validateKif({
    kifVersion: '1.0',
    sections: [{ id: 's', nameZh: 'x', totalRows: 5, initialNeedles: { from: 1, to: 10 },
      operations: [{ type: 'increase', afterRows: 2, needles: { from: 5, to: 6 },
        ambiguity: { question: '原文“两侧加针”是否含包边针？' } }] }],
  });
  assert.equal(r.ok, true); // import allowed but flagged
  assert.equal(r.project.ambiguities.length, 1);
  assert.ok(r.project.ambiguities[0].question.includes('包边针'));
});

test('sample project completes end-to-end with checkpoints', () => {
  const project = sampleProject();
  const st = createEngine(project);
  assert.equal(totalRowsAll(project), 42);

  // cast-on + tension pending at row 0: counting blocked until confirmed
  assert.ok(pendingOps(st).some((o) => o.type === 'castOn'));
  const blocked = advanceRow(st);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'checkpoint');

  // confirm both row-0 ops
  confirmOperation(st); // castOn
  confirmOperation(st); // tension
  assert.equal(pendingOps(st).length, 0);
  assert.equal(activeNeedles(st).length, 80);

  // 20 rows, then increase checkpoint
  for (let i = 0; i < 20; i++) assert.equal(advanceRow(st).ok, true, `row ${i + 1}`);
  assert.ok(pendingOps(st).some((o) => o.id === 'inc-20'));
  assert.equal(advanceRow(st).reason, 'checkpoint');
  const nx = nextOperation(st);
  assert.equal(nx.rowsUntil, 0);

  confirmOperation(st, 'inc-20');
  const act = activeNeedles(st);
  assert.ok(act.includes(35) && act.includes(116), 'increase added needles');
  assert.equal(act.length, 82);

  // remaining 20 rows of section 1
  for (let i = 0; i < 20; i++) assert.equal(advanceRow(st).ok, true, `row ${21 + i}`);
  assert.equal(st.sectionIndex, 1);
  assert.equal(st.completedInSection, 0);

  // section 2: 2 rows then bind-off checkpoint at boundary
  assert.equal(advanceRow(st).ok, true);
  const r2 = advanceRow(st);
  assert.equal(r2.ok, true);
  assert.equal(r2.awaitingEndOps, true);
  assert.ok(pendingOps(st).some((o) => o.id === 'bind-off'));
  confirmOperation(st, 'bind-off');
  assert.equal(st.finished, true);
  assert.equal(completedRowsAll(st), 42);
});

test('undo restores needles and warns when crossing a confirmed op', () => {
  const project = sampleProject();
  const st = createEngine(project);
  confirmOperation(st); confirmOperation(st);
  for (let i = 0; i < 20; i++) advanceRow(st);
  confirmOperation(st, 'inc-20');
  assert.ok(activeNeedles(st).includes(35));
  advanceRow(st); // row 21
  const u = undoRow(st); // back to row 20 boundary — increase still confirmed, no cross
  assert.equal(u.ok, true);
  assert.deepEqual(u.crossedConfirmedOps, []);
  assert.ok(activeNeedles(st).includes(35));
  const u2 = undoRow(st); // back to row 19 — crosses confirmed increase
  assert.equal(u2.ok, true);
  assert.ok(u2.crossedConfirmedOps.includes('inc-20'), 'must warn about crossed op');
  assert.ok(!activeNeedles(st).includes(35), 'needle replay rolled back');
  assert.equal(advanceRow(st).ok, true); // back to row 20 boundary
  assert.ok(pendingOps(st).some((o) => o.id === 'inc-20'), 'checkpoint re-arms after undo');
});

test('undo at start is a no-op error', () => {
  const st = createEngine(sampleProject());
  assert.equal(undoRow(st).ok, false);
});
