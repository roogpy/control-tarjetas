// Offline cache of the app shell. Only the app's own files: no request ever leaves for another site.
const VERSION = "ctl-6dfcc5b294";
const FILES = [
 "./",
 "css/styles.css",
 "fonts/bricolage.woff2",
 "fonts/jetbrains-mono-latin-400-normal.woff2",
 "fonts/jetbrains-mono-latin-500-normal.woff2",
 "fonts/public-sans-latin-400-normal.woff2",
 "fonts/public-sans-latin-500-normal.woff2",
 "fonts/public-sans-latin-600-normal.woff2",
 "icons/apple-touch-icon.png",
 "icons/icon-192.png",
 "icons/icon-512.png",
 "icons/maskable-192.png",
 "icons/maskable-512.png",
 "index.html",
 "js/app.js",
 "js/model.js",
 "js/parser.js",
 "js/pdftext.js",
 "js/store.js",
 "manifest.webmanifest",
 "vendor/pdfjs/pdf.min.mjs",
 "vendor/pdfjs/pdf.worker.min.mjs",
 "vendor/pdfjs/standard_fonts/FoxitDingbats.pfb",
 "vendor/pdfjs/standard_fonts/FoxitFixed.pfb",
 "vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb",
 "vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb",
 "vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb",
 "vendor/pdfjs/standard_fonts/FoxitSerif.pfb",
 "vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb",
 "vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb",
 "vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb",
 "vendor/pdfjs/standard_fonts/FoxitSymbol.pfb",
 "vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf",
 "vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf",
 "vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf",
 "vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf"
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network first: when online the app always runs the published version; the cache is only
// the offline fallback, refreshed on every successful load.
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
