// Offscreen document: hosts the audio engine. It lives as long as the extension needs it,
// so recording keeps going when the side panel is closed. This file only connects the
// engine to Chrome (tab capture, microphone, messages); the audio work is in engine.js.

import { createEngine } from './engine.js';

const { handlers } = createEngine({
  getTabStream: (streamId) =>
    navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false,
    }),
  getMicStream: (audio) => navigator.mediaDevices.getUserMedia({ audio }),
});

// Each open side panel holds a connection, so we notice when the last one closes.
let panels = 0;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'panel') return;
  handlers.setPanelOpen({ open: ++panels > 0 });
  port.onDisconnect.addListener(() => handlers.setPanelOpen({ open: --panels > 0 }));
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  const handler = handlers[msg.type];
  if (!handler) return;
  Promise.resolve()
    .then(() => handler(msg))
    .then(
      (result) => sendResponse({ ok: true, ...result }),
      (err) => sendResponse({ ok: false, error: err?.message || String(err) })
    );
  return true; // async response
});
