const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function corsHeaders(env, request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Default: allow the app origins used by this project.
  const defaults = ["https://itzmangalol.online","https://www.itzmangalol.online","https://schiwi27790.github.io","https://itzmangalol.jaysw020.workers.dev"];
  const list = allowed.length ? allowed : defaults;
  const allowOrigin = list.includes(origin) ? origin : list[0];
  return {
    "access-control-allow-origin": allowOrigin,
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    "access-control-allow-headers": "Content-Type,Authorization",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

function withCors(env, request, res) {
  const headers = new Headers(res.headers);
  const cors = corsHeaders(env, request);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function safeText(v, max = 200) {
  return String(v ?? "").slice(0, max);
}

function now() {
  return Date.now();
}

function makeToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyGoogleCredential(credential, env) {
  const idToken = safeText(credential, 5000);
  if (!idToken) throw new Error("Missing credential");

  const resp = await fetch(
    "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken)
  );
  const payload = await resp.json().catch(() => null);
  if (!resp.ok || !payload || !payload.sub) {
    throw new Error("Invalid Google credential");
  }

  const expectedAud = safeText(env.GOOGLE_CLIENT_ID, 300);
  if (expectedAud && payload.aud !== expectedAud) {
    throw new Error("Google credential audience mismatch");
  }

  const exp = Number(payload.exp || 0) * 1000;
  if (exp && exp < now()) {
    throw new Error("Google credential expired");
  }

  const emailVerified = String(payload.email_verified ?? "true");
  if (emailVerified === "false") {
    throw new Error("Google email not verified");
  }

  return {
    sub: safeText(payload.sub, 128),
    email: safeText(payload.email || "", 200),
    name: safeText(payload.name || payload.given_name || "Google user", 120),
    picture: safeText(payload.picture || "", 500),
  };
}

async function getSession(env, request) {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  const token = m ? safeText(m[1], 200) : "";
  if (!token) return null;

  const row = await env.DB.prepare(
    `SELECT s.token, s.sub, s.expires_at, u.email, u.name, u.picture
     FROM sessions s
     JOIN users u ON u.sub = s.sub
     WHERE s.token = ?`
  )
    .bind(token)
    .first();

  if (!row) return null;
  if (Number(row.expires_at) < now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
    return null;
  }
  return {
    token,
    user: {
      sub: safeText(row.sub, 128),
      email: safeText(row.email || "", 200),
      name: safeText(row.name || "", 120),
      picture: safeText(row.picture || "", 500),
    },
  };
}

function normalizeLibrary(input) {
  const src = input && typeof input === "object" ? input : {};
  const lib = {
    fav: src.fav && typeof src.fav === "object" ? src.fav : {},
    hist: src.hist && typeof src.hist === "object" ? src.hist : {},
    md: src.md && typeof src.md === "object" ? src.md : {},
    mdal: src.mdal && typeof src.mdal === "object" ? src.mdal : {},
    cz: src.cz && typeof src.cz === "object" ? src.cz : {},
    src: src.src && typeof src.src === "object" ? src.src : {},
    upd: src.upd && typeof src.upd === "object" ? src.upd : {},
    lastSeen: src.lastSeen && typeof src.lastSeen === "object" ? src.lastSeen : {},
    dismissed: src.dismissed && typeof src.dismissed === "object" ? src.dismissed : {},
    chk: typeof src.chk === "string" ? src.chk.slice(0, 60) : "",
    chkAt: Number.isFinite(Number(src.chkAt)) ? Number(src.chkAt) : 0,
    nickname: typeof src.nickname === "string" ? src.nickname.slice(0, 40) : "",
    originFilter: typeof src.originFilter === "string" ? src.originFilter.slice(0, 8) : "",
    mdv: 2,
    updatedAt: Number.isFinite(Number(src.updatedAt)) ? Number(src.updatedAt) : now(),
  };
  // Prevent oversized payloads from blowing up D1/storage.
  const raw = JSON.stringify(lib);
  if (raw.length > 900000) {
    // Trim history/fav maps if extremely large.
    const trimObj = (obj, maxKeys) => {
      const keys = Object.keys(obj || {});
      if (keys.length <= maxKeys) return obj;
      const out = {};
      for (const k of keys.slice(-maxKeys)) out[k] = obj[k];
      return out;
    };
    lib.hist = trimObj(lib.hist, 1000);
    lib.fav = trimObj(lib.fav, 2000);
    lib.upd = trimObj(lib.upd, 500);
  }
  return lib;
}

// ---- Per-user settings ----
const CONTENT_RATINGS = ["safe", "suggestive", "erotica", "pornographic"];
const HOME_SECTION_IDS = ["upd", "hist", "hot", "recs", "explore"];
let settingsTableReady = false;

async function ensureSettingsTable(env) {
  if (settingsTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS user_settings (
      sub TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
    )`
  ).run();
  settingsTableReady = true;
}

function normalizeRatings(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const out = {
    safe: src.safe !== false,
    suggestive: src.suggestive !== false,
    erotica: src.erotica === true,
    pornographic: src.pornographic === true,
  };
  if (!CONTENT_RATINGS.some((k) => out[k])) out.safe = true;
  return out;
}

function normalizeRatingList(input) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];
  const set = new Set(arr.map((v) => String(v || "").trim().toLowerCase()));
  const list = CONTENT_RATINGS.filter((k) => set.has(k));
  return list.length ? list : ["safe", "suggestive"];
}

function normalizeSettings(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const home = [];
  if (Array.isArray(src.homeSections)) {
    for (const id of src.homeSections) {
      if (HOME_SECTION_IDS.includes(id) && !home.includes(id)) home.push(id);
    }
  }
  for (const id of HOME_SECTION_IDS) if (!home.includes(id)) home.push(id);
  const hidden = [];
  if (Array.isArray(src.hiddenSections)) {
    for (const id of src.hiddenSections) {
      if (HOME_SECTION_IDS.includes(id) && !hidden.includes(id)) hidden.push(id);
    }
  }
  const theme = src.theme === "light" || src.theme === "system" || src.theme === "dark" ? src.theme : "dark";
  const origin = typeof src.origin === "string" && /^(|JP|KR|CN)$/.test(src.origin) ? src.origin : "";
  const adultConfirmed = src.adultConfirmed === true;
  const ratings = normalizeRatings(src.ratings);
  // Mature ratings are only allowed after the 18+ confirmation flag is set.
  if (!adultConfirmed) {
    ratings.erotica = false;
    ratings.pornographic = false;
  }
  if (!CONTENT_RATINGS.some((k) => ratings[k])) ratings.safe = true;
  return {
    ratings,
    origin,
    theme,
    homeSections: home,
    hiddenSections: hidden,
    adultConfirmed,
    mode: src.mode === "paged" ? "paged" : "scroll",
    fit: src.fit === true,
    saver: src.saver === true,
    autoCheck: src.autoCheck !== false,
  };
}

async function getSettingsRow(env, sub) {
  await ensureSettingsTable(env);
  const row = await env.DB.prepare("SELECT data FROM user_settings WHERE sub = ?")
    .bind(String(sub))
    .first();
  if (!row || !row.data) return null;
  try {
    return normalizeSettings(JSON.parse(row.data));
  } catch {
    return null;
  }
}

async function handleGetSettings(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const settings = await getSettingsRow(env, session.user.sub);
  return json({ ok: true, settings });
}

async function handlePutSettings(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJson(request);
  const settings = normalizeSettings(body && body.settings);
  const t = now();
  await ensureSettingsTable(env);
  await env.DB.prepare(
    `INSERT INTO user_settings (sub, data, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`
  )
    .bind(session.user.sub, JSON.stringify(settings), t)
    .run();
  return json({ ok: true, settings, updatedAt: t });
}

async function handleAuthGoogle(request, env) {
  const body = await readJson(request);
  const credential = body && body.credential;
  const user = await verifyGoogleCredential(credential, env);
  const t = now();

  await env.DB.prepare(
    `INSERT INTO users (sub, email, name, picture, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET
       email=excluded.email,
       name=excluded.name,
       picture=excluded.picture,
       updated_at=excluded.updated_at`
  )
    .bind(user.sub, user.email, user.name, user.picture, t, t)
    .run();

  const token = makeToken();
  const expiresAt = t + 1000 * 60 * 60 * 24 * 30; // 30 days
  await env.DB.prepare(
    `INSERT INTO sessions (token, sub, expires_at, created_at) VALUES (?, ?, ?, ?)`
  )
    .bind(token, user.sub, expiresAt, t)
    .run();

  const libRow = await env.DB.prepare(
    "SELECT data FROM libraries WHERE sub = ?"
  )
    .bind(user.sub)
    .first();

  let library = normalizeLibrary({});
  if (libRow && libRow.data) {
    try {
      library = normalizeLibrary(JSON.parse(libRow.data));
    } catch {
      library = normalizeLibrary({});
    }
  }

  const settings = await getSettingsRow(env, user.sub);
  return json({ ok: true, token, user, library, settings });
}

async function handleGetLibrary(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

  const row = await env.DB.prepare("SELECT data, updated_at FROM libraries WHERE sub = ?")
    .bind(session.user.sub)
    .first();

  let library = normalizeLibrary({});
  if (row && row.data) {
    try {
      library = normalizeLibrary(JSON.parse(row.data));
    } catch {
      library = normalizeLibrary({});
    }
  }
  return json({ ok: true, library, updatedAt: row ? Number(row.updated_at || 0) : 0 });
}

async function handlePutLibrary(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

  const body = await readJson(request);
  const library = normalizeLibrary(body && body.library);
  const t = now();
  library.updatedAt = t;

  await env.DB.prepare(
    `INSERT INTO libraries (sub, data, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`
  )
    .bind(session.user.sub, JSON.stringify(library), t)
    .run();

  return json({ ok: true, updatedAt: t });
}

async function handleLogout(request, env) {
  const session = await getSession(env, request);
  if (session) {
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(session.token).run();
  }
  return json({ ok: true });
}

// ---- Automatic chapter updates ----
// The backend fetches MangaDex feeds for saved series server-side (parallel +
// cached in D1), so browsers never check series one by one. A cron refresh
// keeps the cache warm; GET /updates serves it instantly, POST /updates
// forces a fresh check.

const UPD_CACHE_TTL = 20 * 60 * 1000; // ms; cache considered fresh for 20 min
const UPD_MAX_ITEMS = 400;
const UPD_CONCURRENCY = 8;

function mdApiBase(env) {
  return safeText(env.MD_API || "https://cool-bread-66ad.jaysw020.workers.dev", 300).replace(/\/+$/, "");
}

function safeIdStr(v) {
  return String(v ?? "").trim().slice(0, 64);
}

function safeAlNum(v) {
  const n = Number(String(v ?? "").trim());
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

async function mdLatestChapters(env, mdId, ratings) {
  const ratingsParam = normalizeRatingList(ratings)
    .map((r) => "contentRating[]=" + encodeURIComponent(r))
    .join("&");
  const url =
    mdApiBase(env) +
    "/manga/" + encodeURIComponent(mdId) +
    "/feed?limit=8&translatedLanguage[]=en&order[chapter]=desc&order[readableAt]=desc&includeExternalUrl=1&" + ratingsParam;
  const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("MangaDex returned " + r.status);
  const j = await r.json().catch(() => null);
  const list = Array.isArray(j && j.data) ? j.data : [];
  const out = [];
  for (const c of list) {
    const at = (c && c.attributes) || {};
    const cid = safeIdStr(c && c.id);
    const raw = at.chapter;
    if (!cid || raw == null) continue;
    const ext = String(at.externalUrl || "").trim();
    if (!ext && !at.pages) continue;
    out.push({ cid, ch: String(raw).slice(0, 20), at: String(at.readableAt || at.publishAt || "").slice(0, 40), url: ext.startsWith("https://") ? ext : "" });
    if (out.length >= 8) break;
  }
  return out;
}

async function czLatestChapters(env, czId) {
  const url = mdApiBase(env) + "/cz/titles/" + encodeURIComponent(czId) + "/chapters?cv=" + now();
  const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("Comizy returned " + r.status);
  const j = await r.json().catch(() => null);
  const list = j && j.data && Array.isArray(j.data.chapters) ? j.data.chapters : [];
  const out = [];
  for (const c of list) {
    const cid = safeIdStr(c && c.id);
    if (!cid) continue;
    const name = String((c && c.name) || "");
    const m = name.match(/(?:chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue; // skip notices/specials (no numeric chapter to track)
    out.push({ cid, ch: m[1].slice(0, 20), at: String((c && c.updated_at) || "").slice(0, 40), url: "" });
    if (out.length >= 8) break;
  }
  return out;
}

async function getLatestCache(env, alId) {
  const row = await env.DB.prepare(
    "SELECT md_id, latest, checked_at FROM series_latest WHERE al_id = ?"
  )
    .bind(String(alId))
    .first();
  if (!row) return null;
  let latest = [];
  try { latest = JSON.parse(row.latest || "[]"); } catch { latest = []; }
  return { srcId: safeIdStr(row.md_id), latest, checkedAt: Number(row.checked_at || 0) };
}

async function putLatestCache(env, alId, srcId, latest) {
  await env.DB.prepare(
    `INSERT INTO series_latest (al_id, md_id, latest, checked_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(al_id) DO UPDATE SET md_id=excluded.md_id, latest=excluded.latest, checked_at=excluded.checked_at`
  )
    .bind(String(alId), safeIdStr(srcId), JSON.stringify(latest), now())
    .run();
}

// Stores the active source's series id in the existing md_id column so both
// MangaDex UUIDs and Comizy ids fit without a schema migration.
async function updateSeries(env, alId, src, srcId, force, ratings) {
  const ratingList = normalizeRatingList(ratings);
  const ratingKey = ratingList.join("-");
  // Cache is keyed per content-rating filter so a mature-enabled response can
  // never be reused for a safe-only reader (and vice versa).
  const cacheKey = String(alId) + "|" + ratingKey;
  const cached = await getLatestCache(env, cacheKey);
  if (!force && cached && cached.srcId === srcId && now() - cached.checkedAt < UPD_CACHE_TTL && cached.latest.length) {
    return { cached: true, latest: cached.latest };
  }
  const latest = src === "cz" ? await czLatestChapters(env, srcId) : await mdLatestChapters(env, srcId, ratingList);
  await putLatestCache(env, cacheKey, srcId, latest);
  return { cached: false, latest };
}

async function handleUpdatesPost(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

  const body = await readJson(request);
  const items = Array.isArray(body && body.items) ? body.items.slice(0, UPD_MAX_ITEMS) : [];
  const force = !!(body && body.force);
  let ratings = null;
  if (body && (Array.isArray(body.ratings) || typeof body.ratings === "string")) {
    ratings = normalizeRatingList(body.ratings);
  } else {
    const saved = await getSettingsRow(env, session.user.sub);
    ratings = saved ? normalizeRatingList(CONTENT_RATINGS.filter((k) => saved.ratings[k])) : normalizeRatingList(null);
  }

  const updates = {};
  const failedIds = [];
  let checked = 0, matched = 0, failed = 0;
  for (let i = 0; i < items.length; i += UPD_CONCURRENCY) {
    const batch = items.slice(i, i + UPD_CONCURRENCY);
    await Promise.all(batch.map(async (it) => {
      const alId = safeAlNum(it && it.al);
      let src = it && it.src === "cz" ? "cz" : "md";
      let srcId = src === "cz" ? safeIdStr(it && it.cz) : safeIdStr(it && it.md);
      if (!srcId) {
        const alt = src === "cz" ? safeIdStr(it && it.md) : safeIdStr(it && it.cz);
        if (alt) {
          src = src === "cz" ? "md" : "cz";
          srcId = alt;
        }
      }
      if (!alId || !srcId) { failed++; if (alId) failedIds.push(String(alId)); return; }
      checked++;
      try {
        const r = await updateSeries(env, alId, src, srcId, force, ratings);
        matched++;
        if (r.latest.length) updates[String(alId)] = r.latest;
      } catch {
        failed++;
        failedIds.push(String(alId));
      }
    }));
  }

  return json({ ok: true, updates, checked, matched, failed, failedIds, at: now() });
}

async function handleUpdatesGet(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

  const url = new URL(request.url);
  let ratings = null;
  if (url.searchParams.has("ratings")) {
    ratings = normalizeRatingList(url.searchParams.get("ratings"));
  } else {
    const saved = await getSettingsRow(env, session.user.sub);
    ratings = saved ? normalizeRatingList(CONTENT_RATINGS.filter((k) => saved.ratings[k])) : normalizeRatingList(null);
  }
  const ratingKey = ratings.join("-");

  const row = await env.DB.prepare("SELECT data FROM libraries WHERE sub = ?")
    .bind(session.user.sub)
    .first();
  let favKeys = [];
  if (row && row.data) {
    try {
      const lib = JSON.parse(row.data);
      const fav = lib && lib.fav && typeof lib.fav === "object" ? lib.fav : {};
      favKeys = Object.keys(fav).map(safeAlNum).filter(Boolean).slice(0, UPD_MAX_ITEMS);
    } catch { favKeys = []; }
  }
  const updates = {};
  let newest = 0;
  for (let i = 0; i < favKeys.length; i += 40) {
    const batch = favKeys.slice(i, i + 40).map((k) => String(k) + "|" + ratingKey);
    const rows = await env.DB.prepare(
      `SELECT al_id, latest, checked_at FROM series_latest WHERE al_id IN (${batch.map(() => "?").join(",")})`
    )
      .bind(...batch.map(String))
      .all();
    for (const r of rows && rows.results ? rows.results : []) {
      const at = Number(r.checked_at || 0);
      if (now() - at > 6 * 60 * 60 * 1000) continue; // stale beyond 6h
      let latest = [];
      try { latest = JSON.parse(r.latest || "[]"); } catch { continue; }
      const alKey = String(r.al_id || "").split("|")[0];
      if (latest.length && alKey) { updates[alKey] = latest; newest = Math.max(newest, at); }
    }
  }
  return json({ ok: true, updates, at: newest || now() });
}

async function refreshCron(env) {
  // Refresh cached updates for series saved in any library, newest libraries first.
  const rows = await env.DB.prepare(
    "SELECT sub, data FROM libraries ORDER BY updated_at DESC LIMIT 200"
  ).all();
  let done = 0;
  for (const row of rows && rows.results ? rows.results : []) {
    if (done >= 250) break;
    let lib = null;
    try { lib = JSON.parse(row.data || "{}"); } catch { continue; }
    const fav = lib && lib.fav && typeof lib.fav === "object" ? lib.fav : {};
    const md = lib && lib.md && typeof lib.md === "object" ? lib.md : {};
    const mdal = lib && lib.mdal && typeof lib.mdal === "object" ? lib.mdal : {};
    const cz = lib && lib.cz && typeof lib.cz === "object" ? lib.cz : {};
    const srcMap = lib && lib.src && typeof lib.src === "object" ? lib.src : {};
    const reverse = {};
    for (const [m, a] of Object.entries(mdal)) {
      const mdId = safeIdStr(m), alId = safeAlNum(a);
      if (mdId && alId) reverse[alId] = mdId;
    }
    const jobs = [];
    for (const [al, _f] of Object.entries(fav)) {
      const alId = safeAlNum(al);
      if (!alId || done + jobs.length >= 250) continue;
      let src = srcMap[al] === "cz" ? "cz" : "md";
      const mdId = safeIdStr(md[al]) || reverse[alId] || "";
      const czId = safeIdStr(cz[al]);
      let srcId = src === "cz" ? czId : mdId;
      if (!srcId) {
        if (src === "cz") { src = "md"; srcId = mdId; }
        else if (czId) { src = "cz"; srcId = czId; }
      }
      if (!srcId) continue;
      jobs.push([alId, src, srcId]);
    }
    for (let i = 0; i < jobs.length; i += UPD_CONCURRENCY) {
      const batch = jobs.slice(i, i + UPD_CONCURRENCY);
      await Promise.all(batch.map(async ([alId, src, srcId]) => {
        try { await updateSeries(env, alId, src, srcId, true, ["safe", "suggestive"]); done++; } catch { done++; }
      }));
    }
  }
  return { refreshed: done };
}

// ---- Reader requests (floating "Request" button) ----
const MAX_REQUEST_NAME = 120;
const MAX_REQUEST_CHAPTERS = 60;
const MAX_REQUEST_NOTES = 400;
const REQUEST_STATUSES = ["new", "added", "dismissed"];
let requestsTableReady = false;

function adminEmail(env) {
  return safeText(env.ADMIN_EMAIL || "itzmangalol.official@gmail.com", 200).toLowerCase();
}

function isAdminEmail(env, email) {
  const e = safeText(email, 200).toLowerCase();
  return !!e && e === adminEmail(env);
}

async function ensureRequestsTable(env) {
  if (requestsTableReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      chapters TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      created_at INTEGER NOT NULL
    )`
  ).run();
  await env.DB.prepare(
    `CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at DESC)`
  ).run();
  requestsTableReady = true;
}

// Public: a reader submits a request. No sign-in required.
async function handlePostRequest(request, env) {
  const body = await readJson(request);
  const name = safeText(body && body.name, MAX_REQUEST_NAME).trim();
  const chapters = safeText(body && body.chapters, MAX_REQUEST_CHAPTERS).trim();
  const notes = safeText(body && body.notes, MAX_REQUEST_NOTES).trim();
  if (!name) return json({ ok: false, error: "Missing name" }, 400);
  await ensureRequestsTable(env);
  const id = makeToken();
  await env.DB.prepare(
    `INSERT INTO requests (id, name, chapters, notes, status, created_at) VALUES (?, ?, ?, ?, 'new', ?)`
  ).bind(id, name, chapters, notes, now()).run();
  return json({ ok: true, id }, 201);
}

// ---- Registration counter ----
// Returns the total number of registered users (from the users table).
async function handleAdminGetRegistrationCount(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isAdminEmail(env, session.user.email)) return json({ ok: false, error: "Forbidden" }, 403);
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM users"
  ).first();
  const cnt = Number(row && row.cnt ? row.cnt : 0);
  return json({ ok: true, count: cnt });
}

// Admin only: list all requests, newest first.
async function handleAdminGetRequests(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isAdminEmail(env, session.user.email)) return json({ ok: false, error: "Forbidden" }, 403);
  await ensureRequestsTable(env);
  const rows = await env.DB.prepare(
    `SELECT id, name, chapters, notes, status, created_at FROM requests ORDER BY created_at DESC LIMIT 500`
  ).all();
  const requests = (rows && rows.results ? rows.results : []).map((r) => ({
    id: safeText(r.id),
    name: safeText(r.name, MAX_REQUEST_NAME),
    chapters: safeText(r.chapters, MAX_REQUEST_CHAPTERS),
    notes: safeText(r.notes, MAX_REQUEST_NOTES),
    status: safeText(r.status, 20) || "new",
    createdAt: Number(r.created_at || 0),
  }));
  return json({ ok: true, requests, count: requests.length });
}

// Admin only: update a request's status, or remove it.
async function handleAdminUpdateRequest(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isAdminEmail(env, session.user.email)) return json({ ok: false, error: "Forbidden" }, 403);
  const body = await readJson(request);
  const id = safeText(body && body.id, 64);
  if (!id) return json({ ok: false, error: "Missing id" }, 400);
  await ensureRequestsTable(env);
  if (body && body.remove) {
    await env.DB.prepare(`DELETE FROM requests WHERE id = ?`).bind(id).run();
    return json({ ok: true, removed: id });
  }
  const status = safeText(body && body.status, 20);
  if (!REQUEST_STATUSES.includes(status)) return json({ ok: false, error: "Bad status" }, 400);
  await env.DB.prepare(`UPDATE requests SET status = ? WHERE id = ?`).bind(status, id).run();
  return json({ ok: true, id, status });
}

// ---- Comments ----
const MAX_COMMENT_BODY = 2000;
const DEFAULT_COMMENT_LIMIT = 50;

function safeSeriesKey(v) {
  const s = String(v ?? "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(s) ? s : "";
}

function safeBody(v) {
  return String(v ?? "").trim().slice(0, MAX_COMMENT_BODY);
}

async function handleGetComments(request, env) {
  const url = new URL(request.url);
  const alId = safeSeriesKey(url.searchParams.get("alId"));
  const chapterId = safeText(url.searchParams.get("chapterId"), 64);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || DEFAULT_COMMENT_LIMIT), 1), 100);
  const before = safeText(url.searchParams.get("before"), 64);
  if (!alId) return json({ ok: false, error: "Missing alId" }, 400);

  let query = `SELECT id, al_id, chapter_id, sub, name, picture, body, created_at, updated_at FROM comments WHERE al_id = ?`;
  const params = [alId];
  if (chapterId) {
    query += ` AND chapter_id = ?`;
    params.push(chapterId);
  } else {
    query += ` AND chapter_id = ''`;
  }
  if (before) {
    query += ` AND created_at < ?`;
    params.push(before);
  }
  query += ` ORDER BY created_at DESC LIMIT ?`;
  params.push(limit);

  const rows = await env.DB.prepare(query).bind(...params).all();
  const comments = (rows && rows.results ? rows.results : []).map(r => ({
    id: safeText(r.id),
    alId: safeText(r.al_id),
    chapterId: safeText(r.chapter_id || ""),
    user: {
      sub: safeText(r.sub),
      name: safeText(r.name, 120),
      picture: safeText(r.picture || "", 500),
    },
    body: safeText(r.body, MAX_COMMENT_BODY),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
  }));
  return json({ ok: true, comments, count: comments.length });
}

async function handlePostComment(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);

  const body = await readJson(request);
  const alId = safeSeriesKey(body && body.alId);
  const chapterId = safeText(body && body.chapterId, 64);
  const commentBody = safeBody(body && body.body);
  if (!alId) return json({ ok: false, error: "Missing alId" }, 400);
  if (!commentBody) return json({ ok: false, error: "Comment is empty" }, 400);

  const id = makeToken();
  const t = now();
  await env.DB.prepare(
    `INSERT INTO comments (id, al_id, chapter_id, sub, name, picture, body, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, alId, chapterId, session.user.sub, session.user.name, session.user.picture, commentBody, t, t)
    .run();

  return json({
    ok: true,
    comment: {
      id,
      alId,
      chapterId,
      user: session.user,
      body: commentBody,
      createdAt: t,
      updatedAt: t,
    },
  }, 201);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return withCors(env, request, new Response(null, { status: 204 }));
    }

    try {
      let res;
      if (request.method === "GET" && url.pathname === "/health") {
        res = json({ ok: true, service: "itzmangalol-backend" });
      } else if (request.method === "POST" && url.pathname === "/auth/google") {
        res = await handleAuthGoogle(request, env);
      } else if (request.method === "GET" && url.pathname === "/library") {
        res = await handleGetLibrary(request, env);
      } else if (request.method === "PUT" && url.pathname === "/library") {
        res = await handlePutLibrary(request, env);
      } else if (request.method === "GET" && url.pathname === "/settings") {
        res = await handleGetSettings(request, env);
      } else if (request.method === "PUT" && url.pathname === "/settings") {
        res = await handlePutSettings(request, env);
      } else if (request.method === "GET" && url.pathname === "/updates") {
        res = await handleUpdatesGet(request, env);
      } else if (request.method === "POST" && url.pathname === "/updates") {
        res = await handleUpdatesPost(request, env);
      } else if (request.method === "POST" && url.pathname === "/requests") {
        res = await handlePostRequest(request, env);
      } else if (request.method === "GET" && url.pathname === "/comments") {
        res = await handleGetComments(request, env);
      } else if (request.method === "POST" && url.pathname === "/comments") {
        res = await handlePostComment(request, env);
      } else if (request.method === "GET" && url.pathname === "/admin/requests") {
        res = await handleAdminGetRequests(request, env);
      } else if (request.method === "POST" && url.pathname === "/admin/requests") {
        res = await handleAdminUpdateRequest(request, env);
      } else if (request.method === "POST" && url.pathname === "/auth/logout") {
        res = await handleLogout(request, env);
      } else if (request.method === "GET" && url.pathname === "/admin/registration-count") {
        res = await handleAdminGetRegistrationCount(request, env);
      } else {
        res = json({ ok: false, error: "Not found" }, 404);
      }
      return withCors(env, request, res);
    } catch (err) {
      const message = safeText(err && err.message ? err.message : "Server error", 200);
      const status = /Unauthorized|Invalid Google|audience|expired|Missing credential/i.test(message) ? 401 : 500;
      return withCors(env, request, json({ ok: false, error: message }, status));
    }
  },

  async scheduled(_event, env) {
    // Disabled 2026-12-21: the heavy refreshCron() run (up to 250 forced
    // subrequests + 200 library parses per invocation) exceeded free-plan
    // limits on every fire/retry, and Cloudflare auto-suspended the whole
    // Worker minutes later (empty 404 on all routes). Updates are served
    // on demand via GET/POST /updates instead. To re-enable, restore this
    // call AND add a light cron schedule in wrangler.toml.
    if (env && env.ENABLE_CRON === "1") await refreshCron(env);
  },
};
