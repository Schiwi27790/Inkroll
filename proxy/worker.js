// Chapter API + image proxy for ItzMangaLoL (MangaDex primary, Atsumaru fallback).
// Allows browser requests from the app's origins (custom domain, Cloudflare Worker,
// and GitHub Pages) and keeps the Worker-hosted backend working via server-to-server
// calls (no Origin).
const ALLOWED_ORIGINS = new Set([
  "https://itzmangalol.online",
  "https://www.itzmangalol.online",
  "https://itzmangalol.jaysw020.workers.dev",
  "https://schiwi27790.github.io",
]);
const USER_AGENT = "ItzMangaLoL/1.0";
const BROWSER_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
// Atsumaru API paths the app and backend are allowed to reach through /atsu/*.
const ATSU_API_BASE = "https://atsu.moe/api";
const ATSU_API_PATHS = new Set([
  "/atsu/search/manga",
  "/atsu/search/popular",
  "/atsu/manga/page",
  "/atsu/manga/info",
  "/atsu/manga/allChapters",
  "/atsu/read/chapter",
]);
const ATSU_CDN_HOST = "cdn.atsu.moe";

function corsHeaders(origin) {
  const h = new Headers({ Vary: "Origin" });
  if (origin && ALLOWED_ORIGINS.has(origin)) h.set("Access-Control-Allow-Origin", origin);
  return h;
}

export default {
  async fetch(req) {
    const u = new URL(req.url);
    const origin = req.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.has(origin);
    const cors = corsHeaders(origin);

    if (req.method === "OPTIONS") {
      if (!allowed) return new Response(null, { status: 403, headers: cors });
      const h = corsHeaders(origin);
      h.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      h.set("Access-Control-Allow-Headers", "Accept, Content-Type");
      h.set("Access-Control-Max-Age", "86400");
      return new Response(null, { status: 204, headers: h });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed", { status: 405, headers: cors });
    }

    const UA = { "User-Agent": USER_AGENT };
    const image = async (url) => {
      const r = await fetch(url, { headers: UA });
      const h = corsHeaders(origin);
      h.set("Content-Type", r.headers.get("Content-Type") || "image/jpeg");
      h.set("Cache-Control", "public, max-age=86400");
      return new Response(req.method === "HEAD" ? null : r.body, { status: r.status, headers: h });
    };

    if (u.pathname.startsWith("/covers/")) {
      return image("https://uploads.mangadex.org" + u.pathname);
    }
    if (u.pathname === "/img") {
      const raw = u.searchParams.get("u");
      let t;
      try {
        t = new URL(raw || "");
      } catch (e) {
        return new Response("bad url", { status: 400, headers: cors });
      }
      const imgHost = t.hostname;
      const allowedImg = imgHost.endsWith(".mangadex.network") ||
        imgHost.endsWith(".mangadex.org") ||
        imgHost === ATSU_CDN_HOST;
      if (t.protocol !== "https:" || !allowedImg) {
        return new Response("bad host", { status: 400, headers: cors });
      }
      return image(t.href);
    }
    if (u.pathname === "/__probe") {
      // Temporary egress diagnostics endpoint (removed before final release).
      const probeHosts = new Set([
        "atsu.moe", "cdn.atsu.moe", "api.comick.dev", "weebcentral.com",
        "hot.planeptune.us", "temp.compsci88.com", "asurascans.com",
        "cdn.asurascans.com", "www.mangakakalot.gg", "mangakakalot.gg",
        "mangafire.to", "api.mangadex.org", "graphql.anilist.co",
        "comizy.io", "api.comizy.io", "rx.comizy.io",
        "bx.cmzcdna.site", "bx.cmzcdnb.site",
      ]);
      let t;
      try { t = new URL(u.searchParams.get("u") || ""); } catch (e) { return new Response("bad url", { status: 400, headers: cors }); }
      if (t.protocol !== "https:" || !probeHosts.has(t.hostname)) return new Response("bad host", { status: 400, headers: cors });
      try {
        const probeHeaders = {
          "User-Agent": BROWSER_UA,
          "Accept": u.searchParams.get("accept") || "text/html,application/json,text/plain,*/*",
        };
        const ref = u.searchParams.get("ref");
        if (ref) probeHeaders["Referer"] = ref;
        const r = await fetch(t.href, { headers: probeHeaders });
        const h = corsHeaders(origin);
        h.set("Content-Type", r.headers.get("Content-Type") || "application/octet-stream");
        h.set("X-Probe-Status", String(r.status));
        h.set("X-Probe-Final", r.url.slice(0, 500));
        h.set("X-Probe-Server", r.headers.get("Server") || "");
        h.set("X-Probe-CF-Mitigated", r.headers.get("cf-mitigated") || "");
        h.set("X-Probe-CORP", r.headers.get("cross-origin-resource-policy") || "");
        const max = Number(u.searchParams.get("max") || 0);
        if (max > 0) {
          const text = await r.text();
          return new Response(req.method === "HEAD" ? null : text.slice(0, max), { status: 200, headers: h });
        }
        return new Response(req.method === "HEAD" ? null : r.body, { status: r.status, headers: h });
      } catch (e) {
        return new Response("probe fetch failed: " + String(e && e.message || e), { status: 502, headers: cors });
      }
    }
    if (u.pathname.startsWith("/atsu/")) {
      if (!ATSU_API_PATHS.has(u.pathname)) {
        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
          headers: { ...Object.fromEntries(cors), "Content-Type": "application/json; charset=utf-8" },
        });
      }
      const target = ATSU_API_BASE + u.pathname.slice("/atsu".length) + u.search;
      let res;
      try {
        res = await fetch(target, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://atsu.moe/",
          },
        });
      } catch (e) {
        const h = corsHeaders(origin);
        h.set("Content-Type", "application/json; charset=utf-8");
        return new Response(JSON.stringify({ error: "Atsumaru unreachable" }), { status: 502, headers: h });
      }
      const h = corsHeaders(origin);
      h.set("Content-Type", res.headers.get("Content-Type") || "application/json; charset=utf-8");
      h.set("Cache-Control", "public, max-age=60");
      return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: h });
    }

    const res = await fetch("https://api.mangadex.org" + u.pathname + u.search, { headers: UA });
    const h = new Headers(res.headers);
    h.delete("access-control-allow-origin");
    h.delete("access-control-allow-credentials");
    h.set("Vary", "Origin");
    if (allowed) h.set("Access-Control-Allow-Origin", origin);
    return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: h });
  },
};
