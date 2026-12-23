// Webcam video for a take.
//
// The camera is recorded by the browser (MediaRecorder) next to the audio. To line the two
// up exactly, the recorder also gets a hidden sound track with a click at a known moment of
// the audio clock (one at the start and one at the end); finding a click in the file tells which video frame belongs to which
// moment of the take. The video itself is never re-encoded: a download only gets the
// finished sound added.

import { VIDEO_SOUND_KBPS } from './audio-utils.js';
import { makeClick } from './dsp.js';

const library = () => import('./lib/mediabunny.js');

// avc3, not avc1: the encoder may change its settings during a recording. avc1 can hold only
// the first ones, and Chrome warns about it; avc3 carries them inside the video.
const TYPES = [
  'video/mp4;codecs=avc3.4D0029,mp4a.40.2',
  'video/mp4;codecs=avc3.42E01F,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
];

// Enough for a singing person at 720p: on a webcam-like test picture, more than this made files
// bigger but not better.
const VIDEO_BITRATE = 1_200_000;

export const cameraRequest = (deviceId) => ({
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
  ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
});

// Chrome's video encoder can take seconds to start the first time. Doing that when the camera is
// switched on means the first take doesn't have to wait for it.
export function warmUp(cameraStream) {
  const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mimeType) return;
  try {
    const recorder = new MediaRecorder(cameraStream, { mimeType, videoBitsPerSecond: VIDEO_BITRATE });
    recorder.onstart = () => recorder.state !== 'inactive' && recorder.stop();
    recorder.start();
  } catch {}
}

// Starts recording the camera. Resolves when it is running and the click is scheduled.
export async function startVideo(ctx, cameraStream) {
  const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error("This version of Chrome can't record the camera.");
  const sound = ctx.createMediaStreamDestination();
  // A very quiet hum keeps the sound track running, so no gap shifts the click.
  const hum = new OscillatorNode(ctx, { frequency: 40 });
  const humLevel = new GainNode(ctx, { gain: 0.0005 });
  hum.connect(humLevel).connect(sound);
  hum.start();

  const [camera] = cameraStream.getVideoTracks();
  const recorder = new MediaRecorder(new MediaStream([camera, ...sound.stream.getAudioTracks()]), {
    mimeType,
    videoBitsPerSecond: VIDEO_BITRATE,
    audioBitsPerSecond: 128_000,
  });
  const chunks = [];
  recorder.ondataavailable = ({ data }) => data.size && chunks.push(data);
  // The file begins about here. Chrome can report the start up to half a second later.
  const startedAt = ctx.currentTime;
  await new Promise((resolve, reject) => {
    recorder.onstart = resolve;
    recorder.onerror = (e) => reject(e.error || new Error('The camera could not be recorded.'));
    recorder.start(2000);
  });
  recorder.onerror = null;

  const samples = makeClick(ctx.sampleRate);
  const buffer = new AudioBuffer({ numberOfChannels: 1, length: samples.length, sampleRate: ctx.sampleRate });
  buffer.copyToChannel(samples, 0);
  const clicks = [];
  const clickAt = (time) => {
    const click = new AudioBufferSourceNode(ctx, { buffer });
    click.connect(sound);
    click.start(time);
    clicks.push(time);
  };
  clickAt(ctx.currentTime + 0.2);

  return {
    startedAt,
    clicks,
    async stop() {
      if (recorder.state !== 'inactive') {
        clickAt(Math.max(ctx.currentTime + 0.05, clicks[0] + 0.3));
        await new Promise((r) => setTimeout(r, (clicks[1] - ctx.currentTime + 0.25) * 1000));
      }
      if (recorder.state !== 'inactive') {
        const stopped = new Promise((r) => (recorder.onstop = r));
        recorder.stop();
        await stopped;
      }
      hum.stop();
      humLevel.disconnect();
      return new Blob(chunks, { type: mimeType.split(';')[0] });
    },
  };
}

async function open(blob) {
  const lib = await library();
  const input = new lib.Input({ source: new lib.BlobSource(blob), formats: [lib.MP4, lib.WEBM] });
  return { lib, input, track: await input.getPrimaryVideoTrack() };
}

// The encoder settings (SPS and PPS) in an H.264 packet, as one string.
function encoderSettings(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let found = '';
  for (let at = 0; at + 4 < data.length; ) {
    const size = view.getUint32(at);
    const type = data[at + 4] & 31;
    if (type === 7 || type === 8) found += `${data.subarray(at + 4, at + 4 + size)};`;
    at += 4 + size;
  }
  return found;
}

// Many players only know avc1. Where the settings never change, avc1 is just as correct.
async function playableConfig(lib, track) {
  const config = await track.getDecoderConfig();
  if (!config.codec.startsWith('avc3')) return config;
  const settings = new Set();
  for await (const packet of new lib.EncodedPacketSink(track).packets()) {
    const found = encoderSettings(packet.data);
    if (found) settings.add(found);
  }
  return settings.size === 1 ? { ...config, codec: config.codec.replace('avc3', 'avc1') } : config;
}

// Copies the video into a new file, with `sound` (an AudioBuffer) as its only sound track.
async function write(blob, { sound = null, end = Infinity } = {}) {
  const { lib, input, track } = await open(blob);
  if (!track) throw new Error('The camera recorded no video.');
  const codec = await track.getCodec();
  const mp4 = codec === 'avc' || codec === 'hevc';
  const target = new lib.BufferTarget();
  const output = new lib.Output({ format: mp4 ? new lib.Mp4OutputFormat() : new lib.WebMOutputFormat(), target });
  const video = new lib.EncodedVideoPacketSource(codec);
  output.addVideoTrack(video, { rotation: await track.getRotation() });
  let audio = null;
  if (sound) {
    const options = { numberOfChannels: 2, sampleRate: sound.sampleRate, bitrate: VIDEO_SOUND_KBPS * 1000 };
    const aac = mp4 && (await lib.canEncodeAudio('aac', options));
    audio = new lib.AudioBufferSource({ codec: aac ? 'aac' : 'opus', bitrate: VIDEO_SOUND_KBPS * 1000 });
    output.addAudioTrack(audio);
  }
  await output.start();

  const addVideo = async () => {
    const decoderConfig = await playableConfig(lib, track);
    const packets = new lib.EncodedPacketSink(track);
    const zero = await track.getFirstTimestamp();
    for await (const packet of packets.packets()) {
      const timestamp = packet.timestamp - zero;
      if (timestamp >= end) continue;
      await video.add(packet.clone({ timestamp }), { decoderConfig });
    }
    video.close();
  };
  // In one-second pieces, so sound and picture are written side by side.
  const addSound = async () => {
    if (!sound) return;
    const size = sound.sampleRate;
    for (let at = 0; at < sound.length; at += size) {
      const length = Math.min(size, sound.length - at);
      const piece = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: sound.sampleRate });
      for (let c = 0; c < 2; c++) piece.copyToChannel(sound.getChannelData(c).subarray(at, at + length), c);
      await audio.add(piece);
    }
    audio.close();
  };
  await Promise.all([addVideo(), addSound()]);
  await output.finalize();
  return new Blob([target.buffer], { type: mp4 ? 'video/mp4' : 'video/webm' });
}

// The marker clicks in part of a sound track: the loudest moment of each, in seconds.
async function findClicks(lib, soundTrack, from, to) {
  const found = [];
  for await (const { buffer, timestamp } of new lib.AudioBufferSink(soundTrack).buffers(from, to)) {
    const x = buffer.getChannelData(0);
    for (let i = 0; i < x.length; i++) {
      const level = Math.abs(x[i]);
      if (level < 0.1) continue;
      const at = timestamp + i / buffer.sampleRate;
      const last = found.at(-1);
      if (!last || at - last.at > 0.05) found.push({ at, level });
      else if (level > last.level) Object.assign(last, { at, level });
    }
  }
  return found.map(({ at }) => at - 0.002); // the loudest point is in the middle of its 4 ms
}

// Lines the video up with the take and drops the helper sound. `takeStart` is the audio-clock
// time of the take's first sample. Returns { blob, lead, exact }: the take starts `lead` seconds
// into the video. A video is never thrown away because of a missing click: the one at the end
// is used if the one at the start didn't make it, and an estimate (exact: false) without either.
export async function finishVideo(raw, { startedAt, clicks, takeStart }) {
  const { lib, input, track } = await open(raw);
  if (!track) throw new Error('The camera recorded no video.');
  const soundTrack = await input.getPrimaryAudioTrack();
  let zero = null; // the audio-clock time at which the sound track begins
  if (soundTrack) {
    // Look around the moment each click should be at. It can be off by a little.
    for (const click of clicks) {
      const expected = click - startedAt;
      const found = await findClicks(lib, soundTrack, Math.max(0, expected - 0.24), expected + 0.24);
      if (!found.length) continue;
      const nearest = found.reduce((x, y) => (Math.abs(y - expected) < Math.abs(x - expected) ? y : x));
      zero = click - nearest;
      break;
    }
  }
  const exact = zero !== null;
  const lead = exact
    ? takeStart - zero - (await track.getFirstTimestamp())
    : takeStart - startedAt;
  return { blob: await write(raw), lead: Math.max(0, lead), exact };
}

// The camera video with the finished mix. `voiceOffsetMs` is how late your voice reached the
// recording; your picture arrived about as late, so it is moved with your voice.
export async function addSound(video, channels, sampleRate, voiceOffsetMs) {
  const silence = Math.max(0, Math.round((video.lead + voiceOffsetMs / 1000) * sampleRate));
  const sound = new AudioBuffer({ numberOfChannels: 2, length: channels[0].length + silence, sampleRate });
  channels.forEach((x, c) => sound.copyToChannel(x, c, silence));
  return write(video.blob, { sound, end: sound.duration });
}
