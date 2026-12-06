// Minimal service worker for the SOS page, served at /sos/sw.js so its scope is /sos/.
//
// Chrome only offers a real "Install app" / "Add to Home screen" prompt for a page controlled by a service
// worker with a fetch handler. This one deliberately caches NOTHING: an emergency page must always be the
// live version, and a stale alert button could cost someone their safety.
const SOURCE = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// Pass every request straight to the network. No caching, by design.
self.addEventListener("fetch", (event) => {
  event.respondWith(fetch(event.request));
});
`;

export function GET() {
  return new Response(SOURCE, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/sos/",
      "Cache-Control": "no-cache",
    },
  });
}
