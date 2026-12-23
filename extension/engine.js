// The audio engine. Runs in the offscreen document (see offscreen.js), and in the
// browser tests with generated audio in place of the tab and the microphone.
//
// Graph:
//   tab audio ──┬──────────────────────────────► speakers (keeps the tab audible)
//               ├─ splitter ─► merger ch0/ch1 ─┐
//               └─ musicAnalyser               │
//   mic ────────┬─ merger ch2 ─────────────────┴─► recorder worklet (3 channels, sample-aligned)
//               ├─ effect chain ─ monitorGain ────► speakers (optional, headphones)
//               └─ voiceAnalyser
//   preview player ───────────────────────────────► speakers
//
// The raw voice is what gets recorded. Clean-up, pitch correction and effects are applied
// on playback and when rendering a download, so they can be changed after singing. The slow
// parts run in a worker (worker.js). Every take is saved in the browser (takes.js).

import { barLevels, concatChunks, encodeWav, peakLevel } from './audio-utils.js';
import { buildVoiceChain, DEFAULT_PRESET } from './effects.js';
import { renderTake, toBuffer } from './render.js';
import { PreviewPlayer, DEFAULT_MIX } from './preview.js';
import { estimateLatency, makeClick } from './dsp.js';
import { VOICE_DEFAULTS, voiceKeyOf } from './voice-processing.js';
import { gather, loudness, singingParts } from './loudness.js';
import { createTakeStore } from './takes.js';

const SAMPLE_RATE = 48000; // the AI noise remover needs it, and takes stay interchangeable
const MIN_TAKE_SECONDS = 0.5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startWorker() {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const waiting = new Map();
  let lastId = 0;
  worker.onmessage = ({ data: { id, result, error } }) => {
    const { resolve, reject } = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error));
    else resolve(result);
  };
  worker.onerror = (e) => {
    for (const { reject } of waiting.values()) reject(new Error(e.message || 'Audio processing failed to start.'));
    waiting.clear();
  };
  return (type, data = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++lastId, { resolve, reject });
      worker.postMessage({ id: lastId, type, ...data });
    });
}

export function createEngine({
  getTabStream,
  getMicStream,
  workletUrl = new URL('./recorder-worklet.js', import.meta.url).href,
  store = createTakeStore(),
}) {
  const work = startWorker();

  const s = {
    ctx: null,
    merger: null,
    recorder: null,
    monitorGain: null,
    musicAnalyser: null,
    voiceAnalyser: null,
    levelBuffer: null,

    tabId: null,
    title: '',
    tabStream: null,
    tabNodes: [],

    micStream: null,
    micNodes: [],
    micDeviceId: null,
    monitor: false,
    monitorOn: null,
    monitorChain: null,
    effect: { preset: DEFAULT_PRESET, controls: {} },

    capture: null, // { chunks, frames, startFrame } while the recorder runs
    stopWaiter: null,
    recording: false,
    measuring: false,
    redo: null, // { from, to, at, when, cancelled } while one part is recorded again

    takeCounter: null,
    take: null, // see makeTake()
    savedChanges: 0, // goes up whenever the list of saved takes changes
    saveError: '',
    processed: null, // { key, lead, harmony } audio buffers of the newest processed voice
    processing: 0,
    wanted: null,
    loadedVoice: null,
    turn: Promise.resolve(),
    preview: null,
    previewTakeId: null,
    previewVoiceKey: null,
    mix: null,
    urls: {},
  };

  // ---- Audio context ----

  async function ensureContext() {
    if (s.ctx) {
      if (s.ctx.state !== 'running') await s.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: SAMPLE_RATE });
    await ctx.audioWorklet.addModule(workletUrl);

    const merger = ctx.createChannelMerger(3);
    const recorder = new AudioWorkletNode(ctx, 'karaoke-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 3,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    });
    // The worklet only runs while connected to the output, so route it through a muted gain.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    merger.connect(recorder).connect(sink).connect(ctx.destination);
    recorder.port.onmessage = onRecorderMessage;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0;
    monitorGain.connect(ctx.destination);

    const musicAnalyser = ctx.createAnalyser();
    const voiceAnalyser = ctx.createAnalyser();
    musicAnalyser.fftSize = voiceAnalyser.fftSize = 2048;

    Object.assign(s, {
      ctx,
      merger,
      recorder,
      monitorGain,
      musicAnalyser,
      voiceAnalyser,
      levelBuffer: new Float32Array(2048),
      monitorOn: false,
    });
    rebuildMonitorChain();
    s.preview = new PreviewPlayer(ctx);
    await ctx.resume();
  }

  // ---- Recorder ----

  function onRecorderMessage({ data }) {
    if (data.type === 'chunk') {
      if (!s.capture) return;
      data.channels.forEach((ch, i) => s.capture.chunks[i].push(ch));
      s.capture.frames += data.channels[0].length;
    } else if (data.type === 'started') {
      if (s.capture) s.capture.startFrame = data.frame;
    } else if (data.type === 'stopped' && s.stopWaiter) {
      s.stopWaiter();
      s.stopWaiter = null;
    }
  }

  function beginCapture() {
    s.capture = { chunks: [[], [], []], frames: 0, startFrame: null };
    s.recorder.port.postMessage('start');
  }

  async function endCapture() {
    const stopped = new Promise((resolve) => (s.stopWaiter = resolve));
    s.recorder.port.postMessage('stop');
    await stopped;
    const capture = s.capture;
    s.capture = null;
    return { channels: capture.chunks.map((list) => concatChunks(list)), startFrame: capture.startFrame };
  }

  // ---- Monitor (hear yourself while singing) ----

  function rebuildMonitorChain() {
    if (!s.ctx) return;
    if (s.monitorChain) {
      try {
        s.micNodes[0]?.disconnect(s.monitorChain.input);
      } catch {}
      s.monitorChain.dispose();
    }
    const chain = buildVoiceChain(s.ctx, s.effect.preset, s.effect.controls);
    chain.output.connect(s.monitorGain);
    s.monitorChain = chain;
    if (s.micNodes[0]) s.micNodes[0].connect(chain.input);
  }

  function setEffect({ preset, controls }) {
    const next = { preset: preset || DEFAULT_PRESET, controls: controls || {} };
    const presetChanged = next.preset !== s.effect.preset;
    s.effect = next;
    if (presetChanged || !s.monitorChain) rebuildMonitorChain();
    else s.monitorChain.setControls(next.controls);
    return {};
  }

  function setMonitor({ on }) {
    s.monitor = !!on;
    syncMonitor();
    return {};
  }

  // Mute your live mic while the preview plays or while measuring.
  function syncMonitor() {
    if (!s.monitorGain) return;
    const on = s.monitor && !s.preview?.playing && !s.measuring;
    if (on === s.monitorOn) return;
    s.monitorOn = on;
    s.monitorGain.gain.setTargetAtTime(on ? 1 : 0, s.ctx.currentTime, 0.02);
  }

  function disconnectAll(nodes) {
    for (const n of nodes) {
      try {
        n.disconnect();
      } catch {}
    }
  }

  // ---- Tab ----

  async function attach({ streamId, tabId, title }) {
    if (s.recording || s.redo) throw new Error('Already recording.');
    await detach();
    await ensureContext();

    const stream = await getTabStream(streamId);
    const { ctx } = s;
    const src = ctx.createMediaStreamSource(stream);
    const split = ctx.createChannelSplitter(2);
    src.connect(ctx.destination); // capturing mutes the tab, so play it back
    src.connect(split);
    split.connect(s.merger, 0, 0);
    split.connect(s.merger, 1, 1);
    src.connect(s.musicAnalyser);

    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (s.tabStream === stream) detach();
    });

    Object.assign(s, { tabStream: stream, tabNodes: [src, split], tabId, title: title || '' });
    return {};
  }

  async function detach() {
    if (s.recording) {
      try {
        await stop();
      } catch {}
    }
    disconnectAll(s.tabNodes);
    s.tabStream?.getTracks().forEach((t) => t.stop());
    Object.assign(s, { tabStream: null, tabNodes: [], tabId: null, title: '' });
    return {};
  }

  function setTitle({ title }) {
    if (title) s.title = title;
    return {};
  }

  // ---- Microphone ----

  async function openMic({ deviceId } = {}) {
    await ensureContext();
    if (s.micStream && (deviceId || null) === s.micDeviceId) return {};

    const stream = await getMicStream({
      // Call-style processing ruins singing, so switch it all off.
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    });
    closeMic();

    const src = s.ctx.createMediaStreamSource(stream);
    src.connect(s.merger, 0, 2);
    src.connect(s.monitorChain.input);
    src.connect(s.voiceAnalyser);
    Object.assign(s, { micStream: stream, micNodes: [src], micDeviceId: deviceId || null });
    return {};
  }

  function closeMic() {
    disconnectAll(s.micNodes);
    s.micStream?.getTracks().forEach((t) => t.stop());
    Object.assign(s, { micStream: null, micNodes: [], micDeviceId: null });
  }

  // ---- Recording ----

  async function start({ deviceId } = {}) {
    if (!s.tabStream) throw new Error('Connect to a song tab first.');
    if (s.recording) return {};
    if (s.measuring) throw new Error('Wait for the delay measurement to finish.');
    if (s.redo) throw new Error('Finish recording that part first.');
    await ensureContext();
    if (!s.micStream) await openMic({ deviceId });

    await firstTakeId();
    closeTake();

    s.recording = true;
    beginCapture();
    return {};
  }

  async function stop() {
    if (!s.recording) return {};
    const { channels } = await endCapture();
    s.recording = false;
    const [left, right, voice] = channels;
    const sampleRate = s.ctx.sampleRate;
    if (left.length < MIN_TAKE_SECONDS * sampleRate) {
      throw new Error('That take was too short. Record for at least a second.');
    }
    s.takeCounter += 1;
    s.take = makeTake(
      { id: s.takeCounter, title: s.title, date: Date.now(), suggestedOffsetMs: hardwareDelayMs() },
      { left, right, voice }
    );
    saveTake(s.take);
    return { takeId: s.take.id, duration: left.length / sampleRate };
  }

  // ---- Takes ----

  function makeTake({ id, title, date, suggestedOffsetMs, key, mix = null }, { left, right, voice }) {
    const music = toBuffer([left, right], SAMPLE_RATE);
    return {
      id,
      title,
      date,
      suggestedOffsetMs,
      key, // the song's key: undefined until looked for, null if there is none
      mix, // the settings last used with this take
      music,
      left: music.getChannelData(0), // the same memory, not a copy
      right: music.getChannelData(1),
      voice,
      voiceVersion: 0, // goes up when part of the voice is replaced
      undo: [],
      sampleRate: SAMPLE_RATE,
      saved: false,
    };
  }

  // Forget the open take (it can use a lot of memory) and empty the player.
  function closeTake() {
    s.preview?.unload();
    syncMonitor();
    Object.assign(s, { take: null, processed: null, previewTakeId: null, previewVoiceKey: null });
  }

  async function firstTakeId() {
    if (s.takeCounter === null) s.takeCounter = await store.lastId().catch(() => 0);
  }

  async function saveTake(take) {
    try {
      const { id, title, date, suggestedOffsetMs, key, mix } = take;
      await store.save({ id, title, date, suggestedOffsetMs, key, mix, duration: take.left.length / take.sampleRate }, take);
      take.saved = true;
      s.saveError = '';
      if (take.mix !== mix || take.key !== key) await store.update(id, { mix: take.mix, key: take.key });
    } catch (err) {
      s.saveError = `This take couldn't be saved, so download it before you close Chrome. (${err?.message || err})`;
    }
    s.savedChanges++;
  }

  let mixTimer = 0;

  // Remember the settings with the take, once the sliders stop moving.
  function saveMixSoon(take) {
    clearTimeout(mixTimer);
    mixTimer = setTimeout(() => {
      if (take.saved) store.update(take.id, { mix: take.mix }).catch(() => {});
    }, 500);
  }

  async function listTakes() {
    return { takes: await store.list() };
  }

  function requireIdle() {
    if (s.recording || s.redo) throw new Error('Stop recording first.');
    if (s.measuring) throw new Error('Wait for the delay measurement to finish.');
  }

  async function openTake({ id }) {
    requireIdle();
    if (s.take?.id === id) return {};
    await ensureContext();
    const { info, ...audio } = await store.load(id);
    requireIdle();
    closeTake();
    s.take = makeTake(info, audio);
    s.take.saved = true;
    return {};
  }

  async function deleteTake({ id }) {
    if (s.redo) throw new Error('Stop recording first.');
    await store.remove(id);
    if (s.take?.id === id) closeTake();
    s.savedChanges++;
    return {};
  }

  // ---- Recording one part again ----
  //
  // Plays the take's own music from a few seconds before the part, and records the mic.
  // The new voice then replaces that part of the raw voice at exactly the same place:
  // the recorder's clock tells which moment of the music each new sample belongs to.

  const LEAD_IN = 4; // seconds

  async function redoPart({ from, to, deviceId }) {
    const take = s.take;
    if (!take) throw new Error('Nothing recorded yet.');
    requireIdle();
    const duration = take.left.length / take.sampleRate;
    from = Math.max(0, from);
    to = Math.min(duration, to);
    if (!(to - from >= 0.5)) throw new Error('Choose a part of at least half a second.');
    const redo = { from, to, at: Math.max(0, from - LEAD_IN), when: null, cancelled: false };
    s.redo = redo;
    s.preview.pause();
    const sources = [];
    try {
      await ensureContext();
      if (!s.micStream) await openMic({ deviceId });
      syncMonitor();
      const { ctx } = s;
      const sr = ctx.sampleRate;
      // How late your voice arrives, so the part you marked is the part that's replaced.
      const late = (s.mix?.voiceOffsetMs ?? take.suggestedOffsetMs) / 1000;

      beginCapture();
      await captureStarted();
      const startFrame = s.capture.startFrame;
      const when = ctx.currentTime + 0.15;

      const music = new AudioBufferSourceNode(ctx, { buffer: take.music });
      const musicGain = new GainNode(ctx, { gain: Math.min(1, s.mix?.musicVolume ?? 1) });
      music.connect(musicGain).connect(ctx.destination);
      music.start(when, redo.at, to - redo.at + 0.5);
      sources.push(music, musicGain);
      // Your old voice leads you in, and stops where the new one starts.
      if (s.processed?.lead && from > redo.at) {
        const old = new AudioBufferSourceNode(ctx, { buffer: s.processed.lead });
        const fade = new GainNode(ctx, { gain: s.mix?.voiceVolume ?? 1 });
        const end = when + from - redo.at;
        fade.gain.setTargetAtTime(0, end - 0.08, 0.02);
        old.connect(fade).connect(ctx.destination);
        const skip = redo.at + late;
        old.start(when + Math.max(0, -skip), Math.max(0, skip));
        old.stop(end);
        sources.push(old, fade);
      }
      redo.when = when;

      const finish = when + (to - redo.at) + Math.max(0, late) + 0.1;
      while (!redo.cancelled && ctx.currentTime < finish) await sleep(30);
      const { channels } = await endCapture();
      if (redo.cancelled) return { cancelled: true };

      const fresh = channels[2];
      const offset = Math.round((when - redo.at) * sr) - startFrame; // take sample -> new sample
      const a = Math.max(0, Math.round((from + late) * sr), -offset);
      const b = Math.min(take.voice.length, Math.round((to + late) * sr), fresh.length - offset);
      if (b - a < sr * 0.1) throw new Error('That part could not be recorded. Try again.');
      take.undo.push({ at: a, voice: take.voice.slice(a, b) });
      const voice = Float32Array.from(take.voice);
      const fade = Math.min(Math.round(sr * 0.015), (b - a) >> 1);
      for (let i = a; i < b; i++) {
        const mix = Math.min(1, (i - a + 1) / fade, (b - i) / fade);
        voice[i] = voice[i] * (1 - mix) + fresh[i + offset] * mix;
      }
      replaceVoice(take, voice);
      return { done: true };
    } finally {
      for (const node of sources) {
        try {
          node.stop?.();
          node.disconnect();
        } catch {}
      }
      if (s.capture) await endCapture();
      s.redo = null;
      syncMonitor();
    }
  }

  function redoCancel() {
    if (s.redo) s.redo.cancelled = true;
    return {};
  }

  function redoUndo() {
    const take = s.take;
    if (!take?.undo.length) return {};
    requireIdle();
    const { at, voice: old } = take.undo.pop();
    const voice = Float32Array.from(take.voice);
    voice.set(old, at);
    replaceVoice(take, voice);
    return {};
  }

  function replaceVoice(take, voice) {
    take.voice = voice;
    take.voiceVersion++;
    if (take.saved) {
      store.updateVoice(take.id, voice).catch((err) => {
        s.saveError = `The change couldn't be saved. (${err?.message || err})`;
      });
    }
  }

  async function captureStarted() {
    for (let waited = 0; s.capture.startFrame === null; waited += 10) {
      if (waited > 2000) throw new Error('The recorder did not start.');
      await sleep(10);
    }
  }

  // ---- Countdown ----

  function tick({ last = false }) {
    if (!s.ctx) return {};
    const t = s.ctx.currentTime;
    const osc = new OscillatorNode(s.ctx, { frequency: last ? 1320 : 880 });
    const gain = new GainNode(s.ctx, { gain: 0.15 });
    gain.gain.setTargetAtTime(0, t + 0.04, 0.02);
    osc.connect(gain).connect(s.ctx.destination);
    osc.onended = () => gain.disconnect();
    osc.start(t);
    osc.stop(t + 0.25);
    return {};
  }

  // What the system reports: music leaves the speakers late (output latency), and your
  // voice arrives late (input latency). Often too low, especially with Bluetooth.
  function hardwareDelayMs() {
    const ctx = s.ctx;
    const input = s.micStream?.getAudioTracks()[0]?.getSettings().latency || 0;
    return Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0) + input) * 1000);
  }

  // ---- Delay measurement ----
  //
  // Plays 6 clicks and listens for them with the mic. The mic must be able to hear
  // them: use speakers, or hold a headphone ear cup against the mic.

  async function measureLatency() {
    if (s.recording || s.measuring || s.redo) throw new Error('Busy recording.');
    await ensureContext();
    if (!s.micStream) await openMic({ deviceId: s.micDeviceId || undefined });

    s.measuring = true;
    s.preview.pause();
    syncMonitor();
    try {
      const ctx = s.ctx;
      const sr = ctx.sampleRate;
      const click = makeClick(sr);
      const buffer = new AudioBuffer({ numberOfChannels: 1, length: click.length, sampleRate: sr });
      buffer.copyToChannel(click, 0);

      beginCapture();
      await captureStarted();

      const COUNT = 6;
      const GAP = 0.6;
      const first = ctx.currentTime + 0.4;
      const times = [];
      for (let k = 0; k < COUNT; k++) {
        const src = new AudioBufferSourceNode(ctx, { buffer });
        src.connect(ctx.destination);
        src.start(first + k * GAP);
        times.push(first + k * GAP);
      }
      await sleep((first - ctx.currentTime + COUNT * GAP + 0.6) * 1000);

      const { channels, startFrame } = await endCapture();
      const clickFrames = times.map((t) => Math.round(t * sr) - startFrame);
      const result = estimateLatency(channels[2], sr, clickFrames);
      if (!result) {
        throw new Error(
          "Couldn't hear the clicks clearly. Use speakers, or hold a headphone ear cup against the mic, and try again."
        );
      }
      return result;
    } finally {
      if (s.capture) await endCapture();
      s.measuring = false;
      syncMonitor();
    }
  }

  // ---- Processed voice ----

  const tracks = ({ lead, harmony }) => ({
    lead: lead.getChannelData(0),
    harmony: harmony ? harmony.getChannelData(0) : null,
  });

  // The worker keeps its own copy of the voice; send it only when it's a different one.
  async function sendVoice(take) {
    const tag = `${take.id}|${take.voiceVersion}`;
    if (s.loadedVoice === tag) return;
    if (take.key === undefined) {
      take.key = (await work('key', { left: take.left, right: take.right, sampleRate: take.sampleRate })).key;
      if (take.saved) store.update(take.id, { key: take.key }).catch(() => {});
    }
    await work('load', { voice: take.voice, sampleRate: take.sampleRate, songKey: take.key });
    s.loadedVoice = tag;
  }

  const voiceKey = (take, mix) => `${take.id}|${take.voiceVersion}|${voiceKeyOf(mix)}`;

  // Cleans, tunes and harmonizes the voice. With `latestOnly`, gives up (null) when newer
  // settings are already waiting, so dragging a slider doesn't build up a queue.
  async function processedVoice(take, mix, { latestOnly = false } = {}) {
    const key = voiceKey(take, mix);
    if (latestOnly) s.wanted = key;
    if (s.processed?.key === key) return s.processed;
    s.processing++;
    const job = s.turn.then(async () => {
      if (s.processed?.key === key) return s.processed;
      if (latestOnly && s.wanted !== key) return null;
      await sendVoice(take);
      const { lead, harmony } = await work('process', { settings: mix });
      const result = {
        key,
        lead: toBuffer([lead], take.sampleRate),
        harmony: harmony ? toBuffer([harmony], take.sampleRate) : null,
      };
      if (take === s.take) s.processed = result;
      return result;
    });
    s.turn = job.catch(() => {});
    try {
      return await job;
    } finally {
      s.processing--;
    }
  }

  // ---- Live preview ----

  // Volume, timing and effects change at once. The voice is only processed again when its
  // own settings change; until that's ready you hear the previous version.
  async function previewUpdate({ settings = {} }) {
    const take = s.take;
    if (!take) throw new Error('Nothing recorded yet.');
    const mix = { ...DEFAULT_MIX, ...VOICE_DEFAULTS, ...s.mix, ...settings };
    s.mix = mix;
    take.mix = mix;
    saveMixSoon(take);
    s.preview.update(mix);

    const key = voiceKey(take, mix);
    if (s.previewVoiceKey === key) {
      s.wanted = key;
      return {};
    }
    const voices = await processedVoice(take, mix, { latestOnly: true });
    if (!voices || take !== s.take || voiceKey(take, s.mix) !== key) return { stale: true };
    if (s.previewTakeId !== take.id) {
      s.preview.load(take.music, voices.lead, voices.harmony);
      s.previewTakeId = take.id;
    } else {
      s.preview.setVoice(voices.lead, voices.harmony);
    }
    s.previewVoiceKey = key;
    return {};
  }

  function previewReady() {
    return !!s.take && s.previewTakeId === s.take.id && s.preview.ready;
  }

  function previewPlay() {
    if (s.recording || s.redo) throw new Error('Stop recording first.');
    if (!previewReady()) throw new Error('The preview is still loading.');
    s.preview.play();
    syncMonitor();
    return {};
  }

  function previewPause() {
    s.preview?.pause();
    syncMonitor();
    return {};
  }

  function previewSeek({ position }) {
    s.preview?.seek(position);
    return {};
  }

  // Loudness of the take over time, for drawing it: `bars` values from 0 to 1 per track.
  function waveform({ bars = 80 } = {}) {
    const take = s.take;
    if (!take) throw new Error('Nothing recorded yet.');
    return { takeId: take.id, music: barLevels(take.left, bars), voice: barLevels(take.voice, bars) };
  }

  // ---- Export ----

  async function exportTake({ kind = 'mix', format = 'wav', ...settings }) {
    const take = s.take;
    if (!take) throw new Error('Nothing recorded yet.');
    const mix = { ...DEFAULT_MIX, ...VOICE_DEFAULTS, ...settings };

    const voices = await processedVoice(take, mix);
    const channels = await renderTake(take, tracks(voices), { kind, ...mix });
    const blob =
      format === 'mp3'
        ? (await work('mp3', { channels, sampleRate: take.sampleRate })).blob
        : new Blob([encodeWav(channels, take.sampleRate)], { type: 'audio/wav' });
    if (s.urls[kind]) URL.revokeObjectURL(s.urls[kind]);
    const url = URL.createObjectURL(blob);
    s.urls[kind] = url;
    return { url, title: take.title };
  }

  // ---- Balance ----
  //
  // Compares how loud the finished voice and the music sound where you sing the most, and
  // puts the voice a little above the music.

  const VOICE_ABOVE_MUSIC = 2; // LU
  const MAX_VOICE = 4;

  async function autoBalance({ settings = {} }) {
    const take = s.take;
    if (!take) throw new Error('Nothing recorded yet.');
    const mix = { ...DEFAULT_MIX, ...VOICE_DEFAULTS, ...settings };
    const { lead } = tracks(await processedVoice(take, mix));
    const sr = take.sampleRate;
    const parts = singingParts(lead, sr);
    const voice = gather(lead, parts);
    const sung = await renderTake(
      { left: voice, right: voice, sampleRate: sr },
      { lead: voice },
      { kind: 'voice', preset: mix.preset, controls: mix.controls, keepLevel: true }
    );
    const voiceLoudness = loudness(sung, sr);
    if (voiceLoudness < -60) throw new Error("There's no singing loud enough to balance in this take.");
    const musicLoudness = Math.max(-40, loudness([gather(take.left, parts), gather(take.right, parts)], sr));
    const gain = Math.pow(10, (musicLoudness + VOICE_ABOVE_MUSIC - voiceLoudness) / 20);
    return {
      voiceVolume: Math.min(MAX_VOICE, Math.max(0.1, gain)),
      // A very quiet voice can only be turned up so far; then the music comes down.
      musicVolume: Math.max(0.2, Math.min(1, MAX_VOICE / gain)),
    };
  }

  // ---- Status ----

  function redoStatus() {
    const r = s.redo;
    if (!r) return null;
    const position = r.when === null ? r.at : Math.min(r.to, r.at + Math.max(0, s.ctx.currentTime - r.when));
    return { from: r.from, to: r.to, position, singing: position >= r.from };
  }

  function level(analyser) {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(s.levelBuffer);
    return peakLevel(s.levelBuffer);
  }

  function status() {
    syncMonitor();
    const sr = s.ctx?.sampleRate || 48000;
    return {
      attached: !!s.tabStream,
      tabId: s.tabId,
      title: s.title,
      micOpen: !!s.micStream,
      micDeviceId: s.micDeviceId,
      monitor: s.monitor,
      recording: s.recording,
      measuring: s.measuring,
      redo: redoStatus(),
      processing: s.processing > 0,
      savedChanges: s.savedChanges,
      saveError: s.saveError,
      elapsed: s.recording && s.capture ? s.capture.frames / sr : 0,
      musicLevel: s.tabStream ? level(s.musicAnalyser) : 0,
      voiceLevel: s.micStream ? level(s.voiceAnalyser) : 0,
      hasTake: !!s.take,
      takeId: s.take?.id ?? null,
      takeTitle: s.take?.title ?? '',
      takeDuration: s.take ? s.take.left.length / s.take.sampleRate : 0,
      takeDate: s.take?.date ?? 0,
      takeSaved: !!s.take?.saved,
      takeMix: s.take?.mix ?? null,
      takeKey: s.take?.key ?? null,
      voiceVersion: s.take?.voiceVersion ?? 0,
      canUndo: !!s.take?.undo.length,
      suggestedOffsetMs: s.take?.suggestedOffsetMs ?? 0,
      preview: {
        ready: !!s.preview && previewReady(),
        playing: !!s.preview?.playing,
        position: s.preview?.currentTime() ?? 0,
      },
    };
  }

  const handlers = {
    status,
    attach,
    detach,
    setTitle,
    openMic,
    setMonitor,
    setEffect,
    start,
    stop,
    measureLatency,
    export: exportTake,
    previewUpdate,
    previewPlay,
    previewPause,
    previewSeek,
    waveform,
    listTakes,
    openTake,
    deleteTake,
    redoPart,
    redoCancel,
    redoUndo,
    autoBalance,
    tick,
  };

  return { handlers, state: s };
}
