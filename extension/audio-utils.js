// Pure audio helpers (no browser APIs), so they can be tested in Node.

const HEADROOM = 0.98;

export function concatChunks(chunks) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function peakLevel(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

// Scale all channels down together if they would clip (in place). Returns the gain applied.
export function preventClipping(channels) {
  const peak = Math.max(...channels.map(peakLevel));
  const gain = peak > HEADROOM ? HEADROOM / peak : 1;
  if (gain < 1) for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
  return gain;
}

// Positive offset moves the track earlier (to undo mic + speaker latency),
// negative moves it later. Length is kept.
export function shiftTrack(track, sampleRate, offsetMs) {
  const shift = Math.round((offsetMs / 1000) * sampleRate);
  const out = new Float32Array(track.length);
  for (let i = 0; i < out.length; i++) {
    const j = i + shift;
    if (j >= 0 && j < track.length) out[i] = track[j];
  }
  return out;
}

// 16-bit PCM WAV.
export function encodeWav(channels, sampleRate) {
  const numChannels = channels.length;
  const frames = channels[0].length;
  const blockAlign = numChannels * 2;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const text = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, x < 0 ? x * 0x8000 : x * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}

// Loudness (RMS) of a track in `bars` equal slices, scaled so the loudest is 1.
export function barLevels(samples, bars) {
  const out = new Array(bars).fill(0);
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b * samples.length) / bars);
    const to = Math.floor(((b + 1) * samples.length) / bars);
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] * samples[i];
    out[b] = to > from ? Math.sqrt(sum / (to - from)) : 0;
  }
  const max = Math.max(...out);
  return max > 1e-5 ? out.map((v) => v / max) : out;
}

// ---------- Download sizes ----------

export const MP3_KBPS = { mp3: 128, 'mp3-high': 192 };
export const VIDEO_SOUND_KBPS = 128;

// Size in bytes of a download, before making it. `videoBytes` is the take's camera video.
export function downloadSize(format, seconds, sampleRate, videoBytes = 0) {
  if (format === 'wav') return 44 + Math.round(seconds * sampleRate) * 4;
  if (format === 'video') return videoBytes + (seconds * VIDEO_SOUND_KBPS * 1000) / 8;
  return (seconds * MP3_KBPS[format] * 1000) / 8;
}
