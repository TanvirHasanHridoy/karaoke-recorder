// Records 3 discrete channels (music L, music R, voice) sample by sample,
// so voice and music stay perfectly aligned. Sends batches to the main thread.
// Also reports the audio-clock frame where recording started, so recorded samples
// can be matched to scheduled sounds (used to measure delay).

const CHANNELS = 3;
const BATCH = 4096; // frames per message (85 ms), a multiple of the 128-frame render quantum

class KaraokeRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.announceStart = false;
    this.newBuffers();
    this.port.onmessage = ({ data }) => {
      if (data === 'start') {
        this.newBuffers();
        this.recording = true;
        this.announceStart = true;
      } else if (data === 'stop') {
        this.flush();
        this.recording = false;
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }

  newBuffers() {
    this.buffers = Array.from({ length: CHANNELS }, () => new Float32Array(BATCH));
    this.filled = 0;
  }

  flush() {
    if (this.filled === 0) return;
    const channels = this.buffers.map((b) => (this.filled === BATCH ? b : b.slice(0, this.filled)));
    this.port.postMessage({ type: 'chunk', channels }, channels.map((c) => c.buffer));
    this.newBuffers();
  }

  process(inputs) {
    if (!this.recording) return true;
    if (this.announceStart) {
      this.announceStart = false;
      this.port.postMessage({ type: 'started', frame: currentFrame });
    }
    const input = inputs[0] || [];
    const frames = input[0] ? input[0].length : 128;
    if (this.filled + frames > BATCH) this.flush();
    for (let c = 0; c < CHANNELS; c++) {
      const src = input[c];
      if (src) this.buffers[c].set(src, this.filled);
      else this.buffers[c].fill(0, this.filled, this.filled + frames);
    }
    this.filled += frames;
    if (this.filled === BATCH) this.flush();
    return true;
  }
}

registerProcessor('karaoke-recorder', KaraokeRecorder);
