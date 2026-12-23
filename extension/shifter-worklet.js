// Runs the key changer on the music as it comes in.

import { PitchShifter } from './pitch-shifter.js';

class KeyChanger extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.shifter = new PitchShifter(processorOptions.semitones);
    this.alive = true;
    this.port.onmessage = () => (this.alive = false);
  }

  process([input], [output]) {
    this.shifter.process(input, output);
    return this.alive;
  }
}

registerProcessor('karaoke-key-changer', KeyChanger);
