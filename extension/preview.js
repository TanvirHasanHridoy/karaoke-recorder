// Plays a take live through the effect chain, so every slider change is heard at once
// (rendering a whole song offline takes several seconds; that's kept for downloads).

import { buildVoiceChain, DEFAULT_PRESET } from './effects.js';
import { CHAIN_DELAY_MS } from './render.js';

export const DEFAULT_MIX = {
  musicVolume: 1,
  voiceVolume: 1,
  harmonyVolume: 0.5,
  voiceOffsetMs: 0,
  preset: DEFAULT_PRESET,
  controls: {},
};

export class PreviewPlayer {
  constructor(ctx, destination = ctx.destination) {
    this.ctx = ctx;
    this.musicGain = new GainNode(ctx);
    this.voiceGain = new GainNode(ctx);
    // Lead and harmony meet here, before the effect chain.
    this.voiceIn = new GainNode(ctx);
    this.harmonyGain = new GainNode(ctx, { gain: DEFAULT_MIX.harmonyVolume });
    this.harmonyGain.connect(this.voiceIn);
    // Gentle limiter so loud settings don't distort the preview (downloads are normalized instead).
    this.limiter = new DynamicsCompressorNode(ctx, { threshold: -2, knee: 0, ratio: 20, attack: 0.002, release: 0.1 });
    this.musicGain.connect(this.limiter);
    this.voiceGain.connect(this.limiter);
    this.limiter.connect(destination);

    this.settings = { ...DEFAULT_MIX };
    this.chain = null;
    this.music = null;
    this.voice = null;
    this.harmony = null;
    this.sources = [];
    this.playing = false;
    this.position = 0;
    this.startedAt = 0;
    this.rebuildChain();
  }

  get duration() {
    return this.music ? this.music.duration : 0;
  }

  get ready() {
    return !!(this.music && this.voice);
  }

  load(music, voice, harmony = null) {
    this.stopSources();
    this.music = music;
    this.voice = voice;
    this.harmony = harmony;
    this.playing = false;
    this.position = 0;
  }

  unload() {
    this.load(null, null);
  }

  // Swap in a newly processed voice without losing the playback position.
  setVoice(voice, harmony = null) {
    const at = this.currentTime();
    this.voice = voice;
    this.harmony = harmony;
    if (this.playing) this.startSources(at);
  }

  update(changes = {}) {
    const prev = this.settings;
    this.settings = { ...prev, ...changes };
    const s = this.settings;
    const t = this.ctx.currentTime;
    this.musicGain.gain.setTargetAtTime(s.musicVolume, t, 0.02);
    this.voiceGain.gain.setTargetAtTime(s.voiceVolume, t, 0.02);
    this.harmonyGain.gain.setTargetAtTime(s.harmonyVolume, t, 0.02);
    if (s.preset !== prev.preset) this.rebuildChain();
    else this.chain.setControls(s.controls);
    if (s.voiceOffsetMs !== prev.voiceOffsetMs && this.playing) this.startSources(this.currentTime());
  }

  rebuildChain() {
    const old = this.chain;
    const chain = buildVoiceChain(this.ctx, this.settings.preset, this.settings.controls);
    chain.output.connect(this.voiceGain);
    this.voiceIn.connect(chain.input);
    if (old) {
      this.voiceIn.disconnect(old.input);
      old.dispose();
    }
    this.chain = chain;
  }

  currentTime() {
    if (!this.playing) return this.position;
    return Math.min(this.duration, this.position + Math.max(0, this.ctx.currentTime - this.startedAt));
  }

  play() {
    if (!this.ready) return;
    let from = this.currentTime();
    if (from >= this.duration - 0.05) from = 0;
    this.startSources(from);
  }

  pause() {
    this.position = this.currentTime();
    this.stopSources();
    this.playing = false;
  }

  seek(seconds) {
    const t = Math.max(0, Math.min(this.duration, seconds));
    if (this.playing) this.startSources(t);
    else this.position = t;
  }

  stop() {
    this.stopSources();
    this.playing = false;
    this.position = 0;
  }

  startSources(from) {
    this.stopSources();
    const ctx = this.ctx;
    const when = ctx.currentTime + 0.03;

    const music = new AudioBufferSourceNode(ctx, { buffer: this.music });
    music.connect(this.musicGain);
    music.start(when, from);

    const voiceFrom = from + (this.settings.voiceOffsetMs + CHAIN_DELAY_MS) / 1000;
    const voices = [];
    for (const [buffer, into] of [[this.voice, this.voiceIn], [this.harmony, this.harmonyGain]]) {
      if (!buffer) continue;
      const src = new AudioBufferSourceNode(ctx, { buffer });
      src.connect(into);
      if (voiceFrom >= 0) src.start(when, voiceFrom);
      else src.start(when - voiceFrom, 0); // voice starts later than the music
      voices.push(src);
    }

    music.onended = () => {
      if (this.sources[0] !== music) return;
      this.stopSources();
      this.playing = false;
      this.position = 0;
    };

    this.sources = [music, ...voices];
    this.playing = true;
    this.position = from;
    this.startedAt = when;
  }

  stopSources() {
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {}
      src.disconnect();
    }
    this.sources = [];
  }
}
