// Keeps the installed app honest: the user should never have to hard-refresh to
// pick up a deploy. We watch both the service worker lifecycle and version.json.

const VERSION_URL = new URL('./version.json', document.baseURI).href;
// A new build is never urgent, so check rarely and rate-limit the
// focus/visibility checks — they used to fire on every tab switch.
const POLL_INTERVAL = 60 * 60 * 1000;
const MIN_CHECK_GAP = 30 * 60 * 1000;
let lastCheckedAt = 0;

let currentVersion = null;
let onUpdateAvailable = null;
let notified = false;
let waitingWorker = null;

async function fetchVersion() {
  try {
    const response = await fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    return data.version || null;
  } catch {
    return null;
  }
}

function announce(version) {
  if (notified) return;
  notified = true;
  onUpdateAvailable?.(version);
}

export function getCurrentVersion() {
  return currentVersion;
}

/** Activates the waiting worker (if any) and reloads onto the new build. */
export async function applyUpdate() {
  const registration = await navigator.serviceWorker?.getRegistration?.();
  const waiting = waitingWorker || registration?.waiting;
  if (waiting) {
    waiting.postMessage({ type: 'SKIP_WAITING' });
    // controllerchange fires once the new worker takes over; reload then.
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
      setTimeout(done, 1500);
    });
  }
  window.location.reload();
}

export async function checkForUpdate(explicit = false) {
  // Explicit checks (the Settings button) always run; ambient ones back off.
  if (!explicit && Date.now() - lastCheckedAt < MIN_CHECK_GAP) {
    return { updateAvailable: false, version: currentVersion, skipped: true };
  }
  lastCheckedAt = Date.now();

  const registration = await navigator.serviceWorker?.getRegistration?.();
  await registration?.update?.().catch(() => {});

  const latest = await fetchVersion();
  if (latest && currentVersion && latest !== currentVersion) {
    announce(latest);
    return { updateAvailable: true, version: latest };
  }
  if (latest && !currentVersion) currentVersion = latest;
  return { updateAvailable: Boolean(registration?.waiting), version: currentVersion };
}

export async function initPwa({ onUpdate } = {}) {
  onUpdateAvailable = onUpdate;
  currentVersion = await fetchVersion();

  if (!('serviceWorker' in navigator)) return;
  // file:// has no service worker support and would throw on register.
  if (window.location.protocol === 'file:') return;

  try {
    // updateViaCache: 'none' keeps the host's ten-year max-age from hiding a
    // new worker script behind the HTTP cache.
    const registration = await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), {
      scope: './',
      updateViaCache: 'none',
    });

    if (registration.waiting && navigator.serviceWorker.controller) {
      waitingWorker = registration.waiting;
      announce(null);
    }

    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        // A worker that reaches "installed" while another controls the page is
        // a new build waiting to take over.
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          waitingWorker = installing;
          announce(null);
        }
      });
    });
  } catch {
    // A failed registration must not break the app itself.
  }

  setInterval(checkForUpdate, POLL_INTERVAL);
  window.addEventListener('focus', () => checkForUpdate());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkForUpdate();
  });
}
