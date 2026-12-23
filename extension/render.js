// Builds the final audio from a recorded take: applies the effect chain to the processed
// voice and mixes it with the music, faster than real time (OfflineAudioContext).

import { buildVoiceChain } from './effects.js';
import { shiftTrack, preventClipping } from './audio-utils.js';

// The compressor looks ahead 6 ms, which delays the voice by that much. Pull it back.
export const CHAIN_DELAY_MS = 6;

export function toBuffer(channels, sampleRate) {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate });
  channels.forEach((data, c) => buffer.copyToChannel(data, c));
  return buffer;
}

// voices: { lead, harmony } from voice-processing.js.
export async function renderTake(
  take,
  { lead, harmony = null },
  {
    kind = 'mix',
    musicVolume = 1,
    voiceVolume = 1,
    harmonyVolume = 0.5,
    voiceOffsetMs = 0,
    preset,
    controls = {},
    keepLevel = false, // true: don't turn the result down if it's too loud
  } = {}
) {
  const { sampleRate } = take;
  const length = take.left.length;
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, length, sampleRate });

  if (kind === 'mix') {
    const src = new AudioBufferSourceNode(ctx, { buffer: take.music || toBuffer([take.left, take.right], sampleRate) });
    src.connect(new GainNode(ctx, { gain: musicVolume })).connect(ctx.destination);
    src.start();
  }

  const chain = buildVoiceChain(ctx, preset, controls);
  chain.output.connect(new GainNode(ctx, { gain: voiceVolume })).connect(ctx.destination);
  for (const [track, gain] of [[lead, 1], [harmony, harmonyVolume]]) {
    if (!track) continue;
    const buffer = toBuffer([shiftTrack(track, sampleRate, voiceOffsetMs + CHAIN_DELAY_MS)], sampleRate);
    const src = new AudioBufferSourceNode(ctx, { buffer });
    src.connect(new GainNode(ctx, { gain })).connect(chain.input);
    src.start();
  }

  const rendered = await ctx.startRendering();
  const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
  if (!keepLevel) preventClipping(channels);
  return channels;
}
