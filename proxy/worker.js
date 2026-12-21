// MangaDex API + image proxy for ItzMangaLoL.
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
      if (t.protocol !== "https:" || (!t.hostname.endsWith(".mangadex.network") && !t.hostname.endsWith(".mangadex.org"))) {
        return new Response("bad host", { status: 400, headers: cors });
      }
      return image(t.href);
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
