<div align="center">
  <img src="extension/icons/icon-128.png" width="96" alt="" />
  <h1>Karaoke Recorder</h1>
  <p>A Chrome extension to sing along with karaoke videos on YouTube<br />and record your voice together with the music.</p>
</div>

| Set up | Sing | Mix and download |
|:---:|:---:|:---:|
| <img src="docs/images/record.jpg" width="250" alt="The side panel before recording: song, microphone, key, speed, voice effects and the Record button" /> | <img src="docs/images/pitch-line.jpg" width="250" alt="While recording: a timer and a line that shows the notes you sing" /> | <img src="docs/images/your-take.jpg" width="250" alt="After recording: play the take, redo a part, change effects and pitch, and download" /> |

> [!IMPORTANT]
> **You are responsible for what you record and share.** Songs and videos are usually protected by copyright, and
> YouTube's terms may not allow recording. Only record what you have the right to record. The author accepts no
> liability for how this software is used. Please read the full [disclaimer](DISCLAIMER.md).

## Features

**While you sing**
- Records the music and your voice in sync, on separate tracks
- Changes the key (up to 6 semitones up or down) and the speed (50% to 150%) of the song
- Shows the notes you sing against the notes of the song's key
- Films you with your webcam, if you want

**Afterwards, without singing again**
- Voice effects: Studio, Room, Hall, Echo, plus reverb, warmth, brightness and doubling
- Pitch correction, and a harmony voice made from your own
- Noise removal, and automatic balance of voice and music
- Redo just the part you got wrong
- Download as MP3, WAV or video, with the music or your voice only

## Install

Karaoke Recorder is not in the Chrome Web Store. You need Chrome 116 or later on a computer.

1. Download this project: **Code → Download ZIP**, then unzip it. Or:
   ```
   git clone https://github.com/TanvirHasanHridoy/karaoke-recorder.git
   ```
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
4. A tab opens and asks for your microphone. Click **Allow microphone** and allow it in Chrome's prompt.

To update, download it again or run `git pull`, keep it in the same folder, and click the reload icon on the Karaoke
Recorder card in `chrome://extensions`. Removing the extension deletes your saved takes.

## Quick start

1. Put on headphones, so the mic records you and not the music.
2. Open a karaoke video on YouTube and click the yellow microphone in the toolbar.
3. Pick a voice effect and press **Record**.
4. Press **Stop**, listen, adjust, and click **Download**.

If your voice sounds late against the music, use **Measure delay** under **Timing**.
The [guide](docs/GUIDE.md) explains every control.

## Privacy

- Your recordings stay in Chrome on your computer. Nothing is uploaded, and there are no accounts, ads or tracking.
- The panel loads one thing from the internet: the song's picture, from YouTube's image server.
- The microphone and camera are switched off when you close the panel, unless you are recording.

| Permission | Why |
|---|---|
| Tab audio, side panel, background page | To hear the song's tab, show the controls and record |
| youtube.com | To play, pause and change the speed of the video |
| Storage | To keep your settings and takes on your computer |
| Microphone, camera | To record you. The camera is optional and asked for only when you switch it on |

## Known limits

- Chrome only for now. Edge may work but is not tested.
- A 5-minute take uses several hundred MB of memory while it is open.
- The pitch line shows whether a note fits the song's key, not whether it is the right note of the tune.

## Development

Plain JavaScript, no build step. Run the unit tests with `npm test` (Node 22 or later).
See [how it works and how to test it](docs/DEVELOPMENT.md).

## License

The code of this project is available under the [MIT License](LICENSE). It covers the code only: it gives you no rights
to any song, video or other content you use it with. The parts below keep their own licenses.

## Credits

| Part | License |
|---|---|
| [lamejs](https://github.com/zhuker/lamejs), MP3 encoding | LGPL |
| [RNNoise](https://github.com/xiph/rnnoise), compiled to WebAssembly, AI noise removal | [Apache 2.0](extension/lib/LICENSE-rnnoise-wasm.txt) |
| [Mediabunny](https://github.com/Vanilagy/mediabunny), video files | [MPL 2.0](extension/lib/LICENSE-mediabunny.txt) |
| [Figtree](https://github.com/erikdkennedy/figtree), font | [SIL Open Font License](extension/fonts/OFL-Figtree.txt) |
| [Lucide](https://lucide.dev), icons | [ISC](extension/icons/LICENSE-Lucide.txt) |

## Disclaimer

This software is provided "as is", without warranty of any kind. You use it at your own risk, and you alone are
responsible for having the rights to what you record and share, and for following the law and the terms of the websites
you use. To the fullest extent permitted by law, the author is not liable for any claim or damage arising from its use.
This project is not affiliated with or endorsed by YouTube or Google. See the full [disclaimer](DISCLAIMER.md).
