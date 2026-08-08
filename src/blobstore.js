// Anything too large for localStorage lives here: image bytes, and the agent's
// tool trails (assistant tool_calls plus tool results), which can run to tens of
// kilobytes per turn once a page has been scraped.

const DB_NAME = 'venice_studio_media';
const DB_VERSION = 2;
const IMAGES = 'images';
const TRAILS = 'trails';
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Both guarded so upgrading from v1 keeps the existing images store.
      if (!db.objectStoreNames.contains(IMAGES)) db.createObjectStore(IMAGES);
      if (!db.objectStoreNames.contains(TRAILS)) db.createObjectStore(TRAILS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(() => null);
  return dbPromise;
}

async function withStore(storeName, mode, run) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = run(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request?.result ?? null);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }).catch(() => null);
}

/* ------------------------------------------------------------------ images */

export function putImage(id, dataUrl) {
  return withStore(IMAGES, 'readwrite', (store) => store.put(dataUrl, id));
}

export function getImage(id) {
  return withStore(IMAGES, 'readonly', (store) => store.get(id));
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
  return withStore(IMAGES, 'readwrite', (store) => store.delete(id));
}

export async function deleteImages(ids = []) {
  for (const id of ids) await deleteImage(id);
}

export async function pruneImages(keepIds) {
  const keep = new Set(keepIds);
  const all = await withStore(IMAGES, 'readonly', (store) => store.getAllKeys());
  if (!all) return;
  await deleteImages(all.filter((id) => !keep.has(id)));
}

/* ------------------------------------------------------------- tool trails */

export function putTrail(messageId, trail) {
  return withStore(TRAILS, 'readwrite', (store) => store.put(trail, messageId));
}

export function getTrail(messageId) {
  return withStore(TRAILS, 'readonly', (store) => store.get(messageId));
}

export async function getTrails(messageIds = []) {
  const out = {};
  for (const id of messageIds) {
    const value = await getTrail(id);
    if (value) out[id] = value;
  }
  return out;
}

export async function deleteTrails(messageIds = []) {
  for (const id of messageIds) {
    await withStore(TRAILS, 'readwrite', (store) => store.delete(id));
  }
}

export async function pruneTrails(keepIds) {
  const keep = new Set(keepIds);
  const all = await withStore(TRAILS, 'readonly', (store) => store.getAllKeys());
  if (!all) return;
  await deleteTrails(all.filter((id) => !keep.has(id)));
}
