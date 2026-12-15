import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAudioDetector, feedAudioFrame, calibrateAudioFloor,
  createVisionDetector, feedVisionSample,
  createFusion, offerEvent, tickFusion,
} from '../js/detectors.js';

// Audio frames at 100ms intervals.
function audioStream(specs, { startAt = 0 } = {}) {
  const frames = [];
  let t = startAt;
  for (const [kind, n] of specs) {
    for (let i = 0; i < n; i++) {
      frames.push({ t, rms: kind === 'loud' ? 0.25 : 0.01, bandRatio: 0.7, muted: false });
      t += 100;
    }
  }
  return frames;
}

function runAudio(det, frames) {
  const evs = [];
  for (const f of frames) evs.push(...feedAudioFrame(det, f));
  return evs;
}

test('audio: one complete pass → exactly one pass event', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const evs = runAudio(det, audioStream([['quiet', 5], ['loud', 12], ['quiet', 8]])); // 1.2s burst
  const passes = evs.filter((e) => e.kind === 'pass');
  assert.equal(passes.length, 1);
  assert.ok(passes[0].confidence > 0.5);
});

test('audio: short click (needle adjust) never counts', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const evs = runAudio(det, audioStream([['quiet', 5], ['loud', 1], ['quiet', 8]]));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 0);
  assert.ok(evs.some((e) => e.kind === 'click'));
});

test('audio: stationary noise → no events', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const evs = runAudio(det, audioStream([['quiet', 100]]));
  assert.deepEqual(evs, []);
});

test('audio: muted frames (own TTS) are ignored', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const frames = audioStream([['quiet', 5], ['loud', 12], ['quiet', 8]]);
  frames.forEach((f) => { f.muted = true; });
  const evs = runAudio(det, frames);
  assert.deepEqual(evs, []);
});

test('audio: bounce double-burst within refractory counts once', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const evs = runAudio(det, audioStream([['quiet', 3], ['loud', 10], ['quiet', 2], ['loud', 10], ['quiet', 8]]));
  // Two bursts back-to-back: second ends <700ms after first event → suppressed.
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 1);
});

test('audio: long speech-like burst → uncertain, not counted', () => {
  const det = createAudioDetector({ noiseFloor: 0.01 });
  const evs = runAudio(det, audioStream([['quiet', 3], ['loud', 70], ['quiet', 8]])); // 7s
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 0);
  assert.ok(evs.some((e) => e.kind === 'uncertain'));
});

test('audio: floor calibration lowers false sensitivity', () => {
  const det = createAudioDetector({ noiseFloor: 0.002 });
  const frames = [];
  for (let i = 0; i < 30; i++) frames.push({ t: i * 100, rms: 0.04 });
  calibrateAudioFloor(det, frames);
  assert.ok(det.noiseFloor > 0.03);
});

// Vision samples at 50ms.
function visionStream(points, { startAt = 0 } = {}) {
  return points.map((x, i) => ({ t: startAt + i * 50, x }));
}

test('vision: left→right traverse counts exactly once', () => {
  const det = createVisionDetector({ left: 0.08, right: 0.92 });
  const pts = [0.08, 0.1, 0.3, 0.5, 0.7, 0.9, 0.93, 0.92];
  const evs = [];
  for (const s of visionStream(pts)) evs.push(...feedVisionSample(det, s));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 1);
});

test('vision: partial pass (reverse at 40%) does not count', () => {
  const det = createVisionDetector({ left: 0.08, right: 0.92 });
  const pts = [0.08, 0.3, 0.45, 0.3, 0.1, 0.08];
  const evs = [];
  for (const s of visionStream(pts)) evs.push(...feedVisionSample(det, s));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 0);
  assert.ok(evs.some((e) => e.kind === 'partial'));
});

test('vision: near-complete reversal asks instead of counting', () => {
  const det = createVisionDetector({ left: 0.08, right: 0.92 });
  const pts = [0.08, 0.4, 0.75, 0.85, 0.7, 0.4, 0.1]; // ~92% then back (no zone touch)
  const evs = [];
  for (const s of visionStream(pts)) evs.push(...feedVisionSample(det, s));
  // 0.85 < right-margin (0.89) so no pass; reversal → uncertain (peak ≥ .8)
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 0);
  assert.ok(evs.some((e) => e.kind === 'uncertain'));
});

test('vision: marker lost mid-pass → uncertain, state corruption avoided', () => {
  const det = createVisionDetector({ left: 0.08, right: 0.92 });
  const evs = [];
  const seq = [...visionStream([0.08, 0.4]), ...visionStream([null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null], { startAt: 100 })];
  for (const s of seq) evs.push(...feedVisionSample(det, s));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 0);
  assert.ok(evs.some((e) => e.kind === 'uncertain' && e.reason === 'marker-lost-mid-pass'));
  // After loss, detector resyncs cleanly at an end zone.
  const evs2 = [];
  for (const s of visionStream([0.92, 0.6, 0.3, 0.1], { startAt: 10000 })) evs2.push(...feedVisionSample(det, s));
  assert.equal(evs2.filter((e) => e.kind === 'pass').length, 1);
});

test('vision: boundary jitter does not double count', () => {
  const det = createVisionDetector({ left: 0.08, right: 0.92 });
  const pts = [0.08, 0.5, 0.93, 0.9, 0.94, 0.91, 0.93]; // hover at right end
  const evs = [];
  for (const s of visionStream(pts)) evs.push(...feedVisionSample(det, s));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 1);
});

test('vision: narrow active width calibration still works', () => {
  const det = createVisionDetector({ left: 0.35, right: 0.65 });
  const pts = [0.36, 0.5, 0.64, 0.66];
  const evs = [];
  for (const s of visionStream(pts)) evs.push(...feedVisionSample(det, s));
  assert.equal(evs.filter((e) => e.kind === 'pass').length, 1);
});

test('fusion: audio+vision agree → one row, high confidence', () => {
  const fus = createFusion({ mode: 'fusion' });
  const d1 = offerEvent(fus, 'audio', { kind: 'pass', t: 1000, confidence: 0.7 });
  assert.deepEqual(d1, []); // held
  const d2 = offerEvent(fus, 'vision', { kind: 'pass', t: 1600, confidence: 0.9 });
  assert.equal(d2.length, 1);
  assert.equal(d2[0].action, 'count');
  assert.equal(d2[0].source, 'fusion');
  assert.equal(fus.counts.rows, 1);
});

test('fusion: duplicate same-pass events suppressed', () => {
  const fus = createFusion({ mode: 'fusion' });
  offerEvent(fus, 'audio', { kind: 'pass', t: 1000, confidence: 0.7 });
  offerEvent(fus, 'vision', { kind: 'pass', t: 1300, confidence: 0.9 }); // counted
  const d = offerEvent(fus, 'audio', { kind: 'pass', t: 1800, confidence: 0.7 }); // 500ms later
  assert.deepEqual(d, []);
  assert.equal(fus.counts.rows, 1);
  assert.equal(fus.counts.suppressedDuplicates, 1);
});

test('fusion: lone sensor pass counts after timeout (not lost)', () => {
  const fus = createFusion({ mode: 'fusion' });
  offerEvent(fus, 'audio', { kind: 'pass', t: 1000, confidence: 0.7 });
  assert.deepEqual(tickFusion(fus, 2000), []);
  const d = tickFusion(fus, 5000);
  assert.equal(d.length, 1);
  assert.equal(d[0].action, 'count');
  assert.equal(d[0].lone, true);
  assert.equal(fus.counts.rows, 1);
});

test('fusion: uncertain always escalates to user, never auto-counts', () => {
  const fus = createFusion({ mode: 'fusion' });
  const d = offerEvent(fus, 'vision', { kind: 'uncertain', reason: 'marker-lost-mid-pass', t: 1000 });
  assert.equal(d.length, 1);
  assert.equal(d[0].action, 'ask');
  assert.equal(fus.counts.rows, 0);
});

test('fusion: partial and click never count', () => {
  const fus = createFusion({ mode: 'fusion' });
  assert.deepEqual(offerEvent(fus, 'vision', { kind: 'partial', t: 1000 }), []);
  assert.deepEqual(offerEvent(fus, 'audio', { kind: 'click', t: 1100 }), []);
  assert.equal(fus.counts.rows, 0);
});
