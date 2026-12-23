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

const SYNC_API = "https://itzmangalol-api.jaysw020.workers.dev";
const MD_PROXY = "https://cool-bread-66ad.jaysw020.workers.dev";

// ---- Fixtures shared with the fetch stub (mutable from the driver) ---------

const fixtures = {
  // AniList media by numeric id (and by MAL id)
  anilist: new Map(),
  // MangaDex title search: exact normalized title -> candidate array
  search: new Map(),
  // mdId -> newest-first chapter list [{cid, ch, at}]
  feeds: new Map(),
  posts: [], // recorded POST /updates bodies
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
        const byMal = q.includes("idMal_in");
        const media = ids
          .map((id) => fixtures.anilist.get(Number(id)))
          .filter((m) => m && (!byMal || Number(m.idMal) === Number(ids[0]) || true));
        return json({ data: { Page: { media } } });
      }
      return json({ data: {} });
    }

    // Sync API (backend worker)
    if (u.startsWith(SYNC_API)) {
      const p = u.slice(SYNC_API.length);
      if (p.startsWith("/updates") && (!init.method || init.method === "GET")) {
        return json({ ok: true, updates: {}, at: Date.now() });
      }
      if (p.startsWith("/updates") && init.method === "POST") {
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

    // MangaDex proxy
    if (u.startsWith(MD_PROXY)) {
      const p = u.slice(MD_PROXY.length);
      if (p.startsWith("/cz/")) return json({ error: "not found" }, 404);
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
