/* MAGNET PWA service worker. Cache public app shells only; never cache operational APIs. */
const CACHE_VERSION = "magnet-pwa-v3";
const SHELL_CACHE = CACHE_VERSION + "-shell";
const RUNTIME_CACHE = CACHE_VERSION + "-runtime";

const APP_SHELL = [
  "/",
  "/index.html",
  "/echipa/",
  "/echipa/index.html",
  "/vanzari/",
  "/vanzari/index.html",
  "/rapoarte-z/",
  "/reparatii/",
  "/reparatii/status/",
  "/salariu/",
  "/servicii/",
  "/taxe/",
  "/offline.html",
  "/manifest.webmanifest",
  "/assets/favicon.svg",
  "/assets/pwa/icon-192.png",
  "/assets/pwa/icon-512.png",
  "/assets/pwa/icon-512-maskable.png",
  "/assets/pwa/apple-touch-icon.png",
  "/assets/magnet-logo.jpg",
  "/assets/css/base.css?v=cf8622deaa",
  "/assets/css/styles.css?v=a8aedc20cd",
  "/assets/css/login.css?v=a001cc801c",
  "/assets/css/team.css?v=ce4df45870",
  "/src/app.js?v=9897213b85",
  "/assets/js/common.mjs?v=417c1e8e54",
  "/src/matching.mjs?v=30b5180c61",
  "/src/search.mjs?v=63d5b8bc26",
  "/src/model-identity.mjs?v=267d62bb14",
  "/data/models.json",
  "/data/phone-images.json",
  "/data/image-fallbacks.json",
  "/data/model-codes.json"
];

const SCOPE_URL = new URL(self.registration.scope);

function isInScope(url) {
  return url.origin === self.location.origin && url.pathname.startsWith(SCOPE_URL.pathname);
}

function isSensitiveOrApiPath(pathname) {
  return /\/(api|auth|oauth|graphql|functions)(\/|$)/i.test(pathname)
    || /\/(rapoarte-z|salariu|vanzari|reparatii)\/.*\.(json|csv)$/i.test(pathname);
}

function isPublicStaticAsset(url) {
  return /^\/(assets|src|data)\//.test(url.pathname)
    && /\.(css|js|mjs|json|svg|png|jpe?g|webp|woff2?|ico)$/i.test(url.pathname);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => (key.startsWith("magnet-pwa-") || key.startsWith("compare-pwa-")) && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request, fallbackRequest) {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return (await caches.match(request))
      || (fallbackRequest ? await caches.match(fallbackRequest) : null)
      || null;
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    const cache = await caches.open(RUNTIME_CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (!isInScope(url) || isSensitiveOrApiPath(url.pathname)) return;

  if (request.mode === "navigate") {
    const cleanRoute = new Request(url.origin + url.pathname);
    event.respondWith((async () => {
      const response = await networkFirst(request, cleanRoute);
      if (response) return response;
      return (await caches.match("/offline.html"))
        || new Response("Ești offline. Reconectează-te și încearcă din nou.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
    })());
    return;
  }

  // Only public catalogue JSON is eligible for offline caching.
  if (/^\/data\/.*\.json$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const response = await networkFirst(request);
      return response || new Response("Datele catalogului nu sunt încă disponibile offline.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    })());
    return;
  }

  // Cache static first-party assets only. Operational API responses are never cached.
  if (isPublicStaticAsset(url)) {
    event.respondWith(cacheFirst(request));
  }
});
