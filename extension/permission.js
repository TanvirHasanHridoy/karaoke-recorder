// The offscreen document can't show a permission prompt, so we ask once here.
// The grant applies to the whole extension.

const result = document.getElementById('result');

document.getElementById('allow').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    result.textContent =
      'Done. You can close this tab. Open a karaoke video on YouTube and click the yellow microphone in the toolbar to start.';
    result.className = 'hint';
  } catch (err) {
    result.textContent =
      err.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Click the icon at the right of the address bar to allow it, then try again.'
        : `Could not open the microphone: ${err.message}`;
    result.className = 'error';
  }
});
