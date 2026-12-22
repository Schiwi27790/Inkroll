// Minimal service worker for ItzMangaLoL (v2026-12-22-b).
// It only exists so the site meets PWA installability criteria; it never caches
// or overrides network requests, so chapter updates are always fresh.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
