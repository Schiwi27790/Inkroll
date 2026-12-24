// Frontend regression test: import a reading list, add a new chapter, confirm
// it appears in "New Chapters from Followed/Saved" — for imported titles.
//
// Runs the REAL inline app script from ../index.html inside a vm context with
// browser shims, drives importList() + checkUpdates(), and asserts on the live
// app state (st.fav / st.md / st.upd / updList()).
//
// Run with: npm test   (node --test)

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = path.resolve(__dirname, "../../index.html");

const API_BASE = "https://itzmangalol-api.jaysw020.workers.dev";

// The backend Worker also serves the chapter proxy routes in-process.
function isProxyRequest(u) {
  const pathname = new URL(u).pathname;
  return pathname === "/manga" || pathname.startsWith("/manga/") ||
    pathname === "/chapter" || pathname.startsWith("/chapter/") ||
    pathname.startsWith("/at-home/") ||
    pathname.startsWith("/covers/") || pathname === "/img" ||
    pathname.startsWith("/cz/") || pathname.startsWith("/wc/") ||
    pathname.startsWith("/latest/") ||
    pathname.startsWith("/catalog/") || pathname.startsWith("/comix/") ||
    pathname.startsWith("/asura/") || pathname.startsWith("/ezmanga/") ||
    pathname.startsWith("/mangafreak/") || pathname.startsWith("/flame/");
}

test("reader exposes a validated original-source chapter link", () => {
  const app = extractMainScript();
  const html = readFileSync(INDEX_HTML, "utf8");
  assert.match(html, /id="orig"/, "reader contains the original-source control");
  assert.match(app, /updateOriginalChapterLink\(md,label,chapterHome\(src,cid,c\)\)/, "reader refreshes the source link for each chapter");
  assert.match(app, /getExtFeed\(md\)/, "original links come from the exact chapter's external feed");
  assert.match(app, /noopener,noreferrer/, "external source opens without opener access");
  assert.match(app, /trustedOriginalChapterUrl/, "external destinations pass source-host validation");

  const sandbox = makeSandbox();
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
  const result = vm.runInContext(`({
    allowed: trustedOriginalChapterUrl("https://asuracomic.net/series/example/chapter/101"),
    wwwFlame: trustedOriginalChapterUrl("https://www.flamecomics.xyz/series/1/chapter/101"),
    rejected: trustedOriginalChapterUrl("https://malicious.example/chapter/101"),
    lookalikeSubdomain: trustedOriginalChapterUrl("https://evil.asurascans.com/chapter/101"),
    nonHttps: trustedOriginalChapterUrl("http://asuracomic.net/chapter/101")
  })`, ctx);
  assert.match(result.allowed, /^https:\/\/asuracomic\.net\//, "known Asura domain is accepted");
  assert.match(result.wwwFlame, /^https:\/\/www\.flamecomics\.xyz\//, "www Flame Comics domain is accepted");
  assert.equal(result.rejected, "", "unknown external domains are rejected");
  assert.equal(result.lookalikeSubdomain, "", "unlisted subdomains are rejected");
  assert.equal(result.nonHttps, "", "non-HTTPS source URLs are rejected");
  assert.match(app, /updateOriginalChapterLink\(null,label,chapterHome\("cz",cid,c\)\)/, "Comizy reader links to the Comizy chapter");
  assert.match(app, /updateOriginalChapterLink\(null,curNum\)/, "community reader clears stale source links");
});

test("original chapter link matches the exact chapter and survives rapid navigation", async () => {
  const code = extractMainScript();
  const sandbox = makeSandbox();
  const baseFetch = sandbox.fetch;
  const elCache = new Map();
  // Persistent elements: the reader footer control must be the same node across calls.
  sandbox.document.querySelector = (sel) => {
    const key = "#" + String(sel ?? "").replace(/^#/, "");
    if (!elCache.has(key)) elCache.set(key, makeEl());
    return elCache.get(key);
  };
  sandbox.document.getElementById = (id) => {
    const key = "#" + String(id ?? "");
    if (!elCache.has(key)) elCache.set(key, makeEl());
    return elCache.get(key);
  };
  sandbox.__opened = [];
  sandbox.open = (u) => { sandbox.__opened.push(String(u)); return null; };

  const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

  // Raw MangaDex chapter rows with externalUrl, including hostile candidates.
  const EXT_ROWS = [
    { id: "e100", attributes: { chapter: "100", externalUrl: "https://asuracomic.net/series/solo-leveling/chapter-100" } },
    { id: "e101", attributes: { chapter: "101", externalUrl: "https://asuracomic.net/series/solo-leveling/chapter-101" } },
    { id: "e1005", attributes: { chapter: "100.5", externalUrl: "https://asuracomic.net/series/solo-leveling/chapter-100-5" } },
    { id: "e10", attributes: { chapter: "10", externalUrl: "https://asuracomic.net/series/solo-leveling/chapter-10" } },
    { id: "e102", attributes: { chapter: "102", externalUrl: "https://example.com/chapter-102" } },
    { id: "e104", attributes: { chapter: "104", externalUrl: "https://asuracomic.net.evil.com/chapter-104" } },
    { id: "e105", attributes: { chapter: "105", externalUrl: "https://asuracomic.net@evil.com/chapter-105" } },
    { id: "e103", attributes: { chapter: "103", externalUrl: "javascript:alert(1)" } },
    { id: "e107", attributes: { chapter: "107", externalUrl: "https://asuracomic.net/series/solo-leveling/chapter-107", isUnavailable: true } },
  ];

  let gateArmed = false, releaseFn = null;
  // Per-series external feeds: aggregators and official publishers alike.
  const EXT_FEEDS = {
    "md-x": EXT_ROWS,
    "md-y": [{ id: "m10", attributes: { chapter: "10", externalUrl: "https://ww3.mangafreak.me/Read1_Other_10" } }],
    "md-z": [{ id: "z1", attributes: { chapter: "1", externalUrl: "https://flamecomics.xyz/series/2/abcdef" } }],
    "md-q": [{ id: "q7", attributes: { chapter: "7", externalUrl: "https://ezmanga.org/series/other/7" } }],
    "md-r": [{ id: "r200", attributes: { chapter: "200", externalUrl: "https://mangaplus.shueisha.co.jp/viewer/1031567" } }],
    "md-s": [{ id: "s3", attributes: { chapter: "3", externalUrl: "https://namicomi.com/c/uUSkcupF" } }],
    "md-t": [{ id: "t300", attributes: { chapter: "300", externalUrl: "https://asuracomic.net/series/other/chapter-300" } }],
  };
  // A 700-chapter catalog: the requested chapter sits on the feed's second page.
  const PAG_ROWS = Array.from({ length: 700 }, (_, i) => ({
    id: "p" + (i + 1),
    attributes: { chapter: String(i + 1), externalUrl: "https://mangaplus.shueisha.co.jp/viewer/" + (900001 + i) },
  }));
  sandbox.fetch = async (url, init) => {
    const u = String(url);
    const feedMatch = u.startsWith(API_BASE) ? u.match(/\/manga\/([^/?]+)\/feed/) : null;
    if (feedMatch && u.includes("includeExternalUrl=1")) {
      const mdId = decodeURIComponent(feedMatch[1]);
      if (mdId === "md-pag") {
        const off = Number((u.match(/offset=(\d+)/) || [0, 0])[1]);
        const rows = PAG_ROWS.slice(off, off + 500);
        return json({ data: rows, total: PAG_ROWS.length, limit: 500 });
      }
      const rows = EXT_FEEDS[mdId] || [];
      if (gateArmed) { gateArmed = false; await new Promise((r) => { releaseFn = r; }); }
      return json({ data: rows, total: rows.length, limit: 500 });
    }
    if (u.startsWith(API_BASE) && u.includes("/at-home/server/")) {
      return json({ baseUrl: "https://u.mangadex.network", chapter: { hash: "abc123", data: ["p1.jpg", "p2.jpg"], dataSaver: ["p1.jpg"] } });
    }
    return baseFetch(url, init);
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: "itzmangalol-inline-app.js", timeout: 20000 });
  const run = (snippet) => vm.runInContext(`(async()=>{${snippet}})()`, ctx, { timeout: 20000 });
  const orig = () => elCache.get("#orig");
  const lastOpened = () => sandbox.__opened[sandbox.__opened.length - 1] || "";
  const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  await run(`st.md=st.md||{};st.md["1001"]="md-x";`);

  // Chapter 100 must open the ORIGINAL chapter 100.
  await run(`await updateOriginalChapterLink("md-x","100");`);
  await settle();
  assert.equal(orig().hidden, false, "button appears for a trusted exact URL");
  orig().onclick();
  assert.equal(lastOpened(), "https://asuracomic.net/series/solo-leveling/chapter-100", "ch 100 opens chapter-100, not 101 or the series page");

  // Navigation updates the link.
  await run(`await updateOriginalChapterLink("md-x","101");`);
  await settle();
  orig().onclick();
  assert.equal(lastOpened(), "https://asuracomic.net/series/solo-leveling/chapter-101", "link follows navigation to ch 101");

  // Missing chapter URL hides the button.
  await run(`await updateOriginalChapterLink("md-x","99");`);
  await settle();
  assert.equal(orig().hidden, true, "missing URL hides the button");

  // Decimal chapters match exactly.
  await run(`await updateOriginalChapterLink("md-x","100.5");`);
  await settle();
  orig().onclick();
  assert.equal(lastOpened(), "https://asuracomic.net/series/solo-leveling/chapter-100-5", "100.5 opens 100.5");

  // Malicious, spoofed, and unavailable URLs never surface.
  for (const [label, ch] of [["untrusted host", "102"], ["suffix spoof", "104"], ["userinfo trick", "105"], ["javascript: scheme", "103"], ["unavailable", "107"]]) {
    await run(`await updateOriginalChapterLink("md-x","${ch}");`);
    await settle();
    assert.equal(orig().hidden, true, `button hidden for ${label}`);
    assert.equal(String(orig().textContent || ""), "", `stale label cleared for ${label}`);
  }

  // The feature is series-agnostic: every supported source domain appears,
  // including official publishers (MANGA Plus, NamiComi), not one example series.
  const HOST_CASES = [
    ["md-t", "300", "https://asuracomic.net/series/other/chapter-300", null],
    ["md-y", "10", "https://ww3.mangafreak.me/Read1_Other_10", null],
    ["md-z", "1", "https://flamecomics.xyz/series/2/abcdef", null],
    ["md-q", "7", "https://ezmanga.org/series/other/7", null],
    ["md-r", "200", "https://mangaplus.shueisha.co.jp/viewer/1031567", "MANGA Plus"],
    ["md-s", "3", "https://namicomi.com/c/uUSkcupF", "NamiComi"],
  ];
  for (const [md, ch, url, brand] of HOST_CASES) {
    await run(`rdr={mid:"1001",md:"${md}",src:"md",cid:"c",feed:[],c:{},versions:[],vIdx:0,idx:0,ins:0};`);
    await run(`await updateOriginalChapterLink("${md}","${ch}");`);
    await settle();
    assert.equal(orig().hidden, false, `button appears for ${url}`);
    orig().onclick();
    assert.equal(lastOpened(), url, `exact URL opens for ${url}`);
    if (brand) assert.ok(String(orig().textContent).includes(brand), `label names ${brand}`);
  }

  // Large catalogs: chapter 600 of a 700-chapter series (second feed page).
  await run(`rdr={mid:"1001",md:"md-pag",src:"md",cid:"c",feed:[],c:{},versions:[],vIdx:0,idx:0,ins:0};`);
  await run(`await updateOriginalChapterLink("md-pag","600");`);
  await settle();
  assert.equal(orig().hidden, false, "button appears for chapter 600 of a paginated series");
  orig().onclick();
  assert.equal(lastOpened(), "https://mangaplus.shueisha.co.jp/viewer/900600", "paginated feed resolves the exact chapter");

  // Rapid chapter switching: the stale ch-100 fetch must not clobber ch 101.
  await run(`for(const k of Object.keys(extFeeds))delete extFeeds[k];`);
  gateArmed = true; // one-shot: only the next ext-feed fetch stalls
  await run(`rdr={mid:"1001",md:"md-x",src:"md",cid:"a",feed:[],c:{},versions:[],vIdx:0,idx:0,ins:0};`);
  const stale = run(`return updateOriginalChapterLink("md-x","100");`);
  await settle(30);
  assert.ok(releaseFn, "stale fetch is in flight");
  await run(`rdr={mid:"1001",md:"md-x",src:"md",cid:"b",feed:[],c:{},versions:[],vIdx:0,idx:0,ins:0};
             await updateOriginalChapterLink("md-x","101");`);
  await settle();
  if (releaseFn) { const r = releaseFn; releaseFn = null; r(); }
  await stale;
  await settle();
  orig().onclick();
  assert.equal(lastOpened(), "https://asuracomic.net/series/solo-leveling/chapter-101", "stale ch-100 resolution did not clobber ch 101");

  // End-to-end through the real reader(): show, previous-chapter hide, show again.
  await run(`await reader("1001","ax10");`);
  await settle(150);
  assert.equal(orig().hidden, false, "reader() shows the link for ax10");
  orig().onclick();
  assert.equal(lastOpened(), "https://asuracomic.net/series/solo-leveling/chapter-10", "reader opens the asura chapter-10 URL");
  await run(`await reader("1001","ax9");`);
  await settle(150);
  orig().onclick();
  assert.equal(lastOpened(), "https://mangadex.org/chapter/ax9", "chapter without external URL links to where its pages came from");
  await run(`await reader("1001","ax10");`);
  await settle(150);
  assert.equal(orig().hidden, false, "navigating back shows the link again");

  // Comizy/community readers clear the control.
  await run(`await updateOriginalChapterLink(null,"5");`);
  await settle();
  assert.equal(orig().hidden, true, "cz/community readers clear the source link");
  assert.equal(orig().onclick, null, "onclick detached when cleared");
});

test("MangaFreak and Flame Comics source routes are wired through the proxy", () => {
  assert.equal(isProxyRequest(API_BASE + "/mangafreak/search?q=One%20Piece"), true);
  assert.equal(isProxyRequest(API_BASE + "/mangafreak/series?path=%2FManga%2FOne_Piece"), true);
  assert.equal(isProxyRequest(API_BASE + "/flame/search?q=Solo%20Leveling"), true);
  assert.equal(isProxyRequest(API_BASE + "/flame/series/2/chapters"), true);
  const app = extractMainScript();
  assert.match(app, /getMangaFreakFeed/);
  assert.match(app, /getFlameFeed/);
  assert.match(app, /data-srctab="mangafreak"/);
  assert.match(app, /data-srctab="flame"/);
});

// ---- Fixtures shared with the fetch stub (mutable from the driver) ---------

const fixtures = {
  // AniList media by numeric id (and by MAL id)
  anilist: new Map(),
  // MangaDex title search: exact normalized title -> candidate array
  search: new Map(),
  // mdId -> newest-first chapter list [{cid, ch, at}]
  feeds: new Map(),
  posts: [], // recorded POST /updates bodies
  failUpdates: false,
  // MangaDex /chapter latest-release fixtures + hooks
  latest: [],
  latestIncluded: [],
  latestCalls: 0,
  failLatest: false,
  holdLatest: null,
  anilistIdTypes: [],
  hotQueries: [],
  // Normalized latest feeds served by the worker proxy.
  comizyLatest: [],
  comizyLatestByPage: {},
  comizyMore: false,
  comizyLatestCalls: [],
  weebLatest: [],
  weebLatestByPage: {},
  weebMore: false,
  weebLatestCalls: [],
};

fixtures.anilist.set(1001, {
  id: 1001, idMal: 11001,
  title: { romaji: "Alpha One", english: "Alpha One", native: "アルファワン" },
  synonyms: ["Alpha One Alt"],
  coverImage: { extraLarge: "https://s4.anilist.co/file/a/b/large.jpg", large: "", medium: "" },
});
fixtures.anilist.set(1002, {
  id: 1002, idMal: 11002,
  title: { romaji: "Beta Two", english: "Beta Two", native: "ベア・ツー" },
  synonyms: [],
  coverImage: { extraLarge: "", large: "https://s4.anilist.co/file/b/large.jpg", medium: "" },
});
fixtures.search.set("alpha one", [
  { id: "md-x", attributes: { title: { romaji: "Alpha One", english: "Alpha One" }, altTitles: [] }, links: { al: "1001", mal: "11001" } },
]);
fixtures.search.set("beta two", [
  { id: "md-y", attributes: { title: { romaji: "Beta Two", english: "Beta Two" }, altTitles: [] }, links: { al: "1002", mal: "11002" } },
]);
fixtures.search.set("べあ・つー", [
  { id: "md-y", attributes: { title: { romaji: "Beta Two", english: "Beta Two" }, altTitles: [] }, links: { al: "1002", mal: "11002" } },
]);
fixtures.feeds.set("md-x", [
  { cid: "ax10", ch: "10", at: "2026-12-21T00:00:00Z" },
  { cid: "ax9", ch: "9", at: "2026-12-14T00:00:00Z" },
]);
fixtures.feeds.set("md-y", [
  { cid: "by10", ch: "10", at: "2026-12-21T00:00:00Z" },
  { cid: "by9", ch: "9", at: "2026-12-14T00:00:00Z" },
]);

const normTitle = (s) => String(s || "").toLowerCase();

// ---- Fetch stub ------------------------------------------------------------

function makeFetch() {
  return async (url, init = {}) => {
    const u = String(url);
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

    // AniList GraphQL
    if (u.startsWith("https://graphql.anilist.co")) {
      let body = {};
      try { body = JSON.parse(init.body || "{}"); } catch {}
      const q = String(body.query || "");
      if (q.includes("query($id:Int)")) {
        const id = Number(body.variables && body.variables.id);
        return json({ data: { Media: fixtures.anilist.get(id) || null } });
      }
      if (q.includes("id_in") || q.includes("idMal_in")) {
        const ids = (body.variables && body.variables.ids) || [];
        fixtures.anilistIdTypes.push({ query: q, types: ids.map((id) => typeof id) });
        const byMal = q.includes("idMal_in");
        const media = ids
          .map((id) => fixtures.anilist.get(Number(id)))
          .filter((m) => m && (!byMal || Number(m.idMal) === Number(ids[0]) || true));
        return json({ data: { Page: { media } } });
      }
      if (q.includes("query HotHybrid")) {
        fixtures.hotQueries.push(q);
        return json({ data: {} });
      }
      return json({ data: {} });
    }

    // Backend API (sync routes on the shared API+proxy host)
    if (u.startsWith(API_BASE) && !isProxyRequest(u)) {
      const p = u.slice(API_BASE.length);
      if (p.startsWith("/updates") && (!init.method || init.method === "GET")) {
        return json({ ok: true, updates: {}, at: Date.now() });
      }
      if (p.startsWith("/updates") && init.method === "POST") {
        if (fixtures.failUpdates) return json({ ok: false, error: "Update check failed" }, 503);
        let body = {};
        try { body = JSON.parse(init.body || "{}"); } catch {}
        fixtures.posts.push(body);
        const updates = {};
        for (const it of body.items || []) {
          const mdId = it.src === "cz" ? it.cz : it.md;
          const list = fixtures.feeds.get(String(mdId)) || [];
          if (list.length) {
            updates[String(it.al)] = list.map((c) => ({ cid: c.cid, ch: c.ch, at: c.at, url: "" }));
          }
        }
        return json({
          ok: true, updates,
          checked: (body.items || []).length,
          matched: Object.keys(updates).length,
          failed: 0, failedIds: [], at: Date.now(),
        });
      }
      return json({ ok: true, updatedAt: Date.now() });
    }

    // In-process MangaDex/source proxy routes on the same host
    if (u.startsWith(API_BASE) && isProxyRequest(u)) {
      const p = u.slice(API_BASE.length);
      if (p.startsWith("/cz/")) return json({ error: "not found" }, 404);
      // MangaDex latest chapter feed used by the Home New tab.
      if (p.startsWith("/chapter?")) {
        fixtures.latestCalls++;
        if (fixtures.holdLatest) await fixtures.holdLatest();
        if (fixtures.failLatest) return json({ error: "Latest feed failed" }, 400);
        const rows = fixtures.latest || [];
        return json({
          data: rows,
          included: fixtures.latestIncluded || [],
          limit: 100,
          total: rows.length,
        });
      }
      if (p.startsWith("/latest/comizy")) {
        const page = Number(new URL(u).searchParams.get("page") || "1");
        fixtures.comizyLatestCalls.push(page);
        const items = fixtures.comizyLatestByPage[String(page)] || fixtures.comizyLatest || [];
        return json({ ok: true, source: "comizy", page, hasMore: !!fixtures.comizyMore, items });
      }
      if (p.startsWith("/latest/weebcentral")) {
        const page = Number(new URL(u).searchParams.get("page") || "1");
        fixtures.weebLatestCalls.push(page);
        const items = fixtures.weebLatestByPage[String(page)] || fixtures.weebLatest || [];
        return json({ ok: true, source: "weebcentral", page, hasMore: !!fixtures.weebMore, items });
      }
      if (p.startsWith("/manga?") || p.startsWith("/manga?")) {
        const qs = new URL(u).searchParams;
        const title = qs.get("title");
        if (title != null) {
          const cands = fixtures.search.get(normTitle(title)) || [];
          return json({ data: cands, limit: 100, total: cands.length });
        }
        return json({ data: [], limit: 100, total: 0 }); // home feeds etc.
      }
      const feedMatch = p.match(/^\/manga\/([^/?]+)\/feed/);
      if (feedMatch) {
        const mdId = decodeURIComponent(feedMatch[1]);
        const list = fixtures.feeds.get(mdId) || [];
        return json({
          data: list.map((c) => ({
            id: c.cid,
            attributes: { chapter: c.ch, readableAt: c.at, publishAt: c.at, externalUrl: null, pages: 10 },
          })),
          limit: 500, total: list.length,
        });
      }
      return json({ data: [], total: 0 });
    }

    return json({ error: "unexpected url: " + u }, 500);
  };
}

// ---- Browser shims ----------------------------------------------------------

function makeEl() {
  const target = function () {};
  target.style = { setProperty() {}, removeProperty() {}, cssText: "" };
  target.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  target.dataset = {};
  target.innerHTML = "";
  target.textContent = "";
  target.value = "";
  target.checked = false;
  target.disabled = false;
  target.href = "";
  target.src = "";
  target.children = [];
  target.querySelector = () => makeEl();
  target.querySelectorAll = () => [];
  target.closest = () => makeEl();
  return new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (typeof p === "symbol") return undefined;
      if (p === "then") return undefined; // never look thenable
      return makeEl();
    },
    set(t, p, v) { t[p] = v; return true; },
    has() { return true; },
    apply() { return makeEl(); }, // any method call yields another element-like stub
  });
}

function makeLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(String(k)); },
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

function makeSandbox() {
  const timers = new Map();
  let timerId = 1;
  const sandbox = {
    console,
    setTimeout, clearTimeout,
    // Never actually fire intervals (autoUpdates tick etc.) in tests.
    setInterval: (fn, ms) => { const id = timerId++; timers.set(id, { fn, ms }); return id; },
    clearInterval: (id) => { timers.delete(id); },
    queueMicrotask,
    URL, URLSearchParams, Response, Request, Headers, FormData,
    fetch: makeFetch(),
    crypto,
    AbortController, AbortSignal,
    TextEncoder, TextDecoder,
    performance,
    Blob: class Blob { constructor() {} },
    DOMParser: class DOMParser {
      parseFromString() { return { querySelectorAll: () => [], querySelector: () => null }; }
    },
    Image: class Image { setAttribute() {} addEventListener() {} },
    IntersectionObserver: class IntersectionObserver { observe() {} unobserve() {} disconnect() {} },
    ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    alert: () => {}, confirm: () => true, prompt: () => null,
    matchMedia: (q) => ({ matches: false, media: String(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    localStorage: makeLocalStorage(),
    sessionStorage: makeLocalStorage(),
    location: {
      hostname: "itzmangalol.online", host: "itzmangalol.online",
      href: "https://itzmangalol.online/", pathname: "/", search: "", hash: "",
      origin: "https://itzmangalol.online", protocol: "https:",
      replace() {}, assign() {}, reload() {}, toString() { return this.href; },
    },
    history: { replaceState() {}, pushState() {}, back() {}, go() {}, forward() {}, length: 1 },
    navigator: { userAgent: "node-test", language: "en", onLine: true, maxTouchPoints: 0 },
    screen: { width: 1920, height: 1080 },
    devicePixelRatio: 1,
    document: {
      title: "",
      cookie: "",
      visibilityState: "visible",
      hidden: false,
      documentElement: makeEl(),
      head: makeEl(),
      body: makeEl(),
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      getElementById: () => makeEl(),
      createElement: () => makeEl(),
      createTextNode: (t) => { const e = makeEl(); e.textContent = String(t); return e; },
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
    },
  };
  // window.* must also resolve as bare globals (addEventListener(...), etc.)
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = () => true;
  sandbox.innerWidth = 1920;
  sandbox.innerHeight = 1080;
  sandbox.scrollY = 0;
  sandbox.scrollTo = () => {};
  sandbox.open = () => null;
  sandbox.close = () => {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  return sandbox;
}

// ---- Extract the main inline script from index.html -------------------------

function extractMainScript() {
  const html = readFileSync(INDEX_HTML, "utf8");
  let best = "";
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1].length > best.length) best = m[1];
  }
  if (!best || best.length < 10000) throw new Error("could not extract the main inline script from index.html");
  return best;
}

// ---- The test ---------------------------------------------------------------

test("import list -> new chapter appears for imported titles (frontend pipeline)", async () => {
  const code = extractMainScript();
  const sandbox = makeSandbox();
  const ctx = vm.createContext(sandbox);

  vm.runInContext(code, ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });

  const driver = `(async () => {
    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (fn, timeout) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (timeout || 10000)) {
        if (fn()) return true;
        await sleepMs(40);
      }
      return false;
    };
    const clone = (o) => JSON.parse(JSON.stringify(o || {}));

    // Sign in (in-memory only).
    gUser = { provider: "google", sub: "utest1", name: "Tester", email: "t@example.com", picture: "" };
    syncToken = "tok123";
    storeKey = storeKeyFor(gUser);
    st = defaultState();

    // --- Import a list (.txt with AniList links) ---
    const file = { size: 200, text: async () => "###Reading\\n# Alpha One\\nhttps://anilist.co/manga/1001\\n# Beta Two\\nhttps://anilist.co/manga/1002\\n" };
    await importList(file);

    // The import kicks off an update check; wait for it to settle.
    const imported = await waitFor(() => Object.keys(st.upd || {}).length >= 2 && !chkBusy, 15000);
    const out = {
      imported,
      fav1001: clone(st.fav["1001"]),
      fav1002: clone(st.fav["1002"]),
      md: clone(st.md),
      upd: clone(st.upd),
    };

    // --- A new chapter lands for an imported title; it must appear ---
    __fx.feeds.set("md-y", [
      { cid: "by11", ch: "11", at: "2026-12-22T00:00:00Z" },
      ...__fx.feeds.get("md-y"),
    ]);
    await waitFor(() => !chkBusy, 15000);
    await checkUpdates(true);
    out.afterNewChapter = clone(st.upd);

    // --- Imported read progress is honored: read through ch 11 -> nothing new;
    //        chapter 12 arrives -> shows as new. ---
    st.fav["1002"].ch = 11;
    await waitFor(() => !chkBusy, 15000);
    await checkUpdates(true);
    out.progressRespected = !st.upd["1002"];
    __fx.feeds.set("md-y", [
      { cid: "by12", ch: "12", at: "2026-12-23T00:00:00Z" },
      ...__fx.feeds.get("md-y"),
    ]);
    await waitFor(() => !chkBusy, 15000);
    await checkUpdates(true);
    out.newerAfterProgress = st.upd["1002"] ? String(st.upd["1002"].ch) : null;

    // --- A title that matches no chapter source is reported, not silently skipped ---
    st.fav["777"] = { t: "Zzz Unknown Series", cover: "", since: new Date().toISOString() };
    await waitFor(() => !chkBusy, 15000);
    await checkUpdates(true);
    out.unmatchedReported =
      safeNum(updInfo.unmatched) >= 1 &&
      (updDiag || []).some((d) => /not matched/i.test(String(d && d.s)));

    // What the "New Chapters" rail would render.
    out.railIds = updList().map((x) => x.id);
    return out;
  })()`;

  sandbox.__fx = fixtures;
  const result = await vm.runInContext(driver, ctx, { filename: "driver.js", timeout: 60000 });

  // Imported entries are stored like bookmarks: real AniList id + alt titles + MAL id.
  assert.equal(result.imported, true, "update check after import populated st.upd");
  assert.ok(result.fav1001, "imported entry saved under AniList id");
  assert.equal(result.fav1001.idMal, 11001, "imported entry keeps MAL id for matching");
  assert.ok(Array.isArray(result.fav1001.alts) && result.fav1001.alts.includes("アルファワン"), "imported entry keeps alternate titles");

  // Source mappings are resolved + persisted for imports (the old gap).
  assert.equal(result.md["1001"], "md-x", "imported title got a MangaDex mapping");
  assert.equal(result.md["1002"], "md-y", "imported title got a MangaDex mapping");

  // Both titles show their latest chapter in the updates rail.
  assert.ok(result.upd["1001"] && result.upd["1002"], "both imported titles have updates after import");
  assert.equal(String(result.upd["1002"].ch), "10");

  // New chapter for an imported title appears.
  assert.equal(String(result.afterNewChapter["1002"].ch), "11", "new chapter appears for imported title");
  assert.equal(String(result.afterNewChapter["1001"].ch), "10", "other title unaffected");

  // Imported read progress suppresses already-read chapters; newer ones show.
  assert.equal(result.progressRespected, true, "read-through chapters are not reported as new");
  assert.equal(result.newerAfterProgress, "12", "newer unread chapter shows as new after progress import");

  // Unmatched titles are surfaced to the user.
  assert.equal(result.unmatchedReported, true, "unmatched title is reported, not silently skipped");

  // The rail lists the imported titles (and not the unmatched one).
  assert.ok(result.railIds.includes("1001"), "rail includes imported title 1001");
  assert.ok(result.railIds.includes("1002"), "rail includes imported title 1002");
  assert.ok(!result.railIds.includes("777"), "unmatched title not in rail");
});

// ---- Series page empty-source fallback -------------------------------------

fixtures.anilist.set(170400, {
  id: 170400,
  title: { romaji: "Star-Embracing Swordmaster", english: "The Stellar Swordmaster", native: "별을 품은 검성" },
  synonyms: ["Star-Fostered Swordmaster"],
  coverImage: { extraLarge: "https://s4.anilist.co/file/x/large.jpg", large: "", medium: "" },
  chapters: 20,
});
fixtures.feeds.set("abe0bb3b-a05e-4602-aa4f-578e0b962cf9", [
  { cid: "s2", ch: "2", at: "2026-12-21T00:00:00Z" },
  { cid: "s1", ch: "1", at: "2026-12-14T00:00:00Z" },
]);

test("series page shows MangaDex chapters even when stored source is an empty Comix.li feed", async () => {
  const sandbox = makeSandbox();
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
  const driver = `(async () => {
    gUser = { provider: "google", sub: "utest2", name: "Tester", email: "t@example.com", picture: "" };
    syncToken = "tok123";
    storeKey = storeKeyFor(gUser);
    st = defaultState();
    st.md = { "170400": "abe0bb3b-a05e-4602-aa4f-578e0b962cf9" };
    st.src = { "170400": "comix" };
    await series(170400);
    return { html: app.innerHTML, selectedSourceStored: st.src["170400"] };
  })()`;
  const result = await vm.runInContext(driver, ctx, { filename: "driver-series.js", timeout: 30000 });
  assert.ok(result.html.includes("The Stellar Swordmaster"), "series metadata rendered");
  assert.ok(result.html.includes("chapter-source-tabs"), "chapter source tabs rendered");
  assert.ok(result.html.includes("Chapter 2"), "MangaDex chapter rendered");
  assert.ok(!result.html.includes("No readable chapters found"), "empty Comix.li source does not hide chapters");
  assert.ok(!/data-list-source="comix"/.test(result.html), "empty Comix.li tab hidden");
});

// ---- Saved-series latest map (newest-first, no stale regression, batched saves)

test("savedCards lists every saved series newest first and keeps a newer latest chapter", async () => {
  fixtures.feeds.set("md-4101", [
    { cid: "c4101-12", ch: "12", at: "2026-12-22T00:00:00Z" },
    { cid: "c4101-11", ch: "11", at: "2026-12-20T00:00:00Z" },
  ]);
  fixtures.feeds.set("md-4102", [
    { cid: "c4102-5", ch: "5", at: "2026-12-21T00:00:00Z" },
  ]);
  fixtures.feeds.set("md-4103", []);

  const sandbox = makeSandbox();
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
  const driver = `(async () => {
    gUser = { provider: "google", sub: "utest3", name: "Tester", email: "t@example.com", picture: "" };
    syncToken = "tok123";
    storeKey = storeKeyFor(gUser);
    st = defaultState();
    st.fav = {
      "4101": { t: "Newer Series", cover: "", since: "2026-12-01T00:00:00Z" },
      "4102": { t: "Older Series", cover: "", since: "2026-12-01T00:00:00Z" },
      "4103": { t: "Unmatched Series", cover: "", since: "2026-12-01T00:00:00Z" }
    };
    st.md = { "4101": "md-4101", "4102": "md-4102", "4103": "md-4103" };
    st.cz = { "4101": "cz-4101", "4102": "cz-4102", "4103": "cz-4103" };
    // Mark them read through their current latest so savedCards uses latestMap(),
    // not the unread st.upd entries.
    st.lastSeen = { "4101": { ch: "12" }, "4102": { ch: "5" }, "4103": {} };
    await checkUpdates(true);
    const cardsBefore = savedCards().join("");
    const latestBefore = latestMap()["4101"] ? String(latestMap()["4101"].ch) : "";
    // A stale source response (only an older chapter) must not replace the
    // newer latest chapter already known for this saved series.
    __fx.feeds.set("md-4101", [
      { cid: "c4101-1", ch: "1", at: "2026-12-01T00:00:00Z" },
    ]);
    await checkUpdates(true);
    const cardsAfter = savedCards().join("");
    const latestAfter = latestMap()["4101"] ? String(latestMap()["4101"].ch) : "";
    return {
      latestBefore, latestAfter, cardsBefore, cardsAfter,
      persisted: JSON.parse(localStorage.getItem("iml-latest:" + storeKey) || "{}")
    };
  })()`;
  sandbox.__fx = fixtures;
  const result = await vm.runInContext(driver, ctx, { filename: "driver-saved.js", timeout: 30000 });

  assert.equal(result.latestBefore, "12", "latest chapter captured for saved series");
  assert.equal(result.latestAfter, "12", "stale older chapter does not overwrite known latest");
  assert.ok(result.persisted["4101"], "latest map persisted to localStorage");
  assert.ok(result.cardsBefore.includes("Newer Series") && result.cardsBefore.includes("Older Series") && result.cardsBefore.includes("Unmatched Series"), "every saved series is listed");
  assert.ok(result.cardsBefore.indexOf("Newer Series") < result.cardsBefore.indexOf("Older Series"), "saved cards sorted newest first");
  assert.ok(result.cardsBefore.includes("No chapter found yet"), "saved series without a found chapter still has a card");
  assert.ok(result.cardsAfter.includes("Ch. 12"), "saved card keeps showing the newer chapter");
});

test("latest chapter persistence writes once per update batch, not once per series", async () => {
  for (let i = 0; i < 12; i++) {
    const id = String(5101 + i);
    fixtures.feeds.set("md-" + id, [
      { cid: "c" + id, ch: "1", at: "2026-12-21T00:00:00Z" },
    ]);
  }
  const sandbox = makeSandbox();
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
  const driver = `(async () => {
    gUser = { provider: "google", sub: "utest4", name: "Tester", email: "t@example.com", picture: "" };
    syncToken = "tok123";
    storeKey = storeKeyFor(gUser);
    st = defaultState();
    st.fav = {}; st.md = {}; st.cz = {}; st.lastSeen = {};
    for (let i = 0; i < 12; i++) {
      const id = String(5101 + i);
      st.fav[id] = { t: "Series " + id, cover: "", since: "2026-12-01T00:00:00Z" };
      st.md[id] = "md-" + id;
      st.cz[id] = "cz-" + id;
      st.lastSeen[id] = { ch: "1" };
    }
    const origSet = localStorage.setItem.bind(localStorage);
    let latestWrites = 0;
    localStorage.setItem = (k, v) => {
      if (String(k).startsWith("iml-latest:")) latestWrites++;
      return origSet(k, v);
    };
    await checkUpdates(true);
    return {
      latestWrites,
      latestCount: Object.keys(latestMap()).length,
      persistedCount: Object.keys(JSON.parse(localStorage.getItem("iml-latest:" + storeKey) || "{}")).length,
    };
  })()`;
  const result = await vm.runInContext(driver, ctx, { filename: "driver-latest-persist.js", timeout: 30000 });
  assert.equal(result.latestCount, 12, "all 12 saved series have latest chapters");
  assert.equal(result.persistedCount, 12, "latest map persisted with all 12 series");
  assert.ok(result.latestWrites > 0 && result.latestWrites <= 4, `latest map saved per batch (writes=${result.latestWrites})`);
});

test("update check error stays visible with Retry even when saved series cards exist", async () => {
  fixtures.failUpdates = true;
  try {
    const sandbox = makeSandbox();
    const loggedErrors = [];
    sandbox.console = { ...console, error: (...args) => loggedErrors.push(args) };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest5", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      st.fav = { "6101": { t: "Broken Check Series", cover: "", since: "2026-12-01T00:00:00Z" } };
      st.md = { "6101": "md-6101" };
      st.cz = { "6101": "cz-6101" };
      const updEl = document.createElement("section");
      const origQS = document.querySelector;
      document.querySelector = (sel) => sel === "#upd" ? updEl : origQS(sel);
      await checkUpdates(true);
      document.querySelector = origQS;
      return { status: updStatus, error: updError, html: updEl.innerHTML };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-upd-error.js", timeout: 30000 });
    assert.equal(result.status, "error");
    assert.ok(result.html.includes("Broken Check Series"), "saved series card still rendered");
    assert.ok(result.html.includes("Update check failed"), "update error is shown alongside saved cards");
    assert.ok(result.html.includes('id="updRetry"'), "Retry control remains available");
    assert.equal(loggedErrors.length, 1, "expected update failure is logged once for diagnostics");
    assert.equal(loggedErrors[0][0], "Update check failed");
    assert.equal(String(loggedErrors[0][1] && loggedErrors[0][1].message), "Update check failed");
  } finally {
    fixtures.failUpdates = false;
  }
});

// ---- Home "New" tab: latest MangaDex chapter feed --------------------------

fixtures.anilist.set(7001, {
  id: 7001,
  title: { romaji: "Latest Release A", english: "Latest Release A", native: "" },
  synonyms: [],
  coverImage: { extraLarge: "https://s4.anilist.co/file/a/large.jpg", large: "", medium: "" },
  format: "MANGA", status: "RELEASING", countryOfOrigin: "JP", genres: ["Action"],
});
fixtures.anilist.set(7002, {
  id: 7002,
  title: { romaji: "Latest Release B", english: "Latest Release B", native: "" },
  synonyms: [],
  coverImage: { extraLarge: "https://s4.anilist.co/file/b/large.jpg", large: "", medium: "" },
  format: "MANGA", status: "RELEASING", countryOfOrigin: "KR", genres: ["Fantasy"],
});

const latestRows = () => [
  {
    id: "ch-7001-5",
    attributes: { chapter: "5", readableAt: "2026-12-23T08:00:00Z", externalUrl: null, isUnavailable: false },
    relationships: [{ id: "md-7001", type: "manga" }],
  },
  {
    id: "ch-7002-9",
    attributes: { chapter: "9", readableAt: "2026-12-23T06:00:00Z", externalUrl: null, isUnavailable: false },
    relationships: [{ id: "md-7002", type: "manga" }],
  },
];
const latestIncluded = () => [
  { id: "md-7001", type: "manga", attributes: { links: { al: "7001" } } },
  { id: "md-7002", type: "manga", attributes: { links: { al: "7002" } } },
];
function resetLatestFixtures() {
  fixtures.latest = [];
  fixtures.latestIncluded = [];
  fixtures.latestCalls = 0;
  fixtures.failLatest = false;
  fixtures.holdLatest = null;
  fixtures.anilistIdTypes = [];
  fixtures.hotQueries = [];
  fixtures.comizyLatest = [];
  fixtures.comizyLatestByPage = {};
  fixtures.comizyMore = false;
  fixtures.comizyLatestCalls = [];
  fixtures.weebLatest = [];
  fixtures.weebLatestByPage = {};
  fixtures.weebMore = false;
  fixtures.weebLatestCalls = [];
}

test("New tab renders latest MangaDex chapter releases", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  try {
    const sandbox = makeSandbox();
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest6", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      homeFeedTab = "new";
      await home(true);
      return {
        html: app.innerHTML,
        ids: browse.items.map(m => String(m.id)),
        latestOff: browse.latestOff,
        more: browse.more,
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab.js", timeout: 30000 });
    assert.ok(result.html.includes("Latest chapter releases from MangaDex, and other sources"), "New tab uses the multi-source latest releases subtitle");
    assert.ok(result.html.includes("Latest Release A") && result.html.includes("Latest Release B"), "latest release series are rendered");
    assert.ok(result.html.includes("Ch. 5") && result.html.includes("Ch. 9"), "chapter numbers come from the MangaDex chapter feed");
    assert.equal(result.ids.join(","), "7001,7002", "browse state contains the latest releases");
    assert.equal(result.latestOff, 100, "latest feed pagination offset advanced");
    assert.equal(result.more, false, "pagination stops when the feed has no more rows");
    const latestBatches = fixtures.anilistIdTypes.filter((r) => r.query.includes("id_in"));
    assert.ok(latestBatches.length > 0, "latest feed queried AniList with chapter-linked ids");
    assert.ok(
      latestBatches.every((r) => r.types.length > 0 && r.types.every((t) => t === "number")),
      `AniList [Int] ids must be numeric, got ${JSON.stringify(latestBatches)}`
    );
  } finally {
    resetLatestFixtures();
  }
});

test("New tab merges latest chapters from MangaDex, Comizy and WeebCentral", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  fixtures.comizyLatest = [
    { slug: "comizy-hit", title: "Comizy Hit", cover: "https://rx.comizy.io/covers/hit.webp", chapter: "12", at: "2026-12-23T09:00:00.000Z" },
    { slug: "comizy-old", title: "Comizy Old", cover: "", chapter: "3", at: "2026-12-23T05:00:00.000Z" },
  ];
  fixtures.weebLatest = [
    {
      seriesId: "01ABCDEFGHJKLMNPQRSTUVWX",
      title: "Weeb Hit",
      cover: "https://temp.compsci88.com/cover/fallback/wc.jpg",
      chapter: "44",
      at: "2026-12-23T07:00:00.000Z",
      url: "https://weebcentral.com/chapters/01MAGEAAMFS07AN3XEQN8AF4V2",
      seriesUrl: "https://weebcentral.com/series/01ABCDEFGHJKLMNPQRSTUVWX",
    },
  ];
  try {
    const sandbox = makeSandbox();
    sandbox.__fx = fixtures;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest10", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      homeFeedTab = "new";
      await home(true);
      return {
        html: app.innerHTML,
        order: browse.items.map(feedCardKey),
        more: browse.more,
        czCalls: __fx.comizyLatestCalls.slice(),
        wcCalls: __fx.weebLatestCalls.slice(),
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab-mixed.js", timeout: 30000 });
    assert.equal(
      result.order.join(","),
      "cz:comizy-hit,7001,wc:01ABCDEFGHJKLMNPQRSTUVWX,7002,cz:comizy-old",
      "mixed latest feed is merged and sorted by release time"
    );
    assert.equal(result.more, false, "pagination stops when all sources report no more pages");
    assert.equal(result.czCalls.join(","), "1", "Comizy latest page 1 requested");
    assert.equal(result.wcCalls.join(","), "1", "WeebCentral latest page 1 requested");
    assert.ok(result.html.includes("Latest chapter releases from MangaDex, and other sources"), "New tab shows the multi-source subtitle");
    assert.ok(result.html.includes("Comizy Hit") && result.html.includes("Weeb Hit") && result.html.includes("Latest Release A"), "cards from every source are rendered");
    assert.ok(result.html.includes("Ch. 12") && result.html.includes("Ch. 44") && result.html.includes("Ch. 5"), "chapter labels from every source are rendered");
    assert.ok(result.html.includes('href="#/m/comizy-hit"'), "Comizy release links to the in-app series route");
    assert.ok(result.html.includes('href="https://weebcentral.com/chapters/01MAGEAAMFS07AN3XEQN8AF4V2" target="_blank"'), "WeebCentral release links out externally");
    assert.ok(result.html.includes('data-fav="comizy-hit"'), "Comizy release stays saveable");
    assert.ok(!result.html.includes('data-fav="wc:'), "external WeebCentral cards do not expose broken bookmarks");
    assert.ok(result.html.includes("itzmangalol-api.jaysw020.workers.dev/img?u=https%3A%2F%2Frx.comizy.io%2Fcovers%2Fhit.webp"), "Comizy covers use the image proxy");
    assert.ok(result.html.includes("itzmangalol-api.jaysw020.workers.dev/img?u=https%3A%2F%2Ftemp.compsci88.com%2Fcover%2Ffallback%2Fwc.jpg"), "WeebCentral covers use the image proxy");
    assert.ok(result.html.includes("Comizy") && result.html.includes("WeebCentral"), "cards are labeled with their source");
  } finally {
    resetLatestFixtures();
  }
});

test("New tab ignores a stale saved origin filter and still merges all sources", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  fixtures.comizyLatest = [
    { slug: "fresh-comizy", title: "Fresh Comizy", cover: "", chapter: "8", at: "2026-12-23T09:30:00.000Z" },
  ];
  fixtures.weebLatest = [
    {
      seriesId: "01STALEORIGIN0000000000000",
      title: "Fresh Weeb",
      cover: "https://temp.compsci88.com/cover/fallback/fresh.jpg",
      chapter: "2",
      at: "2026-12-23T09:20:00.000Z",
      url: "https://weebcentral.com/chapters/01STALEORIGINCHAPTER000001",
      seriesUrl: "https://weebcentral.com/series/01STALEORIGIN0000000000000",
    },
  ];
  try {
    const sandbox = makeSandbox();
    sandbox.__fx = fixtures;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest14", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      // Legacy saved/synced origin filter from the removed Home filter UI.
      localStorage.setItem(settingsKeyFor(gUser), JSON.stringify({ origin: "KR", theme: "dark", ratings: defaultRatings() }));
      localStorage.setItem(storeKey, JSON.stringify({ originFilter: "KR" }));
      loadState();
      const originAfterLoad = st.origin;
      homeFeedTab = "new";
      await home(true);
      return {
        originAfterLoad,
        originAfterHome: st.origin,
        order: browse.items.map(feedCardKey),
        czCalls: __fx.comizyLatestCalls.slice(),
        wcCalls: __fx.weebLatestCalls.slice(),
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab-legacy-origin.js", timeout: 30000 });
    assert.equal(result.originAfterLoad, "", "stale origin filter is cleared on load");
    assert.equal(result.originAfterHome, "", "origin filter stays cleared after rendering Home");
    assert.equal(result.czCalls.join(","), "1", "Comizy latest is requested despite the legacy origin filter");
    assert.equal(result.wcCalls.join(","), "1", "WeebCentral latest is requested despite the legacy origin filter");
    assert.ok(result.order.includes("cz:fresh-comizy"), "Comizy release appears in the New feed");
    assert.ok(result.order.includes("wc:01STALEORIGIN0000000000000"), "WeebCentral release appears in the New feed");
  } finally {
    resetLatestFixtures();
  }
});

test("New tab pagination advances extra-source pages and dedupes mixed items", async () => {
  resetLatestFixtures();
  fixtures.latest = [];
  fixtures.latestIncluded = [];
  fixtures.comizyMore = true;
  fixtures.comizyLatestByPage = {
    "1": [{ slug: "cz-one", title: "Comizy One", cover: "", chapter: "1", at: "2026-12-23T09:00:00.000Z" }],
    "2": [
      { slug: "cz-one", title: "Comizy One", cover: "", chapter: "1", at: "2026-12-23T09:00:00.000Z" },
      { slug: "cz-two", title: "Comizy Two", cover: "", chapter: "2", at: "2026-12-23T08:00:00.000Z" },
    ],
  };
  try {
    const sandbox = makeSandbox();
    sandbox.__fx = fixtures;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest11", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      homeFeedTab = "new";
      const r1 = await latestUpdates(new Set(), browse);
      const seen = new Set(r1.items.map(feedCardKey).filter(Boolean));
      const r2 = await latestUpdates(seen, browse);
      return {
        order1: r1.items.map(feedCardKey),
        order2: r2.items.map(feedCardKey),
        more1: r1.more,
        czCalls: __fx.comizyLatestCalls.slice(),
        pages: [browse.latestCzPage, browse.latestWcPage],
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab-pages.js", timeout: 30000 });
    assert.equal(result.order1.join(","), "cz:cz-one", "first page includes page-1 items");
    assert.equal(result.order2.join(","), "cz:cz-two", "load more requests page 2 and dedupes already-seen slugs");
    assert.equal(result.more1, true, "more flag reflects extra-source hasMore");
    assert.equal(result.czCalls.join(","), "1,2", "Comizy pagination advances sequentially");
    assert.equal(result.pages.join(","), "3,3", "both extra-source page cursors advance after their pages load");
  } finally {
    resetLatestFixtures();
  }
});

test("New tab latest releases also update followed-series rail and MangaDex mapping", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  try {
    const sandbox = makeSandbox();
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest9", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      st.fav = { "7002": { t: "Latest Release B", cover: "", since: "2026-12-01T00:00:00Z" } };
      st.hist = { "7002": { ch: "8", cid: "ch-old-read", at: Date.now() - 86400000 } };
      await latestUpdates(new Set(), browse);
      const before = JSON.parse(JSON.stringify(st.upd || {}));
      // A lagging update check that only knows the already-read chapter (or
      // nothing at all) must not erase the newer chapter from the New feed.
      applyServerUpdates({ "7002": [{ cid: "ch-old", ch: "8", at: "2026-12-20T00:00:00Z", src: "md" }] }, {});
      const afterOldList = JSON.parse(JSON.stringify(st.upd || {}));
      applyServerUpdates({}, {});
      const afterEmpty = JSON.parse(JSON.stringify(st.upd || {}));
      // Reading chapter 9 clears the unread flag, but its chapter card stays
      // visible in the followed rail as the latest known chapter.
      st.hist["7002"] = { ch: "9", cid: "ch-7002-9", done: ["ch-7002-9"], doneCh: ["9"], at: Date.now() };
      st.lastSeen["7002"] = { ch: "9", cid: "ch-7002-9", at: Date.now() };
      applyServerUpdates({ "7002": [{ cid: "ch-7002-9", ch: "9", at: "2026-12-23T06:00:00Z", src: "md" }] }, {});
      const afterRead = JSON.parse(JSON.stringify(st.upd || {}));
      return {
        upd: before,
        afterOldList,
        afterEmpty,
        afterRead,
        md: JSON.parse(JSON.stringify(st.md || {})),
        cards: savedCards().join(""),
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-followed-sync.js", timeout: 30000 });
    assert.equal(result.upd && result.upd["7002"] && String(result.upd["7002"].ch), "9", "followed series gets the new chapter from the New feed");
    assert.equal(result.afterOldList && result.afterOldList["7002"] && String(result.afterOldList["7002"].ch), "9", "lagging old chapter list does not erase the newer chapter");
    assert.equal(result.afterEmpty && result.afterEmpty["7002"] && String(result.afterEmpty["7002"].ch), "9", "empty update response does not erase the newer unread chapter");
    assert.ok(!result.afterRead["7002"], "reading the chapter clears the unread flag");
    assert.equal(result.md && result.md["7002"], "md-7002", "MangaDex mapping from the latest feed is persisted");
    assert.ok(result.cards.includes("Latest Release B") && result.cards.includes("Ch. 9") && !result.cards.includes("No chapter found yet"), "followed rail keeps the chapter card visible after it is read");
  } finally {
    resetLatestFixtures();
  }
});

test("pending New tab fetch does not clobber navigation or a reset browse state", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  try {
    const sandbox = makeSandbox();
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      gUser = { provider: "google", sub: "utest7", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      homeFeedTab = "new";

      // Phase 1: user opens a series while the New tab feed request is in flight.
      let release1;
      __fx.latestCalls = 0;
      __fx.holdLatest = () => new Promise(r => { release1 = r; });
      const p1 = home(true);
      for (let i = 0; i < 200 && __fx.latestCalls < 1; i++) await sleep(5);
      view = "series";
      app.innerHTML = '<div id="series-stub">Series page</div>';
      release1();
      await p1;
      const htmlAfterNavigation = app.innerHTML;

      // Phase 2: browse state is replaced while a New tab request is in flight.
      __fx.latestCalls = 0;
      let release2;
      __fx.holdLatest = () => new Promise(r => { release2 = r; });
      mdLatestCache.clear();
      view = "home";
      const p2 = home(true);
      for (let i = 0; i < 200 && __fx.latestCalls < 1; i++) await sleep(5);
      const fresh = { items: [], page: 1, more: false, q: "", latestOff: 0 };
      browse = fresh;
      release2();
      await p2;

      return {
        htmlAfterNavigation,
        freshOff: fresh.latestOff,
        freshLen: fresh.items.length,
      };
    })()`;
    sandbox.__fx = fixtures;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab-race.js", timeout: 30000 });
    assert.ok(result.htmlAfterNavigation.includes("series-stub"), "navigated page is not overwritten by stale home response");
    assert.equal(result.freshOff, 0, "older request does not advance pagination on the reset browse state");
    assert.equal(result.freshLen, 0, "older request does not append items to the reset browse state");
  } finally {
    resetLatestFixtures();
  }
});

test("New tab error state wires Retry to reload latest releases", async () => {
  resetLatestFixtures();
  fixtures.failLatest = true;
  try {
    const sandbox = makeSandbox();
    const loggedErrors = [];
    sandbox.console = { ...console, error: (...args) => loggedErrors.push(args) };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest8", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();
      homeFeedTab = "new";
      const retryEl = document.createElement("button");
      const origQS = document.querySelector;
      document.querySelector = (sel) => sel === "#exploreRetry" ? retryEl : origQS(sel);
      await home(true);
      const firstHtml = app.innerHTML;
      const wired = typeof retryEl.onclick === "function";
      __fx.failLatest = false;
      __fx.latest = __latestRows();
      __fx.latestIncluded = __latestIncluded();
      if (wired) await retryEl.onclick();
      const secondHtml = app.innerHTML;
      document.querySelector = origQS;
      return { firstHtml, wired, secondHtml, calls: __fx.latestCalls };
    })()`;
    sandbox.__fx = fixtures;
    sandbox.__latestRows = latestRows;
    sandbox.__latestIncluded = latestIncluded;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-new-tab-retry.js", timeout: 30000 });
    assert.ok(result.firstHtml.includes("Could not load new updates"), "New tab shows an error when the latest feed fails");
    assert.ok(result.firstHtml.includes('id="exploreRetry"'), "error state exposes the Retry button");
    assert.equal(result.wired, true, "Retry button gets a click handler");
    assert.ok(result.secondHtml.includes("Latest Release A"), "Retry reloads and renders the latest releases");
    assert.ok(!result.secondHtml.includes("Could not load new updates"), "error state clears after successful Retry");
    assert.ok(result.calls >= 2, "Retry performs a fresh latest-feed request");
    assert.equal(loggedErrors.length, 1, "expected latest-feed failure is logged once for diagnostics");
    assert.equal(loggedErrors[0][0], "Latest updates failed");
  } finally {
    resetLatestFixtures();
  }
});

test("Genre filter chips render on Home and filter both Hot and New feeds", async () => {
  resetLatestFixtures();
  fixtures.latest = latestRows();
  fixtures.latestIncluded = latestIncluded();
  // Give the latest-feed fixtures a Romance genre so the genre filter can match them.
  const savedGenres = [7001, 7002].map((id) => fixtures.anilist.get(id).genres);
  fixtures.anilist.get(7001).genres = ["Romance", "Drama"];
  fixtures.anilist.get(7002).genres = ["Romance"];
  fixtures.comizyLatest = [
    { slug: "genre-cz", title: "Genre Comizy", cover: "", chapter: "1", at: "2026-12-23T09:00:00.000Z" },
  ];
  try {
    const sandbox = makeSandbox();
    sandbox.__fx = fixtures;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(extractMainScript(), ctx, { filename: "itzmangalol-inline-app.js", timeout: 15000 });
    const driver = `(async () => {
      gUser = { provider: "google", sub: "utest16", name: "Tester", email: "t@example.com", picture: "" };
      syncToken = "tok123";
      storeKey = storeKeyFor(gUser);
      st = defaultState();

      // Hot tab: click the Romance genre chip and confirm the hybrid query carries it.
      homeFeedTab = "hot";
      await home(true);
      const chipHtml = app.innerHTML;
      const romanceBtn = app.querySelector ? null : null;
      const before = __fx.hotQueries.slice();
      filt.genre = "Romance";
      hot.items = [];
      await home(true);
      const hotQueryWithGenre = __fx.hotQueries[__fx.hotQueries.length - 1] || "";
      const hotHtml = app.innerHTML;

      // New tab: a genre filter must skip Comizy/WeebCentral and filter MangaDex rows.
      __fx.comizyLatestCalls.length = 0;
      __fx.weebLatestCalls.length = 0;
      homeFeedTab = "new";
      await home(true);
      return {
        chipHtml,
        hotQueryWithGenre,
        hotBeforeCount: before.length,
        czCalls: __fx.comizyLatestCalls.slice(),
        wcCalls: __fx.weebLatestCalls.slice(),
        ids: browse.items.map((m) => String(m.id)),
        genresOf: browse.items.map((m) => (Array.isArray(m.genres) ? m.genres.includes("Romance") : null)),
      };
    })()`;
    const result = await vm.runInContext(driver, ctx, { filename: "driver-genre-filter.js", timeout: 30000 });
    assert.ok(result.chipHtml.includes('data-genre="Romance"') && result.chipHtml.includes('data-genre=""'), "genre chips render on Home with an All option");
    assert.ok(result.hotQueryWithGenre.includes('genre:"Romance"'), "Hot hybrid query filters by the selected genre server-side");
    assert.ok(!result.hotQueryWithGenre.includes("NOT_YET_RELEASED") && !result.hotQueryWithGenre.includes("upcoming"), "Hot hybrid still excludes upcoming series");
    assert.equal(result.czCalls.join(","), "", "Comizy is skipped while a genre filter is active");
    assert.equal(result.wcCalls.join(","), "", "WeebCentral is skipped while a genre filter is active");
    assert.ok(result.ids.length > 0, "New feed still returns MangaDex rows under a genre filter");
    assert.ok(result.genresOf.every((g) => g === true), "every New feed row matches the selected genre");
  } finally {
    fixtures.anilist.get(7001).genres = savedGenres[0];
    fixtures.anilist.get(7002).genres = savedGenres[1];
    resetLatestFixtures();
  }
});


test("page URLs keep the MangaDex baseUrl token path", () => {
  const html = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../index.html"), "utf8");
  const fn = html.match(/function safePageURL\([\s\S]*?\n\}/)[0];
  const safePageURL = vm.runInNewContext(`(${fn})`, { URL, isSafeAssetHost: () => true });
  for (const base of ["https://x.mangadex.network:443/tok123", "https://x.mangadex.network:443/tok123/"]) {
    assert.equal(safePageURL(base, "data", "abc", "p1.jpg"), "https://x.mangadex.network/tok123/data/abc/p1.jpg");
  }
  assert.equal(safePageURL("https://uploads.mangadex.org", "data", "abc", "p1.jpg"), "https://uploads.mangadex.org/data/abc/p1.jpg");
});

test("a failed MangaDex page falls back to uploads, then the proxy, then stops", () => {
  const html = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../index.html"), "utf8");
  const fn = html.match(/function pageFallback\([\s\S]*?\n\}/)[0];
  const next = vm.runInNewContext(`(${fn})`, { API: "https://api.example", encodeURIComponent });
  const first = next("https://x.mangadex.network/tok/data/abc/p1.jpg", 0);
  assert.equal(first, "https://uploads.mangadex.org/data/abc/p1.jpg");
  assert.equal(next(first, 1), "https://api.example/img?u=" + encodeURIComponent(first));
  assert.equal(next("https://api.example/img?u=x", 2), "");
  assert.equal(next("https://evil.example/data/abc/p1.jpg", 0), "");
});
