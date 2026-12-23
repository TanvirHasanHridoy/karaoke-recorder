// Voice effect presets and the Web Audio chain that plays them.
// The same chain is used live (headphone monitor) and offline (rendering the mix).
//
//   input ─ high-pass ─ EQ ─ warmth ─ brightness ─ compressor ─ makeup ─┬─────────► output (dry)
//                                                                        ├─ doubles ► output
//                                                                        ├─ reverb ─► output
//                                                                        └─ echo ───► output

import { makeImpulseResponse } from './dsp.js';

export const PRESETS = {
  natural: {
    label: 'Natural',
    highpass: 75,
    eq: [],
    compressor: { threshold: -20, ratio: 2, attack: 0.01, release: 0.2, makeupDb: 2 },
  },
  studio: {
    label: 'Studio',
    highpass: 90,
    eq: [
      { type: 'peaking', freq: 250, q: 1, gain: -2 }, // less boxy
      { type: 'peaking', freq: 3200, q: 0.8, gain: 3 }, // presence
      { type: 'highshelf', freq: 10000, gain: 2.5 }, // air
    ],
    compressor: { threshold: -24, ratio: 4, attack: 0.004, release: 0.12, makeupDb: 5 },
    reverb: { seconds: 1.3, preDelay: 0.015, damping: 0.55, mix: 0.15 },
  },
  room: {
    label: 'Room',
    highpass: 80,
    eq: [{ type: 'peaking', freq: 3000, q: 0.8, gain: 1.5 }],
    compressor: { threshold: -22, ratio: 3, attack: 0.006, release: 0.15, makeupDb: 3 },
    reverb: { seconds: 0.8, preDelay: 0.008, damping: 0.6, mix: 0.225 },
  },
  hall: {
    label: 'Hall',
    highpass: 80,
    eq: [{ type: 'highshelf', freq: 9000, gain: 1.5 }],
    compressor: { threshold: -22, ratio: 3, attack: 0.006, release: 0.15, makeupDb: 3 },
    reverb: { seconds: 2.8, preDelay: 0.035, damping: 0.45, mix: 0.3 },
  },
  echo: {
    label: 'Echo',
    highpass: 90,
    eq: [{ type: 'peaking', freq: 3200, q: 0.8, gain: 2 }],
    compressor: { threshold: -24, ratio: 4, attack: 0.004, release: 0.12, makeupDb: 4 },
    reverb: { seconds: 1.2, preDelay: 0.01, damping: 0.55, mix: 0.12 },
    echo: { time: 0.32, feedback: 0.32, tone: 4500, mix: 0.28 },
  },
};

export const DEFAULT_PRESET = 'studio';

// For presets that don't have their own reverb or echo, when you turn one up.
const DEFAULT_REVERB = { seconds: 1.3, preDelay: 0.015, damping: 0.55 };
const DEFAULT_ECHO = { time: 0.32, feedback: 0.32, tone: 4500 };

const FULL_WET = 0.5; // reverb and echo level when their control is at 1

// The controls, and where a preset puts them. All go from 0 to 1, except warmth and
// brightness: -1 to 1.
export function presetControls(presetId) {
  const p = PRESETS[presetId] || PRESETS[DEFAULT_PRESET];
  return {
    reverb: (p.reverb?.mix || 0) / FULL_WET,
    echo: (p.echo?.mix || 0) / FULL_WET,
    warmth: 0,
    brightness: 0,
    doubling: 0,
  };
}

const irCache = new Map();

function impulseBuffer(ctx, spec) {
  const key = `${spec.seconds}|${spec.preDelay}|${spec.damping}|${ctx.sampleRate}`;
  let channels = irCache.get(key);
  if (!channels) {
    channels = makeImpulseResponse(ctx.sampleRate, spec);
    irCache.set(key, channels);
  }
  const buffer = new AudioBuffer({ numberOfChannels: 2, length: channels[0].length, sampleRate: ctx.sampleRate });
  channels.forEach((data, c) => buffer.copyToChannel(data, c));
  return buffer;
}

const dbToGain = (db) => Math.pow(10, db / 20);

// controls: any of presetControls(); the rest stay where the preset puts them.
export function buildVoiceChain(ctx, presetId, controls = {}) {
  const id = presetId in PRESETS ? presetId : DEFAULT_PRESET;
  const preset = PRESETS[id];
  const nodes = [];
  const add = (node) => (nodes.push(node), node);
  const settle = (param, value) => param.setTargetAtTime(value, ctx.currentTime, 0.03);

  let now = { ...presetControls(id), ...controls };

  const input = add(ctx.createGain());
  const output = add(ctx.createGain());
  let last = input;
  const then = (node) => {
    last.connect(node);
    last = node;
  };

  then(add(new BiquadFilterNode(ctx, { type: 'highpass', frequency: preset.highpass, Q: 0.707 })));
  for (const band of preset.eq) {
    then(add(new BiquadFilterNode(ctx, { type: band.type, frequency: band.freq, Q: band.q ?? 1, gain: band.gain })));
  }
  const TONE_DB = 8;
  const warmth = add(new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 260, gain: now.warmth * TONE_DB }));
  const brightness = add(new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 4500, gain: now.brightness * TONE_DB }));
  then(warmth);
  then(brightness);

  const c = preset.compressor;
  then(
    add(
      new DynamicsCompressorNode(ctx, {
        threshold: c.threshold,
        ratio: c.ratio,
        attack: c.attack,
        release: c.release,
        knee: 6,
      })
    )
  );
  then(add(new GainNode(ctx, { gain: dbToGain(c.makeupDb) })));
  last.connect(output); // dry

  // Reverb, echo and doubles cost processing time, so each is built when first turned up.
  // After that only its level changes, without a glitch.
  const level = (value) => add(new GainNode(ctx, { gain: value }));
  const wet = { reverb: null, echo: null, doubling: null };
  const build = {
    reverb(value) {
      const spec = preset.reverb || DEFAULT_REVERB;
      const convolver = add(new ConvolverNode(ctx, { buffer: impulseBuffer(ctx, spec) }));
      const out = level(value * FULL_WET);
      last.connect(convolver).connect(out).connect(output);
      return out;
    },
    echo(value) {
      const e = preset.echo || DEFAULT_ECHO;
      const delay = add(new DelayNode(ctx, { maxDelayTime: 2, delayTime: e.time }));
      const tone = add(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: e.tone }));
      const feedback = level(e.feedback);
      const out = level(value * FULL_WET);
      last.connect(delay).connect(tone);
      tone.connect(feedback).connect(delay); // repeats get darker each time
      tone.connect(out).connect(output);
      return out;
    },
    // Two copies, a little late and drifting slightly in pitch, left and right: like
    // singing the part again on top of yourself.
    doubling(value) {
      const out = level(value * FULL_WET);
      for (const [time, speed, pan] of [[0.019, 0.62, -0.8], [0.028, 0.81, 0.8]]) {
        const delay = add(new DelayNode(ctx, { maxDelayTime: 0.1, delayTime: time }));
        const drift = add(new OscillatorNode(ctx, { frequency: speed }));
        const side = add(new StereoPannerNode(ctx, { pan }));
        drift.connect(level(0.0018)).connect(delay.delayTime);
        drift.start();
        last.connect(delay).connect(side).connect(out);
      }
      out.connect(output);
      return out;
    },
  };
  const wetNames = Object.keys(wet);
  for (const name of wetNames) if (now[name] > 0) wet[name] = build[name](now[name]);

  return {
    input,
    output,
    preset: id,
    setControls(changes) {
      now = { ...now, ...changes };
      settle(warmth.gain, now.warmth * TONE_DB);
      settle(brightness.gain, now.brightness * TONE_DB);
      for (const name of wetNames) {
        if (wet[name]) settle(wet[name].gain, now[name] * FULL_WET);
        else if (now[name] > 0) wet[name] = build[name](now[name]);
      }
    },
    dispose() {
      for (const n of nodes) {
        try {
          n.stop?.();
          n.disconnect();
        } catch {}
      }
    },
  };
}
