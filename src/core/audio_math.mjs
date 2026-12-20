/**
 * Shared audio frame parsing, quantization, smoothing, beat detection, and
 * demo groove synthesis for PromptDj (zero external dependencies).
 */

import { BAND_COUNT } from './config.mjs';

export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

export function quantize1000(value) {
  return Math.round(clamp01(value) * 1000);
}

/**
 * Parse a compact NDJSON frame or status object emitted by PromptDjAudio.
 * Returns null if the line is invalid or unrecognized.
 */
export function parseAudioMessage(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed || trimmed[0] !== '{') return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;

  if (obj.type === 'status') {
    return {
      type: 'status',
      state: typeof obj.state === 'string' ? obj.state : 'unknown',
      backend: typeof obj.backend === 'string' ? obj.backend : 'unknown',
      sampleRate: Number.isFinite(Number(obj.sampleRate)) ? Number(obj.sampleRate) : 0,
      hint: typeof obj.hint === 'string' ? obj.hint : '',
      error: typeof obj.error === 'string' ? obj.error : '',
    };
  }

  if (obj.type === 'frame' && Array.isArray(obj.s)) {
    const scale = obj.s.some((v) => Number(v) > 1.001) ? 0.001 : 1.0;
    const bands = resampleBands(
      obj.s.map((v) => clamp01(Number(v) * scale)),
      BAND_COUNT,
    );
    return {
      type: 'frame',
      t: Number.isFinite(Number(obj.t)) ? Number(obj.t) : Date.now(),
      rms: clamp01(Number(obj.r) * scale),
      peak: clamp01(Number(obj.p) * scale),
      beat: clamp01(Number(obj.b) * scale),
      bass: clamp01(Number(obj.l) * scale),
      mid: clamp01(Number(obj.m) * scale),
      treble: clamp01(Number(obj.h) * scale),
      centroid: clamp01(Number(obj.c) * scale),
      bands,
    };
  }

  return null;
}

/**
 * Resample an arbitrary-length spectrum array onto `targetCount` bands using
 * linear interpolation so renderer code always sees a consistent width.
 */
export function resampleBands(input, targetCount = BAND_COUNT) {
  const out = new Array(targetCount).fill(0);
  if (!Array.isArray(input) || input.length === 0) return out;
  if (input.length === targetCount) {
    for (let i = 0; i < targetCount; i++) out[i] = clamp01(input[i]);
    return out;
  }
  if (input.length === 1) {
    out.fill(clamp01(input[0]));
    return out;
  }
  const maxSrc = input.length - 1;
  for (let i = 0; i < targetCount; i++) {
    const pos = (i / (targetCount - 1)) * maxSrc;
    const lo = Math.floor(pos);
    const hi = Math.min(maxSrc, lo + 1);
    const frac = pos - lo;
    out[i] = clamp01(input[lo] * (1 - frac) + input[hi] * frac);
  }
  return out;
}

/**
 * Pack a parsed frame into a compact integer array (0..1000) for low-overhead
 * CDP evaluation: [rms, peak, beat, bass, mid, treble, centroid, ...bands].
 */
export function packFrameArray(frame) {
  const out = new Array(7 + BAND_COUNT);
  out[0] = quantize1000(frame.rms);
  out[1] = quantize1000(frame.peak);
  out[2] = quantize1000(frame.beat);
  out[3] = quantize1000(frame.bass);
  out[4] = quantize1000(frame.mid);
  out[5] = quantize1000(frame.treble);
  out[6] = quantize1000(frame.centroid);
  for (let i = 0; i < BAND_COUNT; i++) {
    out[7 + i] = quantize1000(frame.bands?.[i] ?? 0);
  }
  return out;
}

export function isFrameSilent(frame, threshold = 0.008) {
  if (!frame) return true;
  return frame.rms < threshold && frame.peak < threshold * 2 && frame.beat < 0.02;
}

/**
 * Asymmetric frame-rate independent smoother with gentle automatic gain boost.
 */
export function createFrameSmoother({ bandCount = BAND_COUNT } = {}) {
  const bands = new Float32Array(bandCount);
  let rms = 0;
  let peak = 0;
  let beat = 0;
  let bass = 0;
  let mid = 0;
  let treble = 0;
  let centroid = 0.28;
  let autoPeak = 0.55;

  return {
    step(target, dtSec = 1 / 60, sensitivity = 1.0) {
      const dt = Math.max(0.001, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 1 / 60));
      const gain = Math.max(0.4, Math.min(2.6, Number(sensitivity) || 1.0));
      const attack = 1 - Math.exp(-dt * 28);
      const release = 1 - Math.exp(-dt * 7.5);
      const beatRelease = 1 - Math.exp(-dt * 11.5);

      const rawPeak = clamp01(target.peak);
      autoPeak = Math.max(0.32, rawPeak > autoPeak ? autoPeak + (rawPeak - autoPeak) * 0.2 : autoPeak * Math.exp(-dt * 0.25));
      const agc = Math.min(1.85, 0.85 / Math.max(0.32, autoPeak)) * gain;

      const src = target.bands || [];
      for (let i = 0; i < bandCount; i++) {
        const next = clamp01((Number(src[i]) || 0) * agc);
        const cur = bands[i];
        bands[i] = cur + (next - cur) * (next > cur ? attack : release);
      }

      const nextRms = clamp01((Number(target.rms) || 0) * agc);
      rms += (nextRms - rms) * (nextRms > rms ? attack : release);

      const nextPeak = clamp01((Number(target.peak) || 0) * agc);
      peak += (nextPeak - peak) * (nextPeak > peak ? attack : release);

      const nextBeat = clamp01((Number(target.beat) || 0) * Math.min(1.4, gain));
      beat = nextBeat > beat ? beat + (nextBeat - beat) * 0.72 : beat * (1 - beatRelease);

      const nextBass = clamp01((Number(target.bass) || 0) * agc);
      bass += (nextBass - bass) * (nextBass > bass ? attack : release);

      const nextMid = clamp01((Number(target.mid) || 0) * agc);
      mid += (nextMid - mid) * (nextMid > mid ? attack : release);

      const nextTreble = clamp01((Number(target.treble) || 0) * agc);
      treble += (nextTreble - treble) * (nextTreble > treble ? attack : release);

      const nextCentroid = clamp01(Number(target.centroid) || 0.28);
      centroid += (nextCentroid - centroid) * (1 - Math.exp(-dt * 6));

      return { rms, peak, beat, bass, mid, treble, centroid, bands };
    },
    reset() {
      bands.fill(0);
      rms = peak = beat = bass = mid = treble = 0;
      centroid = 0.28;
      autoPeak = 0.55;
    },
  };
}

/**
 * Deterministic musical synth groove frame generator (118 BPM four-on-the-floor
 * with kick, rolling bass, warm chord shimmer, and crisp off-beat hats).
 */
export function generateDemoFrame(elapsedSec, bandCount = BAND_COUNT) {
  const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const bpm = 118;
  const beats = (t * bpm) / 60;
  const beatPhase = beats % 1;
  const barBeat = Math.floor(beats) % 4;
  const kick = Math.pow(Math.max(0, 1 - beatPhase * 3.8), 2.4);
  const snarePhase = (beatPhase + 0.5) % 1;
  const snare = barBeat === 1 || barBeat === 3 ? Math.pow(Math.max(0, 1 - snarePhase * 5.8), 2.8) * 0.72 : 0;
  const hatPhase = (t * bpm / 15) % 1;
  const hat = Math.pow(Math.max(0, 1 - hatPhase * 5.0), 2.4) * 0.44;
  const dropMod = 0.78 + 0.22 * Math.sin(t * 0.35);

  const bands = new Array(bandCount);
  let sum = 0;
  let wSum = 0;
  const chordShift = 0.08 * Math.sin(t * 0.68);
  for (let i = 0; i < bandCount; i++) {
    const u = i / Math.max(1, bandCount - 1);
    const sub = Math.exp(-u * 6.5) * (0.24 + kick * 0.76);
    const bass = Math.exp(-(((u - 0.16) / 0.12) ** 2)) * (0.22 + 0.44 * Math.abs(Math.sin(t * 2.1 + barBeat * 0.7)));
    const chord =
      Math.exp(-(((u - (0.45 + chordShift)) / 0.17) ** 2)) *
      (0.18 + 0.32 * (0.5 + 0.5 * Math.sin(t * 3.4 + i * 0.35)) + snare * 0.34);
    const shimmer =
      Math.exp(-(((u - 0.78) / 0.16) ** 2)) *
      (0.12 + hat * 0.62 + 0.18 * (0.5 + 0.5 * Math.sin(t * 6.2 + i * 0.9)));
    const val = clamp01((sub + bass + chord + shimmer) * dropMod);
    bands[i] = val;
    sum += val;
    wSum += val * u;
  }

  const bassEnd = Math.max(1, Math.floor(bandCount / 5));
  const midEnd = Math.max(bassEnd + 1, Math.floor((bandCount * 7) / 10));
  const avg = (from, to) => {
    let s = 0;
    for (let i = from; i < to; i++) s += bands[i];
    return s / Math.max(1, to - from);
  };

  const rms = clamp01((sum / bandCount) * 1.65);
  return {
    type: 'frame',
    t: Math.round(t * 1000),
    rms,
    peak: clamp01(Math.max(rms, kick * 0.94 * dropMod)),
    beat: clamp01(Math.max(kick * 0.92, snare * 0.62)),
    bass: avg(0, bassEnd),
    mid: avg(bassEnd, midEnd),
    treble: avg(midEnd, bandCount),
    centroid: sum > 0.01 ? clamp01(wSum / sum) : 0.3,
    bands,
  };
}
