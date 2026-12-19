// KnitPilot — pure sensor detector state machines (DOM-free, unit-testable).
// Browser adapters (sensors.js) feed frames/samples in; detectors emit events:
//   { kind:'pass', confidence:0..1, t }        — one complete carriage traverse
//   { kind:'partial', t }                      — traversed then reversed (no count)
//   { kind:'click', t }                        — short burst (needle adjust etc.)
//   { kind:'uncertain', reason, t }            — ambiguous; user must confirm

// ---------------------------------------------------------------- audio
// Frames arrive ~10 Hz: { t (ms), rms (0..1), bandRatio (0..1, high-freq share), muted? }
export function createAudioDetector(opts = {}) {
  return {
    noiseFloor: opts.noiseFloor ?? 0.015,
    sensitivity: opts.sensitivity ?? 1.0, // >1 = less sensitive
    // derived
    floorSamples: [],
    inBurst: false,
    burstStart: 0,
    burstPeak: 0,
    burstEnergy: 0,
    quietRun: 0,
    loudRun: 0,
    lastEventAt: -Infinity,
    events: [],
  };
}

export function audioThreshold(det) {
  return Math.max(det.noiseFloor * 3.2 * det.sensitivity, det.noiseFloor + 0.02 * det.sensitivity);
}

/** Feed one audio frame. Returns array of new events (usually []). */
export function feedAudioFrame(det, frame) {
  const { t, rms } = frame;
  if (frame.muted) return []; // own TTS / paused: ignore entirely
  const thr = audioThreshold(det);
  const loud = rms > thr;

  // Learn floor only while quiet (and not during bursts), capped store.
  if (!det.inBurst && !loud && det.floorSamples.length < 300) {
    det.floorSamples.push(rms);
    if (det.floorSamples.length % 10 === 0) {
      const sorted = [...det.floorSamples].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? det.noiseFloor;
      det.noiseFloor = Math.max(0.003, median);
    }
  }

  const out = [];
  if (!det.inBurst) {
    if (loud) {
      if (det.loudRun === 0) det.pendingStart = t;
      det.loudRun += 1;
      if (det.loudRun >= 2) {
        det.inBurst = true;
        det.burstStart = det.pendingStart ?? t;
        det.burstPeak = rms;
        det.burstEnergy = rms;
        det.quietRun = 0;
      }
    } else {
      if (det.loudRun === 1) {
        // Isolated single-frame spike: needle click etc. Surface it for diagnostics.
        const ev = { kind: 'click', t, durationMs: 100 };
        det.events.push(ev);
        out.push(ev);
      }
      det.loudRun = 0;
    }
    return out;
  }

  // In burst
  det.burstPeak = Math.max(det.burstPeak, rms);
  det.burstEnergy += rms;
  if (loud) {
    det.quietRun = 0;
  } else {
    det.quietRun += 1;
    if (det.quietRun >= 3) {
      const dur = t - det.burstStart;
      det.inBurst = false;
      det.loudRun = 0;
      const ev = classifyBurst(det, dur, t);
      if (ev) {
        if (ev.kind === 'pass' && t - det.lastEventAt < 700) {
          // bounce/double-burst: suppress duplicate pass
        } else {
          if (ev.kind === 'pass') det.lastEventAt = t;
          det.events.push(ev);
          out.push(ev);
        }
      }
    }
  }
  return out;
}

function classifyBurst(det, durMs, t) {
  // Short spike: needle click / yarn tug — never a row.
  if (durMs < 180) return { kind: 'click', t, durationMs: durMs };
  // Plausible carriage traverse: 0.35s – 5s with real energy.
  if (durMs >= 350 && durMs <= 5000 && det.burstPeak > audioThreshold(det) * 1.3) {
    const conf = Math.min(0.95, 0.55 + Math.min(0.3, det.burstPeak * 2) + (durMs > 600 ? 0.1 : 0));
    return { kind: 'pass', t, confidence: conf, durationMs: durMs };
  }
  // Long sustained loudness (speech / room noise / machine idle chatter): ambiguous.
  if (durMs > 5000) return { kind: 'uncertain', reason: 'audio-long-burst', t, durationMs: durMs };
  // 180–350ms with weak energy: could be a fast partial pass — do not count silently.
  return { kind: 'uncertain', reason: 'audio-short-burst', t, durationMs: durMs };
}

/** Learn noise floor from ~3s of ambient frames (user-triggered calibration). */
export function calibrateAudioFloor(det, frames) {
  if (!frames?.length) return det.noiseFloor;
  const sorted = frames.map((f) => f.rms).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  det.noiseFloor = Math.max(0.003, median);
  det.floorSamples = [...frames.map((f) => f.rms)];
  return det.noiseFloor;
}

// ---------------------------------------------------------------- vision
// Samples: { t (ms), x (0..1 image coords) | null (marker lost) }
export function createVisionDetector(opts = {}) {
  return {
    left: opts.left ?? 0.08,   // calibrated boundary (image coords)
    right: opts.right ?? 0.92,
    mirror: opts.mirror ?? false,
    margin: 0.03,               // hysteresis band at each end
    state: 'unknown',           // unknown | atLeft | atRight | traversing
    origin: null,               // 'left' | 'right'
    peakProgress: 0,            // furthest progress toward opposite end (0..1)
    lastSeenAt: -Infinity,
    lostSince: null,
    lastX: null,
    lastT: null,
    direction: 0,
    confidence: 1,
    boundsSamples: [],
    events: [],
  };
}

function normX(det, x) {
  return det.mirror ? 1 - x : x;
}

function zoneOf(det, x) {
  if (x <= det.left + det.margin) return 'left';
  if (x >= det.right - det.margin) return 'right';
  return 'middle';
}

/** Feed one vision sample. Returns new events. */
export function feedVisionSample(det, sample) {
  const { t } = sample;
  const out = [];
  // Accept camera-calibrated/observed travel bounds. Smooth updates so a
  // briefly clipped frame cannot shrink the active width dramatically.
  if (sample.bounds && Number.isFinite(sample.bounds.left) && Number.isFinite(sample.bounds.right) && sample.bounds.right - sample.bounds.left >= 0.15) {
    det.boundsSamples.push(sample.bounds);
    if (det.boundsSamples.length > 5) det.boundsSamples.shift();
    const n = det.boundsSamples.length;
    det.left += (det.boundsSamples.reduce((a, b) => a + b.left, 0) / n - det.left) * 0.25;
    det.right += (det.boundsSamples.reduce((a, b) => a + b.right, 0) / n - det.right) * 0.25;
  }
  const rawX = sample.x;
  const x = rawX === null || rawX === undefined ? null : normX(det, rawX);

  if (x === null) {
    if (det.state === 'traversing') {
      if (det.lostSince === null) det.lostSince = t;
      else if (t - det.lostSince > 800) {
        const ev = { kind: 'uncertain', reason: 'marker-lost-mid-pass', t, progress: det.peakProgress };
        det.events.push(ev); out.push(ev);
        det.state = 'unknown'; det.origin = null; det.peakProgress = 0; det.lostSince = null;
      }
    }
    return out;
  }
  const recoveredAfterMs = det.lostSince === null ? 0 : t - det.lostSince;
  const recoveryJump = det.lastX !== null && Math.abs(x - det.lastX) > 0.22;
  if (det.state === 'traversing' && det.lostSince !== null && (recoveredAfterMs > 100 || recoveryJump)) {
    const ev = { kind: 'uncertain', reason: 'marker-reacquired-after-occlusion', t, progress: det.peakProgress, occlusionMs: recoveredAfterMs };
    det.events.push(ev); out.push(ev);
    const recoveredZone = zoneOf(det, x);
    det.state = recoveredZone === 'left' ? 'atLeft' : recoveredZone === 'right' ? 'atRight' : 'unknown';
    det.origin = null; det.peakProgress = 0; det.confidence = 1; det.lostSince = null;
    det.lastSeenAt = t; det.lastX = x; det.lastT = t;
    return out;
  }
  if (det.state === 'traversing' && det.lostSince !== null) det.confidence = Math.min(det.confidence, 0.7);
  det.lostSince = null;
  det.lastSeenAt = t;
  const dx = det.lastX === null ? 0 : x - det.lastX;
  det.direction = Math.abs(dx) < 0.006 ? det.direction : Math.sign(dx);
  det.confidence = Math.min(det.confidence, sample.confidence ?? 1);
  det.lastX = x;
  det.lastT = t;
  const zone = zoneOf(det, x);
  const span = Math.max(1e-6, det.right - det.left);

  if (det.state === 'unknown') {
    if (zone === 'left') det.state = 'atLeft';
    else if (zone === 'right') det.state = 'atRight';
    return out;
  }

  if (det.state === 'atLeft' || det.state === 'atRight') {
    const atLeft = det.state === 'atLeft';
    // Opposite zone reached without observed traversal (jump/teleport): ignore, resync.
    if ((atLeft && zone === 'right') || (!atLeft && zone === 'left')) {
      det.state = atLeft ? 'atRight' : 'atLeft';
      return out;
    }
    if (zone === 'middle') {
      det.state = 'traversing';
      det.origin = atLeft ? 'left' : 'right';
      det.peakProgress = atLeft ? (x - det.left) / span : (det.right - x) / span;
      det.confidence = sample.confidence ?? 1;
    }
    return out;
  }

  // traversing
  const progress = det.origin === 'left' ? (x - det.left) / span : (det.right - x) / span;
  det.peakProgress = Math.max(det.peakProgress, progress);
  const targetZone = det.origin === 'left' ? 'right' : 'left';

  if (zone === targetZone && progress >= 0.92) {
    const ev = { kind: 'pass', t, confidence: Math.max(0.25, Math.min(0.95, 0.55 + det.peakProgress * 0.25 + det.confidence * 0.15)), durationMs: null, direction: det.origin };
    det.events.push(ev); out.push(ev);
    det.state = det.origin === 'left' ? 'atRight' : 'atLeft';
    det.origin = null; det.peakProgress = 0; det.confidence = 1;
    return out;
  }
  if (zone === (det.origin === 'left' ? 'left' : 'right')) {
    // Returned to origin without completing.
    if (det.peakProgress >= 0.8) {
      const ev = { kind: 'uncertain', reason: 'near-complete-reversal', t, progress: det.peakProgress };
      det.events.push(ev); out.push(ev);
    } else {
      const ev = { kind: 'partial', t, progress: det.peakProgress };
      det.events.push(ev); out.push(ev);
    }
    det.state = det.origin === 'left' ? 'atLeft' : 'atRight';
    det.origin = null; det.peakProgress = 0;
    return out;
  }
  return out;
}

// ---------------------------------------------------------------- fusion
// Modes: 'manual' | 'audio' | 'vision' | 'fusion'
// Fusion dedup window: events from different sensors for the same pass arrive
// within ~2.5s. A lone event is counted after a confirmation timeout only if
// the other sensor is believed healthy; uncertain always escalates to the user.
export const FUSION = {
  MATCH_WINDOW_MS: 2500,
  LONE_TIMEOUT_MS: 3200,
  DEDUP_MS: 1200,
};

export function createFusion(opts = {}) {
  return {
    mode: opts.mode ?? 'manual',
    pending: null,      // { source, confidence, t, event }
    lastCountedAt: -Infinity,
    counts: { rows: 0, suppressedDuplicates: 0, loneCounts: 0, uncertain: 0, partials: 0, clicks: 0 },
    log: [],
  };
}

function flog(fus, t, msg) {
  fus.log.push({ t, msg });
  if (fus.log.length > 200) fus.log.splice(0, fus.log.length - 200);
}

/**
 * Offer a detector event to fusion. Returns decisions:
 *  [{action:'count', confidence, source}] | [{action:'ask', reason, source}] | []
 * Call tickFusion(t) periodically to flush lone-event timeouts.
 */
export function offerEvent(fus, source, ev) {
  const out = [];
  const t = ev.t;
  if (ev.kind === 'click') { fus.counts.clicks++; flog(fus, t, `${source}: click ignored`); return out; }
  if (ev.kind === 'partial') { fus.counts.partials++; flog(fus, t, `${source}: partial pass, no count`); return out; }
  if (ev.kind === 'uncertain') {
    // An ambiguous pass invalidates a nearby held sensor-only candidate;
    // present one confirmation request instead of later counting it silently.
    if (fus.pending && Math.abs(t - fus.pending.t) <= FUSION.MATCH_WINDOW_MS) fus.pending = null;
    fus.counts.uncertain++;
    flog(fus, t, `${source}: UNCERTAIN ${ev.reason} → ask user`);
    out.push({ action: 'ask', reason: ev.reason, source, t });
    return out;
  }
  if (ev.kind !== 'pass') return out;

  // Duplicate suppression for rapid repeat passes from same source.
  if (t - fus.lastCountedAt < FUSION.DEDUP_MS) {
    fus.counts.suppressedDuplicates++;
    flog(fus, t, `${source}: duplicate pass suppressed`);
    return out;
  }

  if (fus.mode === 'fusion') {
    if (fus.pending && fus.pending.source !== source && Math.abs(t - fus.pending.t) <= FUSION.MATCH_WINDOW_MS) {
      // Both sensors agree: one row, high confidence.
      const conf = Math.max(fus.pending.confidence, ev.confidence);
      fus.pending = null;
      fus.lastCountedAt = t;
      fus.counts.rows++;
      flog(fus, t, `fusion: ${source}+other agree → count (conf ${conf.toFixed(2)})`);
      out.push({ action: 'count', confidence: conf, source: 'fusion', t });
      return out;
    }
    if (fus.pending && Math.abs(t - fus.pending.t) > FUSION.MATCH_WINDOW_MS) {
      // Stale pending: count it as lone, then hold the new one.
      const p = fus.pending; fus.pending = null;
      fus.lastCountedAt = p.t; fus.counts.rows++; fus.counts.loneCounts++;
      flog(fus, p.t, `fusion: lone ${p.source} pass counted (partner silent)`);
      out.push({ action: 'count', confidence: p.confidence, source: p.source, t: p.t, lone: true });
    }
    if (fus.pending && fus.pending.source === source) {
      // Repeated detection from one source is not corroboration and must not
      // replace the original candidate or create a second row.
      fus.counts.suppressedDuplicates++;
      flog(fus, t, `${source}: repeated pending pass suppressed`);
      return out;
    }
    fus.pending = { source, confidence: ev.confidence, t, event: ev };
    flog(fus, t, `fusion: ${source} pass held, awaiting partner`);
    return out;
  }

  // Single-sensor modes (audio-only / vision-only): count immediately.
  fus.lastCountedAt = t;
  fus.counts.rows++;
  flog(fus, t, `${fus.mode}: pass → count (conf ${ev.confidence.toFixed(2)})`);
  out.push({ action: 'count', confidence: ev.confidence, source, t });
  return out;
}

/** Flush a held lone fusion event after timeout. Returns decisions. */
export function tickFusion(fus, nowMs) {
  const out = [];
  if (fus.mode !== 'fusion' || !fus.pending) return out;
  if (nowMs - fus.pending.t >= FUSION.LONE_TIMEOUT_MS) {
    const p = fus.pending; fus.pending = null;
    fus.lastCountedAt = p.t; fus.counts.rows++; fus.counts.loneCounts++;
    flog(fus, nowMs, `fusion: lone timeout ${p.source} → count`);
    out.push({ action: 'count', confidence: p.confidence, source: p.source, t: p.t, lone: true });
  }
  return out;
}
