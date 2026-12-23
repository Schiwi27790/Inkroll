// Minimal service worker for ItzMangaLoL (v2026-12-23-a).
// It only exists so the site meets PWA criteria; network requests are never
// intercepted, so chapter updates are always fresh.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
