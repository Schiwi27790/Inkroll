// Chapter API + image proxy for ItzMangaLoL (MangaDex primary, Comizy fallback).
// Allows browser requests from the app's origins (custom domain, Cloudflare Worker,
// and GitHub Pages) and keeps the Worker-hosted backend working via server-to-server
// calls (no Origin).
const ALLOWED_ORIGINS = new Set([
  "https://itzmangalol.online",
  "https://www.itzmangalol.online",
  "https://itzmangalol.jaysw020.workers.dev",
  "https://schiwi27790.github.io",
]);
// MangaDex asks API clients to identify themselves and include contact info
// so they can be reached before any rate-limit enforcement.
const USER_AGENT = "ItzMangaLoL/1.0 (+https://itzmangalol.online; itzmangalol.official@gmail.com)";
const BROWSER_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const CZ_API_BASE = "https://api.comizy.io";
const CZ_WEB_BASE = "https://comizy.io";
const WC_WEB_BASE = "https://weebcentral.com";
const CZ_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,199}$/i;
const CZ_ID_RE = /^[A-Za-z0-9]{1,24}$/;
const CZ_CHAPTER_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

function corsHeaders(origin) {
  const h = new Headers({ Vary: "Origin" });
  if (origin && ALLOWED_ORIGINS.has(origin)) h.set("Access-Control-Allow-Origin", origin);
  return h;
}

function isCzImageHost(host) {
  return host.endsWith(".cmzcdna.site") || host.endsWith(".cmzcdnb.site");
}

function czImageUrl(raw) {
  try {
    const x = new URL(String(raw || ""));
    if (x.protocol !== "https:" || !isCzImageHost(x.hostname)) return "";
    return x.href;
  } catch (e) {
    return "";
  }
}

function jsonResponse(data, status, cors, extra) {
  const h = cors;
  h.set("Content-Type", "application/json; charset=utf-8");
  h.set("Cache-Control", "no-store");
  if (extra) for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(JSON.stringify(data), { status, headers: h });
}

function extractNextData(html) {
  const marker = 'id="__NEXT_DATA__"';
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const start = html.indexOf(">", i);
  const end = html.indexOf("</script>", start);
  if (start < 0 || end < 0) return null;
  try {
    return JSON.parse(html.slice(start + 1, end));
  } catch (e) {
    return null;
  }
}

function extractWeebCentralSearch(html) {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*href=["'](?:https?:\/\/weebcentral\.com)?\/series\/([A-Za-z0-9]{10,40})\/([^"'?#]+)[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) && out.length < 20) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const title = String(m[3] || "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim() || decodeURIComponent(m[2].replace(/-/g, " "));
    if (title) out.push({ id: m[1], title: title.slice(0, 160), url: WC_WEB_BASE + "/series/" + m[1] });
  }
  return out;
}

export async function handleProxy(req) {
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
    const image = async (url, headers) => {
      const r = await fetch(url, { headers: headers || UA });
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
      const mdHost = imgHost.endsWith(".mangadex.network") || imgHost.endsWith(".mangadex.org");
      const czHost = isCzImageHost(imgHost) || imgHost === "rx.comizy.io";
      if (t.protocol !== "https:" || (!mdHost && !czHost)) {
        return new Response("bad host", { status: 400, headers: cors });
      }
      if (czHost) {
        return image(t.href, {
          "User-Agent": BROWSER_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Referer": "https://comizy.io/",
        });
      }
      return image(t.href, UA);
    }

    // ---- Comizy (fallback chapter source) ----
    if (u.pathname === "/cz/pages") {
      const m = u.searchParams.get("m") || "";
      const c = u.searchParams.get("c") || "";
      if (!CZ_SLUG_RE.test(m) || !CZ_SLUG_RE.test(c) || m.includes("..") || c.includes("..")) {
        return jsonResponse({ ok: false, error: "bad chapter" }, 400, cors);
      }
      try {
        const res = await fetch(`${CZ_WEB_BASE}/${m}/${c}`, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://comizy.io/",
          },
        });
        if (!res.ok) {
          return jsonResponse({ ok: false, error: "Comizy chapter returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        }
        const html = await res.text();
        const nd = extractNextData(html);
        const ic = nd && nd.props && nd.props.pageProps && nd.props.pageProps.initialChapter;
        if (!ic || typeof ic !== "object") {
          return jsonResponse({ ok: false, error: "No pages found for this chapter" }, 502, cors);
        }
        const rawList = Array.isArray(ic.images) && ic.images.length
          ? ic.images
          : (Array.isArray(ic.pages) ? ic.pages.map((p) => p && p.url) : []);
        const pages = [];
        for (const raw of rawList) {
          const url = czImageUrl(raw);
          if (url) pages.push(url);
        }
        if (!pages.length) {
          return jsonResponse({ ok: false, error: "No pages found for this chapter" }, 502, cors);
        }
        return jsonResponse({
          ok: true,
          id: String(ic.id || "").slice(0, 64),
          name: String(ic.name || "").slice(0, 160),
          number: Number.isFinite(Number(ic.number)) ? Number(ic.number) : null,
          updatedAt: String(ic.updated_at || "").slice(0, 40),
          pages,
        }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comizy unreachable" }, 502, cors);
      }
    }

    if (u.pathname.startsWith("/cz/")) {
      // Allow only the specific read-only API endpoints the app needs.
      let target = "";
      const searchM = u.pathname.match(/^\/cz\/titles\/search\/?$/);
      const slugM = u.pathname.match(/^\/cz\/titles\/by-slug\/([^/]+)\/?$/);
      const chaptersM = u.pathname.match(/^\/cz\/titles\/([^/]+)\/chapters\/?$/);
      if (searchM) {
        const sp = new URLSearchParams();
        const q = u.searchParams.get("q");
        if (q != null) sp.set("q", q.slice(0, 160));
        const limit = Number(u.searchParams.get("limit"));
        if (Number.isFinite(limit) && limit > 0) sp.set("limit", String(Math.min(30, Math.trunc(limit))));
        const page = Number(u.searchParams.get("page"));
        if (Number.isFinite(page) && page > 0) sp.set("page", String(Math.min(50, Math.trunc(page))));
        target = `${CZ_API_BASE}/titles/search?${sp.toString()}`;
      } else if (slugM && CZ_SLUG_RE.test(slugM[1]) && !slugM[1].includes("..")) {
        target = `${CZ_API_BASE}/titles/by-slug/${encodeURIComponent(slugM[1])}?include=details`;
      } else if (chaptersM && CZ_ID_RE.test(chaptersM[1])) {
        const cv = (u.searchParams.get("cv") || "").replace(/\D/g, "").slice(0, 20);
        target = `${CZ_API_BASE}/titles/${encodeURIComponent(chaptersM[1])}/chapters${cv ? "?cv=" + cv : ""}`;
      } else {
        return jsonResponse({ error: "not found" }, 404, cors);
      }
      try {
        const res = await fetch(target, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "application/json, text/plain, */*",
            "Origin": "https://comizy.io",
            "Referer": "https://comizy.io/",
          },
        });
        const h = corsHeaders(origin);
        h.set("Content-Type", res.headers.get("Content-Type") || "application/json; charset=utf-8");
        h.set("Cache-Control", "no-store");
        return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: h });
      } catch (e) {
        return jsonResponse({ error: "Comizy unreachable" }, 502, cors);
      }
    }

    // ---- WeebCentral search + RSS (read-only, server-side proxy) ----
    if (u.pathname === "/wc/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = WC_WEB_BASE + "/search/data?text=" + encodeURIComponent(q) + "&limit=12&offset=0";
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,*/*", "Referer": WC_WEB_BASE + "/" } });
        if (!res.ok) return jsonResponse({ ok: false, error: "WeebCentral search returned " + res.status }, 502, cors);
        return jsonResponse({ ok: true, items: extractWeebCentralSearch(await res.text()) }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "WeebCentral unavailable" }, 502, cors);
      }
    }
    const wcRss = u.pathname.match(/^\/wc\/series\/([A-Za-z0-9]{10,40})\/rss\/?$/);
    if (wcRss) {
      try {
        const res = await fetch(WC_WEB_BASE + "/series/" + wcRss[1] + "/rss", {
          headers: { "User-Agent": BROWSER_UA, "Accept": "application/rss+xml,application/xml,text/xml,*/*", "Referer": WC_WEB_BASE + "/" }
        });
        const h = corsHeaders(origin);
        h.set("Content-Type", res.headers.get("Content-Type") || "application/rss+xml; charset=utf-8");
        h.set("Cache-Control", "public, max-age=180");
        return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: h });
      } catch (e) {
        return jsonResponse({ ok: false, error: "WeebCentral RSS unavailable" }, 502, cors);
      }
    }


    // ---- Experimental read-only WordPress manga catalogs (Aqua + Madara) ----
    if (u.pathname === "/catalog/search" || u.pathname === "/catalog/series") {
      const source = String(u.searchParams.get("source") || "").toLowerCase();
      const hosts = { aqua: "aquamanga.io", madara: "madarascans.net" };
      const host = hosts[source];
      if (!host) return jsonResponse({ ok: false, error: "unknown catalog" }, 400, cors);
      let target = "";
      if (u.pathname === "/catalog/search") {
        const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
        if (q.length < 2) return jsonResponse({ ok: true, html: "" }, 200, cors);
        target = "https://" + host + "/?s=" + encodeURIComponent(q);
      } else {
        let supplied;
        try { supplied = new URL(String(u.searchParams.get("url") || "")); } catch { supplied = null; }
        if (!supplied || supplied.protocol !== "https:" || supplied.hostname !== host || !/^\/(?:series|manga)\/[A-Za-z0-9%._~-]+\/?$/.test(supplied.pathname)) {
          return jsonResponse({ ok: false, error: "invalid series URL" }, 400, cors);
        }
        target = supplied.href;
      }
      try {
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,*/*", "Referer": "https://" + host + "/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "catalog returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const html = (await res.text()).slice(0, 1800000);
        return jsonResponse({ ok: true, html }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "catalog unavailable" }, 502, cors);
      }
    }

    // ---- Comix.li title-page proxy (read-only chapter catalog) ----
    const comixTitle = u.pathname.match(/^\/comix\/title\/([a-z0-9-]{3,160})\/?$/i);
    if (comixTitle) {
      const slug = comixTitle[1];
      try {
        const res = await fetch("https://comix.li/title/" + encodeURIComponent(slug), {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,*/*",
            "Referer": "https://comix.li/",
          },
          signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.li returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const html = (await res.text()).slice(0, 2200000);
        return jsonResponse({ ok: true, html }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.li unavailable" }, 502, cors);
      }
    }

    // ---- MangaDex API passthrough ----
    // At-home requests can be transiently rate-limited or fail at the edge.
    // Retry transient responses before returning them to the reader.
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await fetch("https://api.mangadex.org" + u.pathname + u.search, {
          headers: { ...UA, "Accept": "application/json", "Referer": "https://mangadex.org/" },
          signal: AbortSignal.timeout(20000),
        });
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
          continue;
        }
        break;
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
    const h = new Headers(res.headers);
    h.delete("access-control-allow-origin");
    h.delete("access-control-allow-credentials");
    h.set("Vary", "Origin");
    if (allowed) h.set("Access-Control-Allow-Origin", origin);
    return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: h });
}

export default {
  async fetch(req) {
    return handleProxy(req);
  },
};
