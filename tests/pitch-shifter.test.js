import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PitchShifter } from '../extension/pitch-shifter.js';
import { sr, rms, db, rng } from './helpers/singer.js';

function shift(left, right, semitones) {
  const p = new PitchShifter(semitones);
  const n = left.length - (left.length % 128);
  const out = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i += 128) {
    p.process([left.subarray(i, i + 128), right.subarray(i, i + 128)], out.map((o) => o.subarray(i, i + 128)));
  }
  return { left: out[0], right: out[1] };
}

// Level of each tone, and how much else there is (dB below the signal).
function measure(x, freqs, from = 2 * sr, N = sr) {
  const hann = (i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const seg = Float64Array.from({ length: N }, (_, i) => x[from + i] * hann(i));
  const rest = Float64Array.from(seg);
  const levels = freqs.map((f) => {
    const w = (2 * Math.PI * f) / sr;
    let c = 0, s = 0;
    for (let i = 0; i < N; i++) {
      c += seg[i] * Math.cos(w * i);
      s += seg[i] * Math.sin(w * i);
    }
    for (let i = 0; i < N; i++) rest[i] -= (4 / N) * hann(i) * (c * Math.cos(w * i) + s * Math.sin(w * i));
    return (4 * Math.hypot(c, s)) / N;
  });
  return { levels, other: db(rms(rest)) - db(rms(seg)) };
}

const FREQS = [55, 110, 220, 277.18, 440, 880, 2637];
const LEVELS = [0.2, 0.1, 0.1, 0.08, 0.05, 0.04, 0.02];
const n = sr * 3.2;
const left = new Float32Array(n);
const right = new Float32Array(n);
FREQS.forEach((f, k) => {
  for (let i = 0; i < n; i++) {
    const v = LEVELS[k] * Math.sin((2 * Math.PI * f * i) / sr + k);
    left[i] += v;
    right[i] += k % 2 ? 0.3 * v : v; // every second tone is more to the left
  }
});

for (const semitones of [-6, -1, 2, 6]) {
  test(`changing the key by ${semitones} moves every tone and keeps levels and stereo`, () => {
    const out = shift(left, right, semitones);
    const moved = FREQS.map((f) => f * 2 ** (semitones / 12));
    const l = measure(out.left, moved);
    const r = measure(out.right, moved);
    l.levels.forEach((v, k) => {
      assert.ok(Math.abs(db(v) - db(LEVELS[k])) < 1, `${FREQS[k]} Hz level is off by ${(db(v) - db(LEVELS[k])).toFixed(1)} dB`);
      assert.ok(Math.abs(r.levels[k] / v - (k % 2 ? 0.3 : 1)) < 0.05, `${FREQS[k]} Hz stays where it was in stereo`);
    });
    assert.ok(l.other < -26, `other sound ${l.other.toFixed(1)} dB`);
  });
}

test('drum hits stay sharp, in time, and at the same speed', () => {
  const rand = rng(2);
  const x = new Float32Array(sr * 4);
  for (let k = 0; k < 8; k++) for (let i = 0; i < 6000; i++) x[(k * sr) / 2 + i] += 0.5 * Math.exp(-i / 800) * (rand() * 2 - 1);
  const { left: y } = shift(x, x, 3);
  const arrivals = [];
  for (let k = 2; k < 7; k++) {
    const levels = Array.from({ length: 80 }, (_, j) => rms(y, (k * sr) / 2 + j * 240, (k * sr) / 2 + (j + 1) * 240));
    arrivals.push(levels.findIndex((v) => v > Math.max(...levels) * 0.5) * 5);
  }
  assert.ok(Math.max(...arrivals) - Math.min(...arrivals) <= 15, `hits arrive after ${arrivals} ms`);
  assert.ok(Math.max(...arrivals) < 90);
});

test('silence stays silent', () => {
  const out = shift(new Float32Array(sr), new Float32Array(sr), 3);
  assert.equal(rms(out.left), 0);
});
