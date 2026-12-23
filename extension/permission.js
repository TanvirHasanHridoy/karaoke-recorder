// The offscreen document can't show a permission prompt, so we ask once here.
// The grant applies to the whole extension.

const $ = (id) => document.getElementById(id);
const result = $('result');

// permission.html?camera asks for the camera instead.
const camera = location.search === '?camera';
if (camera) {
  document.title = 'Karaoke Recorder: camera access';
  $('heading').textContent = 'Allow your camera';
  $('why').textContent = 'Karaoke Recorder needs it to film you singing. Your videos stay on this computer.';
  $('allow').textContent = 'Allow camera';
}

document.getElementById('allow').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia(camera ? { video: true } : { audio: true });
    stream.getTracks().forEach((t) => t.stop());
    result.textContent = camera
      ? 'Done. Close this tab and go back to your song.'
      : 'Done. You can close this tab. Open a karaoke video on YouTube and click the yellow microphone in the toolbar to start.';
    result.className = 'hint';
  } catch (err) {
    result.textContent =
      err.name === 'NotAllowedError'
        ? `${camera ? 'Camera' : 'Microphone'} access was blocked. Click the icon at the right of the address bar to allow it, then try again.`
        : `Could not open the ${camera ? 'camera' : 'microphone'}: ${err.message}`;
    result.className = 'error';
  }
});
