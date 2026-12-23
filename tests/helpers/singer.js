// A synthetic singing voice with a known pitch: a buzz with vowel-like resonances.
export const sr = 48000;

export function rng(seed = 1) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const FORMANTS = [[700, 130, 1], [1200, 150, 0.6], [2600, 200, 0.3], [3500, 300, 0.15]];

const formantGain = (f) => FORMANTS.reduce((sum, [c, bw, a]) => sum + a / (1 + ((f - c) / bw) ** 2), 0.02);

// notes: [{ midi, seconds, cents = 0, vibrato = 0 (cents), gap = 0 (seconds of silence after) }]
export function sing(notes, { noise = 0, level = 0.25, sampleRate = sr } = {}) {
  const rand = rng(5);
  const total = notes.reduce((n, x) => n + Math.round((x.seconds + (x.gap || 0)) * sampleRate), 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const { midi, seconds, cents = 0, vibrato = 0, gap = 0 } of notes) {
    const len = Math.round(seconds * sampleRate);
    let phase = 0;
    const base = 440 * 2 ** ((midi - 69 + cents / 100) / 12);
    const count = Math.min(40, Math.floor(8000 / base));
    const gains = Array.from({ length: count }, (_, h) => formantGain((h + 1) * base) / (h + 1) ** 0.5);
    const norm = gains.reduce((a, b) => a + b, 0) / 2;
    for (let i = 0; i < len; i++) {
      const f = base * 2 ** ((vibrato * Math.sin((2 * Math.PI * 5.5 * i) / sampleRate)) / 1200);
      phase += f / sampleRate;
      const env = Math.min(1, i / 1500, (len - i) / 1500);
      let v = 0;
      for (let h = 0; h < count; h++) v += gains[h] * Math.sin(2 * Math.PI * (h + 1) * phase + h * h * 0.3);
      out[at + i] = (level * env * v) / norm;
    }
    at += len + Math.round(gap * sampleRate);
  }
  if (noise) for (let i = 0; i < total; i++) out[i] += noise * (rand() * 2 - 1);
  return out;
}

export const rms = (a, from = 0, to = a.length) => {
  let t = 0;
  for (let i = from; i < to; i++) t += a[i] * a[i];
  return Math.sqrt(t / (to - from));
};
export const db = (v) => 20 * Math.log10(v + 1e-12);

// Median pitch (midi) between two times, from the detector.
export function midiBetween(track, from, to, sampleRate = sr) {
  const list = [];
  for (let f = Math.ceil((from * sampleRate) / track.hop); f < (to * sampleRate) / track.hop; f++) {
    if (track.f0[f]) list.push(69 + 12 * Math.log2(track.f0[f] / 440));
  }
  list.sort((a, b) => a - b);
  return list.length ? list[list.length >> 1] : NaN;
}
