# Karaoke Recorder (Chrome extension, v0.6)

Sing along with any karaoke video on YouTube and record your voice together with the music.
Change the song's key and speed, watch your pitch while you sing, film yourself, correct your notes, add a
harmony or a voice effect, clean up mic noise, redo a part you got wrong, and download the result as MP3,
WAV or video. Every take is saved.

## Install (developer mode)

1. Open `chrome://extensions` in Chrome (version 116 or later).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
   Already installed? Click the reload icon on the Karaoke Recorder card instead.
4. A tab opens asking for microphone access. Click **Allow microphone** and allow it in Chrome's prompt.
5. Optional: pin the extension (puzzle icon in the toolbar → pin **Karaoke Recorder**).

## Use it

1. Put on headphones.
2. Open a karaoke video on YouTube.
3. Click the yellow microphone in the toolbar. The side panel opens and connects to that tab:
   the song's title and picture appear.
4. Sing a little and check that the bar under the microphone's name moves. Pick another microphone if needed.
5. Optional: change the **Key** and **Speed** of the song, and switch on **Record video with my camera**
   (see below).
6. Pick a **Voice effect**. With **Hear myself while singing** on, you hear it while you sing.
7. Press **Record**. After a 3-2-1 countdown the video plays from the start (you can turn both off).
   Let the intro play for a few seconds before you sing: the noise reduction learns your room's
   background sound from quiet moments like that. The graph shows the notes you sing.
8. Press **Stop** when you're done. The video pauses.
9. The panel switches to **Your take**, with the volumes already balanced. Press play, click the waveform
   to jump, and adjust while it plays:
   - **Voice effect**, and under **Fine-tune the sound**: Reverb, Echo, Warmth, Brightness, Doubling
   - **Pitch**: Correct my notes, Song key, Harmony (see below)
   - **Volume** of your voice and of the music. **Auto balance** puts your voice just above the music.
   - **Background noise** (see below)
   - **Timing**: if your voice sounds late against the music, move the slider right, or press
     **Measure delay**. The timing you choose or measure is remembered for your next takes.

   Volume, timing and effects change at once. Pitch, harmony and noise take a few seconds on a long song.
10. Choose MP3, WAV or (if you filmed) Video, and click **Download** or **Voice only**.

Nothing here needs a new recording: the music and your raw voice are kept separately,
and everything else is applied on top.

## Song key and speed

**Key** moves the song up or down by up to 6 semitones without changing its speed. You hear the new key and
that is what gets recorded. Changing the key delays the music by about 0.05 to 0.1 seconds, so the picture on
YouTube (and its lyrics) is that much early. **Speed** uses YouTube's own player, 50% to 150%, and keeps the key.
Both are locked while recording and go back to normal for the next song.

## Pitch line

While you record, a line shows the note you are singing. The horizontal lines are the notes of the song's
key, once it is known (after 8 seconds or more of music); your line turns grey when you are more than about
a third of a semitone off. It can't know the tune: a karaoke track doesn't contain it. So being on a line means
the note fits the song, not that it is the note the singer has there.

## Video

With **Record video with my camera** on, your camera is recorded together with your voice, and the download
is an MP4 (WebM in older versions of Chrome) with the finished sound. A tab asks for camera access the first
time. The preview is mirrored, the recording isn't. Everything you change afterwards only changes the sound,
and **Redo a part** keeps the picture of your first try. Video adds about 20 MB per minute to a saved take.
The camera switches off when you close the panel, unless you are recording.

## Redo a part

Press **Redo a part**, drag on the waveform to mark it, and press **Record this part**. You hear the song
from 4 seconds before; sing when it says so. Only the marked part of your voice is replaced. It uses the
music recorded with the take, so the YouTube tab isn't needed. **Undo last redo** puts the old part back
(until you open another take or close Chrome).

## Saved takes

Every take is saved in Chrome on this computer, with its settings. Open or delete them under **Saved**.
They use about 17 MB per minute. Removing the extension deletes them, so download what you want to keep.

## Pitch correction and harmony

**Correct my notes** finds the note you sing and moves it to the nearest note in the song's key. Around
30-50% keeps slides and vibrato; 100% locks every moment to a note (the "auto-tune" sound). It can't fix
timing, and if you are more than about half a note off it may pick the neighbouring note.

The key is detected from the music. If two keys are too close to call, any of the 12 notes counts as right
and the panel tells you; choose the key yourself if you know it.

**Harmony** adds a second voice made from yours: two notes up or down the scale, or an octave below.

## Measure delay

Your voice reaches the recording a little after the music you sang along to: the music has to come out
of your speakers or headphones, and your voice has to come back in through the mic. Bluetooth headphones
add the most (often 150–250 ms). **Measure delay** plays 6 clicks and times how long the mic takes to hear
them, then moves your voice by that amount.

- The mic has to hear the clicks: use speakers, or hold one headphone ear cup against the mic.
- Keep the room quiet for the few seconds it takes. The song tab is paused for you.
- Measure with the same speakers or headphones you sing with.

## Voice effects

| Effect | What it does |
|---|---|
| Natural | Cuts rumble, gentle compression. No reverb |
| Studio | Less boxy, more presence and air, firmer compression, short plate-style reverb |
| Room | Small room reverb |
| Hall | Large hall reverb with a longer tail |
| Echo | Repeating echo (about 1/3 s) that gets darker with each repeat, plus a light reverb |

Choosing an effect sets the Reverb and Echo controls; you can then change them or add either to any effect.
**Doubling** adds two slightly drifting copies, left and right, as if you sang the part twice.

## Mic clean-up

- **Standard** measures the noise in the quietest moments of your take (fan, hiss,
  hum, room tone) and turns those frequencies down everywhere. Higher values remove more, but can make
  the voice sound thin or "watery". 0% turns it off.
- **AI** (RNNoise, a small neural network that runs on your computer) also removes noise that comes and goes,
  like typing or a TV. It was trained on speech, not singing, so listen to your long notes after switching it on.
- **Quiet the mic between lines** (a noise gate) turns the mic down by 30 dB when you aren't singing.
  It opens a little before each phrase and stays open briefly after, so words aren't cut.
- Every effect also cuts low rumble below 75–90 Hz.

Noise in your recording also depends on the setup. Wear headphones, so the mic doesn't record the music
from your speakers. Keep the mic close to your mouth and away from fans and your laptop. If the mic's
own volume in Windows/macOS sound settings is very high, lowering it can also reduce hiss.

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
| `mp3.js` | MP3 encoding, 192 kbps |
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

## Known limits of this version

- A 5-minute take uses several hundred MB of memory while it's open.
- Chrome only for now (Edge should also work, not tested).
- Recordings are for personal use. Sharing the mix publicly may infringe the song's copyright.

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
