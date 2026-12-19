// KnitPilot — browser sensor adapters (Web Audio + MediaDevices camera).
// All processing is on-device; nothing leaves the phone.

export class AudioSensor {
  constructor({ onFrame } = {}) {
    this.onFrame = onFrame;
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.timer = null;
    this.lastRms = 0;
    this.lastBandRatio = 0;
    this.calibrating = null; // {frames:[], resolve}
  }

  async start() {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    src.connect(this.analyser);
    const freq = new Uint8Array(this.analyser.frequencyBinCount);
    const time = new Float32Array(this.analyser.fftSize);
    const tick = () => {
      this.analyser.getByteFrequencyData(freq);
      this.analyser.getFloatTimeDomainData(time);
      let sum = 0;
      for (let i = 0; i < time.length; i++) sum += time[i] * time[i];
      const rms = Math.sqrt(sum / time.length);
      // Band ratio: 2–6 kHz share (carriage clicks/ratchet are broadband; speech is low-heavy)
      const sr = this.ctx.sampleRate;
      const binHz = sr / this.analyser.fftSize;
      const lo = Math.floor(2000 / binHz), hi = Math.floor(6000 / binHz);
      let total = 0, band = 0;
      for (let i = 1; i < freq.length; i++) {
        const v = freq[i];
        total += v;
        if (i >= lo && i <= hi) band += v;
      }
      this.lastRms = rms;
      this.lastBandRatio = total > 0 ? band / total : 0;
      const frame = { t: performance.now(), rms, bandRatio: this.lastBandRatio };
      if (this.calibrating) this.calibrating.frames.push(frame);
      this.onFrame?.(frame);
    };
    this.timer = setInterval(tick, 100);
  }

  /** Capture ~3s of ambient frames for noise-floor calibration. */
  calibrateFloor(ms = 3000) {
    return new Promise((resolve) => {
      this.calibrating = { frames: [], resolve };
      setTimeout(() => {
        const frames = this.calibrating?.frames || [];
        this.calibrating = null;
        resolve(frames);
      }, ms);
    });
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.stream = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analyser = null;
  }
}

// ------------------------------------------------------------ camera vision
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/** Pure-ish red-tape test on one pixel. Bright saturated reds only;
 *  pink/light-red machine trim fails the saturation+dominance guards. */
export function isRedTape(r, g, b) {
  if (r < 90) return false;
  if (r < g * 1.35 || r < b * 1.35) return false; // dominance vs pink/skin highlights
  const { h, s, v } = rgbToHsv(r, g, b);
  if (s < 0.45 || v < 0.35) return false;
  return h <= 16 || h >= 344;
}

// Pink/magenta marker classifier. A supplied calibration is an HSV center and
// tolerances; default tolerances cover common fluorescent craft tape.
export function isMarkerColor(r, g, b, calibration = {}) {
  const { h, s, v } = rgbToHsv(r, g, b);
  if (s < (calibration.minS ?? 0.38) || v < (calibration.minV ?? 0.28)) return false;
  const center = calibration.hue ?? 325;
  const distance = Math.min(Math.abs(h - center), 360 - Math.abs(h - center));
  return distance <= (calibration.hueTolerance ?? 42);
}

/** Find largest red blob centroid on a downsampled grid. Returns {x,y,count,bbox} | null. */
export function findRedBlob(imageData, w, h) {
  const d = imageData.data;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    mask[i] = isRedTape(r, g, b) ? 1 : 0;
  }
  const seen = new Uint8Array(w * h);
  let best = null;
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let count = 0, sx = 0, sy = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    stack.length = 0;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p / w) | 0;
      count++; sx += x; sy += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      const nb = [p - 1, p + 1, p - w, p + w];
      for (const q of nb) {
        if (q < 0 || q >= w * h || seen[q] || !mask[q]) continue;
        const qx = q % w;
        if (Math.abs(qx - x) > 1) continue; // no row wrap
        seen[q] = 1;
        stack.push(q);
      }
    }
    if (!best || count > best.count) {
      best = { count, x: sx / count / w, y: sy / count / h, minX: minX / w, maxX: maxX / w, minY: minY / h, maxY: maxY / h };
    }
  }
  return best;
}

export class VisionSensor {
  constructor({ onSample, onBlob, markerCalibration, bounds } = {}) {
    this.onSample = onSample;
    this.onBlob = onBlob;
    this.stream = null;
    this.video = null;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 96; this.canvas.height = 54;
    this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
    this.raf = 0;
    this.lastBlob = null;
    this.running = false;
    this.markerCalibration = markerCalibration || {};
    this.bounds = bounds || null;
    this.previousBlob = null;
    this.previousCandidates = [];
  }

  calibrateMarker(r, g, b) {
    const { h } = rgbToHsv(r, g, b);
    this.markerCalibration = { ...this.markerCalibration, hue: h };
    return this.markerCalibration;
  }

  calibrateMarkerAt(x, y) {
    if (!this.ctx2d || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const px = Math.max(0, Math.min(this.canvas.width - 1, Math.round(x * this.canvas.width)));
    const py = Math.max(0, Math.min(this.canvas.height - 1, Math.round(y * this.canvas.height)));
    const [r, g, b] = this.ctx2d.getImageData(px, py, 1, 1).data;
    const calibration = this.calibrateMarker(r, g, b);
    this.markerCalibration = { ...calibration, y: py / this.canvas.height };
    return this.markerCalibration;
  }

  setBounds(left, right) {
    if (Number.isFinite(left) && Number.isFinite(right) && right - left >= 0.15) {
      this.bounds = { left, right };
    }
    return this.bounds;
  }

  async start(videoEl) {
    if (this.stream) return;
    this.video = videoEl;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    videoEl.srcObject = this.stream;
    videoEl.playsInline = true;
    await videoEl.play().catch(() => {});
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.processFrame();
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  processFrame() {
    const v = this.video;
    if (!v || v.readyState < 2) return;
    const { width: w, height: h } = this.canvas;
    try {
      this.ctx2d.drawImage(v, 0, 0, w, h);
    } catch { return; }
    const img = this.ctx2d.getImageData(0, 0, w, h);
    // Use the marker's calibrated hue and continuity to avoid stationary pink
    // trim winning merely because it occupies more pixels.
    const blob = findMarkerBlob(img, w, h, this.markerCalibration, this.previousBlob);
    if (blob) this.previousBlob = blob;
    this.lastBlob = blob;
    this.onBlob?.(blob);
    this.onSample?.({ t: performance.now(), x: blob ? blob.x : null, y: blob?.y,
      confidence: blob?.confidence ?? 0, occluded: !blob, bounds: this.bounds });
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((tr) => tr.stop());
    this.stream = null;
    if (this.video) this.video.srcObject = null;
  }
}

export function findMarkerBlob(imageData, w, h, calibration = {}, previous = null) {
  const d = imageData.data, mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = isMarkerColor(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], calibration) ? 1 : 0;
  const seen = new Uint8Array(w * h), stack = [];
  let best = null;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let count = 0, sx = 0, sy = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    stack.length = 0; stack.push(start); seen[start] = 1;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p / w) | 0; count++; sx += x; sy += y;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= mask.length || seen[q] || !mask[q] || Math.abs((q % w) - x) > 1) continue;
        seen[q] = 1; stack.push(q);
      }
    }
    if (count < 2) continue;
    const x = sx / count / w, y = sy / count / h;
    const displacement = previous ? Math.abs(x - previous.x) : 0;
    const continuity = previous ? Math.max(0, 1 - displacement / 0.45) : 0.5;
    const hasCalibratedY = Number.isFinite(calibration.y);
    const verticalFit = hasCalibratedY ? Math.max(0, 1 - Math.abs(y - calibration.y) / 0.22) : 0.5;
    // Once tracking has started, favor a component with plausible motion over
    // an equally colored stationary decoration while retaining position continuity.
    const score = Math.log1p(count) * (previous
      ? 0.3 + continuity * 0.3 + verticalFit * 0.4 + Math.min(1, displacement * 8)
      : 0.5 + verticalFit * 0.5);
    if (!best || score > best.score) best = { x, y, count, minX: minX / w, maxX: maxX / w,
      minY: minY / h, maxY: maxY / h, score, confidence: Math.min(0.99, 0.35 + count / 30 + continuity * 0.3) };
  }
  return best;
}
