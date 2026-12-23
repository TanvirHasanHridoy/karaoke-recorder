// Saved takes, kept in the browser's own database (IndexedDB) on this computer.
// Audio is stored as 16-bit samples: half the size, with no audible difference.

const toInt16 = (x) => {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, x[i])) * 32767);
  return out;
};

const toFloat = (x) => {
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] / 32767;
  return out;
};

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('Could not save.'));
  });

export function createTakeStore(name = 'karaoke-takes') {
  let opening = null;

  function open() {
    if (!opening) {
      const request = indexedDB.open(name, 2);
      request.onupgradeneeded = () => {
        for (const store of ['info', 'audio', 'video']) {
          if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: 'id' });
        }
      };
      opening = done(request);
      opening.catch(() => (opening = null));
    }
    return opening;
  }

  async function write(stores, work) {
    const tx = (await open()).transaction(stores, 'readwrite');
    const end = finished(tx);
    work(tx);
    await end;
  }

  const read = async (store, call) => done(call((await open()).transaction(store).objectStore(store)));

  return {
    async list() {
      return (await read('info', (s) => s.getAll())).sort((a, b) => b.id - a.id);
    },

    async lastId() {
      const keys = await read('info', (s) => s.getAllKeys());
      return keys.length ? Math.max(...keys) : 0;
    },

    async save(info, { left, right, voice }) {
      const audio = { id: info.id, left: toInt16(left), right: toInt16(right), voice: toInt16(voice) };
      const bytes = audio.left.byteLength * 3;
      await write(['info', 'audio'], (tx) => {
        tx.objectStore('info').put({ ...info, bytes });
        tx.objectStore('audio').put(audio);
      });
    },

    // video: { blob, lead }, see video.js
    async saveVideo(id, video) {
      await write(['info', 'video'], (tx) => {
        const store = tx.objectStore('info');
        const get = store.get(id);
        get.onsuccess = () => {
          if (!get.result) return;
          store.put({ ...get.result, hasVideo: true, bytes: get.result.bytes + video.blob.size });
          tx.objectStore('video').put({ id, ...video });
        };
      });
    },

    // Change some details of a take. Does nothing if it has been deleted.
    async update(id, changes) {
      await write(['info'], (tx) => {
        const store = tx.objectStore('info');
        const get = store.get(id);
        get.onsuccess = () => get.result && store.put({ ...get.result, ...changes });
      });
    },

    async updateVoice(id, voice) {
      const data = toInt16(voice);
      await write(['audio'], (tx) => {
        const store = tx.objectStore('audio');
        const get = store.get(id);
        get.onsuccess = () => get.result && store.put({ ...get.result, voice: data });
      });
    },

    async load(id) {
      const info = await read('info', (s) => s.get(id));
      const audio = await read('audio', (s) => s.get(id));
      if (!info || !audio) throw new Error('That take is no longer there.');
      const video = info.hasVideo ? await read('video', (s) => s.get(id)) : null;
      return { info, video: video || null, left: toFloat(audio.left), right: toFloat(audio.right), voice: toFloat(audio.voice) };
    },

    async remove(id) {
      await write(['info', 'audio', 'video'], (tx) => {
        for (const store of ['info', 'audio', 'video']) tx.objectStore(store).delete(id);
      });
    },
  };
}
