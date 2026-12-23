// Everything done to the recorded voice before the live effects: noise removal, noise
// gate, pitch correction and harmony. Runs in the worker (worker.js) and in Node tests.

import { reduceNoise, noiseGate } from './dsp.js';
import { detectPitch, planCorrection, shiftPitch, pitchMarks } from './pitch.js';

export const VOICE_DEFAULTS = {
  noiseMode: 'standard', // or 'ai'
  noiseReduction: 0.5,
  gate: true,
  pitchAmount: 0, // 0 = off, 1 = locked to the notes
  pitchKey: 'auto', // 'auto', 'any', or e.g. '9-minor' (root 0-11, C = 0)
  harmony: 'off', // 'above', 'below', 'octave'
};

const clip = (v) => Math.max(-1, Math.min(1, v));

// ---------- AI noise removal (RNNoise) ----------
//
// A small neural network trained to tell voices from everything else: it also removes
// noise that comes and goes (typing, traffic, a TV), which the standard method can't.

const RN_FRAME = 480; // 10 ms at 48 kHz, the only rate it works at

export async function removeNoiseAI(voice, rnnoise, strength = 0.5) {
  if (strength <= 0) return Float32Array.from(voice);
  const state = rnnoise._rnnoise_create();
  const pointer = rnnoise._malloc(RN_FRAME * 4);
  const out = new Float32Array(voice.length);
  // Leave a little of the original in, so it is never turned down more than this.
  const keep = Math.pow(10, (-40 * strength) / 20);
  try {
    // The network answers one frame late, so run one extra frame and shift it back.
    for (let at = 0; at < voice.length + RN_FRAME; at += RN_FRAME) {
      const heap = rnnoise.HEAPF32; // can move when memory grows
      const base = pointer >> 2;
      for (let i = 0; i < RN_FRAME; i++) heap[base + i] = clip(voice[at + i] || 0) * 32768;
      rnnoise._rnnoise_process_frame(state, pointer, pointer);
      for (let i = 0; i < RN_FRAME; i++) {
        const j = at - RN_FRAME + i;
        if (j >= 0 && j < out.length) out[j] = (heap[base + i] / 32768) * (1 - keep) + voice[j] * keep;
      }
    }
  } finally {
    rnnoise._rnnoise_destroy(state);
    rnnoise._free(pointer);
  }
  return out;
}

// ---------- The whole pipeline ----------

export function parseKey(text) {
  const [root, mode] = String(text).split('-');
  return mode ? { root: Number(root), mode } : null;
}

const cleanKeyOf = (s) => `${s.noiseMode}|${s.noiseReduction}|${s.gate}`;

// Which settings change the processed voice. Same text = nothing to redo.
export const voiceKeyOf = (s) =>
  `${cleanKeyOf(s)}|${s.pitchAmount}|${s.harmony}|${s.pitchAmount > 0 || s.harmony !== 'off' ? s.pitchKey : ''}`;

// Keeps the results of each step, so moving one slider only redoes what depends on it.
export function createVoiceProcessor({ loadRnnoise }) {
  let voice = null;
  let sampleRate = 48000;
  let songKey = null;
  let clean = { key: null, voice: null };
  let pitch = null; // { track, marks } of the clean voice

  function load(data) {
    voice = data.voice;
    sampleRate = data.sampleRate;
    songKey = data.songKey;
    clean = { key: null, voice: null };
    pitch = null;
  }

  async function process(settings) {
    const s = { ...VOICE_DEFAULTS, ...settings };
    const key = cleanKeyOf(s);
    if (clean.key !== key) {
      let v = voice;
      if (s.noiseReduction > 0) {
        v = s.noiseMode === 'ai' && sampleRate === 48000
          ? await removeNoiseAI(voice, await loadRnnoise(), s.noiseReduction)
          : reduceNoise(voice, sampleRate, s.noiseReduction);
      }
      if (s.gate) v = noiseGate(v, sampleRate);
      clean = { key, voice: v };
      pitch = null;
    }

    let lead = clean.voice;
    let harmony = null;
    if (s.pitchAmount > 0 || s.harmony !== 'off') {
      if (!pitch) {
        const track = detectPitch(clean.voice, sampleRate);
        pitch = { track, marks: pitchMarks(clean.voice, sampleRate, track) };
      }
      const chosen = parseKey(s.pitchKey);
      const auto = songKey?.sure ? songKey : null;
      const scale = s.pitchKey === 'any' ? null : chosen || auto;
      const tuningCents = songKey?.tuningCents || 0;
      const { track, marks } = pitch;
      if (s.pitchAmount > 0) {
        const shift = planCorrection(track, { key: scale, tuningCents, amount: s.pitchAmount });
        lead = shiftPitch(clean.voice, sampleRate, track, shift, { marks });
      }
      if (s.harmony !== 'off') {
        const shift = planCorrection(track, {
          key: scale, tuningCents, harmony: s.harmony, harmonyKey: chosen || songKey,
        });
        // Two people never say an "s" at exactly the same time: keep those mostly in the lead.
        harmony = shiftPitch(clean.voice, sampleRate, track, shift, { marks, unvoicedGain: 0.35 });
      }
    }
    // Copies, because the results are handed over to the page.
    return { lead: Float32Array.from(lead), harmony };
  }

  return { load, process };
}
