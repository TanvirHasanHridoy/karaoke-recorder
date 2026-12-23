// Side panel UI. All audio work happens in the engine (offscreen document); this page
// sends it commands and polls its status.

import { PRESETS, DEFAULT_PRESET, presetControls } from './effects.js';
import { NOTE_NAMES, scaleOf } from './pitch.js';
import { cameraRequest } from './video.js';
import { downloadSize } from './audio-utils.js';

const $ = (id) => document.getElementById(id);
const el = Object.fromEntries(
  [
    'tabs', 'tabRecord', 'tabTake', 'tabSaved', 'connectError', 'saveError', 'findSongs',
    'tabTitle', 'songThumb', 'micPermission', 'grantMic', 'micRow', 'micSelect', 'voiceLevel',
    'keyDown', 'keyUp', 'keyOut', 'speedDown', 'speedUp', 'speedOut',
    'camera', 'cameraBox', 'cameraView', 'cameraRow', 'cameraSelect', 'cameraError', 'takeVideo', 'videoNote', 'redoVideoNote',
    'timer', 'pitchLine', 'noteNow', 'lineHint', 'liveWave', 'countdown', 'restartVideo', 'monitor',
    'presets', 'reverb', 'reverbOut', 'echo', 'echoOut', 'warmth', 'warmthOut', 'brightness', 'brightnessOut', 'doubling', 'doublingOut',
    'pitchAmount', 'pitchAmountOut', 'pitchKey', 'keyNote', 'harmony', 'harmonyRow', 'harmonyVolume', 'harmonyVolumeOut',
    'redoBtn', 'undoBtn', 'part', 'partFill', 'partFrom', 'partTo', 'partLabel', 'redoGo', 'redoClose', 'redoCue', 'redoError', 'redoCancel',
    'balanceBtn', 'balanceNote', 'noiseMode', 'noiseHint', 'savedList', 'savedNote', 'format', 'fileSize',
    'takeTitle', 'takeLength', 'takeWave', 'playBtn', 'playIcon', 'pauseIcon', 'seek', 'position', 'buildingNote',
    'musicVolume', 'musicVolumeOut', 'voiceVolume', 'voiceVolumeOut',
    'offset', 'offsetOut', 'measureBtn', 'measureNote',
    'noiseReduction', 'noiseReductionOut', 'gate',
    'recordError', 'recordBtn', 'recordLabel', 'replaceNote', 'downloadMix', 'downloadVoice',
  ].map((id) => [id, $(id)])
);

let preset = DEFAULT_PRESET;
let status = { attached: false };
let micGranted = false;
let busy = false; // record/stop or mic opening in progress
let micFailed = false;
let shownTakeId = null;
let recordedHere = false; // a recording was seen since this panel opened
let tabTitle = '';
let lastTabId = null;
let view = 'record'; // 'take' or 'saved'
let harmony = 'off';
let noiseMode = 'standard';
let counting = null; // { cancelled } during the 3-2-1
let savedOffsetMs = null; // the voice timing you chose or measured; used for new takes

// ---- Messaging ----

async function engine(type, extra = {}) {
  try {
    const res = await chrome.runtime.sendMessage({ target: 'offscreen', type, ...extra });
    return res || { ok: false, error: 'Not connected.' };
  } catch {
    return { ok: false, error: 'Not connected.' }; // engine not started yet
  }
}

// ---- Formatting ----

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

const songName = (title) => (title || '').replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '').trim();

function fileName(title, kind, format) {
  const base = songName(title).replace(/[\\/:*?"<>|]+/g, '').slice(0, 80).trim() || 'karaoke';
  return `${base} - ${kind === 'voice' ? 'voice' : 'karaoke'}.${format}`;
}

function showMessage(node, message) {
  node.textContent = message || '';
  node.hidden = !message;
}

const clamp = (v, input) => Math.min(Number(input.max), Math.max(Number(input.min), v));

// The part of a slider left of its handle is filled; CSS reads --p.
function paintSliders() {
  for (const input of document.querySelectorAll('.slider input')) {
    const share = (value) => (value - input.min) / (input.max - input.min);
    // Line the fill up with the middle of the 18px handle.
    const at = (p) => `calc(9px + (100% - 18px) * ${p})`;
    const p = share(input.value);
    const zero = input.dataset.zero === undefined ? null : share(Number(input.dataset.zero));
    input.style.setProperty('--z', zero === null ? '0%' : at(Math.min(p, zero)));
    input.style.setProperty('--p', at(zero === null ? p : Math.max(p, zero)));
  }
}

// ---- Views ----

function setView(next) {
  view = next;
  document.body.dataset.view = next;
  el.tabRecord.setAttribute('aria-pressed', String(next === 'record'));
  el.tabTake.setAttribute('aria-pressed', String(next === 'take'));
  el.tabSaved.setAttribute('aria-pressed', String(next === 'saved'));
  if (next === 'saved') listSaved();
  scrollTo(0, 0);
}

el.tabRecord.addEventListener('click', () => setView('record'));
el.tabTake.addEventListener('click', () => setView('take'));
el.tabSaved.addEventListener('click', () => setView('saved'));
el.findSongs.addEventListener('click', () =>
  chrome.tabs.create({ url: 'https://www.youtube.com/results?search_query=karaoke' })
);

// ---- Settings ----

async function loadSettings() {
  const saved = await chrome.storage.local.get([
    'restartVideo', 'countdown', 'camera', 'monitor', 'micDeviceId', 'voiceOffsetMs', 'format', 'sound', 'preset',
  ]);
  if (typeof saved.restartVideo === 'boolean') el.restartVideo.checked = saved.restartVideo;
  if (typeof saved.monitor === 'boolean') el.monitor.checked = saved.monitor;
  if (typeof saved.countdown === 'boolean') el.countdown.checked = saved.countdown;
  if (saved.format) savedFormat = el.format.value = saved.format;
  el.camera.checked = !!saved.camera;
  applySettings(saved.sound || { preset: saved.preset });
  if (typeof saved.voiceOffsetMs === 'number') savedOffsetMs = saved.voiceOffsetMs;
  return saved;
}

function saveSettings() {
  // Volumes and timing belong to a take; the rest is how you like to sound.
  const { musicVolume, voiceVolume, voiceOffsetMs, pitchKey, ...sound } = mixSettings();
  chrome.storage.local.set({ sound });
}

function saveOffset(ms) {
  savedOffsetMs = ms;
  chrome.storage.local.set({ voiceOffsetMs: ms });
}

// ---- Voice effect ----

// Each effect is drawn as what it does to a note: how long it rings, or repeats.
const EFFECT_SHAPES = {
  natural: [1],
  studio: [1, 0.4, 0.2],
  room: [1, 0.62, 0.4, 0.25, 0.14],
  hall: [1, 0.84, 0.7, 0.57, 0.45, 0.34, 0.24, 0.15],
  echo: [1, 0, 0, 0.6, 0, 0, 0.34, 0, 0, 0.16],
};

function effectShape(id) {
  const levels = EFFECT_SHAPES[id];
  const left = 20 - (levels.length * 4 - 1.5) / 2;
  const bars = levels.map((v, i) =>
    v ? `<rect x="${left + i * 4}" y="${13 - v * 12}" width="2.5" height="${v * 24}" rx="1.25"/>` : ''
  );
  return `<svg viewBox="0 0 40 26" aria-hidden="true">${bars.join('')}</svg>`;
}

function buildPresets() {
  for (const [id, p] of Object.entries(PRESETS)) {
    const b = document.createElement('button');
    b.className = 'preset';
    b.type = 'button';
    b.dataset.id = id;
    b.innerHTML = effectShape(id);
    b.append(p.label);
    b.addEventListener('click', () => {
      preset = id;
      // A preset brings its own reverb and echo; your tone settings stay.
      const { reverb, echo } = presetControls(id);
      el.reverb.value = reverb * 100;
      el.echo.value = echo * 100;
      onEffectChange();
    });
    el.presets.append(b);
  }
}

const CONTROLS = ['reverb', 'echo', 'warmth', 'brightness', 'doubling'];

const controlValues = () => Object.fromEntries(CONTROLS.map((name) => [name, el[name].value / 100]));

const sendEffect = () => engine('setEffect', { preset, controls: controlValues() });

function onEffectChange() {
  saveSettings();
  renderSliderValues();
  sendEffect();
  updatePreview();
}

for (const name of CONTROLS) el[name].addEventListener('input', onEffectChange);

el.countdown.addEventListener('change', () => chrome.storage.local.set({ countdown: el.countdown.checked }));
let savedFormat = 'mp3';
function renderSize() {
  const mb = downloadSize(el.format.value, status.takeDuration || 0, 48000, status.video?.bytes) / 1e6;
  el.fileSize.textContent = `About ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

el.format.addEventListener('change', () => {
  renderSize();
  if (el.format.value === 'video') return; // only for takes that have one
  savedFormat = el.format.value;
  chrome.storage.local.set({ format: savedFormat });
});
el.restartVideo.addEventListener('change', () => chrome.storage.local.set({ restartVideo: el.restartVideo.checked }));

el.monitor.addEventListener('change', () => {
  chrome.storage.local.set({ monitor: el.monitor.checked });
  engine('setMonitor', { on: el.monitor.checked });
});

// ---- Microphone ----

async function checkMicPermission() {
  try {
    const perm = await navigator.permissions.query({ name: 'microphone' });
    micGranted = perm.state === 'granted';
    perm.onchange = () => {
      micGranted = perm.state === 'granted';
      micFailed = false;
      renderMicPermission();
      if (micGranted) listMics();
    };
  } catch {
    micGranted = false;
  }
  renderMicPermission();
}

function renderMicPermission() {
  el.micPermission.hidden = micGranted;
  el.micRow.hidden = !micGranted;
}

el.grantMic.addEventListener('click', () => chrome.tabs.create({ url: 'permission.html' }));

async function listMics(preferredId) {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  const current = preferredId ?? el.micSelect.value;
  el.micSelect.replaceChildren(
    ...mics.map((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId === 'default' ? '' : d.deviceId;
      opt.textContent = d.label || `Microphone ${i + 1}`;
      return opt;
    })
  );
  if ([...el.micSelect.options].some((o) => o.value === current)) el.micSelect.value = current;
}

navigator.mediaDevices.addEventListener('devicechange', () => micGranted && listMics());

el.micSelect.addEventListener('change', async () => {
  chrome.storage.local.set({ micDeviceId: el.micSelect.value });
  if (status.attached && !status.recording) {
    const res = await engine('openMic', { deviceId: el.micSelect.value || undefined });
    micFailed = !res.ok;
    showMessage(el.recordError, res.ok ? '' : `Microphone: ${res.error}`);
  }
});

// ---- Video on the song tab ----

async function controlVideo(action) {
  if (!status.tabId) return;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: status.tabId },
      args: [action],
      func: (action) => {
        // The main player, not a thumbnail preview or an ad overlay.
        const video =
          document.querySelector('#movie_player video.html5-main-video') ||
          document.querySelector('video.html5-main-video') ||
          document.querySelector('video');
        if (!video) return;
        if (action === 'restart') {
          video.currentTime = 0;
          video.play();
        } else if (action === 'cue') {
          video.pause();
          video.currentTime = 0;
        } else if (action === 'play') {
          video.play();
        } else if (action === 'pause') {
          video.pause();
        } else if (typeof action === 'number') {
          video.preservesPitch = true;
          video.playbackRate = action;
        }
        return video.playbackRate;
      },
    });
    return result?.result;
  } catch {
    // Not a YouTube page, or the page isn't ready. Recording still works.
  }
}

// ---- Song key and speed ----

let speed = 1;

function renderSong() {
  const n = status.semitones || 0;
  el.keyOut.textContent = n === 0 ? 'Original' : signed(n);
  el.speedOut.textContent = `${Math.round(speed * 100)}%`;
  el.keyDown.disabled = n <= -6;
  el.keyUp.disabled = n >= 6;
  el.speedDown.disabled = speed <= 0.5;
  el.speedUp.disabled = speed >= 1.5;
}

async function stepKey(by) {
  const res = await engine('setSongKey', { semitones: (status.semitones || 0) + by });
  if (!res.ok) showMessage(el.recordError, res.error);
  refresh();
}

async function setSpeed(value) {
  speed = Math.round(Math.max(0.5, Math.min(1.5, value)) * 20) / 20;
  renderSong();
  await controlVideo(speed);
}

el.keyDown.addEventListener('click', () => stepKey(-1));
el.keyUp.addEventListener('click', () => stepKey(1));
el.speedDown.addEventListener('click', () => setSpeed(speed - 0.05));
el.speedUp.addEventListener('click', () => setSpeed(speed + 0.05));

// The speed can also be changed in YouTube's own menu.
async function readSpeed() {
  if (status.recording) return;
  const rate = await controlVideo('read');
  if (rate) speed = rate;
  renderSong();
}

addEventListener('focus', readSpeed);

// A new song starts in its own key and speed.
async function songChanged(first) {
  if (!first) {
    if (status.semitones && !status.recording) await engine('setSongKey', { semitones: 0 });
    if (speed !== 1 && !status.recording) await setSpeed(1);
  }
  readSpeed();
}

// ---- Camera ----

let cameraStream = null; // for the picture in this panel; the engine opens its own

async function showCamera() {
  cameraStream?.getTracks().forEach((t) => t.stop());
  cameraStream = null;
  const on = el.camera.checked && !!status.attached;
  el.cameraBox.hidden = !on;
  el.cameraRow.hidden = true;
  if (!on) return;
  const deviceId = el.cameraSelect.value || undefined;
  try {
    // Exactly what the engine asks for: Chrome shares the camera at the first size requested.
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: cameraRequest(deviceId) });
    el.cameraView.srcObject = cameraStream;
    const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const using = cameraStream.getVideoTracks()[0].getSettings().deviceId;
    el.cameraSelect.replaceChildren(...cameras.map((d, i) => new Option(d.label || `Camera ${i + 1}`, d.deviceId)));
    if (using) el.cameraSelect.value = using;
    el.cameraRow.hidden = cameras.length < 2;
  } catch (err) {
    el.cameraBox.hidden = true;
    throw err;
  }
}

async function setCamera() {
  showMessage(el.cameraError, '');
  chrome.storage.local.set({ camera: el.camera.checked });
  try {
    if (el.camera.checked) {
      const permission = await navigator.permissions.query({ name: 'camera' });
      if (permission.state !== 'granted') {
        // Side panels can't ask; the page can. Switch on as soon as it's allowed.
        permission.onchange = () => permission.state === 'granted' && setCamera();
        chrome.tabs.create({ url: 'permission.html?camera' });
        return;
      }
    }
    await showCamera();
    const res = await engine('setCamera', { on: el.camera.checked && !!status.attached, deviceId: el.cameraSelect.value || undefined });
    if (!res.ok) throw new Error(res.error);
  } catch (err) {
    el.camera.checked = false;
    await showCamera();
    engine('setCamera', { on: false });
    showMessage(el.cameraError, `Camera: ${err.message}`);
  }
}

el.camera.addEventListener('change', setCamera);
el.cameraSelect.addEventListener('change', setCamera);

// Picture and sound of a take are played by different pages; keep them together.
function syncVideo(position, playing) {
  const v = el.takeVideo;
  if (v.hidden || !v.duration) return;
  const target = Math.max(0, position + status.video.lead + Number(el.offset.value) / 1000);
  const off = Math.abs(v.currentTime - target);
  if (playing) {
    if (v.paused) v.play().catch(() => {});
    if (off > 0.12) v.currentTime = target;
  } else {
    if (!v.paused) v.pause();
    if (off > 0.04) v.currentTime = target;
  }
}

function renderVideo() {
  const url = status.video?.url || '';
  if ((el.takeVideo.dataset.url || '') !== url) {
    el.takeVideo.dataset.url = url;
    el.takeVideo.hidden = !url;
    if (url) el.takeVideo.src = url;
    else el.takeVideo.removeAttribute('src');
  }
  el.videoNote.hidden = !status.videoPending;
  el.redoVideoNote.hidden = !url;
  const option = el.format.querySelector('[value=video]');
  if (option.disabled === !!url) {
    option.disabled = option.hidden = !url;
    if (url) el.format.value = 'video';
    else if (el.format.value === 'video') el.format.value = savedFormat;
  }
}

// ---- Record / stop ----

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 3, 2, 1 with ticks you can hear while looking at the video. False if cancelled.
async function countDown() {
  const mine = (counting = { cancelled: false });
  document.body.dataset.state = 'counting';
  el.recordLabel.textContent = 'Cancel';
  el.recordBtn.disabled = false;
  el.tabs.hidden = true;
  try {
    for (let n = 3; n > 0 && !mine.cancelled; n--) {
      el.timer.textContent = n;
      engine('tick', { last: n === 1 });
      for (let t = 0; t < 10 && !mine.cancelled; t++) await wait(100);
    }
  } finally {
    counting = null;
  }
  return !mine.cancelled;
}

el.recordBtn.addEventListener('click', async () => {
  if (counting) {
    counting.cancelled = true;
    return;
  }
  if (busy) return;
  busy = true;
  el.recordBtn.disabled = true;
  showMessage(el.recordError, '');
  try {
    if (status.recording) {
      const res = await engine('stop');
      await controlVideo('pause');
      if (!res.ok) throw new Error(res.error);
    } else {
      await engine('previewPause');
      const counted = el.countdown.checked;
      if (counted) {
        await controlVideo(el.restartVideo.checked ? 'cue' : 'pause');
        if (!(await countDown())) return;
      }
      const res = await engine('start', { deviceId: el.micSelect.value || undefined });
      if (!res.ok) throw new Error(res.error);
      if (el.restartVideo.checked) await controlVideo('restart');
      else if (counted) await controlVideo('play');
    }
  } catch (err) {
    showMessage(el.recordError, err.message);
  } finally {
    busy = false;
    await refresh();
  }
});

// ---- Take: settings ----

function mixSettings() {
  return {
    musicVolume: el.musicVolume.value / 100,
    voiceVolume: el.voiceVolume.value / 100,
    voiceOffsetMs: Number(el.offset.value),
    preset,
    controls: controlValues(),
    noiseMode,
    noiseReduction: el.noiseReduction.value / 100,
    gate: el.gate.checked,
    pitchAmount: el.pitchAmount.value / 100,
    pitchKey: el.pitchKey.value || 'auto',
    harmony,
    harmonyVolume: el.harmonyVolume.value / 100,
  };
}

// Put saved settings (yours, or a saved take's) back on the controls.
function applySettings(mix = {}) {
  if (mix.preset in PRESETS) preset = mix.preset;
  const controls = { ...presetControls(preset), ...mix.controls };
  for (const name of CONTROLS) el[name].value = Math.round(controls[name] * 100);
  for (const name of ['musicVolume', 'voiceVolume', 'noiseReduction', 'pitchAmount', 'harmonyVolume']) {
    if (typeof mix[name] === 'number') el[name].value = Math.round(mix[name] * 100);
  }
  if (typeof mix.voiceOffsetMs === 'number') el.offset.value = mix.voiceOffsetMs;
  if (typeof mix.gate === 'boolean') el.gate.checked = mix.gate;
  if (mix.noiseMode) noiseMode = mix.noiseMode;
  if (mix.harmony) harmony = mix.harmony;
  if (mix.pitchKey) el.pitchKey.value = mix.pitchKey;
}

const NOISE_HINTS = {
  standard: 'For steady sounds like a fan, hiss or hum.',
  ai: 'Also removes typing, traffic or a TV. It was made for speech, so check that long notes still sound right.',
};

const signed = (value) => (Number(value) > 0 ? `+${value}` : String(value));

function renderSliderValues() {
  for (const b of el.presets.children) b.setAttribute('aria-pressed', String(b.dataset.id === preset));
  el.musicVolumeOut.textContent = `${el.musicVolume.value}%`;
  el.voiceVolumeOut.textContent = `${el.voiceVolume.value}%`;
  el.offsetOut.textContent = `${el.offset.value} ms`;
  for (const name of ['reverb', 'echo', 'doubling', 'noiseReduction', 'pitchAmount', 'harmonyVolume']) {
    el[`${name}Out`].textContent = el[name].value === '0' ? 'Off' : `${el[name].value}%`;
  }
  for (const name of ['warmth', 'brightness']) el[`${name}Out`].textContent = signed(el[name].value);
  for (const b of el.harmony.children) b.setAttribute('aria-pressed', String(b.dataset.value === harmony));
  for (const b of el.noiseMode.children) b.setAttribute('aria-pressed', String(b.dataset.value === noiseMode));
  el.harmonyRow.hidden = harmony === 'off';
  el.noiseHint.textContent = NOISE_HINTS[noiseMode];
  paintSliders();
}

// The preview plays live in the engine: volume, timing and effect changes are heard
// at once. Only clean-up changes need the voice to be processed again.
async function updatePreview({ note = '' } = {}) {
  if (!status.hasTake || status.recording) return;
  if (note) showMessage(el.buildingNote, note);
  const res = await engine('previewUpdate', { settings: mixSettings() });
  if (note) showMessage(el.buildingNote, '');
  if (!res.ok) showMessage(el.recordError, res.error);
  refresh();
  return res;
}

for (const input of [el.musicVolume, el.voiceVolume, el.offset, el.harmonyVolume]) {
  input.addEventListener('input', () => {
    renderSliderValues();
    updatePreview();
  });
}

el.offset.addEventListener('change', () => saveOffset(Number(el.offset.value)));

el.noiseReduction.addEventListener('input', renderSliderValues);
el.noiseReduction.addEventListener('change', () => {
  saveSettings();
  updatePreview({ note: 'Cleaning up your voice…' });
});

el.gate.addEventListener('change', () => {
  saveSettings();
  updatePreview({ note: 'Cleaning up your voice…' });
});

// ---- Pitch and harmony ----

function buildKeys() {
  const option = (value, text) => new Option(text, value);
  const keys = (mode) => NOTE_NAMES.map((name, root) => option(`${root}-${mode}`, `${name} ${mode}`));
  el.pitchKey.replaceChildren(option('auto', 'Automatic'), option('any', 'Any note'), ...keys('major'), ...keys('minor'));
}

function renderKey() {
  const key = status.takeKey;
  el.pitchKey.options[0].text = key ? `Automatic (${NOTE_NAMES[key.root]} ${key.mode})` : 'Automatic';
  if (key && !key.sure) el.pitchKey.options[0].text = 'Automatic (any note)';
  el.keyNote.hidden = !(key && !key.sure && el.pitchKey.value === 'auto' && el.pitchAmount.value !== '0');
}

function onVoiceChange(note) {
  saveSettings();
  renderSliderValues();
  updatePreview({ note });
}

el.pitchAmount.addEventListener('input', renderSliderValues);
el.pitchAmount.addEventListener('change', () => onVoiceChange('Tuning your voice…'));
el.pitchKey.addEventListener('change', () => onVoiceChange('Tuning your voice…'));
el.harmonyVolume.addEventListener('change', saveSettings);
el.harmony.addEventListener('click', ({ target }) => {
  if (!target.dataset.value) return;
  harmony = target.dataset.value;
  onVoiceChange('Adding the harmony…');
});
el.noiseMode.addEventListener('click', ({ target }) => {
  if (!target.dataset.value) return;
  noiseMode = target.dataset.value;
  onVoiceChange('Cleaning up your voice…');
});

// ---- Balance ----

async function autoBalance() {
  const takeId = status.takeId;
  const res = await engine('autoBalance', { settings: mixSettings() });
  if (!res.ok || takeId !== status.takeId) return res;
  el.voiceVolume.value = Math.round(res.voiceVolume * 100);
  el.musicVolume.value = Math.round(res.musicVolume * 100);
  renderSliderValues();
  await updatePreview();
  return res;
}

el.balanceBtn.addEventListener('click', async () => {
  el.balanceBtn.disabled = true;
  const res = await autoBalance();
  showMessage(el.balanceNote, res.ok ? 'Your voice now sits just above the music.' : res.error);
  el.balanceBtn.disabled = false;
});

// ---- Redo a part ----

let redoRunning = false; // started from this panel, which then handles the result

const setRedo = (mode) => (document.body.dataset.redo = mode);

function setPart(from, to) {
  const length = status.takeDuration;
  const a = Math.max(0, Math.min(from, to, length - 1));
  const b = Math.min(length, Math.max(from, to, a + 1));
  el.partFrom.value = a;
  el.partTo.value = b;
  el.partFill.style.left = `${(a / length) * 100}%`;
  el.partFill.style.right = `${(1 - b / length) * 100}%`;
  el.partLabel.textContent = `${formatTime(a)} to ${formatTime(b)} (${Math.round(b - a)} s)`;
}

el.redoBtn.addEventListener('click', async () => {
  const at = status.preview?.position || 0;
  await engine('previewPause');
  showMessage(el.redoError, '');
  el.partFrom.max = el.partTo.max = status.takeDuration;
  setRedo('choose');
  const from = Math.max(0, Math.min(at, status.takeDuration - 8));
  setPart(from, from + 8);
});

el.redoClose.addEventListener('click', () => setRedo('off'));
el.partFrom.addEventListener('input', () => setPart(Math.min(el.partFrom.value, el.partTo.value - 1), Number(el.partTo.value)));
el.partTo.addEventListener('input', () => setPart(Number(el.partFrom.value), Math.max(el.partTo.value, Number(el.partFrom.value) + 1)));

el.part.addEventListener('pointerdown', (e) => {
  if (e.target !== el.part || document.body.dataset.redo !== 'choose') return;
  const box = el.part.getBoundingClientRect();
  const time = (event) => Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * status.takeDuration;
  const start = time(e);
  el.part.setPointerCapture(e.pointerId);
  const move = (event) => setPart(start, time(event));
  const up = () => el.part.removeEventListener('pointermove', move);
  el.part.addEventListener('pointermove', move);
  el.part.addEventListener('pointerup', up, { once: true });
  el.part.addEventListener('pointercancel', up, { once: true });
  move(e);
});

el.redoGo.addEventListener('click', async () => {
  const from = Number(el.partFrom.value);
  const to = Number(el.partTo.value);
  if (!micGranted) {
    chrome.tabs.create({ url: 'permission.html' });
    return;
  }
  showMessage(el.redoError, '');
  await controlVideo('pause'); // the take plays its own music
  el.redoCue.textContent = 'Get ready…';
  setRedo('active');
  redoRunning = true;
  const res = await engine('redoPart', { from, to, deviceId: el.micSelect.value || undefined });
  redoRunning = false;
  setRedo(res.done ? 'off' : 'choose');
  if (!res.ok) showMessage(el.redoError, res.error);
  if (!res.done) return refresh();
  await loadWave();
  await updatePreview({ note: 'Adding the new part…' });
  // Play it back from just before, so you can judge the join.
  await engine('previewSeek', { position: Math.max(0, from - 2) });
  await engine('previewPlay');
  refresh();
});

el.redoCancel.addEventListener('click', () => engine('redoCancel'));

el.undoBtn.addEventListener('click', async () => {
  const res = await engine('redoUndo');
  if (!res.ok) return showMessage(el.redoError, res.error);
  await loadWave();
  updatePreview({ note: 'Putting the old part back…' });
});

function renderRedo() {
  const { redo } = status;
  el.undoBtn.hidden = !status.canUndo;
  if (!redo) {
    // It finished while this panel was closed and opened again.
    if (document.body.dataset.redo === 'active' && !redoRunning) {
      setRedo('off');
      loadWave();
      updatePreview();
    }
    return;
  }
  setRedo('active'); // also when the panel was closed and opened again meanwhile
  el.partFrom.max = el.partTo.max = status.takeDuration;
  setPart(redo.from, redo.to);
  el.redoCue.classList.toggle('singing', redo.singing);
  el.redoCue.textContent = redo.singing ? 'Sing now' : `Sing in ${Math.max(1, Math.ceil(redo.from - redo.position))}`;
  drawTake(redo.position);
}

// ---- Saved takes ----

let savedSeen = -1;
let savedCount = 0;

async function listSaved() {
  const res = await engine('listTakes');
  if (!res.ok) return;
  savedCount = res.takes.length;
  el.tabSaved.textContent = savedCount ? `Saved (${savedCount})` : 'Saved';
  el.savedList.replaceChildren(...res.takes.map(savedRow));
  const megabytes = Math.round(res.takes.reduce((n, t) => n + t.bytes, 0) / 1e6);
  el.savedNote.textContent = savedCount
    ? `Kept in Chrome on this computer, using ${megabytes} MB. Removing the extension deletes them.`
    : 'Every take you record is kept here.';
}

function savedRow(take) {
  const row = document.createElement('li');
  row.classList.toggle('open', take.id === status.takeId);
  const name = songName(take.title) || 'Untitled song';

  const open = document.createElement('button');
  open.className = 'saved-open';
  const title = document.createElement('strong');
  title.textContent = name;
  const details = document.createElement('span');
  const date = document.createElement('span');
  date.textContent = new Date(take.date).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const length = document.createElement('span');
  length.textContent = `${take.hasVideo ? 'Video ' : ''}${formatTime(take.duration)}`;
  details.append(date, length);
  open.append(title, details);
  open.addEventListener('click', async () => {
    if (take.id !== status.takeId) {
      open.disabled = true;
      const res = await engine('openTake', { id: take.id });
      open.disabled = false;
      if (!res.ok) return showMessage(el.saveError, res.error);
      await refresh();
    }
    setView('take');
  });

  // The first click asks, the second deletes.
  const remove = document.createElement('button');
  remove.className = 'delete';
  remove.innerHTML = '<svg class="icon"><use href="#i-trash" /></svg>';
  remove.setAttribute('aria-label', `Delete ${name}`);
  const reset = () => {
    remove.classList.remove('sure');
    remove.innerHTML = '<svg class="icon"><use href="#i-trash" /></svg>';
  };
  remove.addEventListener('click', async () => {
    if (!remove.classList.contains('sure')) {
      remove.classList.add('sure');
      remove.textContent = 'Delete?';
      return;
    }
    const res = await engine('deleteTake', { id: take.id });
    if (!res.ok) showMessage(el.saveError, res.error);
    refresh();
  });
  remove.addEventListener('blur', reset);

  row.append(open, remove);
  return row;
}

// ---- Delay measurement ----

el.measureBtn.addEventListener('click', async () => {
  el.measureBtn.disabled = true;
  showMessage(el.measureNote, 'Playing 6 clicks. Keep the mic close to the sound…');
  await engine('previewPause');
  await controlVideo('pause');
  const res = await engine('measureLatency');
  if (res.ok) {
    el.offset.value = clamp(res.latencyMs, el.offset);
    saveOffset(Number(el.offset.value));
    renderSliderValues();
    updatePreview();
    showMessage(el.measureNote, `Measured ${res.latencyMs} ms. Your voice now lines up, and new takes will too.`);
  } else {
    showMessage(el.measureNote, res.error);
  }
  el.measureBtn.disabled = false;
});

// ---- Take: transport ----

let seeking = false;

el.playBtn.addEventListener('click', async () => {
  if (status.preview?.playing) {
    await engine('previewPause');
  } else {
    await controlVideo('pause'); // don't play the song tab over the preview
    const res = await engine('previewPlay');
    if (!res.ok) showMessage(el.recordError, res.error);
  }
  refresh();
});

el.seek.addEventListener('input', () => {
  seeking = true;
  drawTake(Number(el.seek.value));
  syncVideo(Number(el.seek.value), false);
});

el.seek.addEventListener('change', async () => {
  await engine('previewSeek', { position: Number(el.seek.value) });
  seeking = false;
  refresh();
});

function renderTransport() {
  const p = status.preview || {};
  el.playBtn.disabled = !p.ready;
  el.playIcon.toggleAttribute('hidden', !!p.playing);
  el.pauseIcon.toggleAttribute('hidden', !p.playing);
  el.playBtn.setAttribute('aria-label', p.playing ? 'Pause' : 'Play');
  if (p.playing) animatePlayback();
  else if (!seeking) drawTake(p.position || 0);
  if (!seeking) syncVideo(p.position || 0, !!p.playing);
}

// Status arrives a few times a second; move smoothly in between.
let animating = false;

function animatePlayback() {
  if (animating) return;
  animating = true;
  const frame = () => {
    if (!status.preview?.playing) {
      animating = false;
      return;
    }
    if (!seeking) {
      const since = (performance.now() - statusAt) / 1000;
      drawTake(Math.min(status.takeDuration, status.preview.position + since));
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---- Waveforms ----

let takeWave = null; // { music: [], voice: [] }, 0 to 1
let liveHistory = []; // recent [music, voice] levels while recording
let colors = null;

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => (colors = null));

// Matches a canvas to its size on screen and clears it.
function fitCanvas(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width) return null;
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  if (!colors) {
    const css = getComputedStyle(document.documentElement);
    const color = (name) => css.getPropertyValue(name).trim();
    colors = { music: color('--music'), voice: color('--sung'), muted: color('--muted'), line: color('--line') };
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  return g;
}

function drawBars(canvas, bars, playedTo) {
  const g = fitCanvas(canvas);
  if (!g) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

  const step = width / bars.length;
  const w = Math.max(1.5, step * 0.62);
  bars.forEach(([music, voice], i) => {
    // Fade in the bar being played, so the playhead glides instead of jumping.
    g.globalAlpha = 0.38 + 0.62 * Math.min(1, Math.max(0, playedTo * bars.length - i));
    for (const [level, color] of [[music, colors.music], [voice, colors.voice]]) {
      const h = Math.max(w, Math.min(1, level) * height);
      if (color === colors.voice && level < 0.03) continue;
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(i * step + (step - w) / 2, (height - h) / 2, w, h, w / 2);
      g.fill();
    }
  });
}

function drawTake(position) {
  const played = status.takeDuration ? position / status.takeDuration : 0;
  el.position.textContent = formatTime(position);
  el.seek.max = status.takeDuration || 1;
  if (!seeking) el.seek.value = position;
  el.takeTitle.style.setProperty('--p', `${played * 100}%`);
  if (takeWave) drawBars(el.takeWave, takeWave.music.map((m, i) => [m, takeWave.voice[i] * 0.8]), played);
}

// The note you're singing, against the notes of the song's key.
const LINE_SECONDS = 5;
const LINE_NOTES = 14; // how many semitones fit in the graph
let lineCentre = null;
let lineRunning = false;

function animateLine() {
  if (lineRunning) return;
  lineRunning = true;
  lineCentre = null;
  const frame = () => {
    if (!status.recording || !status.pitchLine) {
      lineRunning = false;
      return;
    }
    drawLine(status.elapsed + (performance.now() - statusAt) / 1000);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function drawLine(now) {
  const { points, key } = status.pitchLine;
  const sure = key?.sure ? key : null;
  const allowed = sure ? scaleOf(sure) : new Array(12).fill(true);
  const tuning = (key?.tuningCents || 0) / 100;
  const canvas = el.pitchLine;
  const g = fitCanvas(canvas);
  if (!g) return;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  const LABELS = 30;

  // Keep what you sing in view, moving slowly.
  const sung = points.filter(([, midi]) => midi).map(([, midi]) => midi).sort((a, b) => a - b);
  const middle = sung.length ? sung[sung.length >> 1] : 60;
  lineCentre = lineCentre === null || !sung.length ? (lineCentre ?? middle) : lineCentre + (middle - lineCentre) * 0.03;
  const y = (midi) => height / 2 - ((midi - lineCentre) / LINE_NOTES) * height;
  // Pitches arrive a moment late; stay behind so the line never jumps.
  const x = (time) => width - 8 - ((now - 0.35 - time) / LINE_SECONDS) * (width - LABELS);

  g.font = '600 11px Figtree, sans-serif';
  g.textBaseline = 'middle';
  for (let n = Math.ceil(lineCentre - LINE_NOTES / 2); n <= lineCentre + LINE_NOTES / 2; n++) {
    const name = ((n % 12) + 12) % 12;
    if (!allowed[name]) continue;
    g.fillStyle = colors.line;
    g.fillRect(LABELS, y(n + tuning) - 0.5, width - LABELS, 1);
    if (y(n) < 6 || y(n) > height - 6) continue;
    if (!sure && [1, 3, 6, 8, 10].includes(name)) continue;
    g.fillStyle = colors.muted;
    g.fillText(NOTE_NAMES[name], 4, y(n + tuning));
  }

  const nearest = (midi) => {
    let best = 99;
    for (let n = Math.floor(midi - tuning) - 1; n <= midi - tuning + 2; n++) {
      const off = midi - tuning - n;
      if (allowed[((n % 12) + 12) % 12] && Math.abs(off) < Math.abs(best)) best = off;
    }
    return best;
  };
  g.save();
  g.beginPath();
  g.rect(LABELS, 0, width - LABELS, height);
  g.clip();
  g.lineWidth = 4;
  g.lineCap = 'round';
  for (let i = 1; i < points.length; i++) {
    const [t0, a] = points[i - 1];
    const [t1, b] = points[i];
    if (!a || !b || t1 - t0 > 0.05 || Math.abs(a - b) > 1.5) continue;
    g.strokeStyle = Math.abs(nearest(b)) <= 0.3 ? colors.voice : colors.muted;
    g.beginPath();
    g.moveTo(x(t0), y(a));
    g.lineTo(x(t1), y(b));
    g.stroke();
  }
  g.restore();

  // The note right now, from the last moments.
  const recent = points.slice(-15).filter(([t, midi]) => midi && now - t < 0.8).map(([, midi]) => midi).sort((a, b) => a - b);
  if (recent.length >= 5) {
    const midi = recent[recent.length >> 1];
    const off = nearest(midi);
    const note = Math.round(midi - tuning - off);
    const how = Math.abs(off) <= 0.3 ? '' : off < 0 ? ', a bit low' : ', a bit high';
    el.noteNow.textContent = `${NOTE_NAMES[((note % 12) + 12) % 12]}${how}`;
  } else if (!recent.length) {
    el.noteNow.textContent = '';
  }
  el.lineHint.textContent = sure
    ? `The lines are the notes of ${NOTE_NAMES[sure.root]} ${sure.mode}. Your line turns grey when you're off them.`
    : key
      ? "Your line turns grey when you're off a note."
      : "Your line turns grey when you're off a note. Listening for the song's key…";
}

const LIVE_BARS = 64;

function drawLive() {
  liveHistory.push([status.musicLevel, status.voiceLevel]);
  liveHistory = liveHistory.slice(-LIVE_BARS);
  const empty = Array.from({ length: LIVE_BARS - liveHistory.length }, () => [0, 0]);
  drawBars(el.liveWave, [...empty, ...liveHistory], 1);
}

addEventListener('resize', () => status.hasTake && drawTake(status.preview?.position || 0));

// ---- Download ----

async function download(kind) {
  const button = kind === 'voice' ? el.downloadVoice : el.downloadMix;
  const text = button.querySelector('span');
  const label = text.textContent;
  button.disabled = true;
  text.textContent = 'Preparing…';
  try {
    const res = await engine('export', { kind, format: el.format.value, ...mixSettings() });
    if (!res.ok) throw new Error(res.error);
    const a = document.createElement('a');
    a.href = res.url;
    a.download = fileName(res.title, kind, res.extension);
    a.click();
  } catch (err) {
    showMessage(el.recordError, err.message);
  } finally {
    button.disabled = false;
    text.textContent = label;
  }
}

el.downloadMix.addEventListener('click', () => download('mix'));
el.downloadVoice.addEventListener('click', () => download('voice'));

function showNewTake() {
  const justOpened = shownTakeId === null && !recordedHere;
  shownTakeId = status.takeId;
  takeWave = null;
  el.takeTitle.textContent = songName(status.takeTitle) || 'Untitled song';
  el.takeLength.textContent = formatTime(status.takeDuration);
  renderSize();
  const fresh = !status.takeMix;
  if (fresh) {
    el.voiceVolume.value = el.musicVolume.value = 100;
    el.pitchKey.value = 'auto';
    // Use the timing you chose or measured before; otherwise what the system reports.
    el.offset.value = clamp(savedOffsetMs ?? status.suggestedOffsetMs, el.offset);
  } else {
    applySettings(status.takeMix);
  }
  renderSliderValues();
  setRedo('off');
  showMessage(el.balanceNote, '');
  showMessage(el.redoError, '');
  // Opening the panel on another song: start with that song, not the old take.
  const otherSong = status.attached && songName(status.takeTitle) !== songName(tabTitle);
  setView(justOpened && otherSong ? 'record' : 'take');
  loadWave();
  prepareTake(fresh);
}

async function prepareTake(fresh) {
  await updatePreview({ note: 'Preparing your take…' });
  if (fresh) await autoBalance(); // no singing found: the volumes stay at 100%
}

async function loadWave() {
  const wave = await engine('waveform', { bars: 72 });
  if (!wave.ok || wave.takeId !== shownTakeId) return;
  takeWave = wave;
  drawTake(status.preview?.position || 0);
}

// ---- Status loop ----

let wasAttached = false;
let refreshing = false;
let statusAt = 0;

async function refresh() {
  if (refreshing) return; // the engine may be busy cleaning up a long take
  refreshing = true;
  try {
    await refreshNow();
  } finally {
    refreshing = false;
  }
}

async function refreshNow() {
  const res = await engine('status');
  status = res.ok ? res : { attached: false };

  statusAt = performance.now();

  if (status.attached) {
    let videoId = '';
    try {
      const tab = await chrome.tabs.get(status.tabId);
      tabTitle = tab.title || status.title;
      videoId = youtubeId(tab.url);
    } catch {
      tabTitle = status.title;
    }
    // YouTube changes songs without a new tab: keep the engine's song name current.
    if (tabTitle && tabTitle !== status.title && !status.recording) engine('setTitle', { title: tabTitle });
    showThumb(videoId);
    // Connecting to another tab means a new song: go back to recording.
    if (lastTabId !== null && lastTabId !== status.tabId) setView('record');
    lastTabId = status.tabId;
  }

  if (!counting) {
    document.body.dataset.state = status.recording ? 'recording' : status.attached ? 'ready' : 'offline';
  }
  if (status.savedChanges !== undefined && status.savedChanges !== savedSeen) {
    savedSeen = status.savedChanges;
    await listSaved();
  }
  showMessage(el.saveError, status.saveError);
  renderSong();
  // The engine starts without a camera; switch it on if it was on last time.
  if (status.attached !== wasAttached) {
    wasAttached = status.attached;
    if (el.camera.checked && !status.recording) setCamera();
  }
  el.tabTitle.textContent = songName(tabTitle);
  el.tabs.hidden = !(status.hasTake || savedCount) || !!status.recording || !!counting || !!status.redo;
  el.tabTake.disabled = !status.hasTake;
  el.replaceNote.hidden = !status.takeSaved || !!status.recording;
  if (view === 'take' && (!status.hasTake || status.recording)) setView('record');
  if (!status.hasTake) shownTakeId = null;

  // Open the mic as soon as we can, so the level meter shows it's working.
  if (status.attached && micGranted && !status.micOpen && !busy && !micFailed) {
    busy = true;
    const mic = await engine('openMic', { deviceId: el.micSelect.value || undefined });
    if (mic.ok) {
      await engine('setMonitor', { on: el.monitor.checked });
      await sendEffect();
    } else {
      micFailed = true; // don't retry until the user picks a mic again
      showMessage(el.recordError, `Microphone: ${mic.error}`);
    }
    busy = false;
  }

  el.voiceLevel.style.transform = `scaleX(${Math.min(1, status.voiceLevel || 0)})`;
  if (!counting) {
    el.recordBtn.disabled = busy || !status.attached || !micGranted || !!status.measuring;
    el.recordLabel.textContent = status.recording ? 'Stop' : 'Record';
  }
  el.micSelect.disabled = !!status.recording;
  if (status.recording) {
    recordedHere = true;
    el.timer.textContent = formatTime(status.elapsed);
    drawLive();
    animateLine();
  } else {
    liveHistory = [];
    el.noteNow.textContent = '';
  }

  if (status.hasTake && !status.recording && status.takeId !== shownTakeId) showNewTake();
  if (status.hasTake) {
    renderVideo();
    if (!status.redo) renderTransport();
    renderKey();
    renderRedo();
  }
}

function youtubeId(url) {
  try {
    const u = new URL(url);
    const id = u.searchParams.get('v') || u.pathname.match(/^\/shorts\/([^/]+)/)?.[1] || '';
    return u.hostname.endsWith('youtube.com') && /^[\w-]{11}$/.test(id) ? id : '';
  } catch {
    return '';
  }
}

let shownThumb = '';

function showThumb(videoId) {
  if (videoId === shownThumb) return;
  songChanged(!shownThumb);
  shownThumb = videoId;
  el.songThumb.hidden = true;
  if (videoId) el.songThumb.src = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}

el.songThumb.addEventListener('load', () => (el.songThumb.hidden = !shownThumb));

chrome.storage.session.onChanged.addListener((changes) => {
  if ('connectError' in changes) showMessage(el.connectError, changes.connectError.newValue);
});

async function init() {
  buildPresets();
  buildKeys();
  setRedo('off');
  const saved = await loadSettings();
  renderSliderValues();
  await checkMicPermission();
  if (micGranted) await listMics(saved.micDeviceId ?? '');
  await chrome.runtime.sendMessage({ target: 'background', type: 'startEngine' }).catch(() => {});
  chrome.runtime.connect({ name: 'panel' }); // tells the engine when this panel closes
  const { connectError } = await chrome.storage.session.get('connectError');
  showMessage(el.connectError, connectError);
  await refresh();
  setInterval(() => {
    if (!busy) refresh();
  }, 150);
}

init();
