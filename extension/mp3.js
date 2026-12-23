// MP3 encoding with lamejs (LGPL, see lib/LICENSE-lamejs.txt).

import { Mp3Encoder } from './lib/lamejs.js';

const BLOCK = 1152; // samples per MP3 frame

export function encodeMp3(channels, sampleRate, { kbps = 192 } = {}) {
  const encoder = new Mp3Encoder(channels.length, sampleRate, kbps);
  const n = channels[0].length;
  const parts = [];
  const blocks = channels.map(() => new Int16Array(BLOCK));
  for (let at = 0; at < n; at += BLOCK) {
    const size = Math.min(BLOCK, n - at);
    channels.forEach((ch, c) => {
      for (let i = 0; i < size; i++) blocks[c][i] = Math.round(Math.max(-1, Math.min(1, ch[at + i])) * 32767);
    });
    const data = encoder.encodeBuffer(...blocks.map((b) => (size === BLOCK ? b : b.subarray(0, size))));
    if (data.length) parts.push(Uint8Array.from(data));
  }
  const end = encoder.flush();
  if (end.length) parts.push(Uint8Array.from(end));
  return parts;
}
