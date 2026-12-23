// Pitch: find the song's key, find the note being sung, and move the voice onto the
// right note (or a harmony note). Pure JS, so it runs in the worker and in Node tests.

import { makeFFT } from './dsp.js';

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);

// Low-pass and keep every `factor`-th sample.
function decimate(input, factor) {
  const half = 8 * factor;
  const taps = new Float64Array(2 * half + 1);
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const x = (i / factor) * 0.85;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    taps[i + half] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * i) / (half + 1)));
    sum += taps[i + half];
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  const out = new Float32Array(Math.floor(input.length / factor));
  for (let n = 0; n < out.length; n++) {
    const at = n * factor - half;
    let v = 0;
    const from = Math.max(0, -at);
    const to = Math.min(taps.length, input.length - at);
    for (let k = from; k < to; k++) v += taps[k] * input[at + k];
    out[n] = v;
  }
  return out;
}

// ---------- Key of the song ----------
//
// Adds up how much of each of the 12 notes the music contains, then compares that with
// the typical note mix of every major and minor key (Temperley's profiles).
// Also measures how far the recording is tuned from standard pitch (A = 440 Hz).

const MAJOR_PROFILE = [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4];
const MINOR_PROFILE = [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33];

function correlation(a, b) {
  const n = a.length;
  const ma = a.reduce((x, y) => x + y, 0) / n;
  const mb = b.reduce((x, y) => x + y, 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

// Returns { root: 0-11, mode: 'major'|'minor', tuningCents, sure } or null for silence.
export function detectKey(left, right, sampleRate) {
  const mono = new Float32Array(left.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (left[i] + right[i]) / 2;
  const x = decimate(mono, 6);
  const sr = sampleRate / 6;
  const N = 8192;
  if (x.length < N) return null;
  const fft = makeFFT(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const mag = new Float64Array(N / 2);
  const lo = Math.ceil((80 * N) / sr);
  const hi = Math.floor((2000 * N) / sr);

  // At most ~400 windows spread over the song are plenty.
  const hop = Math.max(N / 2, Math.floor((x.length - N) / 400));
  const peaks = [];
  for (let start = 0; start + N <= x.length; start += hop) {
    let energy = 0;
    for (let i = 0; i < N; i++) {
      re[i] = x[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
      im[i] = 0;
      energy += re[i] * re[i];
    }
    if (energy < 1e-5 * N) continue;
    fft(re, im);
    let max = 0;
    for (let k = lo - 1; k <= hi + 1; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      if (mag[k] > max) max = mag[k];
    }
    for (let k = lo; k <= hi; k++) {
      const m = mag[k];
      if (m < max * 0.05 || m <= mag[k - 1] || m < mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m), c = Math.log(mag[k + 1] + 1e-12);
      const at = k + (0.5 * (a - c)) / (a - 2 * b + c);
      peaks.push(hzToMidi((at * sr) / N), Math.sqrt(m / max));
    }
  }
  if (!peaks.length) return null;

  // Tuning: average distance of the peaks from the nearest note, around the circle.
  let cx = 0, sy = 0;
  for (let i = 0; i < peaks.length; i += 2) {
    const angle = 2 * Math.PI * peaks[i];
    cx += peaks[i + 1] * Math.cos(angle);
    sy += peaks[i + 1] * Math.sin(angle);
  }
  const tuning = Math.atan2(sy, cx) / (2 * Math.PI);

  const chroma = new Array(12).fill(0);
  for (let i = 0; i < peaks.length; i += 2) {
    const note = peaks[i] - tuning;
    const nearest = Math.round(note);
    const off = Math.abs(note - nearest);
    if (off < 0.3) chroma[((nearest % 12) + 12) % 12] += peaks[i + 1];
  }

  const scores = [];
  for (let root = 0; root < 12; root++) {
    const turned = chroma.map((_, i) => chroma[(i + root) % 12]);
    scores.push({ root, mode: 'major', score: correlation(turned, MAJOR_PROFILE) });
    scores.push({ root, mode: 'minor', score: correlation(turned, MINOR_PROFILE) });
  }
  scores.sort((a, b) => b.score - a.score);
  // A wrong key would pull the voice to wrong notes, so only trust a clear winner. A major
  // key and its relative minor have the same notes, so those two don't compete.
  const notes = (k) => (k.mode === 'minor' ? (k.root + 3) % 12 : k.root);
  const rival = scores.find((k) => notes(k) !== notes(scores[0]));
  return {
    root: scores[0].root,
    mode: scores[0].mode,
    tuningCents: Math.round(tuning * 100),
    sure: scores[0].score > 0.6 && scores[0].score - rival.score > 0.05,
  };
}

// ---------- Note being sung ----------
//
// YIN: for every 10 ms, find the shift at which the voice repeats itself best. A coarse
// search at 12 kHz, then a fine one at the full rate. 0 = no clear note (breath, "s", silence).

const HOP_SECONDS = 0.01;

export function detectPitch(voice, sampleRate, { minHz = 70, maxHz = 1000, quietest = 1e-4 } = {}) {
  const hop = Math.round(sampleRate * HOP_SECONDS);
  const frames = Math.floor(voice.length / hop) + 1;
  const f0 = new Float32Array(frames);
  const D = Math.max(1, Math.round(sampleRate / 12000));
  const x = decimate(voice, D);
  const sr = sampleRate / D;
  const maxLag = Math.ceil(sr / minHz);
  const minLag = Math.floor(sr / maxHz);
  const W = Math.round(sr * 0.03);
  const diff = new Float64Array(maxLag + 2);

  const levels = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const c = Math.round((f * hop) / D);
    let e = 0;
    const from = Math.max(0, c - (W >> 1));
    const to = Math.min(x.length, c + (W >> 1));
    for (let i = from; i < to; i++) e += x[i] * x[i];
    levels[f] = Math.sqrt(e / W);
  }
  const sorted = Float32Array.from(levels).sort();
  const quiet = Math.max(quietest, sorted[Math.floor(frames * 0.95)] * 0.015);

  for (let f = 0; f < frames; f++) {
    if (levels[f] < quiet) continue;
    const start = Math.round((f * hop) / D) - ((W + maxLag) >> 1);
    if (start < 0 || start + W + maxLag + 2 > x.length) continue;

    let running = 0;
    let best = 0, bestValue = 1;
    let found = 0;
    diff[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let d = 0;
      for (let i = start; i < start + W; i++) {
        const e = x[i] - x[i + lag];
        d += e * e;
      }
      running += d;
      diff[lag] = running > 0 ? (d * lag) / running : 1;
      if (lag > minLag) {
        const at = lag - 1;
        // The first clear dip is the period; later dips are its multiples.
        if (diff[at] < 0.15 && diff[at] <= diff[lag] && diff[at] <= diff[at - 1]) {
          found = at;
          break;
        }
        if (diff[lag] < bestValue) {
          bestValue = diff[lag];
          best = lag;
        }
      }
    }
    const coarse = found || (bestValue < 0.3 ? best : 0);
    if (!coarse) continue;

    // Fine search at the full rate.
    const w = Math.round(sampleRate * 0.02);
    const from = Math.max(2, coarse * D - D - 1);
    const to = coarse * D + D + 1;
    const s0 = f * hop - ((w + to) >> 1);
    if (s0 < 0 || s0 + w + to + 1 > voice.length) continue;
    let lagBest = from, dBest = Infinity;
    const fine = [];
    for (let lag = from; lag <= to; lag++) {
      let d = 0;
      for (let i = s0; i < s0 + w; i++) {
        const e = voice[i] - voice[i + lag];
        d += e * e;
      }
      fine.push(d);
      if (d < dBest) {
        dBest = d;
        lagBest = lag;
      }
    }
    const k = lagBest - from;
    let period = lagBest;
    if (k > 0 && k < fine.length - 1) {
      const a = fine[k - 1], b = fine[k], c = fine[k + 1];
      if (a - 2 * b + c > 0) period += (0.5 * (a - c)) / (a - 2 * b + c);
    }
    f0[f] = sampleRate / period;
  }

  // Single-frame octave slips and tiny voiced specks are mistakes, not notes.
  const clean = Float32Array.from(f0);
  for (let f = 2; f < frames - 2; f++) {
    if (!f0[f]) continue;
    const near = [f0[f - 2], f0[f - 1], f0[f], f0[f + 1], f0[f + 2]].filter(Boolean).sort((a, b) => a - b);
    const median = near[near.length >> 1];
    if (near.length >= 3 && Math.abs(12 * Math.log2(f0[f] / median)) > 3) clean[f] = median;
  }
  for (let f = 0; f < frames; ) {
    if (!clean[f]) {
      f++;
      continue;
    }
    let end = f;
    while (end < frames && clean[end]) end++;
    if (end - f < 4) clean.fill(0, f, end);
    f = end;
  }
  return { hop, f0: clean };
}

// ---------- Which note it should be ----------

const mod12 = (n) => ((n % 12) + 12) % 12;

function nearestInScale(midi, allowed) {
  let best = Math.round(midi), distance = Infinity;
  for (let n = Math.floor(midi) - 2; n <= Math.ceil(midi) + 2; n++) {
    if (!allowed[mod12(n)]) continue;
    const d = Math.abs(midi - n);
    if (d < distance) {
      distance = d;
      best = n;
    }
  }
  return best;
}

// Move `steps` notes up (or down) the scale from a note in it.
function scaleStep(note, steps, allowed) {
  let n = note;
  for (let left = Math.abs(steps); left > 0; ) {
    n += Math.sign(steps);
    if (allowed[mod12(n)]) left--;
  }
  return n;
}

// Which of the 12 notes are in a key.
export const scaleOf = (key) => {
  const allowed = new Array(12).fill(false);
  for (const d of key.mode === 'minor' ? MINOR : MAJOR) allowed[(key.root + d) % 12] = true;
  return allowed;
};

export const HARMONIES = { above: 2, below: -2, octave: 'octave' };

// key: { root, mode, tuningCents } or null for "any of the 12 notes".
// amount 0 to 1: small values pull held notes gently into place and keep vibrato and
// slides; 1 locks every moment to the note (the "auto-tune" sound).
// Returns the pitch change in semitones for every frame of the pitch track.
export function planCorrection({ f0 }, { key = null, tuningCents = 0, amount = 0.5, harmony = null, harmonyKey = null }) {
  const frames = f0.length;
  const shift = new Float32Array(frames);
  const allowed = key ? scaleOf(key) : new Array(12).fill(true);
  // Minor songs use both sevenths all the time, so allow either one.
  if (key?.mode === 'minor') allowed[(key.root + 11) % 12] = true;
  const harmonyScale = scaleOf(harmonyKey || key || { root: 0, mode: 'major' });

  const strength = harmony ? 1 : Math.min(1, amount / 0.7);
  const gentle = harmony ? 0.5 : 1 - amount;
  const window = Math.round(12 * gentle); // frames on each side
  const glide = gentle < 0.02 ? 0 : Math.exp(-1 / (1 + 6 * gentle));

  for (let start = 0; start < frames; ) {
    if (!f0[start]) {
      start++;
      continue;
    }
    let end = start;
    while (end < frames && f0[end]) end++;
    const n = end - start;
    const midi = new Float32Array(n);
    for (let i = 0; i < n; i++) midi[i] = hzToMidi(f0[start + i]) - tuningCents / 100;
    const sum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + midi[i];
    const average = (i, half, lo = 0, hi = n) => {
      const a = Math.max(lo, i - half), b = Math.min(hi, i + half + 1);
      return (sum[b] - sum[a]) / (b - a);
    };

    // Pick notes from a smoothed pitch, and stay on a note until another is clearly nearer,
    // so vibrato doesn't flip between two notes.
    const target = new Int16Array(n);
    let current = null;
    for (let i = 0; i < n; i++) {
      const m = average(i, 5);
      const near = nearestInScale(m, allowed);
      if (current === null || Math.abs(m - near) + 0.2 < Math.abs(m - current)) current = near;
      target[i] = current;
    }

    let previous = null;
    for (let i = 0, a = 0; i < n; i = a) {
      while (a < n && target[a] === target[i]) a++;
      let up = 0;
      if (harmony === 'octave') up = -12;
      else if (harmony) {
        const base = nearestInScale(target[i], harmonyScale);
        up = scaleStep(base, HARMONIES[harmony], harmonyScale) - target[i];
      }
      for (let j = i; j < a; j++) {
        const wanted = up + strength * (target[i] - average(j, window, i, a));
        previous = previous === null ? wanted : wanted + (previous - wanted) * glide;
        shift[start + j] = previous;
      }
    }
    start = end;
  }
  return shift;
}

// ---------- Moving the voice (TD-PSOLA) ----------
//
// Cuts the voice into pieces one vibration long and lays them closer together (higher)
// or further apart (lower). The pieces themselves aren't stretched, so it still sounds
// like the same person. Parts without a note, and parts that need no change, pass through.

function pitchMarks(voice, sampleRate, { hop, f0 }) {
  const n = voice.length;
  const step = Math.round(sampleRate * 0.005);
  const at = [];
  const voiced = [];
  let last = 0;
  let wasVoiced = false;
  const period = (t) => {
    const f = f0[Math.min(f0.length - 1, Math.round(t / hop))];
    return f ? sampleRate / f : 0;
  };
  while (last < n) {
    const T = period(last);
    if (!T) {
      // The last mark of a sung part is already in the list; a second one there would leave a gap.
      if (!wasVoiced) {
        at.push(last);
        voiced.push(false);
      }
      last = Math.round(last) + step;
      wasVoiced = false;
      continue;
    }
    if (!wasVoiced) {
      // Start on the strongest point of the first vibration.
      let peak = Math.round(last), value = -1;
      for (let i = peak; i < Math.min(n, last + T); i++) {
        const v = Math.abs(voice[i]);
        if (v > value) {
          value = v;
          peak = i;
        }
      }
      last = peak;
      wasVoiced = true;
      at.push(last);
      voiced.push(true);
    }
    // The next mark is where the waveform looks most like it did around this one.
    const search = Math.max(2, Math.round(T * 0.12));
    const half = Math.round(T * 0.5);
    const base = Math.round(last);
    const guess = Math.round(last + T);
    if (guess + search + half + 1 >= n || base - half < 0) {
      last = last + T;
      if (last < n) {
        at.push(last);
        voiced.push(true);
      }
      continue;
    }
    const skip = Math.max(1, Math.floor(T / 90));
    let bestAt = 0, best = -Infinity;
    const score = new Float64Array(2 * search + 1);
    for (let d = -search; d <= search; d++) {
      let c = 0;
      for (let i = -half; i <= half; i += skip) c += voice[base + i] * voice[guess + d + i];
      score[d + search] = c;
      if (c > best) {
        best = c;
        bestAt = d;
      }
    }
    let fraction = 0;
    const k = bestAt + search;
    if (k > 0 && k < score.length - 1) {
      const a = score[k - 1], b = score[k], c = score[k + 1];
      if (a - 2 * b + c < 0) fraction = (0.5 * (a - c)) / (a - 2 * b + c);
    }
    last = guess + bestAt + fraction + (last - base);
    at.push(last);
    voiced.push(true);
  }
  return { at, voiced };
}

export function shiftPitch(voice, sampleRate, track, shift, { unvoicedGain = 1, marks } = {}) {
  const n = voice.length;
  const { at, voiced } = marks || pitchMarks(voice, sampleRate, track);
  const out = new Float32Array(n);
  if (at.length < 3) return Float32Array.from(voice);
  const weight = new Float32Array(n);

  const addPiece = (i, ts, gain) => {
    const m = at[i];
    const L = i > 0 ? m - at[i - 1] : at[i + 1] - m;
    const R = i < at.length - 1 ? at[i + 1] - m : L;
    const from = Math.max(0, Math.ceil(ts - L));
    const to = Math.min(n - 1, Math.floor(ts + R));
    for (let j = from; j <= to; j++) {
      const u = j - ts;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * u) / (u < 0 ? L : R));
      const p = m + u;
      let q = Math.floor(p);
      let r = p - q;
      if (r > 0.99999) {
        q++;
        r = 0;
      }
      let v;
      if (r < 0.00001) v = voice[q] || 0;
      else {
        // Cubic interpolation between samples.
        const a = voice[q - 1] || 0, b = voice[q] || 0, c = voice[q + 1] || 0, d = voice[q + 2] || 0;
        v = b + 0.5 * r * (c - a + r * (2 * a - 5 * b + 4 * c - d + r * (3 * (b - c) + d - a)));
      }
      out[j] += v * w * gain;
      weight[j] += w;
    }
  };

  let i = 0;
  let ts = at[0];
  while (true) {
    while (i < at.length - 1 && Math.abs(at[i + 1] - ts) <= Math.abs(at[i] - ts)) i++;
    if (!voiced[i]) {
      addPiece(i, at[i], unvoicedGain);
      if (++i >= at.length) break;
      ts = at[i];
      continue;
    }
    if (ts >= n || i >= at.length - 1) break;
    addPiece(i, ts, 1);
    const frame = Math.min(shift.length - 1, Math.round(at[i] / track.hop));
    const next = ts + (at[i + 1] - at[i]) / Math.pow(2, shift[frame] / 12);
    // Leaving a sung part: land exactly on the first untouched piece.
    if (!voiced[i + 1] && next >= at[i + 1] - 1) {
      i++;
      ts = at[i];
    } else ts = next;
  }
  for (let j = 0; j < n; j++) if (weight[j] > 1) out[j] /= weight[j];
  return out;
}

export { pitchMarks };
