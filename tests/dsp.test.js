import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFFT, reduceNoise, noiseGate, makeImpulseResponse, estimateLatency, makeClick } from '../extension/dsp.js';

const sr = 48000;

function rng(seed = 1) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const rms = (a, from, to) => {
  let t = 0;
  for (let i = from; i < to; i++) t += a[i] * a[i];
  return Math.sqrt(t / (to - from));
};
const db = (v) => 20 * Math.log10(v);

// 4 s: hiss throughout, a 440 Hz "voice" from 1–2 s and 2.5–3.5 s.
function noisyTake() {
  const rand = rng();
  const x = new Float32Array(sr * 4);
  for (let i = 0; i < x.length; i++) {
    const singing = (i > sr && i < 2 * sr) || (i > 2.5 * sr && i < 3.5 * sr);
    x[i] = (singing ? 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr) : 0) + 0.02 * (rand() * 2 - 1);
  }
  return x;
}

const GAP = [0, Math.round(sr * 0.9)];
const VOICE = [Math.round(sr * 1.2), Math.round(sr * 1.8)];

test('FFT round trip returns the input', () => {
  const fft = makeFFT(16);
  const re = Float64Array.from({ length: 16 }, (_, i) => Math.sin(i) + i / 10);
  const orig = Float64Array.from(re);
  const im = new Float64Array(16);
  fft(re, im);
  fft(re, im, true);
  re.forEach((v, i) => assert.ok(Math.abs(v - orig[i]) < 1e-9));
});

test('FFT puts a pure tone in the right bin', () => {
  const n = 64;
  const fft = makeFFT(n);
  const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / n));
  const im = new Float64Array(n);
  fft(re, im);
  assert.ok(Math.abs(re[5] - n / 2) < 1e-9);
  assert.ok(Math.abs(re[4]) < 1e-9);
});

test('noise reduction lowers hiss in pauses and keeps the voice', () => {
  const x = noisyTake();
  const y = reduceNoise(x, sr, 0.5);
  assert.equal(y.length, x.length);
  assert.ok(db(rms(y, ...GAP)) < db(rms(x, ...GAP)) - 6, 'pause at least 6 dB quieter');
  assert.ok(Math.abs(db(rms(y, ...VOICE)) - db(rms(x, ...VOICE))) < 1, 'voice within 1 dB');
});

test('stronger noise reduction removes more', () => {
  const x = noisyTake();
  const mid = rms(reduceNoise(x, sr, 0.5), ...GAP);
  const full = rms(reduceNoise(x, sr, 1), ...GAP);
  assert.ok(full < mid);
});

test('noise reduction at 0 changes nothing', () => {
  const x = noisyTake();
  assert.deepEqual(reduceNoise(x, sr, 0), x);
});

test('silent input stays silent', () => {
  const y = reduceNoise(new Float32Array(sr), sr, 0.5);
  assert.equal(Math.max(...y.map(Math.abs)), 0);
});

test('gate quiets pauses but not singing', () => {
  const x = noisyTake();
  const y = noiseGate(x, sr);
  assert.ok(db(rms(y, ...GAP)) < db(rms(x, ...GAP)) - 20, 'pause at least 20 dB quieter');
  assert.ok(Math.abs(db(rms(y, ...VOICE)) - db(rms(x, ...VOICE))) < 0.5, 'voice unchanged');
});

test('gate keeps the start of a phrase (look-ahead)', () => {
  const x = noisyTake();
  const y = noiseGate(x, sr);
  // first 5 ms after the voice starts at 1 s
  const from = sr + 1;
  const to = sr + Math.round(0.005 * sr);
  assert.ok(Math.abs(db(rms(y, from, to)) - db(rms(x, from, to))) < 1);
});

test('reverb impulse decays by about 60 dB and starts after the pre-delay', () => {
  const [l, r] = makeImpulseResponse(sr, { seconds: 2, preDelay: 0.02 });
  assert.equal(l.length, Math.round(2.02 * sr));
  assert.equal(rms(l, 0, Math.round(0.02 * sr)), 0);
  const early = db(rms(l, Math.round(0.03 * sr), Math.round(0.2 * sr)));
  const late = db(rms(l, Math.round(1.8 * sr), Math.round(2 * sr)));
  assert.ok(early - late > 45, `decay ${early - late} dB`);
  assert.notDeepEqual(l.slice(5000, 5100), r.slice(5000, 5100), 'stereo channels differ');
});

// A mic recording of clicks played at `clickFrames`, heard `delayMs` later, quieter,
// smeared by the room, over background noise.
function micHearingClicks(clickFrames, delayMs, { noise = 0.01, level = 0.3, missing = [] } = {}) {
  const rand = rng(9);
  const mic = new Float32Array(sr * 5);
  for (let i = 0; i < mic.length; i++) mic[i] = noise * (rand() * 2 - 1);
  const click = makeClick(sr);
  const delay = Math.round((delayMs / 1000) * sr);
  clickFrames.forEach((at, k) => {
    if (missing.includes(k)) return;
    for (let i = 0; i < click.length * 6; i++) {
      const j = at + delay + i;
      const direct = i < click.length ? click[i] : 0;
      const room = 0.3 * Math.exp(-i / 200) * (rand() * 2 - 1);
      if (j < mic.length) mic[j] += level * (direct + room * (i < click.length * 6 ? 1 : 0));
    }
  });
  return mic;
}

const CLICKS = [0.4, 1.0, 1.6, 2.2, 2.8, 3.4].map((t) => Math.round(t * sr));

test('delay measurement finds the round-trip delay', () => {
  for (const delayMs of [25, 140, 260]) {
    const result = estimateLatency(micHearingClicks(CLICKS, delayMs), sr, CLICKS);
    assert.ok(result, `heard clicks at ${delayMs} ms`);
    assert.ok(Math.abs(result.latencyMs - delayMs) <= 2, `measured ${result.latencyMs} ms, real ${delayMs} ms`);
    assert.equal(result.heard, 6);
  }
});

test('delay measurement copes with a few missed clicks', () => {
  const result = estimateLatency(micHearingClicks(CLICKS, 90, { missing: [1, 4] }), sr, CLICKS);
  assert.ok(result && Math.abs(result.latencyMs - 90) <= 2 && result.heard === 4);
});

test('delay measurement gives up when the clicks are not heard', () => {
  assert.equal(estimateLatency(micHearingClicks(CLICKS, 100, { level: 0 }), sr, CLICKS), null);
  // A loud steady sound (like music playing) hides the clicks.
  const loud = new Float32Array(sr * 5).map((_, i) => 0.5 * Math.sin(i / 7));
  assert.equal(estimateLatency(loud, sr, CLICKS), null);
});
