// Library-sync regression tests: imported titles must behave exactly like
// manually bookmarked ones in the new-chapters pipeline.
//
// Run with: npm test   (node --test test/)
//
// The worker is exercised through its real fetch/scheduled handlers against an
// in-memory fake D1 and a stubbed global fetch (MangaDex proxy).

import test from "node:test";
import assert from "node:assert/strict";

// ---- In-memory fake D1 ----------------------------------------------------
// Supports exactly the SQL statements the updates/cron flow uses.

function makeDb() {
  const tables = {
    users: new Map(), // sub -> row
    sessions: new Map(), // token -> {token, sub, expires_at}
    libraries: new Map(), // sub -> {sub, data, updated_at}
    user_settings: new Map(), // sub -> {sub, data, updated_at}
    series_latest: new Map(), // al_id -> {al_id, md_id, latest, checked_at}
    comments: new Map(), // id -> comment row
    cron_locks: new Map(), // id -> {id, started_at, finished_at}
    cron_runs: [], // appended run-stats rows
  };

  const norm = (sql) => sql.replace(/\s+/g, " ").trim().toLowerCase();

  function prepare(sql) {
    const q = norm(sql);
    let args = [];
    const stmt = {
      bind(...a) { args = a; return stmt; },
      async first() { return exec(q, args)[0] || null; },
      async all() { return { results: exec(q, args) }; },
      async run() { const r = exec(q, args); return { success: true, meta: (r && r.meta) || {} }; },
    };
    return stmt;
  }

  function exec(q, args) {
    // Lazy schema statements (CREATE TABLE/INDEX IF NOT EXISTS) are no-ops.
    if (q.startsWith("create ")) return [];
    // Sessions (JOIN users)
    if (q.includes("from sessions s") && q.includes("where s.token = ?")) {
      const s = tables.sessions.get(args[0]);
      if (!s) return [];
      const u = tables.users.get(s.sub);
      if (!u) return [];
      return [{ token: s.token, sub: s.sub, expires_at: s.expires_at, email: u.email, name: u.name, picture: u.picture }];
    }
    // User settings
    if (q.includes("from user_settings") && q.includes("where sub = ?")) {
      const r = tables.user_settings.get(args[0]);
      return r ? [{ data: r.data }] : [];
    }
    // Libraries
    if (q.includes("from libraries") && q.includes("order by updated_at desc")) {
      const limit = Number((q.match(/limit (\d+)/) || [])[1] || 100);
      return [...tables.libraries.values()].sort((a, b) => b.updated_at - a.updated_at).slice(0, limit)
        .map((r) => ({ sub: r.sub, data: r.data }));
    }
    if (q.includes("from libraries") && q.includes("where sub = ?")) {
      const r = tables.libraries.get(args[0]);
      return r ? [{ data: r.data, updated_at: r.updated_at }] : [];
    }
    // series_latest
    if (q.includes("insert into series_latest")) {
      const [alId, mdId, latest, checkedAt] = args;
      tables.series_latest.set(alId, { al_id: alId, md_id: mdId, latest, checked_at: checkedAt });
      return [];
    }
    if (q.includes("from series_latest") && q.includes("in (")) {
      const keys = new Set(args.map(String));
      return [...tables.series_latest.values()].filter((r) => keys.has(String(r.al_id)));
    }
    if (q.includes("from series_latest") && q.includes("where al_id = ?")) {
      const r = tables.series_latest.get(args[0]);
      return r ? [r] : [];
    }
    // Comments GET /comments: SELECT ... FROM comments c LEFT JOIN users u WHERE c.al_id = ?
    // Optional filters are appended positionally (chapterId, parentId, before) before LIMIT,
    // so detect them from the SQL and pick args accordingly.
    if (q.includes("from comments c") && q.includes("left join users")) {
      const alId = String(args[1] || "");
      const hasChapter = q.includes("c.chapter_id = ?");
      const hasParent = q.includes("c.parent_id = ?");
      const hasRootFilter = q.includes("c.parent_id is null");
      const hasBefore = q.includes("c.created_at < ?");
      const limit = Number(args[args.length - 1] || 50);
      let idx = 2;
      let chapterId = "", parentId = "", before = "";
      if (hasChapter) chapterId = String(args[idx++] || "");
      if (hasParent) parentId = String(args[idx++] || "");
      if (hasBefore) before = String(args[idx++] || "");
      let rows = [...tables.comments.values()].filter((c) => String(c.al_id || "") === alId);
      if (chapterId) rows = rows.filter((c) => String(c.chapter_id || "") === chapterId);
      else rows = rows.filter((c) => String(c.chapter_id || "") === "");
      if (parentId) rows = rows.filter((c) => String(c.parent_id || "") === parentId);
      else if (hasRootFilter) rows = rows.filter((c) => String(c.parent_id || "") === "" || String(c.parent_id || "") === "null");
      if (before) rows = rows.filter((c) => Number(c.created_at || 0) < Number(before));
      rows = rows.sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0)).slice(0, limit);
      return rows.map((c) => {
        const u = tables.users.get(c.sub);
        return {
          id: c.id, al_id: c.al_id, chapter_id: c.chapter_id, parent_id: c.parent_id, sub: c.sub,
          name: c.name, picture: c.picture, body: c.body,
          created_at: c.created_at, updated_at: c.updated_at,
          public_id: u ? u.public_id : "",
        };
      });
    }
    // Cron overlap lock + run stats (scheduled handler). The lock id is the
    // literal 'refresh' in the worker's SQL, so mirror that here.
    if (q.includes("insert into cron_locks")) {
      const [startedAt, staleBefore] = args;
      const cur = tables.cron_locks.get("refresh");
      let changes = 0;
      if (!cur) {
        tables.cron_locks.set("refresh", { id: "refresh", started_at: startedAt, finished_at: 0 });
        changes = 1;
      } else if (Number(cur.finished_at) !== 0 || Number(cur.started_at) < Number(staleBefore)) {
        cur.started_at = startedAt;
        cur.finished_at = 0;
        changes = 1;
      }
      return { meta: { changes } };
    }
    if (q.includes("update cron_locks")) {
      const [finishedAt] = args;
      const cur = tables.cron_locks.get("refresh");
      if (cur) { cur.finished_at = finishedAt; return { meta: { changes: 1 } }; }
      return { meta: { changes: 0 } };
    }
    if (q.includes("insert into cron_runs")) {
      tables.cron_runs.push({
        id: tables.cron_runs.length + 1,
        started_at: args[0], finished_at: args[1], duration_ms: args[2],
        scanned: args[3], considered: args[4], refreshed: args[5],
        failed: args[6], skipped_lock: args[7], error: args[8],
      });
      return { meta: {} };
    }
    if (q.includes("delete from cron_runs")) return { meta: {} }; // prune: no-op in tests

    throw new Error("fake D1: unsupported SQL: " + q);
  }

  return { prepare, tables };
}

// ---- Stubbed fetch (MangaDex proxy) ---------------------------------------

function makeFetchStub() {
  const state = {
    // mdId -> array of chapter attributes (newest first, like the real feed)
    feeds: new Map(),
    calls: [], // every requested path
  };
  const fn = async (url) => {
    const u = String(url);
    state.calls.push(u);
    const feedMatch = u.match(/^https:\/\/md\.test\/manga\/([^/?]+)\/feed/);
    if (feedMatch) {
      const mdId = decodeURIComponent(feedMatch[1]);
      const data = (state.feeds.get(mdId) || []).map((c) => ({
        id: c.cid,
        attributes: { chapter: c.ch, readableAt: c.at, externalUrl: null, pages: 10 },
      }));
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/cz/titles/")) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    return new Response(JSON.stringify({ error: "unexpected url " + u }), { status: 500 });
  };
  return { fn, state };
}

function ch(cid, n, at) { return { cid, ch: String(n), at }; }

// ---- Helpers ---------------------------------------------------------------

function makeEnv(db, fetchStub) {
  return {
    DB: db,
    ENABLE_CRON: "1",
    MD_API: "https://md.test",
    ALLOWED_ORIGINS: "https://itzmangalol.online",
    GOOGLE_CLIENT_ID: "test-client-id",
  };
}

function seedUser(db, sub = "u1") {
  db.tables.users.set(sub, { sub, email: sub + "@example.com", name: "Test", picture: "", created_at: 0, updated_at: 0 });
  db.tables.sessions.set("tok-" + sub, { token: "tok-" + sub, sub, expires_at: Date.now() + 3600e3 });
}

function seedLibrary(db, sub, lib, updatedAt = Date.now()) {
  db.tables.libraries.set(sub, { sub, data: JSON.stringify(lib), updated_at: updatedAt });
}

function authedRequest(path, init = {}) {
  return new Request("https://api.test" + path, {
    ...init,
    headers: { Authorization: "Bearer tok-u1", "Content-Type": "application/json", ...(init.headers || {}) },
  });
}

// A library shaped like the client stores it: `fav` keys are AniList ids.
// 111 = manually bookmarked (has an md mapping), 222 = imported (no mapping
// until the client resolves one and sends it in the POST items).
function importedStyleLibrary() {
  return {
    fav: {
      "111": { t: "Alpha One", cover: "", since: "2026-12-01T00:00:00.000Z", status: "Reading" },
      "222": { t: "Beta Two", cover: "", since: "2026-12-20T00:00:00.000Z", status: "Reading", ch: 9, idMal: 54321, alts: ["Beta Two", "ベア・ツー"] },
    },
    hist: {},
    md: { "111": "md-a" }, // only the bookmarked one is mapped server-side
    mdal: {},
    cz: {},
    src: {},
    upd: {},
    lastSeen: {},
    dismissed: {},
    announced: [],
    chk: "",
    chkAt: 0,
    mdv: 2,
  };
}

// ---- Tests -----------------------------------------------------------------

test("POST /updates returns latest chapters for bookmarked AND imported titles", async (t) => {
  const db = makeDb();
  seedUser(db);
  seedLibrary(db, "u1", importedStyleLibrary());
  const stub = makeFetchStub();
  stub.state.feeds.set("md-a", [ch("c10", 10, "2026-12-21T00:00:00Z"), ch("c9", 9, "2026-12-14T00:00:00Z")]);
  stub.state.feeds.set("md-b", [ch("b10", 10, "2026-12-21T00:00:00Z"), ch("b9", 9, "2026-12-14T00:00:00Z")]);

  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db, stub);
  const origFetch = globalThis.fetch;
  globalThis.fetch = stub.fn;
  try {
    // The (fixed) client resolves the imported title's source mapping and sends
    // both series in one batch — server treats them identically.
    const res = await worker.fetch(authedRequest("/updates", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { al: 111, src: "md", md: "md-a" },
          { al: 222, src: "md", md: "md-b" }, // imported title
        ],
        force: true,
        ratings: ["safe", "suggestive"],
      }),
    }), env);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.ok(j.updates["111"] && j.updates["111"].length, "bookmarked title has updates");
    assert.ok(j.updates["222"] && j.updates["222"].length, "imported title has updates");
    assert.equal(j.updates["222"][0].ch, "10");

    // "Add a new chapter" for the imported title, then re-check with force.
    stub.state.feeds.set("md-b", [ch("b11", 11, "2026-12-22T00:00:00Z"), ch("b10", 10, "2026-12-21T00:00:00Z"), ch("b9", 9, "2026-12-14T00:00:00Z")]);
    const res2 = await worker.fetch(authedRequest("/updates", {
      method: "POST",
      body: JSON.stringify({
        items: [{ al: 222, src: "md", md: "md-b" }],
        force: true,
        ratings: ["safe", "suggestive"],
      }),
    }), env);
    const j2 = await res2.json();
    assert.equal(j2.ok, true);
    assert.equal(j2.updates["222"][0].ch, "11", "new chapter for the imported title is returned");

    // GET /updates (the cached path) serves both titles from the same
    // series_latest cache — no date/origin based exclusion of imports.
    const res3 = await worker.fetch(authedRequest("/updates"), env);
    const j3 = await res3.json();
    assert.equal(j3.ok, true);
    assert.ok(j3.updates["111"], "bookmarked title served from cache");
    assert.ok(j3.updates["222"], "imported title served from cache");
    assert.equal(j3.updates["222"][0].ch, "11");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("cron refreshes stale imported series even when favorites are fresh (no starvation)", async (t) => {
  const db = makeDb();
  seedUser(db);

  // 60 "manual" favorites with fresh caches + 1 recently imported (mapped) +
  // 1 unmapped entry that must simply be skipped.
  const fav = {};
  const md = {};
  const now = Date.now();
  for (let i = 1; i <= 60; i++) {
    fav[String(i)] = { t: "Manual " + i, cover: "", since: "2026-11-01T00:00:00.000Z" };
    md[String(i)] = "md-m" + i;
    db.tables.series_latest.set(i + "|safe-suggestive", {
      al_id: i + "|safe-suggestive", md_id: "md-m" + i,
      latest: JSON.stringify([ch("x" + i, 5, "2026-12-20T00:00:00Z")]),
      checked_at: now, // fresh -> cron must not spend requests on these
    });
  }
  fav["999"] = { t: "Imported One", cover: "", since: "2026-12-21T00:00:00.000Z" }; // imported, mapped, stale (no cache)
  md["999"] = "md-999";
  fav["888"] = { t: "Imported Unmapped", cover: "", since: "2026-12-21T00:00:00.000Z" }; // no md/cz mapping yet
  seedLibrary(db, "u1", { fav, hist: {}, md, mdal: {}, cz: {}, src: {}, upd: {}, lastSeen: {}, dismissed: {}, announced: [], chk: "", chkAt: 0, mdv: 2 });

  const stub = makeFetchStub();
  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db, stub);
  const origFetch = globalThis.fetch;
  globalThis.fetch = stub.fn;
  try {
    await worker.scheduled({}, env);
    const fetched = stub.state.calls.filter((u) => u.includes("/manga/") && u.includes("/feed"));
    assert.ok(
      fetched.some((u) => u.includes("md-999")),
      "the stale imported series was refreshed even though 60 fresh favorites come first"
    );
    assert.equal(fetched.length, 1, "only the stale series is refreshed (fresh ones skipped, unmapped skipped)");
    assert.ok(db.tables.series_latest.has("999|safe-suggestive"), "imported series cache row created");
    assert.ok(!stub.state.calls.some((u) => u.includes("888")), "unmapped entry does not crash or fetch");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("GET /comments loads top-level comments and does not throw on parentId", async (t) => {
  const db = makeDb();
  const sub = "u-comment";
  db.tables.users.set(sub, { sub, email: "c@example.com", name: "Commenter", picture: "", created_at: 0, updated_at: 0, public_id: "u_pub1" });
  db.tables.sessions.set("tok-c", { token: "tok-c", sub, expires_at: Date.now() + 3600e3 });
  const t0 = Date.now();
  db.tables.comments.set("c1", { id: "c1", al_id: "100", chapter_id: "", sub, name: "Commenter", picture: "", body: "Top level comment", created_at: t0, updated_at: t0, parent_id: null });
  db.tables.comments.set("c2", { id: "c2", al_id: "100", chapter_id: "", sub, name: "Commenter", picture: "", body: "Reply", created_at: t0 + 1000, updated_at: t0 + 1000, parent_id: "c1" });

  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db, makeFetchStub());
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 200 });
  try {
    const res = await worker.fetch(new Request("https://api.test/comments?alId=100&limit=50", { headers: { Authorization: "Bearer tok-c" } }), env);
    const j = await res.json();
    assert.equal(j.ok, true, "GET /comments returns ok (no ReferenceError on parentId)");
    assert.equal(j.comments.length, 1, "only the top-level comment is returned");
    assert.equal(j.comments[0].id, "c1");
    assert.equal(j.comments[0].user.publicId, "u_pub1");

    // Fetching replies for a specific parent also works.
    const res2 = await worker.fetch(new Request("https://api.test/comments?alId=100&parentId=c1&limit=50", { headers: { Authorization: "Bearer tok-c" } }), env);
    const j2 = await res2.json();
    assert.equal(j2.ok, true);
    assert.equal(j2.comments.length, 1, "the reply to c1 is returned");
    assert.equal(j2.comments[0].id, "c2");

    const res3 = await worker.fetch(new Request("https://api.test/comments?alId=100&includeReplies=1&limit=100", { headers: { Authorization: "Bearer tok-c" } }), env);
    const j3 = await res3.json();
    assert.equal(j3.ok, true);
    assert.equal(j3.comments.length, 2, "thread mode returns roots and replies together");
    assert.equal(j3.comments.find((c) => c.id === "c2").parentId, "c1");
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ---- Cron overlap lock + duplicate chapters -------------------------------

function cronTestLibrary() {
  return {
    fav: { "111": { t: "Alpha One", cover: "", since: "2026-12-01T00:00:00.000Z" } },
    hist: {}, md: { "111": "md-a" }, mdal: {}, cz: {}, src: {},
    upd: {}, lastSeen: {}, dismissed: {}, announced: [], chk: "", chkAt: 0, mdv: 2,
  };
}

test("cron skips while another run holds the lock, takes over a stale lock, releases after", async (t) => {
  const db = makeDb();
  seedUser(db);
  seedLibrary(db, "u1", cronTestLibrary());
  const stub = makeFetchStub();
  stub.state.feeds.set("md-a", [ch("c1", 1, "2026-12-21T00:00:00Z")]);
  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db, stub);
  const origFetch = globalThis.fetch;
  globalThis.fetch = stub.fn;
  try {
    const feeds = () => stub.state.calls.filter((u) => u.includes("/feed"));

    // A fresh lock held by a still-running run: this fire must skip entirely.
    db.tables.cron_locks.set("refresh", { id: "refresh", started_at: Date.now(), finished_at: 0 });
    await worker.scheduled({}, env);
    assert.equal(feeds().length, 0, "no source fetches while the lock is held");
    assert.equal(db.tables.cron_runs.length, 1, "the skipped fire is recorded");
    assert.equal(db.tables.cron_runs[0].skipped_lock, 1);

    // A stale lock (crashed run, older than the 10 min takeover threshold):
    // this fire takes it over and refreshes.
    db.tables.cron_locks.set("refresh", { id: "refresh", started_at: Date.now() - 11 * 60 * 1000, finished_at: 0 });
    await worker.scheduled({}, env);
    assert.equal(feeds().length, 1, "stale lock is taken over and the series refreshed");
    assert.equal(db.tables.cron_runs.length, 2);
    assert.equal(db.tables.cron_runs[1].skipped_lock, 0);
    assert.equal(db.tables.cron_runs[1].refreshed, 1);
    assert.ok(Number(db.tables.cron_locks.get("refresh").finished_at) > 0, "lock is released after the run");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("cron stores deduplicated chapters (re-uploads do not duplicate)", async (t) => {
  const db = makeDb();
  seedUser(db);
  seedLibrary(db, "u1", cronTestLibrary());
  const stub = makeFetchStub();
  // Same chapter number under two ids (re-upload), then the previous chapter.
  stub.state.feeds.set("md-a", [
    ch("c10-new", 10, "2026-12-22T00:00:00Z"),
    ch("c10-old", 10, "2026-12-21T00:00:00Z"),
    ch("c9", 9, "2026-12-14T00:00:00Z"),
  ]);
  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db, stub);
  const origFetch = globalThis.fetch;
  globalThis.fetch = stub.fn;
  try {
    await worker.scheduled({}, env);
    const row = db.tables.series_latest.get("111|safe-suggestive");
    assert.ok(row, "cache row written");
    const latest = JSON.parse(row.latest);
    assert.equal(latest.length, 2, "duplicate chapter number collapsed to one entry");
    assert.equal(latest[0].cid, "c10-new", "newest entry for the chapter is kept");
    assert.equal(latest[1].ch, "9");
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ---- Proxy route fallback + Comizy chapter parsing -------------------------

test("proxy routes are served in-process when MD_API is not configured", async (t) => {
  const { default: worker } = await import("../src/index.js");
  const env = { DB: makeDb(), ALLOWED_ORIGINS: "https://itzmangalol.online" };
  const origFetch = globalThis.fetch;
  let seen = "";
  globalThis.fetch = async (url) => {
    seen = String(url);
    return new Response(JSON.stringify({ data: { id: "md-1" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    for (const [path, upstream] of [
      ["/manga?limit=1", /^https:\/\/api\.mangadex\.org\/manga\?limit=1$/],
      ["/chapter?limit=1", /^https:\/\/api\.mangadex\.org\/chapter\?limit=1$/],
    ]) {
      const res = await worker.fetch(new Request("https://api.test" + path, {
        headers: { Origin: "https://itzmangalol.online" },
      }), env);
      assert.equal(res.status, 200, `${path} is served by the in-process proxy`);
      assert.match(seen, upstream);
      assert.equal(res.headers.get("access-control-allow-origin"), "https://itzmangalol.online");
      const j = await res.json();
      assert.equal(j.data.id, "md-1");
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /updates uses in-process proxy and parses Comizy chapter names", async (t) => {
  const db = makeDb();
  seedUser(db);
  seedLibrary(db, "u1", {
    fav: { "111": { t: "Alpha One", cover: "", since: "2026-12-01T00:00:00.000Z" } },
    hist: {}, md: {}, mdal: {}, cz: { "111": "cz1" }, src: {}, upd: {}, lastSeen: {},
    dismissed: {}, announced: [], chk: "", chkAt: 0, mdv: 2,
  });
  const { default: worker } = await import("../src/index.js");
  const env = makeEnv(db);
  delete env.MD_API; // production default: no external proxy configured
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/titles/cz1/chapters")) {
      return new Response(JSON.stringify({
        data: {
          chapters: [
            { id: "c201", name: "Chapter 201", updated_at: "2026-12-20T00:00:00Z" },
            { id: "c202", name: "Chapter 202", updated_at: "2026-12-21T00:00:00Z" },
          ],
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected " + url }), { status: 500 });
  };
  try {
    const res = await worker.fetch(authedRequest("/updates", {
      method: "POST",
      body: JSON.stringify({ items: [{ al: 111, src: "cz", cz: "cz1" }], force: true, ratings: ["safe", "suggestive"] }),
    }), env);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.ok(j.updates["111"] && j.updates["111"].length, "Comizy chapters returned");
    assert.equal(j.updates["111"][0].ch, "202", "chapter number parsed from 'Chapter 202'");
    assert.ok(!calls.some((u) => u.includes("workers.dev")), "backend did not fetch itself over HTTP");
    assert.ok(db.tables.series_latest.has("111|cz|safe-suggestive"), "Comizy cache key keeps source segment");
  } finally {
    globalThis.fetch = origFetch;
  }
});
