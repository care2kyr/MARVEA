
const CACHE_NAME = "marvea-secure-v34";

const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./script.js",
  "./encryption.js",
  "./pin.js",
  "./profile.js",
  "./auth.js",
  "./firebase-config.js",
  "./sync.js",
  "./mail-crypto.js",
  "./mail-key-registry.js",
  "./mail-key-trust.js",
  "./mail.js",
  "./assets/cat-gifts/cream-pink-lilies.webp",
  "./assets/cat-gifts/gray-daisies.webp",
  "./assets/cat-gifts/orange-tulips.webp",
  "./assets/cat-gifts/white-blue-hydrangea.webp",
  "./assets/cat-gifts/calico-roses.webp",
  "./assets/cat-gifts/silver-lavender.webp",
  "./assets/cat-gifts/charcoal-bells.webp",
  "./assets/cat-gifts/cream-sunflower.webp",
  "./assets/cat-gifts/blackwhite-pink-tulips.webp",
  "./assets/cat-gifts/orange-heart.webp",
  "./assets/cat-gifts/orange-cake.webp",
  "./assets/cat-gifts/orange-party.webp",
  "./manifest.json",
  "./icon.svg",
  "./marvea-apple-touch-icon.png",
  "./assets/secret-bouquet-flowers/classic-red-roses.webp",
  "./assets/secret-bouquet-flowers/lavender-dreams.webp",
  "./assets/secret-bouquet-flowers/lavender-hydrangea-roses.webp",
  "./assets/secret-bouquet-flowers/lily-rose-hydrangea.webp",
  "./assets/secret-bouquet-flowers/pastel-garden-mix.webp",
  "./assets/secret-bouquet-flowers/peach-pink-mix.webp",
  "./assets/secret-bouquet-flowers/pink-lily-romance.webp",
  "./assets/secret-bouquet-flowers/sunflower-garden.webp",
  "./assets/secret-bouquet-flowers/white-lily-blue-hydrangea.webp",
  "./assets/secret-bouquet-flowers/peach-rose-carnation.webp",
  "./assets/secret-bouquet-flowers/lavender-lisianthus.webp",
  "./assets/secret-bouquet-flowers/pink-gerbera-garden.webp",
  "./assets/secret-bouquet-flowers/tulip-fields.webp",
  "./assets/secret-bouquet-flowers/pink-yellow-lilies.webp",
  "./assets/secret-bouquet-flowers/peony-hydrangea-dream.webp",
  "./assets/butterflies/butterfly-1.gif",
  "./assets/butterflies/butterfly-2.gif",
  "./assets/butterflies/butterfly-3.gif",
  "./assets/butterflies/butterfly-4.gif",
  "./assets/butterflies/butterfly-5.gif",

];

/* =================================
   INSTALL
================================= */

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      const results = await Promise.allSettled(
        FILES.map(path => cache.add(new URL(path, self.registration.scope).href))
      );
      const failed = results.filter(result => result.status === "rejected").length;
      if (failed) console.warn(`MARVÉA cache: ${failed} optional file(s) were not cached.`);
    })
  );

  self.skipWaiting();
});

/* =================================
   ACTIVATE
================================= */

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => caches.delete(key))
      )
    )
  );

  self.clients.claim();
});

/* =================================
   FETCH — NETWORK FIRST
================================= */

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();

          caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, copy);
          });
        }

        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);

        if (cached) return cached;

        if (event.request.mode === "navigate") {
          return caches.match("./index.html");
        }

        return new Response("Offline", {
          status: 503
        });
      })
  );
});
