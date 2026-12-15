"""Offline acoustic analysis of downloaded LK150 demonstration audio.

Mirrors the JS audio detector's logic (tools in js/detectors.js) so results are
comparable: 100 ms RMS frames, adaptive threshold from median floor, burst
classification by duration. Labels are AUTO-generated from the envelope —
no human listening was possible in the build environment. Treat 'pass
candidates' as hypotheses to verify by ear / on the real machine.

Usage: python -I tools/analyze_audio.py <wav16k> <out.json>
"""
import json
import sys
import wave

import numpy as np


def load_wav(path):
    with wave.open(path, "rb") as w:
        n = w.getnframes()
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        raw = w.readframes(n)
    if sw == 2:
        x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        x = np.frombuffer(raw, dtype=np.uint8).astype(np.float32)
        x = (x - 128.0) / 128.0
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    return x, sr


def frames_rms(x, sr, hop=0.1):
    win = int(sr * hop)
    n = len(x) // win
    f = x[: n * win].reshape(n, win)
    rms = np.sqrt(np.mean(f * f, axis=1) + 1e-12)
    # crude noisiness proxy: zero-crossing rate (speech is lower / more periodic)
    zcr = np.mean(np.abs(np.diff(np.sign(f), axis=1)) > 0, axis=1)
    return rms, zcr


def classify(rms):
    floor = float(np.median(rms))
    thr = max(floor * 3.2, floor + 0.02)
    loud = rms > thr
    events = []
    i = 0
    n = len(rms)
    while i < n:
        if not loud[i]:
            i += 1
            continue
        start = i
        i += 1
        quiet = 0
        while i < n and quiet < 3:
            if loud[i]:
                quiet = 0
            else:
                quiet += 1
            i += 1
        end = i - quiet
        dur_ms = (end - start) * 100
        peak = float(rms[start:end].max()) if end > start else 0.0
        seg_zcr = float(np.mean(zcr_global[start:end])) if end > start else 0.0
        if dur_ms < 180:
            kind = "click"
        elif 350 <= dur_ms <= 5000 and peak > thr * 1.3:
            kind = "pass_candidate"
        elif dur_ms > 5000:
            kind = "long_burst"
        else:
            kind = "uncertain_burst"
        events.append({
            "kind": kind,
            "start_s": round(start * 0.1, 1),
            "end_s": round(end * 0.1, 1),
            "duration_s": dur_ms / 1000.0,
            "peak_rms": round(peak, 4),
            "mean_zcr": round(seg_zcr, 3),
        })
    return floor, thr, events


def main():
    wav_path, out_path = sys.argv[1], sys.argv[2]
    global zcr_global
    x, sr = load_wav(wav_path)
    rms, zcr_global = frames_rms(x, sr)
    floor, thr, events = classify(rms)
    passes = [e for e in events if e["kind"] == "pass_candidate"]
    # rhythm check: intervals between consecutive pass candidates
    starts = [e["start_s"] for e in passes]
    intervals = [round(b - a, 1) for a, b in zip(starts, starts[1:])]
    summary = {
        "file": wav_path,
        "duration_s": round(len(x) / sr, 1),
        "sample_rate": sr,
        "noise_floor_rms_median": round(floor, 5),
        "threshold_rms": round(thr, 5),
        "counts": {
            "pass_candidates": len(passes),
            "clicks": sum(1 for e in events if e["kind"] == "click"),
            "long_bursts": sum(1 for e in events if e["kind"] == "long_burst"),
            "uncertain_bursts": sum(1 for e in events if e["kind"] == "uncertain_burst"),
        },
        "pass_intervals_s_sample": intervals[:40],
        "pass_duration_stats_s": {
            "min": min((e["duration_s"] for e in passes), default=0),
            "max": max((e["duration_s"] for e in passes), default=0),
            "mean": round(float(np.mean([e["duration_s"] for e in passes])), 2) if passes else 0,
        },
        "events": events[:400],
        "labeling": "AUTO envelope labels; not human-verified by ear.",
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=1)
    print(json.dumps({k: summary[k] for k in ("duration_s", "noise_floor_rms_median", "threshold_rms", "counts", "pass_duration_stats_s")}, ensure_ascii=False))
    print("intervals(s):", intervals[:25])


if __name__ == "__main__":
    main()
