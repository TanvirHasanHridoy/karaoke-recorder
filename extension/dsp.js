// Offline voice clean-up and reverb impulse generation. Pure JS (no browser APIs),
// so it runs in the extension and in Node tests.

// ---------- FFT (radix-2, in place) ----------

function makeFFT(n) {
  const bits = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }

  return function transform(re, im, inverse = false) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let j = start, k = 0; j < start + half; j++, k += step) {
          const l = j + half;
          const c = cos[k];
          const s = inverse ? sin[k] : -sin[k];
          const tre = re[l] * c - im[l] * s;
          const tim = re[l] * s + im[l] * c;
          re[l] = re[j] - tre;
          im[l] = im[j] - tim;
          re[j] += tre;
          im[j] += tim;
        }
      }
    }
    if (inverse) {
      for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] /= n;
      }
    }
  };
}

export { makeFFT };

// ---------- Noise reduction (spectral subtraction) ----------
//
// 1. Find the quietest moments of the take (before you start singing, between lines).
// 2. Measure the background noise spectrum there (fan, hiss, hum, room tone).
// 3. In every short frame, turn down each frequency by how much of it is noise.

const FRAME = 2048;
const HOP = FRAME / 2;

export function reduceNoise(input, sampleRate, strength = 0.5) {
  const len = input.length;
  if (strength <= 0 || len < FRAME) return Float32Array.from(input);

  // sqrt-Hann on analysis and synthesis: at 50% overlap the squares sum to 1.
  const win = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));

  const fft = makeFFT(FRAME);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  const bins = FRAME / 2 + 1;

  const starts = [];
  for (let t = -HOP; t < len; t += HOP) starts.push(t);

  const loadFrame = (t) => {
    for (let i = 0; i < FRAME; i++) {
      const j = t + i;
      re[i] = j >= 0 && j < len ? input[j] * win[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
  };

  // Frame energies via a running sum of squares.
  const sq = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) sq[i + 1] = sq[i] + input[i] * input[i];
  const energy = (t) => sq[Math.min(len, Math.max(0, t + FRAME))] - sq[Math.max(0, t)];

  // Quietest 10% of frames that aren't digital silence = the noise.
  const candidates = starts
    .map((t) => ({ t, e: energy(t) }))
    .filter((f) => f.e > 1e-9)
    .sort((a, b) => a.e - b.e);
  if (candidates.length === 0) return Float32Array.from(input);
  const quiet = candidates.slice(0, Math.max(4, Math.ceil(candidates.length * 0.1)));

  const noise = new Float64Array(bins);
  for (const { t } of quiet) {
    loadFrame(t);
    for (let k = 0; k < bins; k++) noise[k] += re[k] * re[k] + im[k] * im[k];
  }
  for (let k = 0; k < bins; k++) noise[k] /= quiet.length;

  const overSubtract = 1 + 3 * strength;
  const floorGain = Math.pow(10, (-30 * strength) / 20); // never remove more than 30 dB
  const prevGain = new Float64Array(bins).fill(1);
  const out = new Float32Array(len);

  for (const t of starts) {
    loadFrame(t);
    for (let k = 0; k < bins; k++) {
      const power = re[k] * re[k] + im[k] * im[k];
      let g = 1 - (overSubtract * noise[k]) / (power + 1e-20);
      g = g > 0 ? Math.sqrt(g) : 0;
      // Let gains fall gradually, which avoids "watery" artifacts.
      g = Math.max(g, prevGain[k] * 0.5, floorGain);
      prevGain[k] = g;
      re[k] *= g;
      im[k] *= g;
      if (k > 0 && k < FRAME / 2) {
        re[FRAME - k] *= g;
        im[FRAME - k] *= g;
      }
    }
    fft(re, im, true);
    for (let i = 0; i < FRAME; i++) {
      const j = t + i;
      if (j >= 0 && j < len) out[j] += re[i] * win[i];
    }
  }
  return out;
}

// ---------- Noise gate ----------
//
// Turns the mic down (not fully off) when you aren't singing. It looks ahead a little
// so the start of a word isn't cut, and holds open briefly so word endings aren't cut.

export function noiseGate(input, sampleRate, { rangeDb = -30, openAboveFloorDb = 9 } = {}) {
  const len = input.length;
  const F = Math.max(1, Math.round(sampleRate * 0.01)); // 10 ms frames
  const frames = Math.ceil(len / F);
  const rms = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const end = Math.min(len, (f + 1) * F);
    for (let i = f * F; i < end; i++) sum += input[i] * input[i];
    rms[f] = Math.sqrt(sum / (end - f * F));
  }

  const levels = Array.from(rms).filter((r) => r > 1e-6).sort((a, b) => a - b);
  if (levels.length < 10) return Float32Array.from(input);
  const floor = levels[Math.floor(levels.length * 0.1)];
  const loud = levels[Math.floor(levels.length * 0.95)];
  // Open a bit above the noise floor, but never so high that soft singing is cut.
  const threshold = Math.min(floor * Math.pow(10, openAboveFloorDb / 20), loud * 0.1);

  const LOOKAHEAD = 2; // frames (20 ms)
  const HOLD = 15; // frames (150 ms)
  const open = new Uint8Array(frames);
  for (let f = 0; f < frames; f++) {
    if (rms[f] < threshold) continue;
    for (let g = Math.max(0, f - LOOKAHEAD); g <= Math.min(frames - 1, f + HOLD); g++) open[g] = 1;
  }

  const range = Math.pow(10, rangeDb / 20);
  const attack = Math.exp(-1 / (0.003 * sampleRate));
  const release = Math.exp(-1 / (0.08 * sampleRate));
  const out = new Float32Array(len);
  let gain = open[0] ? 1 : range;
  for (let i = 0; i < len; i++) {
    const target = open[Math.floor(i / F)] ? 1 : range;
    const coef = target > gain ? attack : release;
    gain = target + (gain - target) * coef;
    out[i] = input[i] * gain;
  }
  return out;
}

// ---------- Delay measurement ----------
//
// Clicks are played at known sample positions; the mic recording is searched for each
// click's arrival. The delay is speaker/headphone output + mic input + the air between.
// Returns { latencyMs, heard } or null if the clicks couldn't be heard reliably.

export function estimateLatency(mic, sampleRate, clickFrames, { maxDelay = 0.5 } = {}) {
  const found = [];
  const window = Math.round(maxDelay * sampleRate);
  const before = Math.round(0.1 * sampleRate);
  for (const at of clickFrames) {
    if (at - before < 0 || at + window > mic.length) continue;
    let noise = 0;
    for (let i = at - before; i < at; i++) noise += mic[i] * mic[i];
    noise = Math.sqrt(noise / before);
    let peak = 0;
    for (let i = at; i < at + window; i++) peak = Math.max(peak, Math.abs(mic[i]));
    if (peak < 0.003 || peak < noise * 6) continue; // not heard over the room noise
    const threshold = Math.max(noise * 5, peak * 0.35);
    for (let i = at; i < at + window; i++) {
      if (Math.abs(mic[i]) >= threshold) {
        found.push(i - at);
        break;
      }
    }
  }
  if (found.length < 3) return null;
  const sorted = [...found].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const agree = sorted.filter((d) => Math.abs(d - median) <= 0.015 * sampleRate);
  if (agree.length < 3) return null;
  const mean = agree.reduce((a, b) => a + b, 0) / agree.length;
  return { latencyMs: Math.round((mean / sampleRate) * 1000), heard: agree.length };
}

// A short, bright click that is easy to find in a recording.
export function makeClick(sampleRate) {
  const n = Math.round(0.004 * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.sin((Math.PI * i) / n);
    out[i] = 0.9 * env * Math.sin((2 * Math.PI * 2500 * i) / sampleRate);
  }
  return out;
}

// ---------- Reverb impulse response ----------
//
// Decaying stereo noise: decays by 60 dB over `seconds`, gets darker as it decays
// (`damping`), and starts after `preDelay`.

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeImpulseResponse(sampleRate, { seconds = 2, preDelay = 0.02, damping = 0.5, seed = 7 } = {}) {
  const pre = Math.round(preDelay * sampleRate);
  const tail = Math.round(seconds * sampleRate);
  const fadeIn = Math.round(0.004 * sampleRate);
  const channels = [];
  for (let c = 0; c < 2; c++) {
    const rand = random(seed * 31 + c);
    const data = new Float32Array(pre + tail);
    let y = 0;
    for (let i = 0; i < tail; i++) {
      const progress = i / tail;
      const amp = Math.pow(10, -3 * progress) * Math.min(1, i / fadeIn);
      const a = Math.min(0.95, damping * progress * 1.6); // more low-pass as it decays
      y = (1 - a) * (rand() * 2 - 1) + a * y;
      data[pre + i] = y * amp;
    }
    channels.push(data);
  }
  return channels;
}
