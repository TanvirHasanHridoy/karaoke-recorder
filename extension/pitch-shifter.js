// Changes the key of music while it plays, without changing its speed.
//
// A phase vocoder: the sound is cut into overlapping frames, laid out closer together or
// further apart (which stretches time), then played back faster or slower to cancel the
// stretch, which leaves only the pitch change. Each spectral peak keeps the bins around it
// in step (phase locking), which avoids the hollow, "underwater" sound. Both channels get
// the same phase changes, so the stereo image stays put.

import { makeFFT } from './dsp.js';

const SIZE = 4096;
const HOP = 1024;
const TAU = 2 * Math.PI;

export class PitchShifter {
  constructor(semitones = 0) {
    this.fft = makeFFT(SIZE);
    this.window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / SIZE));
    this.re = new Float64Array(SIZE);
    this.im = new Float64Array(SIZE);
    const bins = SIZE / 2 + 1;
    this.phase = new Float64Array(bins);
    this.lastPhase = new Float64Array(bins);
    this.synthPhase = new Float64Array(bins);
    this.mag = new Float64Array(bins);
    this.lastMag = new Float64Array(bins);
    this.turnRe = new Float64Array(bins);
    this.turnIm = new Float64Array(bins);
    this.setSemitones(semitones);
  }

  // Starts over, so only call it when a short gap doesn't matter.
  setSemitones(semitones) {
    this.ratio = Math.pow(2, semitones / 12);
    this.input = [new Float32Array(SIZE * 4), new Float32Array(SIZE * 4)]; // rings
    this.stretched = [new Float64Array(SIZE * 4), new Float64Array(SIZE * 4)];
    this.written = 0;
    this.frameAt = 0; // where the next frame starts in the input
    this.lastFrame = null;
    this.synthAt = 0; // where it goes in the stretched sound
    this.readAt = SIZE / 2;
    this.lastMag.fill(0);
    // Input needed before sound can come out. After that the sound is about 60 ms late.
    this.latency = SIZE + Math.ceil(HOP / this.ratio) + 128;
  }

  process([inL, inR], [outL, outR]) {
    const n = outL.length;
    const mask = SIZE * 4 - 1;
    for (let i = 0; i < n; i++) {
      this.input[0][(this.written + i) & mask] = inL ? inL[i] : 0;
      this.input[1][(this.written + i) & mask] = inR ? inR[i] : inL ? inL[i] : 0;
    }
    this.written += n;
    if (this.written < this.latency) {
      outL.fill(0);
      outR?.fill(0);
      return;
    }
    const last = this.readAt + n * this.ratio + 3;
    // The stretched sound is finished up to synthAt: later frames only add after that.
    while (this.synthAt < last && Math.round(this.frameAt) + SIZE <= this.written) this.frame();
    [outL, outR].forEach((out, c) => {
      if (!out) return;
      const s = this.stretched[c];
      for (let i = 0; i < n; i++) {
        const p = this.readAt + i * this.ratio;
        const q = Math.floor(p);
        const r = p - q;
        const a = s[(q - 1) & mask], b = s[q & mask], d = s[(q + 1) & mask], e = s[(q + 2) & mask];
        out[i] = b + 0.5 * r * (d - a + r * (2 * a - 5 * b + 4 * d - e + r * (3 * (b - d) + e - a)));
      }
    });
    this.readAt += n * this.ratio;
  }

  frame() {
    const { re, im, mag, lastMag, phase, lastPhase, synthPhase, turnRe, turnIm, window } = this;
    const mask = SIZE * 4 - 1;
    const half = SIZE / 2;
    const start = Math.round(this.frameAt);
    // Left as the real part and right as the imaginary part: two channels, one transform.
    for (let i = 0; i < SIZE; i++) {
      re[i] = this.input[0][(start + i) & mask] * window[i];
      im[i] = this.input[1][(start + i) & mask] * window[i];
    }
    this.fft(re, im);

    // Peaks and phases come from both channels together (left + right).
    let rise = 0, total = 0;
    for (let k = 0; k <= half; k++) {
      const m = (SIZE - k) & (SIZE - 1);
      const lr = (re[k] + re[m]) / 2, li = (im[k] - im[m]) / 2;
      const rr = (im[k] + im[m]) / 2, ri = (re[m] - re[k]) / 2;
      const x = lr + rr, y = li + ri;
      mag[k] = Math.hypot(x, y);
      phase[k] = Math.atan2(y, x);
      if (k > 40) {
        rise += Math.max(0, mag[k] - lastMag[k]);
        total += mag[k];
      }
    }

    const advance = this.lastFrame === null ? 0 : start - this.lastFrame;
    // On a drum hit, start the phases afresh so the hit stays sharp.
    const restart = !advance || (total > 1e-3 && rise > total * 0.6);
    if (restart) {
      turnRe.fill(1);
      turnIm.fill(0);
      synthPhase.set(phase);
    } else {
      let from = 0;
      let k = 1;
      while (from <= half) {
        // The next peak, and the quietest point before the one after it.
        while (k < half && !(mag[k] > mag[k - 1] && mag[k] >= mag[k + 1])) k++;
        const peak = Math.min(k, half);
        let next = peak + 1;
        while (next < half && !(mag[next] > mag[next - 1] && mag[next] >= mag[next + 1])) next++;
        let to = half;
        if (next < half) {
          to = peak;
          for (let j = peak; j < next; j++) if (mag[j] < mag[to]) to = j;
        }
        const step = (TAU * peak) / SIZE;
        let off = phase[peak] - lastPhase[peak] - step * advance;
        off -= TAU * Math.round(off / TAU);
        const turn = synthPhase[peak] + (step + off / advance) * HOP - phase[peak];
        const c = Math.cos(turn), s = Math.sin(turn);
        for (let j = from; j <= to; j++) {
          turnRe[j] = c;
          turnIm[j] = s;
        }
        for (let j = from; j <= to; j++) synthPhase[j] = phase[j] + turn;
        from = to + 1;
        k = next;
        if (to >= half) break;
      }
    }
    lastPhase.set(phase);
    lastMag.set(mag);
    this.lastFrame = start;

    // Turn both channels, keeping the packed form (negative frequencies turn the other way).
    for (let k = 0; k <= half; k++) {
      const m = (SIZE - k) & (SIZE - 1);
      const c = turnRe[k], s = turnIm[k];
      const a = re[k], b = im[k];
      if (m === k) continue; // DC and the top bin: leave
      const x = re[m], y = im[m];
      re[k] = a * c - b * s;
      im[k] = a * s + b * c;
      re[m] = x * c + y * s;
      im[m] = y * c - x * s;
    }
    this.fft(re, im, true);

    // Hann twice at 75% overlap adds up to 1.5.
    const at = this.synthAt;
    for (let i = 0; i < SIZE; i++) {
      const j = (at + i) & mask;
      const w = window[i] / 1.5;
      if (i < SIZE - HOP) {
        this.stretched[0][j] += re[i] * w;
        this.stretched[1][j] += im[i] * w;
      } else {
        this.stretched[0][j] = re[i] * w;
        this.stretched[1][j] = im[i] * w;
      }
    }
    this.synthAt += HOP;
    this.frameAt += HOP / this.ratio;
  }
}
