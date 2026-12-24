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
const ASURA_API_BASE = "https://api.asurascans.com";
const ASURA_SEARCH_RE = /^.{2,}$/;
const ASURA_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,199}$/i;
const EZMANGA_API_BASE = "https://vapi.ezmanga.org/api/v1";
const MANGAFREAK_BASE = "https://ww3.mangafreak.me";
const FLAME_BASE = "https://flamecomics.xyz";
const EZMANGA_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

const MAX_JSON_BYTES = 4 * 1024 * 1024;

function exactHostAllowlist(host) {
  return url => url.protocol === "https:" && url.hostname === host;
}

async function fetchUpstream(target, init, { allowUrl }) {
  if (!allowUrl(new URL(target))) throw new Error("blocked host");
  const res = await fetch(target, { ...init, redirect: "manual" });
  if (!res.ok) console.log("upstream " + res.status + " " + target);
  return res;
}

function contentTypeBase(res) {
  return String(res.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
}

async function readBytesLimited(res, max) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > max) throw new Error("response too large");
  return new TextDecoder().decode(buf);
}

function corsHeaders(origin) {
  const h = new Headers({ Vary: "Origin" });
  if (origin && ALLOWED_ORIGINS.has(origin)) h.set("Access-Control-Allow-Origin", origin);
  return h;
}

function isCzImageHost(host) {
  return host.endsWith(".cmzcdna.site") || host.endsWith(".cmzcdnb.site");
}

function isAllowedImageHost(host) {
  return host === "cdn.asurascans.com" || isCzImageHost(host);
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


const MARI_BASE = "https://marimanhwa.com";
const MARI_TYPES = new Set(["manhwa", "manga", "manhua"]);
const MARI_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,180}$/;
const MARI_ADULT_RE = /\+\s?18\b|\b18\s?\+|[?&;]tags=259\b/;

function mariUrl(raw) {
  try {
    const url = new URL(htmlDecode(raw), MARI_BASE);
    return url.protocol === "https:" && url.hostname === "marimanhwa.com" ? url : null;
  } catch (e) { return null; }
}
function mariImage(raw) {
  if (!raw) return "";
  try {
    const url = new URL(htmlDecode(raw), MARI_BASE);
    return url.protocol === "https:" && url.hostname === "s2.cdnrxd.xyz" ? url.href : "";
  } catch (e) { return ""; }
}
function mariAttr(tag, name) {
  const m = String(tag).match(new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", "i"));
  return m ? (m[1] ?? m[2]) : "";
}
function mariImgOf(html) {
  const tag = (String(html).match(/<img\b[^>]*>/i) || [""])[0];
  return { alt: cleanLatestText(mariAttr(tag, "alt"), 200), src: mariImage(mariAttr(tag, "data-src") || mariAttr(tag, "src")) };
}
const mariStripAlt = v => v.replace(/^(?:(?:manga|manhwa|manhua)\s+)?cover\s+(?:of|for)\s+/i, "");

// Series cards are the anchors pointing at /{type}/{slug}. Adult-marked cards are dropped.
export function extractMariCatalog(html) {
  const source = String(html || "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const anchors = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(source))) {
    const url = mariUrl(mariAttr(m[1], "href"));
    const parts = url && url.pathname.replace(/\/$/, "").split("/");
    if (!parts || parts.length !== 3 || !MARI_TYPES.has(parts[1]) || !MARI_SLUG_RE.test(parts[2])) continue;
    anchors.push({ start: m.index, end: re.lastIndex, attrs: m[1], inner: m[2], type: parts[1], slug: parts[2] });
  }
  const cards = new Map();
  anchors.forEach((a, i) => {
    const key = a.type + "/" + a.slug;
    const card = cards.get(key) || { type: a.type, slug: a.slug, title: "", cover: "", adult: false };
    const next = anchors.slice(i + 1).find(x => x.type + "/" + x.slug !== key);
    // The adult badge may sit just outside the link, so scan up to the next card.
    const around = source.slice(a.start, next ? next.start : Math.min(source.length, a.end + 600));
    if (MARI_ADULT_RE.test(around)) card.adult = true;
    const img = mariImgOf(a.inner);
    const heading = a.inner.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const title = (heading && cleanLatestText(heading[1], 180)) || mariStripAlt(img.alt) ||
      cleanLatestText(mariAttr(a.attrs, "title"), 180) || (/</.test(a.inner) ? "" : cleanLatestText(a.inner, 180));
    if (title.length > 1 && !/^(read more|details|view all|start reading)$/i.test(title)) card.title = card.title || title;
    card.cover = card.cover || img.src;
    cards.set(key, card);
  });
  return [...cards.values()].filter(c => c.title && !c.adult).slice(0, 30)
    .map(c => ({ title: c.title, type: c.type, slug: c.slug, cover: c.cover, url: MARI_BASE + "/" + c.type + "/" + c.slug }));
}

export function extractMariSeries(html, type, slug) {
  const source = String(html || "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const h1 = source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const head = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = (h1 && cleanLatestText(h1[1], 180)) ||
    (head ? cleanLatestText(head[1], 200).replace(/\s*[-|–]\s*Read\b.*$/i, "") : "");
  const meta = (source.match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i) || [""])[0];
  const coverTag = (source.match(/<img\b[^>]*alt=["'][^"']*cover of[^>]*>/i) || [""])[0];
  const cover = mariImage(mariAttr(meta, "content")) || mariImgOf(coverTag).src;
  const base = "/" + type + "/" + slug + "/read/";
  const seen = new Set(), chapters = [];
  const re = /<a\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(source)) && chapters.length < 2000) {
    const url = mariUrl(mariAttr(m[1], "href"));
    if (!url || !url.pathname.startsWith(base)) continue;
    const number = url.pathname.slice(base.length).replace(/\/$/, "");
    if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(number) || seen.has(number)) continue;
    seen.add(number);
    chapters.push({ number, url: MARI_BASE + base + number });
  }
  chapters.sort((a, b) => Number(b.number) - Number(a.number));
  return { title, type, slug, cover, url: MARI_BASE + "/" + type + "/" + slug, chapters, adult: MARI_ADULT_RE.test(source) };
}

async function mariFetch(target) {
  const res = await fetchUpstream(target, {
    headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml" },
    signal: AbortSignal.timeout(10000),
  }, { allowUrl: exactHostAllowlist("marimanhwa.com") });
  if (!res.ok) { const err = new Error("MariManhwa returned " + res.status); err.status = res.status; throw err; }
  return readBytesLimited(res, 3000000);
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

function extractMangaFreakSearch(html) {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*href=["']([^"'#?]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) && out.length < 20) {
    let url;
    try { url = new URL(htmlDecode(m[1]), MANGAFREAK_BASE); } catch (e) { continue; }
    if (url.hostname !== "ww3.mangafreak.me" || !/^\/(?:Manga|manga)\//.test(url.pathname)) continue;
    const slug = url.pathname.split("/").filter(Boolean).pop() || "";
    if (!/^[a-z0-9_-]{1,160}$/i.test(slug) || seen.has(slug)) continue;
    const title = cleanLatestText(m[2], 160);
    if (!title) continue;
    seen.add(slug);
    out.push({ slug, title, path: url.pathname, url: url.href });
  }
  return out;
}
function extractMangaFreakChapters(html) {
  const out = [], seen = new Set();
  const re = /<a\b[^>]*href=["']([^"'#?]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ""))) && out.length < 500) {
    let url;
    try { url = new URL(htmlDecode(m[1]), MANGAFREAK_BASE); } catch (e) { continue; }
    if (url.hostname !== "ww3.mangafreak.me" || url.protocol !== "https:") continue;
    const id = url.pathname.split("/").filter(Boolean).pop() || "";
    if (!/^[a-z0-9_-]{1,97}$/i.test(id) || seen.has(id)) continue;
    const name = cleanLatestText(m[2], 120);
    const rawNumber = (name.match(/(?:chapter|ch\.?|episode)\s*#?\s*([0-9]+(?:\.[0-9]+|[a-i]+)?)/i) || [])[1] || "";
    if (!rawNumber) continue;
    const numberMatch = rawNumber.match(/^([0-9]+)(?:\.([0-9]+)|([a-i]+))?$/i);
    let number = rawNumber;
    if (numberMatch && numberMatch[3]) {
      const fraction = numberMatch[3].toLowerCase().split("").map(ch => ch.charCodeAt(0) - 96).join("");
      number = String(Number(numberMatch[1]) + Number("0." + fraction));
    }
    seen.add(id);
    const title = name.replace(/^(?:chapter|ch\.?|episode)\s*#?\s*[0-9]+(?:\.[0-9]+|[a-i]+)?\s*[-:–]?\s*/i, "").slice(0, 120);
    out.push({ id, number, displayNumber: rawNumber, title, url: url.href });
  }
  return out;
}
async function fetchFlameJson(path) {
  const home = await fetchUpstream(FLAME_BASE + "/", { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html" } }, { allowUrl: exactHostAllowlist("flamecomics.xyz") });
  if (!home.ok) throw new Error("Flame Comics homepage unavailable");
  const nd = extractNextData(await readBytesLimited(home, 2200000));
  const buildId = nd && nd.buildId;
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(String(buildId || ""))) throw new Error("Flame Comics build id unavailable");
  const target = FLAME_BASE + "/_next/data/" + encodeURIComponent(buildId) + "/" + path.replace(/^\/+/, "");
  const res = await fetchUpstream(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "application/json", "Referer": FLAME_BASE + "/" } }, { allowUrl: exactHostAllowlist("flamecomics.xyz") });
  if (!res.ok || contentTypeBase(res) !== "application/json") throw new Error("Flame Comics data unavailable");
  return JSON.parse(await readBytesLimited(res, MAX_JSON_BYTES));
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

const LATEST_MAX_PAGE = 100;
function htmlDecode(value) {
  return String(value ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const n = parseInt(h, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&#(\d+);/g, (_, n) => {
      const v = Number(n);
      return Number.isFinite(v) && v > 0 && v <= 0x10ffff ? String.fromCodePoint(v) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}
function cleanLatestText(value, max = 160) {
  return htmlDecode(String(value ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, max);
}
function normalizeIsoDate(value) {
  const t = Date.parse(String(value ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
}
function cleanChapterLabel(value, max = 24) {
  const s = cleanLatestText(value, 80);
  const m = s.match(/^(?:chapter|ch\.?|episode|ep\.?)\s*#?\s*(.+)$/i);
  return (m ? m[1] : s).replace(/\s+/g, " ").trim().slice(0, max);
}
function latestRequestedPage(raw) {
  const n = Number.parseInt(String(raw ?? "1"), 10);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 1;
}
function safeHttpsImage(raw, allowHost) {
  try {
    const x = new URL(String(raw ?? ""));
    if (x.protocol !== "https:" || !allowHost(x.hostname)) return "";
    return x.href;
  } catch (e) {
    return "";
  }
}
function extractComizyLatest(html) {
  const nd = extractNextData(String(html || ""));
  const pp = nd && nd.props && nd.props.pageProps;
  if (!pp || typeof pp !== "object") return { ok: false, items: [], hasMore: false };
  const rawItems = Array.isArray(pp.items) ? pp.items : [];
  const out = [], seen = new Set();
  for (const it of rawItems) {
    if (!it || typeof it !== "object" || out.length >= 30) continue;
    let slug = String(it.slug || "").trim();
    if (!slug && typeof it.url === "string") slug = it.url.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "");
    if (!/^[a-z0-9][a-z0-9-]{0,119}$/i.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    const chapters = Array.isArray(it.latestChapters) ? it.latestChapters.filter((c) => c && typeof c === "object") : [];
    let best = null, bestMs = -Infinity;
    for (const c of chapters) {
      const ms = Date.parse(String(c.date || c.updated_at || c.updatedAt || ""));
      if (!best || (Number.isFinite(ms) && ms > bestMs)) {
        best = c;
        if (Number.isFinite(ms)) bestMs = ms;
      }
    }
    const title = cleanLatestText(it.name || slug.replace(/-/g, " "), 160) || slug.replace(/-/g, " ");
    const cover = safeHttpsImage(it.cover, (host) => isCzImageHost(host) || host === "rx.comizy.io");
    const chapter = cleanChapterLabel(best && best.name, 24);
    const at = normalizeIsoDate((best && best.date) || it.updatedAt || "");
    out.push({ slug, title, cover, chapter, at });
  }
  const pag = pp.pagination;
  let hasMore = rawItems.length >= 24;
  if (pag && typeof pag.has_next === "boolean") hasMore = pag.has_next;
  return { ok: true, items: out, hasMore };
}
function extractWeebCentralLatest(html) {
  const articles = String(html || "").match(/<article\b[\s\S]*?<\/article>/gi) || [];
  const out = [], seenSeries = new Set();
  for (const art of articles) {
    if (out.length >= 40) break;
    const seriesHref = (art.match(/\bhref=["']([^"']*\/series\/[A-Za-z0-9]{10,40}(?:\/[^"'?#]*)?)["']/i) || [])[1] || "";
    const sm = seriesHref.match(/\/series\/([A-Za-z0-9]{10,40})(?:\/([^"'?#]+))?/);
    if (!sm) continue;
    const seriesId = sm[1];
    if (seenSeries.has(seriesId)) continue;
    seenSeries.add(seriesId);
    const chapterHref = (art.match(/\bhref=["']([^"']*\/chapters\/[A-Za-z0-9]{10,40})["']/i) || [])[1] || "";
    const cm = chapterHref.match(/\/chapters\/([A-Za-z0-9]{10,40})/);
    const tip = (art.match(/\bdata-tip=["']([^"']*)["']/i) || [])[1] || "";
    const titleNode = (art.match(/<div\b[^>]*class=["'][^"']*truncate[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || "";
    let slugTitle = "";
    if (sm[2]) {
      try { slugTitle = decodeURIComponent(sm[2]).replace(/-/g, " "); } catch (e) { slugTitle = sm[2].replace(/-/g, " "); }
    }
    const title = cleanLatestText(tip, 160) || cleanLatestText(titleNode, 160) || cleanLatestText(slugTitle, 160) || seriesId;
    const tagM = art.match(/<span\b[^>]*>\s*((?:Chapter|Ch\.?|Episode|Ep\.?)\s*[^<]{1,60})\s*<\/span>/i);
    const labelM = tagM ? null : cleanLatestText(art, 800).match(/(?:Chapter|Ch\.?|Episode|Ep\.?)\s*#?\s*[0-9]+(?:\.[0-9]+)?/i);
    const chapter = cleanChapterLabel(tagM ? tagM[1] : (labelM ? labelM[0] : ""), 24);
    const timeM = art.match(/<time\b[^>]*\bdatetime=["']([^"']+)["']/i);
    const at = normalizeIsoDate(timeM && timeM[1]);
    const imgM = art.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = safeHttpsImage(imgM && htmlDecode(imgM[1]), (host) => host === "temp.compsci88.com");
    const url = cm ? WC_WEB_BASE + "/chapters/" + cm[1] : WC_WEB_BASE + "/series/" + seriesId;
    out.push({ seriesId, title, cover, chapter, at, url, seriesUrl: WC_WEB_BASE + "/series/" + seriesId });
  }
  return out;
}

function extractDynastyLatest(html) {
  const nd = extractNextData(String(html || ""));
  const pp = nd && nd.props && nd.props.pageProps;
  if (!pp || typeof pp !== "object") return { ok: false, items: [], hasMore: false };
  const rawItems = Array.isArray(pp.items) ? pp.items : [];
  const out = [], seen = new Set();
  for (const it of rawItems) {
    if (!it || typeof it !== "object" || out.length >= 30) continue;
    let slug = String(it.slug || "").trim();
    if (!slug && typeof it.url === "string") slug = it.url.split(/[?#]/)[0].replace(/^\/+|\/+$/g, "");
    if (!/^[a-z0-9][a-z0-9-]{0,119}$/i.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    const title = cleanLatestText(it.name || slug.replace(/-/g, " "), 160) || slug.replace(/-/g, " ");
    const chapter = cleanChapterLabel(it.lastChapter || it.chapter || "", 24);
    const at = normalizeIsoDate(it.updatedAt || it.lastUpdated || "");
    const cover = safeHttpsImage(it.cover, (host) => host.includes("dynasty"));
    out.push({ slug, title, cover, chapter, at });
  }
  const pag = pp.pagination;
  let hasMore = rawItems.length >= 24;
  if (pag && typeof pag.has_next === "boolean") hasMore = pag.has_next;
  return { ok: true, items: out, hasMore };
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
      const wcHost = imgHost === "temp.compsci88.com";
      if (t.protocol !== "https:" || (!mdHost && !czHost && !wcHost)) {
        return new Response("bad host", { status: 400, headers: cors });
      }
      if (czHost) {
        return image(t.href, {
          "User-Agent": BROWSER_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Referer": "https://comizy.io/",
        });
      }
      if (imgHost === "cdn.asurascans.com") {
        return image(t.href, {
          "User-Agent": BROWSER_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Referer": "https://asurascans.com/",
        });
      }
      if (wcHost) {
        return image(t.href, {
          "User-Agent": BROWSER_UA,
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
          "Referer": WC_WEB_BASE + "/",
        });
      }
      return image(t.href, UA);
    }

    // ---- Latest chapter feeds from other supported sources ----
    if (u.pathname === "/latest/comizy") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "comizy", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://comizy.io/latest" + (page > 1 ? "?page=" + page : "");
        const res = await fetch(target, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://comizy.io/",
          },
          signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) {
          return jsonResponse({ ok: false, error: "Comizy latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        }
        const parsed = extractComizyLatest((await res.text()).slice(0, 2200000));
        if (!parsed.ok) return jsonResponse({ ok: false, error: "Comizy latest format changed" }, 502, cors);
        return jsonResponse({
          ok: true,
          source: "comizy",
          page,
          hasMore: parsed.hasMore && page < LATEST_MAX_PAGE,
          items: parsed.items,
        }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comizy latest unreachable" }, 502, cors);
      }
    }
    if (u.pathname === "/dc/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "dynasty", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://dynasty-scans.com/latest" + (page > 1 ? "?page=" + page : "");
        const res = await fetch(target, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://dynasty-scans.com/",
          },
          signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) {
          return jsonResponse({ ok: false, error: "Dynasty latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        }
        const parsed = extractDynastyLatest((await res.text()).slice(0, 2200000));
        if (!parsed.ok) return jsonResponse({ ok: false, error: "Dynasty latest format changed" }, 502, cors);
        return jsonResponse({
          ok: true,
          source: "dynasty",
          page,
          hasMore: parsed.hasMore && page < LATEST_MAX_PAGE,
          items: parsed.items,
        }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Dynasty latest unreachable" }, 502, cors);
      }
    }
    if (u.pathname === "/mc/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "mangakc", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://mangakc.net/latest" + (page > 1 ? "?page=" + page : "");
        const res = await fetch(target, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://mangakc.net/",
          },
          signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) {
          return jsonResponse({ ok: false, error: "MangaKC latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        }
        const items = res.text().match(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://mangakc.net"); } catch { continue; }
          if (u.hostname !== "mangakc.net" || !u.pathname.startsWith("/manga/")) continue;
          const title = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (title) out.push({ title: title.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, source: "mangakc", page, hasMore: items.length > 0 && page < LATEST_MAX_PAGE, items: out }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MangaKC latest unreachable" }, 502, cors);
      }
    }
    if (u.pathname === "/latest/weebcentral") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "weebcentral", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const res = await fetch(WC_WEB_BASE + "/latest-updates/" + page, {
          headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": WC_WEB_BASE + "/",
          },
          signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) {
          return jsonResponse({ ok: false, error: "WeebCentral latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        }
        const items = extractWeebCentralLatest((await res.text()).slice(0, 2200000));
        return jsonResponse({
          ok: true,
          source: "weebcentral",
          page,
          hasMore: items.length > 0 && page < LATEST_MAX_PAGE,
          items,
        }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "WeebCentral latest unreachable" }, 502, cors);
      }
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


    // ---- MariManhwa: romance catalog and series index (chapters are read on the source site) ----
    if (u.pathname === "/mari/romance") {
      const page = Math.max(1, Math.min(400, Math.trunc(Number(u.searchParams.get("page"))) || 1));
      const type = String(u.searchParams.get("type") || "manhwa").toLowerCase();
      if (!MARI_TYPES.has(type)) return jsonResponse({ ok: false, error: "invalid MariManhwa type" }, 400, cors);
      try {
        const html = await mariFetch(MARI_BASE + "/catalog?filters=true&tags=191&types=" + type + (page > 1 ? "&page=" + page : ""));
        const items = extractMariCatalog(html).filter(x => x.type === type);
        const hasMore = new RegExp("[?&;]page=" + (page + 1) + "(?!\\d)").test(html);
        if (!items.length && !hasMore) return jsonResponse({ ok: false, error: "No MariManhwa entries found" }, 502, cors);
        return jsonResponse({ ok: true, source: "marimanhwa", page, type, items, hasMore }, 200, cors, { "Cache-Control": "public, max-age=180" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MariManhwa catalog unavailable" }, 502, cors);
      }
    }

    if (u.pathname === "/mari/series") {
      const type = String(u.searchParams.get("type") || "");
      const slug = String(u.searchParams.get("slug") || "");
      if (!MARI_TYPES.has(type) || !MARI_SLUG_RE.test(slug)) return jsonResponse({ ok: false, error: "bad series" }, 400, cors);
      try {
        const series = extractMariSeries(await mariFetch(MARI_BASE + "/" + type + "/" + slug), type, slug);
        if (series.adult) return jsonResponse({ ok: false, error: "This series is marked 18+" }, 403, cors);
        if (!series.title) return jsonResponse({ ok: false, error: "MariManhwa series could not be read" }, 502, cors);
        delete series.adult;
        return jsonResponse({ ok: true, series }, 200, cors, { "Cache-Control": "public, max-age=180" });
      } catch (e) {
        const gone = e && e.status === 404;
        return jsonResponse({ ok: false, error: gone ? "Series not found on MariManhwa" : "MariManhwa series unavailable" }, gone ? 404 : 502, cors);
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
    // ---- MangaFreak catalog (read-only HTML parser) ----
    if (u.pathname === "/mangafreak/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const res = await fetchUpstream(MANGAFREAK_BASE + "/Find/" + encodeURIComponent(q), { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html", "Referer": MANGAFREAK_BASE + "/" } }, { allowUrl: exactHostAllowlist("ww3.mangafreak.me") });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaFreak search returned " + res.status }, 502, cors);
        return jsonResponse({ ok: true, items: extractMangaFreakSearch(await readBytesLimited(res, 2200000)) }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) { return jsonResponse({ ok: false, error: "MangaFreak search unavailable" }, 502, cors); }
    }
    if (u.pathname === "/mangafreak/series") {
      const path = String(u.searchParams.get("path") || "");
      if (!/^\/(?:Manga|manga)\/[a-z0-9_/-]{1,220}\/?$/i.test(path) || path.includes("..")) return jsonResponse({ ok: false, error: "invalid MangaFreak path" }, 400, cors);
      try {
        const res = await fetchUpstream(MANGAFREAK_BASE + path, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html", "Referer": MANGAFREAK_BASE + "/" } }, { allowUrl: exactHostAllowlist("ww3.mangafreak.me") });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaFreak series returned " + res.status }, 502, cors);
        const html = await readBytesLimited(res, 3000000);
        const title = cleanLatestText((html.match(/<div[^>]*class=["'][^"']*manga_series_data[^"']*["'][^>]*>[\s\S]*?<h5[^>]*>([\s\S]*?)<\/h5>/i) || [])[1] || "", 160);
        return jsonResponse({ ok: true, title, chapters: extractMangaFreakChapters(html) }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) { return jsonResponse({ ok: false, error: "MangaFreak series unavailable" }, 502, cors); }
    }
    // ---- Flame Comics catalog (read-only Next.js data) ----
    if (u.pathname === "/flame/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120).toLowerCase().replace(/[^a-z0-9 ]/g, "");
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const data = await fetchFlameJson("browse.json");
        const rows = data && data.pageProps && Array.isArray(data.pageProps.series) ? data.pageProps.series : [];
        const items = rows.filter(x => String(x && x.title || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").includes(q)).slice(0, 20).map(x => ({ id: String(x.series_id || ""), title: cleanLatestText(x.title, 160) })).filter(x => /^\d{1,12}$/.test(x.id) && x.title);
        return jsonResponse({ ok: true, items }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) { return jsonResponse({ ok: false, error: "Flame Comics search unavailable" }, 502, cors); }
    }
    if (/^\/flame\/series\/\d{1,12}\/chapters$/.test(u.pathname)) {
      const id = u.pathname.split("/")[3];
      try {
        const data = await fetchFlameJson("series/" + id + ".json?id=" + id);
        const props = data && data.pageProps || {};
        const rows = Array.isArray(props.chapters) ? props.chapters : [];
        const items = rows.slice(0, 500).map(x => ({ token: String(x.token || ""), number: String(x.chapter ?? ""), title: cleanLatestText(x.title || "", 120), releaseDate: Number(x.release_date || 0), seriesId: id })).filter(x => /^[a-zA-Z0-9_-]{1,97}$/.test(x.token) && /^\d+(?:\.\d+)?$/.test(x.number));
        return jsonResponse({ ok: true, items }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) { return jsonResponse({ ok: false, error: "Flame Comics chapters unavailable" }, 502, cors); }
    }
    // ---- EZManga JSON API (read-only proxy) ----
    if (u.pathname === "/ezmanga/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = EZMANGA_API_BASE + "/series/search?page=1&perPage=20&q=" + encodeURIComponent(q);
        const res = await fetchUpstream(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "application/json", "Referer": "https://ezmanga.org/" } }, { allowUrl: exactHostAllowlist("vapi.ezmanga.org") });
        const ct = contentTypeBase(res);
        if (!res.ok || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "EZManga search returned " + res.status }, 502, cors);
        }
        const data = JSON.parse(await readBytesLimited(res, MAX_JSON_BYTES));
        return jsonResponse({ ok: true, items: data && Array.isArray(data.data) ? data.data.slice(0, 20) : [] }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "EZManga search unreachable" }, 502, cors);
      }
    }
    if (/^\/ezmanga\/series\/[^/]+\/chapters$/.test(u.pathname)) {
      const slug = u.pathname.split("/").filter(Boolean)[2] || "";
      const page = Math.max(1, Math.min(50, Number(u.searchParams.get("page") || 1) || 1));
      if (!EZMANGA_SLUG_RE.test(slug)) return jsonResponse({ ok: false, error: "invalid EZManga series slug" }, 400, cors);
      try {
        const target = EZMANGA_API_BASE + "/series/" + encodeURIComponent(slug) + "/chapters?page=" + page + "&perPage=100&sort=asc";
        const res = await fetchUpstream(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "application/json", "Referer": "https://ezmanga.org/" } }, { allowUrl: exactHostAllowlist("vapi.ezmanga.org") });
        const ct = contentTypeBase(res);
        if (!res.ok || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "EZManga chapters returned " + res.status }, 502, cors);
        }
        const data = JSON.parse(await readBytesLimited(res, MAX_JSON_BYTES));
        return jsonResponse({ ok: true, data: data && Array.isArray(data.data) ? data.data.slice(0, 100) : [], current: Number(data && data.current || page), totalPages: Math.max(1, Math.min(50, Number(data && data.totalPages || 1))) }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "EZManga chapters unreachable" }, 502, cors);
      }
    }
    // ---- Asura Scans JSON API (read-only proxy) ----
    if (u.pathname === "/asura/search") {
      const q = String(u.searchParams.get("q") || "").trim();
      if (!q || !ASURA_SEARCH_RE.test(q)) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = ASURA_API_BASE + "/api/series?offset=0&limit=12&search=" + encodeURIComponent(q);
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura search returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const data = JSON.parse(String(bytes));
        const items = (data && data.data && Array.isArray(data.data)) ? data.data.slice(0, 50) : [];
        return jsonResponse({ ok: true, items }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura search unreachable" }, 502, cors);
      }
    }
    if (u.pathname === "/asura/series") {
      try {
        const limit = Number(u.searchParams.get("limit") || 50);
        const offset = Number(u.searchParams.get("offset") || 0);
        if (limit < 1 || limit > 200) return jsonResponse({ ok: true, items: [], meta: { total: 0, per_page: 0, has_more: false } }, 200, cors);
        if (offset < 0) return jsonResponse({ ok: true, items: [], meta: { total: 0, per_page: 0, has_more: false } }, 200, cors);
        const target = ASURA_API_BASE + "/api/series?limit=" + Math.min(200, Math.max(1, limit)) + "&offset=" + Math.max(0, offset);
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura series returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const data = JSON.parse(String(bytes));
        const items = (data && data.data && Array.isArray(data.data)) ? data.data.slice(0, limit) : [];
        const meta = data && data.meta ? { total: data.meta.total || 0, per_page: data.meta.per_page || limit, has_more: data.meta.has_more !== undefined ? data.meta.has_more : items.length + offset < (data.meta.total || 0) } : { total: 0, per_page: limit, has_more: false };
        return jsonResponse({ ok: true, items, meta }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura series unreachable" }, 502, cors);
      }
    }
    if (/^\/asura\/series\/[^/]+$/.test(u.pathname)) {
      const slug = u.pathname.substring("/asura/series/".length);
      if (!ASURA_SLUG_RE.test(slug)) return jsonResponse({ ok: false, error: "invalid slug" }, 400, cors);
      try {
        const target = ASURA_API_BASE + "/api/series/" + encodeURIComponent(slug);
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura series detail returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const detail = JSON.parse(String(bytes));
        return jsonResponse({ ok: true, detail }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura series detail unreachable" }, 502, cors);
      }
    }
    if (/^\/asura\/series\/[^/]+\/chapters$/.test(u.pathname)) {
      const afterSlug = u.pathname.substring("/asura/series/".length);
      const slashIdx = afterSlug.indexOf("/");
      if (slashIdx < 0) return jsonResponse({ ok: false, error: "invalid chapter lookup" }, 400, cors);
      const slug = afterSlug.slice(0, slashIdx);
      if (!ASURA_SLUG_RE.test(slug)) return jsonResponse({ ok: false, error: "invalid slug" }, 400, cors);
      try {
        const target = ASURA_API_BASE + "/api/series/" + encodeURIComponent(slug) + "/chapters";
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura chapters returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const chapters = JSON.parse(String(bytes));
        const data = (chapters && chapters.data && Array.isArray(chapters.data)) ? chapters.data.slice(0, 2000) : [];
        return jsonResponse({ ok: true, data }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura chapters unreachable" }, 502, cors);
      }
    }
    if (u.pathname.startsWith("/asura/series/") && u.pathname.match(/\/chapters\//)) {
      const afterSlug = u.pathname.substring("/asura/series/".length);
      const parts = afterSlug.split("/");
      if (parts.length < 3) return jsonResponse({ ok: false, error: "invalid chapter lookup" }, 400, cors);
      const slug = parts[0];
      const chapterNum = parts[2];
      if (!ASURA_SLUG_RE.test(slug)) return jsonResponse({ ok: false, error: "invalid slug" }, 400, cors);
      try {
        const target = ASURA_API_BASE + "/api/series/" + encodeURIComponent(slug) + "/chapters/" + chapterNum;
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura chapter detail returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const chapter = JSON.parse(String(bytes));
        return jsonResponse({ ok: true, chapter }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura chapter detail unreachable" }, 502, cors);
      }
    }
    if (u.pathname === "/asura/trending") {
      const limit = Number(u.searchParams.get("limit") || 10);
      if (limit < 1 || limit > 50) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = ASURA_API_BASE + "/api/trending/anything?limit=" + Math.min(50, Math.max(1, limit));
        const res = await fetchUpstream(target, {
          headers: { "User-Agent": USER_AGENT, "Accept": "application/json", "Referer": "https://asurascans.com/" },
        }, { allowUrl: exactHostAllowlist("api.asurascans.com") });
        const ct = contentTypeBase(res);
        if (!ct || ct !== "application/json") {
          try { await res.body.cancel(); } catch (e) {}
          return jsonResponse({ ok: false, error: "Asura trending returned " + ct }, 502, cors);
        }
        const bytes = await readBytesLimited(res, MAX_JSON_BYTES, { strict: true });
        const data = JSON.parse(String(bytes));
        const items = (data && data.data && Array.isArray(data.data)) ? data.data.slice(0, limit) : [];
        return jsonResponse({ ok: true, items }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Asura trending unreachable" }, 502, cors);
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


    // ---- Dynasty Scans catalog (read-only) ----
    if (u.pathname === "/dc/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://dynasty-scans.com/search?keyword=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://dynasty-scans.com/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Dynasty Scans search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://dynasty-scans.com"); } catch { continue; }
          if (u.hostname !== "dynasty-scans.com" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Dynasty Scans unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/dc/series") {
      const url = String(u.searchParams.get("url") || "");
      if (!url || new URL(url).hostname !== "dynasty-scans.com") return jsonResponse({ ok: false, error: "invalid series URL" }, 400, cors);
      try {
        const res = await fetch(url, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://dynasty-scans.com/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Dynasty Scans series returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const html = (await res.text()).slice(0, 2200000);
        return jsonResponse({ ok: true, html }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Dynasty Scans unavailable" }, 502, cors);
      }
    }
    // ---- MangaKC catalog (read-only) ----
    if (u.pathname === "/mc/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://mangakc.net/search?q=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://mangakc.net/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaKC search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://mangakc.net"); } catch { continue; }
          if (u.hostname !== "mangakc.net" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MangaKC unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/mc/series") {
      const url = String(u.searchParams.get("url") || "");
      if (!url || new URL(url).hostname !== "mangakc.net") return jsonResponse({ ok: false, error: "invalid series URL" }, 400, cors);
      try {
        const res = await fetch(url, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://mangakc.net/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaKC series returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const html = (await res.text()).slice(0, 2200000);
        return jsonResponse({ ok: true, html }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MangaKC unavailable" }, 502, cors);
      }
    }
    // ---- Comix.li title-page proxy (read-only chapter catalog) ----

    // ---- Dynasty Scans search and latest ----
    if (u.pathname === "/cws/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://comix.ws/search?keyword=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.ws/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.ws search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.ws"); } catch { continue; }
          if (u.hostname !== "comix.ws" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.ws unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/cws/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "comixws", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://comix.ws/latest" + (page > 1 ? "?page=" + page : "");
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.ws/" }, signal: AbortSignal.timeout(18000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.ws latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.ws"); } catch { continue; }
          if (u.hostname !== "comix.ws" || !u.pathname.startsWith("/manga/")) continue;
          const title = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (title) out.push({ title: title.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, source: "comixws", page, hasMore: items.length > 0 && page < LATEST_MAX_PAGE, items: out }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.ws latest unreachable" }, 502, cors);
      }
    }
    // ---- MangaKC search and latest ----
    if (u.pathname === "/mc/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://mangakc.net/search?q=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://mangakc.net/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaKC search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://mangakc.net"); } catch { continue; }
          if (u.hostname !== "mangakc.net" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MangaKC unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/mc/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "mangakc", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://mangakc.net/latest" + (page > 1 ? "?page=" + page : "");
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://mangakc.net/" }, signal: AbortSignal.timeout(18000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "MangaKC latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://mangakc.net"); } catch { continue; }
          if (u.hostname !== "mangakc.net" || !u.pathname.startsWith("/manga/")) continue;
          const title = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (title) out.push({ title: title.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, source: "mangakc", page, hasMore: items.length > 0 && page < LATEST_MAX_PAGE, items: out }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "MangaKC latest unreachable" }, 502, cors);
      }
    }
    // ---- Comix.li search and latest ----
    if (u.pathname === "/cli/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://comix.li/search?q=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.li/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.li search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.li"); } catch { continue; }
          if (u.hostname !== "comix.li" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.li unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/cli/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "comixli", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://comix.li/latest-updates/" + page;
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.li/" }, signal: AbortSignal.timeout(18000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.li latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"/g) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.li"); } catch { continue; }
          if (u.hostname !== "comix.li" || !u.pathname.startsWith("/manga/")) continue;
          const title = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (title) out.push({ title: title.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, source: "comixli", page, hasMore: items.length > 0 && page < LATEST_MAX_PAGE, items: out }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.li latest unreachable" }, 502, cors);
      }
    }
    // ---- Comix.st search and latest ----
    if (u.pathname === "/cst/search") {
      const q = String(u.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return jsonResponse({ ok: true, items: [] }, 200, cors);
      try {
        const target = "https://comix.st/search?q=" + encodeURIComponent(q);
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.st/" }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.st search returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.st"); } catch { continue; }
          if (u.hostname !== "comix.st" || !u.pathname.startsWith("/manga/")) continue;
          const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (name) out.push({ title: name.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, items: out }, 200, cors, { "Cache-Control": "public, max-age=300" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.st unavailable" }, 502, cors);
      }
    }
    if (u.pathname === "/cst/latest") {
      const page = latestRequestedPage(u.searchParams.get("page"));
      if (page > LATEST_MAX_PAGE) {
        return jsonResponse({ ok: true, source: "comixst", page, hasMore: false, items: [] }, 200, cors);
      }
      try {
        const target = "https://comix.st/latest-updates/" + page;
        const res = await fetch(target, { headers: { "User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": "https://comix.st/" }, signal: AbortSignal.timeout(18000) });
        if (!res.ok) return jsonResponse({ ok: false, error: "Comix.st latest returned " + res.status }, res.status === 404 ? 404 : 502, cors);
        const items = res.text().match(/<a\b[^>]*href="([^"]*\/manga\/[A-Za-z0-9-]+)"/g) || [];
        const out = [];
        for (const tag of items.slice(0, 20)) {
          const href = tag.match(/href="([^"]+)"/);
          if (!href) continue;
          let u;
          try { u = new URL(href[1], "https://comix.st"); } catch { continue; }
          if (u.hostname !== "comix.st" || !u.pathname.startsWith("/manga/")) continue;
          const title = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
          if (title) out.push({ title: title.slice(0, 160), url: u.href });
        }
        return jsonResponse({ ok: true, source: "comixst", page, hasMore: items.length > 0 && page < LATEST_MAX_PAGE, items: out }, 200, cors, { "Cache-Control": "public, max-age=120" });
      } catch (e) {
        return jsonResponse({ ok: false, error: "Comix.st latest unreachable" }, 502, cors);
      }
    }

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
