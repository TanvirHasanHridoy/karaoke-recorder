import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barLevels, concatChunks, shiftTrack, preventClipping, encodeWav, peakLevel } from '../extension/audio-utils.js';

const f = (arr) => Float32Array.from(arr);

test('concatChunks joins in order', () => {
  assert.deepEqual([...concatChunks([f([1, 2]), f([3]), f([])])], [1, 2, 3]);
});

test('positive offset moves a track earlier, negative later', () => {
  // 1000 Hz sample rate: 1 ms = 1 sample
  assert.deepEqual([...shiftTrack(f([0, 0, 1, 0]), 1000, 2)], [1, 0, 0, 0]);
  assert.deepEqual([...shiftTrack(f([0, 0, 1, 0]), 1000, -1)], [0, 0, 0, 1]);
  assert.deepEqual([...shiftTrack(f([1, 2]), 1000, 0)], [1, 2]);
});

test('preventClipping scales all channels together', () => {
  const a = f([0.5, -2]);
  const b = f([1, 0]);
  const gain = preventClipping([a, b]);
  assert.ok(Math.abs(gain - 0.49) < 1e-6);
  assert.ok(Math.abs(peakLevel(a) - 0.98) < 1e-6);
  assert.ok(Math.abs(b[0] - 0.49) < 1e-6);
  assert.equal(preventClipping([f([0.3])]), 1);
});

test('WAV header and samples are valid 16-bit PCM', () => {
  const buf = encodeWav([f([0, 1, -1]), f([0.5, -0.5, 2])], 48000);
  const v = new DataView(buf);
  const str = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
  assert.equal(str(0, 4), 'RIFF');
  assert.equal(str(8, 4), 'WAVE');
  assert.equal(str(36, 4), 'data');
  assert.equal(v.getUint32(4, true), buf.byteLength - 8);
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint32(40, true), 3 * 2 * 2);
  // interleaved L,R
  assert.equal(v.getInt16(44, true), 0);
  assert.equal(v.getInt16(46, true), Math.trunc(0.5 * 0x7fff));
  assert.equal(v.getInt16(48, true), 0x7fff);
  assert.equal(v.getInt16(52, true), -0x8000);
  assert.equal(v.getInt16(54, true), 0x7fff); // 2 is clamped to 1
});

test('5 minutes of stereo encodes in reasonable time', () => {
  const n = 48000 * 300;
  const tone = new Float32Array(n).map((_, i) => 0.3 * Math.sin(i / 20));
  const t0 = performance.now();
  const wav = encodeWav([tone, tone], 48000);
  const ms = performance.now() - t0;
  assert.equal(wav.byteLength, 44 + n * 4);
  assert.ok(ms < 5000, `took ${ms} ms`);
});

test('barLevels shows where a track is loud, scaled to 1', () => {
  const x = new Float32Array(400);
  x.fill(0.1, 100, 200);
  x.fill(0.2, 200, 300);
  assert.deepEqual(barLevels(x, 4).map((v) => +v.toFixed(3)), [0, 0.5, 1, 0]);
  assert.deepEqual(barLevels(new Float32Array(400), 4), [0, 0, 0, 0]);
});
