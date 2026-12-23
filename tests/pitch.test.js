import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectKey, detectPitch, planCorrection, shiftPitch, NOTE_NAMES } from '../extension/pitch.js';
import { sing, sr, rms, db, midiBetween, rng } from './helpers/singer.js';

const A_MINOR = { root: 9, mode: 'minor' };
const cents = (measured, note) => (measured - note) * 100;

// Off-key notes, each 0.8 s with a 0.2 s gap: A3 C4 E4 A4 E5 A2.
const NOTES = [[57, -35], [60, 30], [64, -40], [69, 45], [76, 20], [45, -25]];
const song = sing(NOTES.map(([midi, c]) => ({ midi, cents: c, seconds: 0.8, vibrato: 25, gap: 0.2 })), { noise: 0.001 });
const track = detectPitch(song, sr);
const at = (t, i) => midiBetween(t, i + 0.2, i + 0.65);

function tuned(options) {
  return shiftPitch(song, sr, track, planCorrection(track, options));
}

test('finds the sung notes', () => {
  NOTES.forEach(([midi, c], i) => {
    assert.ok(Math.abs(cents(at(track, i), midi) - c) < 10, `note ${midi}: ${cents(at(track, i), midi)} cents, sung ${c}`);
  });
});

test('breath, hiss and silence are not notes', () => {
  const rand = rng(3);
  const hiss = new Float32Array(sr).map(() => 0.1 * (rand() * 2 - 1));
  const voiced = detectPitch(hiss, sr).f0.filter(Boolean).length;
  assert.ok(voiced < 5, `${voiced} of 100 frames`);
  assert.equal(detectPitch(new Float32Array(sr), sr).f0.filter(Boolean).length, 0);
});

test('full correction puts every note exactly in tune, at the same loudness', () => {
  const out = tuned({ key: A_MINOR, amount: 1 });
  const after = detectPitch(out, sr);
  NOTES.forEach(([midi], i) => {
    assert.ok(Math.abs(cents(at(after, i), midi)) < 4, `note ${midi}: ${cents(at(after, i), midi).toFixed(1)} cents off`);
    const from = Math.round((i + 0.2) * sr), to = Math.round((i + 0.65) * sr);
    assert.ok(Math.abs(db(rms(out, from, to)) - db(rms(song, from, to))) < 1);
  });
});

test('gentle correction goes part of the way and keeps vibrato', () => {
  const after = detectPitch(tuned({ key: A_MINOR, amount: 0.35 }), sr);
  const wobble = (t, i) => {
    const v = [];
    for (let f = Math.round((i + 0.25) * 100); f < (i + 0.6) * 100; f++) if (t.f0[f]) v.push(12 * Math.log2(t.f0[f]));
    return Math.max(...v) - Math.min(...v);
  };
  NOTES.forEach(([midi, c], i) => {
    const left = cents(at(after, i), midi) / c;
    assert.ok(left > 0.2 && left < 0.8, `note ${midi}: ${(left * 100).toFixed(0)}% of the error left`);
    assert.ok(wobble(after, i) > wobble(track, i) * 0.8, `note ${midi} keeps its vibrato`);
  });
});

test('no correction needed means the voice is untouched', () => {
  const out = shiftPitch(song, sr, track, new Float32Array(track.f0.length));
  let worst = 0;
  for (let i = 1000; i < song.length - 1000; i++) worst = Math.max(worst, Math.abs(out[i] - song[i]));
  assert.ok(worst < 1e-4, `largest difference ${worst}`);
});

test('parts without a note pass through while correcting', () => {
  const out = tuned({ key: A_MINOR, amount: 1 });
  const from = Math.round(0.9 * sr), to = Math.round(0.95 * sr);
  assert.ok(Math.abs(db(rms(out, from, to)) - db(rms(song, from, to))) < 1);
});

test('the corrected voice stays as clean as a voice sung in tune', () => {
  const residue = (x, midi) => {
    // Remove every harmonic by least squares under a Hann window; what is left is roughness.
    const N = sr;
    const f = 440 * 2 ** ((midi - 69) / 12);
    const seg = Float64Array.from({ length: N }, (_, i) => x[sr / 2 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
    const rest = Float64Array.from(seg);
    for (let h = 1; h * f < 9000; h++) {
      const w = (2 * Math.PI * h * f) / sr;
      let c = 0, s = 0;
      for (let i = 0; i < N; i++) {
        c += seg[i] * Math.cos(w * i);
        s += seg[i] * Math.sin(w * i);
      }
      for (let i = 0; i < N; i++) rest[i] -= (2 / N) * (1 - Math.cos((2 * Math.PI * i) / N)) * (c * Math.cos(w * i) + s * Math.sin(w * i));
    }
    return db(rms(rest)) - db(rms(seg));
  };
  const flat = sing([{ midi: 60, seconds: 2, cents: -40 }]);
  const t = detectPitch(flat, sr);
  const fixed = shiftPitch(flat, sr, t, planCorrection(t, { amount: 1 }));
  const r = residue(fixed, 60);
  assert.ok(residue(sing([{ midi: 60, seconds: 2 }]), 60) < -60, 'the measurement itself is sound');
  assert.ok(r < -28, `roughness ${r.toFixed(1)} dB`);
});

test('harmonies follow the scale', () => {
  const steps = { above: [3, 4, 3, 3, 3], below: [-4, -3, -4, -4, -4], octave: [-12, -12, -12, -12, -12] };
  for (const [harmony, expected] of Object.entries(steps)) {
    const after = detectPitch(tuned({ key: A_MINOR, harmony }), sr);
    expected.forEach((step, i) => {
      const got = at(after, i) - NOTES[i][0];
      assert.ok(Math.abs(got - step) < 0.12, `${harmony} of ${NOTES[i][0]}: ${got.toFixed(2)}, want ${step}`);
    });
  }
});

// A band: bass, chords and melody notes with a few harmonics each.
function band(root, mode, tuning = 0) {
  const chords = mode === 'major'
    ? [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14], [0, 4, 7]]
    : [[0, 3, 7], [5, 8, 12], [7, 10, 14], [0, 3, 7], [8, 12, 15], [3, 7, 10], [7, 11, 14], [0, 3, 7]];
  const out = new Float32Array(sr * 12);
  chords.forEach((chord, k) => {
    for (const [note, level] of [[chord[0] - 12, 0.2], ...chord.map((n) => [n, 0.1])]) {
      for (let h = 1; h <= 4; h++) {
        const w = (2 * Math.PI * h * 440 * 2 ** ((root + note + tuning / 100 - 9) / 12)) / sr;
        for (let i = 0; i < sr * 1.5; i++) out[k * sr * 1.5 + i] += (level / h) * Math.sin(w * i) * Math.min(1, (sr * 1.5 - i) / 2000);
      }
    }
  });
  return out;
}

test('finds the key of a song, also when it is tuned a little off', () => {
  for (const [root, mode, tuning] of [[0, 'major', 0], [7, 'major', 0], [3, 'major', 30], [9, 'minor', 0], [4, 'minor', -25], [1, 'minor', 0]]) {
    const x = band(root, mode, tuning);
    const key = detectKey(x, x, sr);
    assert.deepEqual([key.root, key.mode], [root, mode], `${NOTE_NAMES[root]} ${mode}, heard ${NOTE_NAMES[key.root]} ${key.mode}`);
    assert.ok(Math.abs(key.tuningCents - tuning) <= 5, `tuning ${key.tuningCents}, want ${tuning}`);
    assert.ok(key.sure);
  }
});

test('silence has no key', () => {
  assert.equal(detectKey(new Float32Array(sr * 3), new Float32Array(sr * 3), sr), null);
});

test('correction follows the tuning of the song', () => {
  const x = sing([{ midi: 60, seconds: 1, cents: 5 }]);
  const t = detectPitch(x, sr);
  const after = detectPitch(shiftPitch(x, sr, t, planCorrection(t, { key: A_MINOR, tuningCents: 30, amount: 1 })), sr);
  assert.ok(Math.abs(cents(midiBetween(after, 0.2, 0.8), 60) - 30) < 4);
});
