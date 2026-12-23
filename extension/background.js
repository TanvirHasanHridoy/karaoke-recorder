// Service worker: opens the side panel and connects the offscreen audio engine
// to the tab the user clicked the toolbar icon on.

const OFFSCREEN_URL = 'offscreen.html';
let creatingOffscreen = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification: 'Capture the song tab audio, the microphone and, if you turn it on, the camera to record karaoke.',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

// The side panel asks for this so saved takes can be played without a song tab.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'background' || msg.type !== 'startEngine') return;
  ensureOffscreen().then(
    () => sendResponse({ ok: true }),
    (err) => sendResponse({ ok: false, error: err.message })
  );
  return true; // async response
});

function toOffscreen(message) {
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: 'permission.html' });
});

chrome.action.onClicked.addListener((tab) => {
  // Must be called first, while the click still counts as a user gesture.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  connectTab(tab).catch((err) =>
    chrome.storage.session.set({ connectError: String(err?.message || err) })
  );
});

async function connectTab(tab) {
  await chrome.storage.session.set({ connectError: null });
  await ensureOffscreen();

  const status = await toOffscreen({ type: 'status' });
  if (status.attached && status.tabId === tab.id) return;
  if (status.recording || status.redo) throw new Error('Stop the current recording before switching to another tab.');
  if (status.attached) await toOffscreen({ type: 'detach' });

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  const res = await toOffscreen({ type: 'attach', streamId, tabId: tab.id, title: tab.title });
  if (!res?.ok) throw new Error(res?.error || 'Could not capture this tab.');
}
