/* COMPARE PWA service worker — GitHub Pages subpath-safe. */
const CACHE_VERSION = "compare-pwa-v1";
const SHELL_CACHE = CACHE_VERSION + "-shell";
const RUNTIME_CACHE = CACHE_VERSION + "-runtime";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/favicon.svg",
  "./assets/pwa/icon-192.svg",
  "./assets/pwa/icon-512.svg",
  "./assets/css/base.css?v=cf8622deaa",
  "./assets/css/styles.css?v=a8aedc20cd",
  "./assets/css/login.css?v=a001cc801c",
  "./src/app.js?v=9897213b85",
  "./assets/js/common.mjs?v=417c1e8e54",
  "./src/matching.mjs?v=30b5180c61",
  "./src/search.mjs?v=63d5b8bc26",
  "./src/model-identity.mjs?v=267d62bb14"
];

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
        keys.filter((key) => key.startsWith("compare-pwa-") && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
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
  const scopeUrl = new URL(self.registration.scope);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(scopeUrl.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      networkFirst(request).catch(async () =>
        (await caches.match("./index.html")) || (await caches.match("./"))
      )
    );
    return;
  }

  // Data is refreshed from the network first; the last successful copy is the offline fallback.
  if (url.pathname.endsWith(".json") || url.pathname.endsWith(".webmanifest")) {
    event.respondWith(networkFirst(request));
    return;
  }

  // Versioned scripts/styles and local media are safe to reuse from cache.
  event.respondWith(cacheFirst(request));
});
