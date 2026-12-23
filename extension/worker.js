// Background thread for the slow work, so recording, playback and the panel stay smooth.

import { createVoiceProcessor } from './voice-processing.js';
import { detectKey } from './pitch.js';
import { encodeMp3 } from './mp3.js';
import createRNNWasmModule from './lib/rnnoise.js';

let rnnoise = null;

const processor = createVoiceProcessor({
  loadRnnoise() {
    rnnoise ||= createRNNWasmModule({ locateFile: () => new URL('./lib/rnnoise.wasm', import.meta.url).href });
    return rnnoise;
  },
});

const jobs = {
  key: ({ left, right, sampleRate }) => ({ key: detectKey(left, right, sampleRate) }),
  load: (data) => (processor.load(data), {}),
  process: ({ settings }) => processor.process(settings),
  mp3: ({ channels, sampleRate, kbps }) => ({ blob: new Blob(encodeMp3(channels, sampleRate, { kbps }), { type: 'audio/mpeg' }) }),
};

// One job at a time, in order.
let queue = Promise.resolve();

onmessage = ({ data: { id, type, ...data } }) => {
  queue = queue.then(async () => {
    try {
      const result = await jobs[type](data);
      const buffers = Object.values(result).filter((v) => v instanceof Float32Array).map((v) => v.buffer);
      postMessage({ id, result }, buffers);
    } catch (err) {
      postMessage({ id, error: err?.message || String(err) });
    }
  });
};
