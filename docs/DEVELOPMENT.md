# Development

There is no build step: the `extension` folder is what Chrome loads. After a change, click the reload icon in
`chrome://extensions`.

## How it works

| File | Role |
|---|---|
| `background.js` | On icon click: opens the side panel, gets a capture ID for the tab, starts the audio engine |
| `offscreen.js` | Hosts the engine in Chrome: tab capture, microphone, messages from the side panel |
| `engine.js` | Audio engine. Captures tab audio and the mic in one `AudioContext`, keeps the tab audible, records takes, plays the preview, measures delay |
| `pitch-shifter.js`, `shifter-worklet.js` | Changes the key of the music live (phase vocoder with phase locking) |
| `video.js` | Records the camera, lines it up with the sound, builds the video file |
| `recorder-worklet.js` | Records music L/R and voice as 3 sample-aligned channels |
| `effects.js` | Effect presets and the voice chain: high-pass, EQ, compressor, reverb, echo |
| `worker.js` | Background thread for the slow work below, so the panel and playback stay smooth |
| `voice-processing.js` | The steps for your voice: noise, gate, pitch, harmony. Redoes only what a change affects |
| `pitch.js` | Song key detection, note detection (YIN), pitch correction and harmony (TD-PSOLA) |
| `loudness.js` | Loudness as the ear hears it (BS.1770), for the balance |
| `takes.js` | Saved takes (IndexedDB, 16-bit audio) |
| `mp3.js` | MP3 encoding, 128 or 192 kbps |
| `lib/` | lamejs (MP3, LGPL), RNNoise compiled to WebAssembly (Apache 2.0) and parts of Mediabunny (video files, MPL-2.0), unmodified, with licenses |
| `dsp.js` | Noise reduction (spectral subtraction), noise gate, reverb impulse generator, delay measurement |
| `preview.js` | Plays the take live through the effect chain, so slider changes are instant |
| `render.js` | Builds the downloadable file faster than real time (`OfflineAudioContext`) |
| `audio-utils.js` | Timing offset, clipping protection, waveform levels, WAV encoding |
| `sidepanel.*` | The UI |
| `permission.*` | Permission page for the mic and the camera (the engine can't show a permission prompt itself) |
| `icons/` | The logo (`logo.svg`) and toolbar icons. The panel's other icons are from Lucide (ISC License) |
| `fonts/` | Figtree, bundled with the extension (SIL Open Font License) |

The panel loads one thing from the internet: the song's picture, from YouTube's image server.

The mic is opened with Chrome's echo cancellation, noise suppression and auto gain turned off. Those are
made for calls and make singing sound bad; the clean-up above is tuned for singing instead.

## Tests

```
npm test
```

Node tests: changing the key of music, pitch and key detection, pitch correction, harmony, AI noise removal, loudness, MP3, noise gate, reverb impulse, FFT, delay measurement, timing offset,
clipping protection, waveform levels, WAV format.

Browser checks (real Web Audio): run `node tests/browser/serve.js`, then open these pages:

- `http://127.0.0.1:8123/tests/browser/engine-check.html`: press Run. Drives the real engine with
  generated tones in place of the YouTube tab and the mic: record, switch song, re-record, preview
  (checks the new take plays, not the old one), download, short takes, and delay measurement
  through a loopback.
- `http://127.0.0.1:8123/tests/browser/features-check.html`: press Run. Pitch correction, harmony, AI noise
  removal, balance, MP3, saved takes and redoing a part (including its timing) through the real engine.
- `http://127.0.0.1:8123/tests/browser/video-check.html`: press Run. Key change, the live pitch line, and video:
  a drawn "camera" flashes together with a beep, and the check measures how far apart they are in the download.
- `http://127.0.0.1:8123/tests/browser/render-check.html`: renders every effect and checks reverb
  tails, echo timing, voice timing, the preview player (timing, switching effects while playing, seek,
pause) and speed on a 5-minute take. `tests/browser/panel.html` shows the side panel with a fake engine (`?state=live` uses the real engine
with a synthetic singer; or `empty`, `nomic`, `ready`, `recording`, `oldtake` or `take`).

Capturing a real tab, microphone and camera needs the installed extension and was not tested automatically.
