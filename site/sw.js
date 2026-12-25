/* Parlor service worker: pre-caches the whole app so it plays fully offline.
   The asset list and BUILD below are written by tools/build.mjs — run it after changing files. */

// <build>
const BUILD = "4cfe63d";
const ASSETS = [
  "./",
  "./create/",
  "./daily/",
  "./freecell/",
  "./klondike/",
  "./lab/",
  "./pyramid/",
  "./spider/",
  "./toss/",
  "./tripeaks/",
  "./content/packs/bakers-game.pack.json",
  "./content/packs/gilded.pack.json",
  "./content/packs/midnight.pack.json",
  "./content/packs/parchment.pack.json",
  "./content/settings/parlor-settings.default.json",
  "./content/settings/preset-big-cards-phone.json",
  "./copy/en.json",
  "./create/index.html",
  "./css/app.css",
  "./daily/index.html",
  "./fonts/fraunces-latin-500-normal.woff2",
  "./fonts/fraunces-latin-600-normal.woff2",
  "./fonts/instrument-sans-latin-400-normal.woff2",
  "./fonts/instrument-sans-latin-600-normal.woff2",
  "./freecell/index.html",
  "./icons/apple-touch-icon-180.png",
  "./icons/parlor-192.png",
  "./icons/parlor-512.png",
  "./icons/parlor-mark.svg",
  "./icons/parlor-maskable-512.png",
  "./icons/suits/club.svg",
  "./icons/suits/diamond.svg",
  "./icons/suits/heart.svg",
  "./icons/suits/spade.svg",
  "./index.html",
  "./js/analytics.js",
  "./js/boot.js",
  "./js/celebrate.js",
  "./js/create-page.js",
  "./js/crop.js",
  "./js/daily-page.js",
  "./js/daily.js",
  "./js/dwell.js",
  "./js/engine.js",
  "./js/freecell-page.js",
  "./js/lab-page.js",
  "./js/lab.js",
  "./js/launcher.js",
  "./js/mic.js",
  "./js/motion.js",
  "./js/pack-screens.js",
  "./js/packs.js",
  "./js/peaks.js",
  "./js/pixel.js",
  "./js/pwa.js",
  "./js/recorder.js",
  "./js/replay-code.js",
  "./js/replay-view.js",
  "./js/settings-home.js",
  "./js/share.js",
  "./js/shared.js",
  "./js/solitaire-page.js",
  "./js/solitaire.js",
  "./js/sound.js",
  "./js/stats-file.js",
  "./js/store.js",
  "./js/strings.js",
  "./js/table.js",
  "./js/toss-page.js",
  "./js/toss.js",
  "./js/trackpad.js",
  "./klondike/index.html",
  "./lab/index.html",
  "./manifest.webmanifest",
  "./parlor/bundle.css",
  "./parlor/bundle.js",
  "./parlor/tokens.css",
  "./pyramid/index.html",
  "./spider/index.html",
  "./toss/index.html",
  "./tripeaks/index.html",
  "./vendor/qrcode.js"
];
// </build>

const CACHE = 'parlor-' + BUILD;
const scope = self.registration.scope;

// From the network, not the browser's own cache: GitHub Pages lets that keep files for ten minutes, and a
// version put together from old and new files would stay that way.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS.map((a) => new Request(new URL(a, scope), { cache: 'reload' }))))
  );
  // First install takes over immediately; updates wait for the app to ask (between games).
  if (!self.registration.active) self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('parlor-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Pages are cached without their query (?deal=617, ?ref=share …).
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (err) {
      if (req.mode === 'navigate') {
        const shell = await cache.match(new URL('./', scope).href);
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
