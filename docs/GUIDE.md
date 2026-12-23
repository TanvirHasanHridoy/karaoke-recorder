# Guide

How to use Karaoke Recorder, and what each control does. To install it, see the [README](../README.md#install).
Please read the [disclaimer](../DISCLAIMER.md) before you record.

## Use it

1. Put on headphones.
2. Open a karaoke video on YouTube.
3. Click the yellow microphone in the toolbar. The side panel opens and connects to that tab:
   the song's title and picture appear.
4. Sing a little and check that the bar under the microphone's name moves. Pick another microphone if needed.
5. Optional: change the **Key** and **Speed** of the song, and switch on **Record video with my camera**
   (see [below](#song-key-and-speed)).
6. Pick a **Voice effect**. With **Hear myself while singing** on, you hear it while you sing.
7. Press **Record**. After a 3-2-1 countdown the video plays from the start (you can turn both off).
   Let the intro play for a few seconds before you sing: the noise reduction learns your room's
   background sound from quiet moments like that. The graph shows the notes you sing.
8. Press **Stop** when you're done. The video pauses.
9. The panel switches to **Your take**, with the volumes already balanced. Press play, click the waveform
   to jump, and adjust while it plays:
   - **Voice effect**, and under **Fine-tune the sound**: Reverb, Echo, Warmth, Brightness, Doubling
   - **Pitch**: Correct my notes, Song key, Harmony (see [below](#pitch-correction-and-harmony))
   - **Volume** of your voice and of the music. **Auto balance** puts your voice just above the music.
   - **Background noise** (see [below](#mic-clean-up))
   - **Timing**: if your voice sounds late against the music, move the slider right, or press
     **Measure delay**. The timing you choose or measure is remembered for your next takes.

   Volume, timing and effects change at once. Pitch, harmony and noise take a few seconds on a long song.
10. Choose the file type and click **Download** or **Voice only**. The size is shown below the buttons.

    | File type | Per minute | Good for |
    |---|---|---|
    | MP3 | about 1 MB | Listening |
    | MP3 HQ (high quality) | about 1.4 MB | A little more detail |
    | Video (if you filmed) | about 10 MB | Watching |
    | WAV | about 11.5 MB | Editing in another program: nothing is lost, but it is big |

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
and **Redo a part** keeps the picture of your first try. Video adds about 9 MB per minute to a saved take.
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
