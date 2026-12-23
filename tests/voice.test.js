import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import createRNNWasmModule from '../extension/lib/rnnoise.js';
import { createVoiceProcessor, removeNoiseAI, voiceKeyOf, VOICE_DEFAULTS } from '../extension/voice-processing.js';
import { gather, loudness, singingParts } from '../extension/loudness.js';
import { encodeMp3 } from '../extension/mp3.js';
import { MP3_KBPS, downloadSize } from '../extension/audio-utils.js';
import { detectPitch } from '../extension/pitch.js';
import { sing, sr, rms, db, midiBetween } from './helpers/singer.js';

const loadRnnoise = () =>
  createRNNWasmModule({ wasmBinary: readFileSync(new URL('../extension/lib/rnnoise.wasm', import.meta.url)) });

const notes = [{ midi: 57, seconds: 1 }, { midi: 60, seconds: 4, vibrato: 30, gap: 1 }, { midi: 69, seconds: 4, gap: 1 }];

test('AI noise removal clears the pauses and keeps long held notes', async () => {
  const x = sing(notes, { noise: 0.02 });
  const y = await removeNoiseAI(x, await loadRnnoise(), 0.75);
  const change = (a, b) => db(rms(y, a * sr, b * sr)) - db(rms(x, a * sr, b * sr));
  assert.equal(y.length, x.length);
  assert.ok(change(5.25, 5.75) < -15, `pause ${change(5.25, 5.75).toFixed(1)} dB`);
  for (const [a, b] of [[1.25, 1.75], [4.25, 4.75], [6.25, 6.75], [9.25, 9.75]]) {
    assert.ok(Math.abs(change(a, b)) < 1.5, `held note at ${a} s changed ${change(a, b).toFixed(1)} dB`);
  }
});

test('AI noise removal does not move the voice in time', async () => {
  const clean = sing(notes);
  const y = await removeNoiseAI(sing(notes, { noise: 0.01 }), await loadRnnoise(), 0.75);
  let best = 0, value = -Infinity;
  for (let d = -960; d <= 960; d++) {
    let c = 0;
    for (let i = 2 * sr; i < 2.05 * sr; i++) c += clean[i] * y[i + d];
    if (c > value) [best, value] = [d, c];
  }
  assert.ok(Math.abs(best) <= 1, `moved by ${best} samples`);
});

test('the voice pipeline tunes, harmonizes, and leaves the recording alone', async () => {
  const voice = sing([{ midi: 60, cents: -40, seconds: 1.5, gap: 0.3 }], { noise: 0.002 });
  const before = Float32Array.from(voice);
  const p = createVoiceProcessor({ loadRnnoise });
  p.load({ voice, sampleRate: sr, songKey: { root: 9, mode: 'minor', tuningCents: 0, sure: true } });
  const plain = await p.process({});
  assert.equal(plain.harmony, null);
  const note = (x) => midiBetween(detectPitch(x, sr), 0.3, 1.2);
  assert.ok(Math.abs(note(plain.lead) - 59.6) < 0.05);
  const both = await p.process({ pitchAmount: 1, harmony: 'above' });
  assert.ok(Math.abs(note(both.lead) - 60) < 0.05, 'lead in tune');
  assert.ok(Math.abs(note(both.harmony) - 64) < 0.12, 'harmony a third up');
  const other = await p.process({ pitchAmount: 1, pitchKey: '11-major' }); // no C in B major
  assert.ok(Math.abs(note(other.lead) - 59) < 0.05, 'a chosen key wins over the detected one');
  assert.deepEqual(voice, before);
});

test('only settings that change the voice need new processing', () => {
  const key = voiceKeyOf(VOICE_DEFAULTS);
  assert.equal(voiceKeyOf({ ...VOICE_DEFAULTS, voiceVolume: 2, pitchKey: '3-major' }), key);
  for (const change of [{ gate: false }, { noiseMode: 'ai' }, { pitchAmount: 0.5 }, { harmony: 'below' }]) {
    assert.notEqual(voiceKeyOf({ ...VOICE_DEFAULTS, ...change }), key);
  }
});

test('loudness matches the standard', () => {
  const tone = (peakDb) => new Float32Array(sr * 3).map((_, i) => 10 ** (peakDb / 20) * Math.sin((2 * Math.PI * 997 * i) / sr));
  const t = tone(-20);
  assert.ok(Math.abs(loudness([t, t], sr) - -20) < 0.1, `${loudness([t, t], sr)} LUFS, want -20`);
  assert.equal(loudness([new Float32Array(sr * 2)], sr), -Infinity);
  const withPause = new Float32Array(sr * 9);
  withPause.set(t, 0);
  assert.ok(Math.abs(loudness([withPause, withPause], sr) - -20) < 0.6, 'pauses do not count');
});

test('balance listens to the parts with singing', () => {
  const x = new Float32Array(sr * 60);
  x.fill(0.2, 20 * sr, 36 * sr);
  const parts = singingParts(x, sr);
  assert.deepEqual(parts.map(([a]) => a / sr), [20, 24, 28, 32]);
  assert.equal(gather(x, parts).length, 16 * sr);
  assert.deepEqual(singingParts(new Float32Array(sr), sr), [[0, sr]]);
});

test('MP3 has the right size and starts with a frame header', () => {
  const x = sing([{ midi: 60, seconds: 5 }]);
  const parts = encodeMp3([x, x], sr);
  const bytes = parts.reduce((n, p) => n + p.length, 0);
  assert.ok(Math.abs(bytes - 5 * 16000) < 3000, `${bytes} bytes`);
  assert.equal(parts[0][0], 0xff);
  assert.equal(parts[0][1] & 0xe0, 0xe0);
});

test('MP3 files are as big as the panel says, and the normal one is a third smaller', () => {
  const x = Float32Array.from({ length: sr * 5 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr));
  const size = (format) => encodeMp3([x, x], sr, { kbps: MP3_KBPS[format] }).reduce((n, p) => n + p.length, 0);
  for (const format of ['mp3', 'mp3-high']) {
    assert.ok(Math.abs(size(format) / downloadSize(format, 5, sr) - 1) < 0.03, format);
  }
  assert.ok(size('mp3') < size('mp3-high') * 0.7);
});
