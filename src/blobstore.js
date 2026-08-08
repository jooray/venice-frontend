// Image bytes are far too large for localStorage, so attachments and generated
// images live here and the JSON state only keeps their ids.

const DB_NAME = 'venice_studio_media';
const STORE = 'images';
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(() => null);
  return dbPromise;
}

async function withStore(mode, run) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result ?? null);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }).catch(() => null);
}

export function putImage(id, dataUrl) {
  return withStore('readwrite', (store) => store.put(dataUrl, id));
}

export function getImage(id) {
  return withStore('readonly', (store) => store.get(id));
}

export async function getImages(ids = []) {
  const out = {};
  for (const id of ids) {
    const value = await getImage(id);
    if (value) out[id] = value;
  }
  return out;
}

export function deleteImage(id) {
  return withStore('readwrite', (store) => store.delete(id));
}

export async function deleteImages(ids = []) {
  for (const id of ids) await deleteImage(id);
}

// Drops anything no longer referenced by the persisted state.
export async function pruneImages(keepIds) {
  const keep = new Set(keepIds);
  const db = await openDb();
  if (!db) return;
  const all = await withStore('readonly', (store) => store.getAllKeys());
  if (!all) return;
  await deleteImages(all.filter((id) => !keep.has(id)));
}
