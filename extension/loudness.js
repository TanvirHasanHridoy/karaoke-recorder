// How loud something sounds (ITU-R BS.1770: weighted like the ear, pauses ignored),
// used to balance the voice against the music.

function biquad(x, [b0, b1, b2, a1, a2]) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

// Filter values from the standard, for 48 kHz (close enough at 44.1 kHz for a balance).
const SHELF = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const HIGHPASS = [1, -2, 1, -1.99004745483398, 0.99007225036621];

// Loudness in LUFS of all channels together, or -Infinity for silence.
export function loudness(channels, sampleRate) {
  const block = Math.round(sampleRate * 0.4);
  const hop = Math.round(block / 4);
  const n = channels[0].length;
  const count = Math.floor((n - block) / hop) + 1;
  if (count < 1) return -Infinity;
  const power = new Float64Array(count);
  for (const ch of channels) {
    const w = biquad(biquad(ch, SHELF), HIGHPASS);
    const sq = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) sq[i + 1] = sq[i] + w[i] * w[i];
    for (let b = 0; b < count; b++) power[b] += (sq[b * hop + block] - sq[b * hop]) / block;
  }
  const lufs = (p) => -0.691 + 10 * Math.log10(p);
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const audible = [...power].filter((p) => p > 0 && lufs(p) > -70);
  if (!audible.length) return -Infinity;
  const gate = lufs(mean(audible)) - 10;
  return lufs(mean(audible.filter((p) => lufs(p) > gate)));
}

// The busiest parts of the voice: [start, end) in samples, about `seconds` in total.
export function singingParts(voice, sampleRate, { seconds = 16, pieces = 4 } = {}) {
  const size = Math.round((seconds / pieces) * sampleRate);
  if (voice.length <= size * pieces) return [[0, voice.length]];
  const energy = [];
  for (let at = 0; at + size <= voice.length; at += size) {
    let e = 0;
    for (let i = at; i < at + size; i += 4) e += voice[i] * voice[i];
    energy.push([at, e]);
  }
  return energy
    .sort((a, b) => b[1] - a[1])
    .slice(0, pieces)
    .map(([at]) => [at, at + size])
    .sort((a, b) => a[0] - b[0]);
}

export function gather(track, parts) {
  const out = new Float32Array(parts.reduce((n, [a, b]) => n + b - a, 0));
  let at = 0;
  for (const [a, b] of parts) {
    out.set(track.subarray(a, b), at);
    at += b - a;
  }
  return out;
}
