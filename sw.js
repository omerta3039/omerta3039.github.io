const CACHE_NAME = "omerta-3039-catalog-v16";
const OFFLINE_URL = "/offline";
const AD_BYPASS_HOSTS = [
  'googlesyndication.com',
  'doubleclick.net',
  'googleadservices.com',
  'adtrafficquality.google',
  'googletagservices.com',
  'fundingchoicesmessages.google.com',
];
const CORE_ASSETS = [
  "./",
  "./catalog.json",
  "./manifest.webmanifest",
  "./inventory-template.csv",
  "./images/og-preview.jpg",
  "./images/icon-192.png",
  "./images/icon-512.png",
  "./images/apple-touch-icon.png"
];
// Extensionless Cloudflare Pages routes (".html" URLs 308-redirect, so precache the clean route)
const PAGE_ASSETS = ["/privacy", OFFLINE_URL];

function precachePage(cache, url) {
  return fetch(url, { cache: "reload" })
    .then((res) => {
      if (!res || !res.ok) return;
      const clean = res.redirected
        ? new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers
          })
        : res;
      return cache.put(url, clean);
    })
    .catch(() => {});
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache
          .addAll(CORE_ASSETS)
          .then(() => Promise.all(PAGE_ASSETS.map((u) => precachePage(cache, u))))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname === '/ads.txt') return;
  if (AD_BYPASS_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) return;

  const req = event.request;
  if (req.method !== "GET") return;

  // Network-first with offline cache fallback for HTML navigation, live CSV, and catalog.json
  if (
    req.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html") ||
    url.hostname === "docs.google.com" ||
    url.hostname.endsWith(".googleusercontent.com") ||
    url.pathname.endsWith(".csv") ||
    url.pathname.endsWith("/catalog.json")
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && !res.redirected) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches
            .match(req, { ignoreSearch: req.mode === "navigate" })
            .then((hit) => hit || (req.mode === "navigate" ? caches.match(OFFLINE_URL) : undefined))
            .then((r) => r || Response.error())
        )
    );
    return;
  }

  // Stale-while-revalidate for same-origin app shell & garment WebP images
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
