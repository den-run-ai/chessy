/* Chessy service worker.
 *
 * Update strategy (reliable updates, still fully offline):
 * - RELEASE UNITS: index.html references every executable asset with
 *   this release's ?r= token, and those versioned URLs are cached as
 *   distinct, IMMUTABLE entries (cache-first, never revalidated — GitHub
 *   Pages ignores the query string, so revalidating ?r=rN after a later
 *   deploy would store the newer file under the old release's key). A page
 *   therefore always executes the scripts of its own release — the mixed
 *   state (new HTML + old cached scripts, or the reverse) cannot occur,
 *   with or without an update in flight. The token here and in index.html
 *   must agree; test/browser/sw-update.test.js fails the build if they
 *   drift.
 * - The executables live under assets/ — a ONE-TIME path migration: the
 *   previously deployed worker matches its cache with ignoreSearch, so it
 *   would have served its old js/ and css/ entries for any query-tokened
 *   URL at those paths during the first upgrade. It has no cache entries
 *   for assets/*, so the first new shell's requests fall through to the
 *   network and the very first upgrade is coherent too.
 * - Navigations are network-first: online visits always get the newest app
 *   shell; offline falls back to the cached copy (which then requests its
 *   own release's cached assets).
 * - Unversioned assets (manifest, icons) are stale-while-revalidate.
 * - The page auto-reloads once when a new service worker takes over (see
 *   assets/runtime-update.js); game state survives via localStorage. New
 *   game/Rematch explicitly run an update check before replacing that save,
 *   so a long-open foreground tab cannot begin another game on stale code.
 */
const RELEASE = 'r86';
const CACHE = 'chessy-' + RELEASE;
const UPDATE_MARKER = './__chessy-update__';
const ASSETS = [
  './',
  './index.html',
  './assets/style.css?r=' + RELEASE,
  './assets/engine.js?r=' + RELEASE,
  './assets/ai-telemetry.js?r=' + RELEASE,
  './assets/level-presets.js?r=' + RELEASE,
  './assets/adaptive.js?r=' + RELEASE,
  './assets/play-patterns.js?r=' + RELEASE,
  './assets/ai-worker.js?r=' + RELEASE,
  './assets/wasm-engine.js?r=' + RELEASE,
  './assets/chessy-ai-fast.wasm?r=' + RELEASE,
  './assets/analysis-worker.js?r=' + RELEASE,
  './assets/calculation.js?r=' + RELEASE,
  './assets/store.js?r=' + RELEASE,
  './assets/storage-health.js?r=' + RELEASE,
  './assets/runtime-update.js?r=' + RELEASE,
  './assets/app.js?r=' + RELEASE,
  './assets/archive.js?r=' + RELEASE,
  './assets/mini-board.js?r=' + RELEASE,
  './assets/review.js?r=' + RELEASE,
  './assets/analysis-core.js?r=' + RELEASE,
  './assets/analysis-service.js?r=' + RELEASE,
  './assets/analysis-result.js?r=' + RELEASE,
  './assets/equivalence.js?r=' + RELEASE,
  './assets/moment-selector.js?r=' + RELEASE,
  './assets/analysis-notation.js?r=' + RELEASE,
  './assets/moment-scan.js?r=' + RELEASE,
  './assets/pgn.js?r=' + RELEASE,
  './assets/import.js?r=' + RELEASE,
  './assets/data-controls.js?r=' + RELEASE,
  './assets/reflection.js?r=' + RELEASE,
  './assets/train.js?r=' + RELEASE,
  './assets/rating.js?r=' + RELEASE,
  './assets/rating-view.js?r=' + RELEASE,
  './assets/progress.js?r=' + RELEASE,
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png'
];

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'chessy-release?') return;
  const port = event.ports && event.ports[0];
  if (port) port.postMessage({ type: 'chessy-release', release: RELEASE });
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      const releaseNumber = Number(RELEASE.slice(1));
      // A rollback can install an older worker while a newer release cache is
      // still the only coherent way back forward. Delete only exact
      // chessy-rN caches that are numerically older than this worker. The
      // github.io origin is shared, so other chessy-* caches are not ours.
      const older = keys.map((key) => {
        const match = /^chessy-(r(\d+))$/.exec(key);
        return match
          ? { key, release: match[1], number: Number(match[2]) }
          : null;
      }).filter((entry) => entry && entry.number < releaseNumber);
      // A failed older install can leave an empty named cache. Only a cache
      // containing its app shell proves that release completed precaching and
      // is eligible to appear in an "updated from" message.
      return Promise.all(older.map((entry) => {
        return caches.open(entry.key)
          .then((cache) => cache.match('./index.html'))
          .then((shell) => shell ? entry.release : null)
          .catch(() => null);
      })).then((installed) => {
        const previous = installed.filter(Boolean)
          .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0];
        // Record the transition inside the NEW cache before deleting the old
        // one or claiming pages. The new page consumes this into
        // sessionStorage, so even an older page that did not know this protocol
        // can reload into the current release and report the upgrade exactly once.
        const mark = previous
          ? caches.open(CACHE).then((cache) => cache.put(
            UPDATE_MARKER,
            new Response(JSON.stringify({ from: previous, to: RELEASE }), {
              headers: { 'Content-Type': 'application/json' }
            })
          )).catch(() => undefined)
          : Promise.resolve();
        return mark.then(() => Promise.all(older.map((entry) => caches.delete(entry.key))));
      });
    })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // Every waitUntil() below is called SYNCHRONOUSLY inside this handler:
  // async calls from promise continuations are spec-legal while the event
  // is still extended, but older Safari threw InvalidStateError on them,
  // which would reject respondWith() and break cached loads.

  // Navigations: network-first so an online visit always gets the newest
  // HTML (which also triggers the service-worker update check). Only the app
  // shell itself may be stored as — or served instead of — index.html: a
  // successful navigation to some other same-scope document (README.md,
  // LICENSE, …) must never become the offline fallback.
  if (event.request.mode === 'navigate') {
    const path = new URL(event.request.url).pathname;
    const scope = new URL('./', self.location).pathname;
    const isShell = path === scope || path === scope + 'index.html';
    const network = fetch(event.request);
    // Never cache error pages — they would poison the offline shell.
    const store = network
      .then((response) => (response.ok && isShell
        ? caches.open(CACHE).then((cache) => cache.put('./index.html', response.clone()))
        : undefined))
      .catch(() => undefined);
    event.waitUntil(store);
    // The cached shell also covers HTTP errors, not just rejected fetches:
    // a transient 5xx from the host must not replace a working offline app
    // with an error page. Non-shell documents keep their real status.
    event.respondWith(
      network
        .then((response) => (isShell && !response.ok
          ? caches.match('./index.html').then((cached) => cached || response)
          : response))
        .catch(() => (isShell ? caches.match('./index.html') : caches.match(event.request)))
    );
    return;
  }

  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  // Versioned assets are IMMUTABLE: exact-match from cache (never
  // ignoreSearch — the ?r= token is what keeps releases distinct), and
  // NEVER revalidated. The host ignores the query string, so refreshing
  // ?r=rN after a later release deploys would store the newer file under
  // the old release's key — poisoning the isolation the token exists for.
  // A cache miss consults the request's token (tokens are rN, ordered):
  //   - strictly NEWER release → an update is in flight through this
  //     older worker and the network currently serves exactly those
  //     bytes, so fetch and fill;
  //   - own or OLDER release → the miss FAILS (503). An older release's
  //     cache was deleted by this worker's activation; and even an OWN
  //     token miss (evicted entry) cannot trust the network — a newer
  //     deployment may already be live, and the host ignores the token,
  //     so the fetch could return newer bytes under this release's URL.
  //     Either refill would hand a page mixed code — the exact thing this
  //     design exists to prevent. The app surfaces a recoverable engine error
  //     until the page next navigates into a coherent release.
  if (reqUrl.searchParams.has('r')) {
    const reqNum = Number((/^r(\d+)$/.exec(reqUrl.searchParams.get('r')) || [])[1]);
    const ownNum = Number((/^r(\d+)$/.exec(RELEASE) || [])[1]);
    const fill = caches.match(event.request).then((cached) => {
      if (cached) return cached;
      if (!(reqNum > ownNum)) {
        return new Response('unavailable release', { status: 503, statusText: 'Service Unavailable' });
      }
      return fetch(event.request).then((response) => {
        if (!response.ok) return response;
        return caches.open(CACHE)
          .then((cache) => cache.put(event.request, response.clone()))
          .catch(() => undefined)
          .then(() => response);
      });
    });
    event.waitUntil(fill.then(() => undefined, () => undefined));
    event.respondWith(fill);
    return;
  }

  // Unversioned assets (manifest, icons): stale-while-revalidate — instant
  // from cache, refreshed in the background; falls back to network when
  // not cached, to cache when offline.
  const cachedPromise = caches.match(event.request);
  const refresh = cachedPromise.then((cached) =>
    fetch(event.request)
      .then((response) => {
        if (!response.ok) return response;
        return caches.open(CACHE)
          .then((cache) => cache.put(event.request, response.clone()))
          // A failed cache write (quota, unavailable storage) must not lose
          // the good network response — only network failures fall back.
          .catch(() => undefined)
          .then(() => response);
      })
      .catch(() => cached));
  // Keep the SW alive until the background refresh (incl. cache write) settles.
  event.waitUntil(refresh.then(() => undefined, () => undefined));
  event.respondWith(cachedPromise.then((cached) => cached || refresh));
});
