import { handleProxy } from "../../proxy/worker.js";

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
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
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
    asura: src.asura && typeof src.asura === "object" ? src.asura : {},
    ezmanga: src.ezmanga && typeof src.ezmanga === "object" ? src.ezmanga : {},
    mangafreak: src.mangafreak && typeof src.mangafreak === "object" ? src.mangafreak : {},
    flame: src.flame && typeof src.flame === "object" ? src.flame : {},
    src: src.src && typeof src.src === "object" ? src.src : {},
    upd: src.upd && typeof src.upd === "object" ? src.upd : {},
    lastSeen: src.lastSeen && typeof src.lastSeen === "object" ? src.lastSeen : {},
    dismissed: src.dismissed && typeof src.dismissed === "object" ? src.dismissed : {},
    announced: Array.isArray(src.announced) ? src.announced.map((x) => safeText(x, 120)).filter(Boolean).slice(-300) : [],
    chk: typeof src.chk === "string" ? src.chk.slice(0, 60) : "",
    chkAt: Number.isFinite(Number(src.chkAt)) ? Number(src.chkAt) : 0,
    nickname: censorProfanity(typeof src.nickname === "string" ? src.nickname.slice(0, 40) : ""),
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
    lib.announced = Array.isArray(lib.announced) ? lib.announced.slice(-300) : [];
  }
  return lib;
}

// ---- Per-user settings ----
const CONTENT_RATINGS = ["safe", "suggestive", "erotica", "pornographic"];
const HOME_SECTION_IDS = ["upd", "hist", "hot", "recs", "explore"];
const CONTENT_TYPES = ["manga", "manhwa", "manhua", "other"];
const DEMOGRAPHICS = ["shounen", "shoujo", "seinen", "josei"];
const BLOCKABLE_GENRES = ["Action","Adventure","Boys Love","Comedy","Crime","Drama","Ecchi","Fantasy","Girls Love","Harem","Historical","Horror","Isekai","Magical Girls","Mahou Shoujo","Medical","Mecha","Mystery","Philosophical","Psychological","Romance","Sci-Fi","Slice of Life","Smut","Sports","Superhero","Thriller","Tragedy","Wuxia","Hentai","Adult"];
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

function normalizeProfilePrivacy(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  return {
    showProfile: src.showProfile === true,
    showHistory: src.showHistory === true,
    showLibrary: src.showLibrary === true,
    showStats: src.showStats === true,
  };
}
function normalizeStringSelection(input, allowed) {
  if (!Array.isArray(input)) return allowed.slice();
  const selected = [];
  for (const value of input) {
    const item = safeText(value, 30).trim().toLowerCase();
    if (allowed.includes(item) && !selected.includes(item)) selected.push(item);
  }
  return selected.length ? selected : allowed.slice();
}
function normalizeBlockedGenres(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const value of input) {
    const name = safeText(value, 40).trim();
    if (BLOCKABLE_GENRES.includes(name) && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 40);
}
function normalizeBlockedTags(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const value of input) {
    const name = safeText(value, 50).trim().replace(/\s+/g, " ");
    if (name && !out.some((item) => item.toLowerCase() === name.toLowerCase())) out.push(name);
    if (out.length >= 50) break;
  }
  return out;
}

let usersPublicIdReady = false;
function makePublicId() {
  // opaque, URL-safe, not derived from email/sub
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "u_";
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  for (const b of bytes) out += chars[b % chars.length];
  return out;
}
async function ensureUsersPublicId(env) {
  if (usersPublicIdReady) return;
  try { await env.DB.prepare("ALTER TABLE users ADD COLUMN public_id TEXT").run(); } catch {}
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_users_public_id ON users(public_id)").run(); } catch {}
  usersPublicIdReady = true;
}
async function ensurePublicIdForSub(env, sub) {
  await ensureUsersPublicId(env);
  const row = await env.DB.prepare("SELECT public_id FROM users WHERE sub = ?").bind(String(sub)).first();
  let pid = row && row.public_id ? safeText(row.public_id, 80) : "";
  if (pid && /^[a-z0-9_]{8,80}$/.test(pid)) return pid;
  pid = makePublicId();
  await env.DB.prepare("UPDATE users SET public_id = ? WHERE sub = ? AND (public_id IS NULL OR public_id = '')").bind(pid, String(sub)).run();
  const row2 = await env.DB.prepare("SELECT public_id FROM users WHERE sub = ?").bind(String(sub)).first();
  return safeText((row2 && row2.public_id) || pid, 80);
}
async function getUserByPublicId(env, publicId) {
  await ensureUsersPublicId(env);
  const pid = safeText(publicId, 80);
  if (!/^[a-z0-9_]{8,80}$/.test(pid)) return null;
  return await env.DB.prepare("SELECT sub, name, picture, created_at, public_id FROM users WHERE public_id = ?").bind(pid).first();
}
function isAdultRatedSeries(meta) {
  // conservative: treat explicit mature labels as adult for others' profiles
  const hay = [meta && meta.status, meta && meta.contentRating, meta && meta.rating, meta && meta.type, meta && meta.t].map(v => String(v||"").toLowerCase()).join(" ");
  if (/(pornographic|erotica|hentai|nsfw|18\+|adult)/.test(hay)) return true;
  return false;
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
    blockedGenres: normalizeBlockedGenres(src.blockedGenres),
    contentTypes: normalizeStringSelection(src.contentTypes, CONTENT_TYPES),
    demographics: normalizeStringSelection(src.demographics, DEMOGRAPHICS),
    blockedTags: normalizeBlockedTags(src.blockedTags),
    profilePrivacy: normalizeProfilePrivacy(src.profilePrivacy),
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

async function handleGetProfilePrivacy(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401, request, env);
  const settings = (await getSettingsRow(env, session.user.sub)) || normalizeSettings({});
  const publicId = await ensurePublicIdForSub(env, session.user.sub);
  return json({ ok: true, publicId, profilePrivacy: normalizeProfilePrivacy(settings.profilePrivacy) }, 200, request, env);
}

async function handlePatchProfilePrivacy(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401, request, env);
  const body = await readJson(request);
  const src = body && typeof body === "object" ? body : {};
  // validate booleans only
  for (const k of ["showProfile","showHistory","showLibrary","showStats"]) {
    if (k in src && typeof src[k] !== "boolean") return json({ ok:false, error:"Invalid field: "+k }, 400, request, env);
  }
  const current = (await getSettingsRow(env, session.user.sub)) || normalizeSettings({});
  const nextPrivacy = normalizeProfilePrivacy({ ...(current.profilePrivacy||{}), ...src });
  const next = normalizeSettings({ ...current, profilePrivacy: nextPrivacy });
  await ensureSettingsTable(env);
  await env.DB.prepare(
    `INSERT INTO user_settings (sub, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(sub) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
  ).bind(session.user.sub, JSON.stringify(next), now()).run();
  const publicId = await ensurePublicIdForSub(env, session.user.sub);
  return json({ ok: true, publicId, profilePrivacy: next.profilePrivacy }, 200, request, env);
}

async function handleGetPublicProfile(request, env, publicId) {
  // rate limit signed-out viewers per IP
  const session = await getSession(env, request);
  if (!session) {
    const ip = (request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "anon").split(",")[0].trim().slice(0,80);
    const rl = await rateLimit(env, "profile:"+ip, 60, 60 * 1000); // 60/min per IP
    if (!rl.ok) return json({ ok:false, error:"Too many requests. Try again shortly." }, 429, request, env);
  }
  const user = await getUserByPublicId(env, publicId);
  if (!user) return json({ ok:false, error:"Not found" }, 404, request, env);
  const settings = (await getSettingsRow(env, user.sub)) || normalizeSettings({});
  const privacy = normalizeProfilePrivacy(settings.profilePrivacy);
  const isOwner = !!(session && session.user && session.user.sub === user.sub);
  const base = {
    ok: true,
    profile: {
      publicId: safeText(user.public_id, 80),
      displayName: safeText(user.name || "User", 120),
      avatar: safeText(user.picture || "", 500),
      memberSince: Number(user.created_at) || null,
      isOwner,
      privacy,
    }
  };
  if (!privacy.showProfile && !isOwner) {
    base.profile.private = true;
    base.profile.privacy = { showProfile:false, showHistory:false, showLibrary:false, showStats:false };
    return json(base, 200, request, env);
  }

  const libRow = await env.DB.prepare("SELECT data FROM libraries WHERE sub = ?").bind(user.sub).first();
  let lib = null;
  try { lib = libRow && libRow.data ? normalizeLibrary(JSON.parse(libRow.data)) : normalizeLibrary({}); } catch { lib = normalizeLibrary({}); }

  const url = new URL(request.url);
  const ratings = normalizeRatingList(url.searchParams.get("ratings"));
  const visibleRating = (meta) => {
    if (isOwner) return true; // owner sees everything on own profile
    // others NEVER see erotica/pornographic
    if (isAdultRatedSeries(meta)) return false;
    // respect viewer content filter when a rating is present
    const r = String((meta && (meta.contentRating || meta.rating)) || "").toLowerCase();
    if (r && ["safe","suggestive","erotica","pornographic"].includes(r)) return ratings.includes(r);
    return true;
  };

  if (privacy.showStats || isOwner) {
    const fav = lib.fav && typeof lib.fav === "object" ? lib.fav : {};
    const hist = lib.hist && typeof lib.hist === "object" ? lib.hist : {};
    const favKeys = Object.keys(fav).filter(k => fav[k] && typeof fav[k] === "object" && visibleRating(fav[k]));
    const histKeys = Object.keys(hist).filter(k => hist[k] && typeof hist[k] === "object" && visibleRating(hist[k]));
    let chaptersRead = 0;
    for (const k of histKeys) {
      const h = hist[k];
      const done = Array.isArray(h && h.done) ? h.done.length : 0;
      const doneCh = Array.isArray(h && h.doneCh) ? h.doneCh.length : 0;
      chaptersRead += Math.max(done, doneCh, (h && h.ch && h.ch !== "?") ? 1 : 0);
    }
    base.profile.stats = { chaptersRead, seriesFollowed: favKeys.length, seriesRead: histKeys.length };
  } else {
    base.profile.stats = null;
  }

  if (privacy.showLibrary || isOwner) {
    const fav = lib.fav && typeof lib.fav === "object" ? lib.fav : {};
    const items = Object.entries(fav).filter(([,v]) => v && typeof v === "object" && visibleRating(v))
      .map(([id,v]) => ({ id: safeText(id,120), title: safeText(v.t||v.title||"Untitled",160), cover: safeText(v.cover||"",500), status: safeText(v.status||"",30) }))
      .slice(-60).reverse();
    base.profile.library = items;
  } else {
    base.profile.library = null;
  }

  if (privacy.showHistory || isOwner) {
    const hist = lib.hist && typeof lib.hist === "object" ? lib.hist : {};
    const page = Math.max(0, Math.min(20, Number(url.searchParams.get("page")||0) || 0)); // simple page index
    const limit = 20;
    const all = Object.entries(hist).filter(([,v]) => v && typeof v === "object" && visibleRating(v))
      .map(([id,v]) => ({ id: safeText(id,120), title: safeText(v.t||v.title||"Untitled",160), cover: safeText(v.cover||"",500), chapter: safeText(v.ch||"",20), at: Number(v.at||0)||0 }))
      .sort((a,b)=>b.at-a.at);
    const start = page * limit;
    base.profile.history = { items: all.slice(start, start+limit), page, hasMore: start+limit < all.length, total: all.length };
  } else {
    base.profile.history = null;
  }

  return json(base, 200, request, env);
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

  const publicId = await ensurePublicIdForSub(env, user.sub);
  const settings = await getSettingsRow(env, user.sub);
  return json({ ok: true, token, user: { ...user, publicId }, library, settings });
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

const UPD_CACHE_TTL = 5 * 60 * 1000; // ms; cache considered fresh for 5 min
const UPD_MAX_ITEMS = 400;
const UPD_CONCURRENCY = 8;

// Fetch from a chapter source through the same proxy routes the browser uses.
// When MD_API is configured (tests use a stub; deployments may point at an
// external proxy), call it over HTTP. Otherwise handle the proxy route in
// process so the API worker never fetch()es its own hostname.
async function sourceFetch(env, path, opts = {}) {
  const base = safeText(env && env.MD_API || "", 300).replace(/\/+$/, "");
  if (base) return fetch(base + path, opts);
  const req = new Request("https://proxy.internal" + path, {
    method: opts.method || "GET",
    headers: opts.headers || {},
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return handleProxy(req);
}

// Best-effort pacing of source fetches (per isolate). MangaDex asks API
// clients to stay around 5 requests/second; cron-driven refreshes pass a
// minimum gap between fetch starts to respect that. On-demand POST /updates
// stays unpaced so user-facing checks remain snappy.
let pacedFetchTail = Promise.resolve();
let lastPacedFetchAt = 0;
function paceFetch(gapMs) {
  if (!gapMs || gapMs <= 0) return Promise.resolve();
  const run = pacedFetchTail.then(() => {
    const wait = lastPacedFetchAt + gapMs - now();
    lastPacedFetchAt = now();
    if (wait > 0) return new Promise((resolve) => setTimeout(resolve, wait));
  });
  pacedFetchTail = run.then(() => {}, () => {});
  return run;
}

function safeIdStr(v) {
  return String(v ?? "").trim().slice(0, 64);
}

function safeAlNum(v) {
  const n = Number(String(v ?? "").trim());
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

async function wwLatestChapters(env, wwId, ratings, paceMs) {
  // Wattpad web novel source
  const host = "www.wattpad.com";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error("Wattpad catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Wattpad catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/W/works/search?query=" + encodeURIComponent(String(wwId).slice(0,120)));
  const wanted = String(wwId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:W|works)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Wattpad match for: " + wwId);
  if (exact.length > 1) throw new Error("Wattpad title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/chapter\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "ww-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}

async function rrLatestChapters(env, rrId, ratings, paceMs) {
  // Royal Road web novel source
  const host = "royalroad.com";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error("Royal Road catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Royal Road catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?keyword=" + encodeURIComponent(String(rrId).slice(0,120)));
  const wanted = String(rrId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:works|novel)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Royal Road match for: " + rrId);
  if (exact.length > 1) throw new Error("Royal Road title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:volume|book|chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/chapter\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "rr-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}

async function wnLatestChapters(env, wnId, ratings, paceMs) {
  // Webnovel.com source
  const host = "www.webnovel.com";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error("Webnovel catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Webnovel catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search/" + encodeURIComponent(String(wnId).slice(0,120)) + "?order=updated&chapter_status=all");
  const wanted = String(wnId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:book|novel)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Webnovel match for: " + wnId);
  if (exact.length > 1) throw new Error("Webnovel title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", "") + "/chapters");
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/chapter\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "wn-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}

async function mdLatestChapters(env, mdId, ratings, paceMs) {
  const ratingsParam = normalizeRatingList(ratings)
    .map((r) => "contentRating[]=" + encodeURIComponent(r))
    .join("&");
  const url =
    "/manga/" + encodeURIComponent(mdId) +
    "/feed?limit=8&translatedLanguage[]=en&order[chapter]=desc&order[readableAt]=desc&includeExternalUrl=1&" + ratingsParam;
  await paceFetch(paceMs);
  const r = await sourceFetch(env, url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("MangaDex returned " + r.status);
  const j = await r.json().catch(() => null);
  const list = Array.isArray(j && j.data) ? j.data : [];
  const out = [];
  const seenCid = new Set();
  const seenCh = new Set();
  for (const c of list) {
    const at = (c && c.attributes) || {};
    const cid = safeIdStr(c && c.id);
    const raw = at.chapter;
    if (!cid || raw == null) continue;
    const ext = String(at.externalUrl || "").trim();
    if (!ext && !at.pages) continue;
    // Dedupe: a re-uploaded/merged chapter can appear under a new id with the
    // same chapter number. The feed is newest-first, so keep the first entry
    // per chapter number and drop the rest — otherwise the same chapter shows
    // up twice in "new chapters".
    const chStr = String(raw).trim().slice(0, 20);
    if (seenCid.has(cid) || (chStr && seenCh.has(chStr))) continue;
    seenCid.add(cid);
    if (chStr) seenCh.add(chStr);
    out.push({ cid, ch: chStr, at: String(at.readableAt || at.publishAt || "").slice(0, 40), url: ext.startsWith("https://") ? ext : "" });
    if (out.length >= 8) break;
  }
  return out;
}

function wcNormTitle(value) {
  return String(value || "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
}
function wcXmlValue(block, tag) {
  const re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + tag + ">", "i");
  const m = String(block || "").match(re);
  if (!m) return "";
  return m[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
}
async function wcLatestChapters(env, title, paceMs) {
  const wanted = wcNormTitle(title);
  if (!wanted || wanted.length < 3) return [];
  await paceFetch(paceMs);
  const sr = await sourceFetch(env, "/wc/search?q=" + encodeURIComponent(String(title).slice(0, 120)), {
    headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000)
  });
  if (!sr.ok) throw new Error("WeebCentral search returned " + sr.status);
  const sj = await sr.json().catch(() => null);
  const candidates = Array.isArray(sj && sj.items) ? sj.items : [];
  const exact = candidates.filter(x => wcNormTitle(x && x.title) === wanted && /^[A-Za-z0-9]{10,40}$/.test(String(x && x.id || "")));
  if (exact.length !== 1) throw new Error(exact.length ? "WeebCentral title match is ambiguous" : "No exact WeebCentral match");
  const seriesId = exact[0].id;
  await paceFetch(paceMs);
  const rr = await sourceFetch(env, "/wc/series/" + encodeURIComponent(seriesId) + "/rss", {
    headers: { Accept: "application/rss+xml,application/xml,text/xml" }, signal: AbortSignal.timeout(12000)
  });
  if (!rr.ok) throw new Error("WeebCentral RSS returned " + rr.status);
  const xml = await rr.text();
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const out = [], seen = new Set();
  for (const block of blocks) {
    const rawTitle = wcXmlValue(block, "title");
    const cm = rawTitle.match(/(?:chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!cm) continue;
    const ch = cm[1].slice(0, 20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const link = wcXmlValue(block, "link");
    const at = wcXmlValue(block, "pubDate") || wcXmlValue(block, "dc:date") || wcXmlValue(block, "updated");
    const date = Date.parse(at);
    out.push({ cid: "wc-" + seriesId + "-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: /^https:\/\/weebcentral\.com\/chapters\/[A-Za-z0-9]{10,40}/.test(link) ? link : "https://weebcentral.com/series/" + seriesId });
    if (out.length >= 8) break;
  }
  return out;
}


async function clwLatestChapters(env, clwId, paceMs) {
  const host = "comix.ws";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(16000) });
    if (!r.ok) throw new Error("Comix.ws catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Comix.ws catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?q=" + encodeURIComponent(String(clwId).slice(0,120)));
  const wanted = String(clwId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:series|manga)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Comix.ws match for: " + clwId);
  if (exact.length > 1) throw new Error("Comix.ws title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)[\s:#-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/(?:chapter|chapters)\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "cw-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}
async function cliLatestChapters(env, cliId, paceMs) {
  const host = "comix.li";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(16000) });
    if (!r.ok) throw new Error("Comix.li catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Comix.li catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?q=" + encodeURIComponent(String(cliId).slice(0,120)));
  const wanted = String(cliId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:series|manga)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Comix.li match for: " + cliId);
  if (exact.length > 1) throw new Error("Comix.li title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)[\s:#-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/(?:chapter|chapters)\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "cl-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}
async function clstLatestChapters(env, clstId, paceMs) {
  const host = "comix.st";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(16000) });
    if (!r.ok) throw new Error("Comix.st catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Comix.st catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?q=" + encodeURIComponent(String(clstId).slice(0,120)));
  const wanted = String(clstId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:series|manga)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Comix.st match for: " + clstId);
  if (exact.length > 1) throw new Error("Comix.st title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)[\s:#-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/(?:chapter|chapters)\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "cst-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}
async function dcLatestChapters(env, dcId, paceMs) {
  const host = "dynasty-scans.com";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(16000) });
    if (!r.ok) throw new Error("Dynasty Scans catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("Dynasty Scans catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?query=" + encodeURIComponent(String(dcId).slice(0,120)));
  const wanted = String(dcId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:series|manga)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No Dynasty Scans match for: " + dcId);
  if (exact.length > 1) throw new Error("Dynasty Scans title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)[\s:#-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/(?:chapter|chapters)\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "dc-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}
async function mcLatestChapters(env, mcId, paceMs) {
  const host = "mangakc.net";
  const requestHtml = async path => {
    await paceFetch(paceMs);
    const r = await sourceFetch(env, "https://" + host + path, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(16000) });
    if (!r.ok) throw new Error("MangaKC catalog returned " + r.status);
    const j = await r.json().catch(() => null);
    if (!j || !j.ok || typeof j.html !== "string") throw new Error("MangaKC catalog response invalid");
    return j.html;
  };
  const searchHtml = await requestHtml("/search?q=" + encodeURIComponent(String(mcId).slice(0,120)));
  const wanted = String(mcId).toLowerCase();
  const candidates = [], seenUrls = new Set();
  const links = searchHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of links) {
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let u;
    try { u = new URL(href[1], "https://" + host); } catch { continue; }
    if (u.hostname !== host || !/^\/(?:series|manga)\//i.test(u.pathname)) continue;
    const name = tag.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#0*39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!name || seenUrls.has(u.href)) continue;
    seenUrls.add(u.href);
    candidates.push({ title: name, url: u.href });
  }
  const exact = candidates.filter(x => x.title.toLowerCase().includes(wanted));
  if (exact.length === 0) throw new Error("No MangaKC match for: " + mcId);
  if (exact.length > 1) throw new Error("MangaKC title match ambiguous: " + exact.map(x => x.title).join(", "));
  const seriesHtml = await requestHtml("/" + exact[0].url.replace("https://", "").replace("/", ""));
  const out = [], seen = new Set();
  const anchors = seriesHtml.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const tag of anchors) {
    const label = tag.replace(/<[^>]*>/g, " ");
    const m = label.match(/(?:chapter|ch\.?)[\s:#-]*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const ch = m[1].slice(0,20);
    if (seen.has(ch)) continue;
    seen.add(ch);
    const href = tag.match(/href="([^"]+)"/);
    if (!href) continue;
    let chapterUrl;
    try { chapterUrl = new URL(href[1], "https://" + host); } catch { continue; }
    if (chapterUrl.hostname !== host || !/^\/(?:chapter|chapters)\//i.test(chapterUrl.pathname)) continue;
    const dateMatch = label.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i);
    const date = dateMatch ? Date.parse(dateMatch[0]) : NaN;
    const imgM = tag.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i);
    const cover = imgM ? imgM[1] : "";
    out.push({ cid: "mc-" + ch, ch, at: Number.isFinite(date) ? new Date(date).toISOString() : "", url: chapterUrl.href, cover });
    if (out.length >= 8) break;
  }
  return out;
}
async function czLatestChapters(env, czId, paceMs) {
  const url = "/cz/titles/" + encodeURIComponent(czId) + "/chapters?cv=" + now();
  await paceFetch(paceMs);
  const r = await sourceFetch(env, url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("Comizy returned " + r.status);
  const j = await r.json().catch(() => null);
  const list = j && j.data && Array.isArray(j.data.chapters) ? j.data.chapters : [];
  // Comizy's chapter array is commonly oldest-first. Sort by its update time,
  // falling back to reverse API order when timestamps are missing or equal.
  const ordered = list.map((c, index) => ({
    c,
    index,
    at: String((c && c.updated_at) || "").slice(0, 40),
  })).sort((a, b) => {
    const am = Date.parse(a.at), bm = Date.parse(b.at);
    const av = Number.isFinite(am), bv = Number.isFinite(bm);
    if (av && bv && am !== bm) return bm - am;
    if (av !== bv) return bv ? 1 : -1;
    return b.index - a.index;
  });
  const out = [];
  const seenCid = new Set();
  const seenCh = new Set();
  for (const entry of ordered) {
    const c = entry.c;
    const cid = safeIdStr(c && c.id);
    if (!cid) continue;
    const name = String((c && c.name) || "");
    const m = name.match(/(?:chapter|ch\.?)\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue; // skip notices/specials (no numeric chapter to track)
    const chStr = m[1].slice(0, 20);
    if (seenCid.has(cid) || seenCh.has(chStr)) continue;
    seenCid.add(cid);
    seenCh.add(chStr);
    out.push({ cid, ch: chStr, at: entry.at, url: "" });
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
// paceMs (optional): minimum gap between source fetch starts; used by the
// cron refresh to respect the sources' rate limits.
function latestCacheKey(alId, src, ratingKey) {
  const id = String(alId);
  const rk = String(ratingKey || "");
  // MangaDex keeps the historical "alId|ratingKey" key shape so existing
  // cached rows remain valid. Other providers get their own source segment.
  return src === "md" ? id + "|" + rk : src === "rr" ? id + "|rr|" + rk : src === "ww" ? id + "|ww|" + rk : src === "wn" ? id + "|wn|" + rk : id + "|" + src + "|" + rk;
}

async function updateSeries(env, alId, src, srcId, force, ratings, paceMs, readOnly) {
  const ratingList = normalizeRatingList(ratings);
  const ratingKey = ratingList.join("-");
  // Cache is keyed per content-rating filter so a mature-enabled response can
  // never be reused for a safe-only reader (and vice versa).
  const cacheKey = latestCacheKey(alId, src, ratingKey);
  const cached = await getLatestCache(env, cacheKey);
  if (!force && cached && cached.srcId === safeIdStr(srcId) && now() - cached.checkedAt < UPD_CACHE_TTL && cached.latest.length) {
    return { cached: true, latest: cached.latest };
  }
  const latest = src === "cz" ? await czLatestChapters(env, srcId, paceMs) : src === "wc" ? await wcLatestChapters(env, srcId, paceMs) : src === "dc" ? await dcLatestChapters(env, srcId, paceMs) : src === "mc" ? await mcLatestChapters(env, srcId, paceMs) : src === "clw" ? await clwLatestChapters(env, srcId, paceMs) : src === "cli" ? await cliLatestChapters(env, srcId, paceMs) : src === "clst" ? await clstLatestChapters(env, srcId, paceMs) : src === "rr" ? await rrLatestChapters(env, srcId, paceMs) : src === "ww" ? await wwLatestChapters(env, srcId, paceMs) : src === "wn" ? await wnLatestChapters(env, srcId, paceMs) : await mdLatestChapters(env, srcId, ratingList, paceMs);
  if (!readOnly) await putLatestCache(env, cacheKey, srcId, latest);
  return { cached: false, latest };
}

const GUEST_UPD_ITEMS = 6;
async function handleUpdatesPost(request, env) {
  const session = await getSession(env, request);
  // Guests can check too: small batches, rate limited per IP, never forced and
  // never written to the shared cache (the source ids come from the client).
  const guest = !session;
  if (guest) {
    await ensureSubmissionsTables(env);
    const ip = safeText(request.headers.get("CF-Connecting-IP") || "anon", 80);
    const rl = await rateLimit(env, "upd:" + ip, 60, 60 * 1000);
    if (!rl.ok) return json({ ok: false, error: "Too many checks. Try again in a minute." }, 429);
  }

  const body = await readJson(request);
  const items = Array.isArray(body && body.items) ? body.items.slice(0, guest ? GUEST_UPD_ITEMS : UPD_MAX_ITEMS) : [];
  const force = !guest && !!(body && body.force);
  let ratings = null;
  if (body && (Array.isArray(body.ratings) || typeof body.ratings === "string")) {
    ratings = normalizeRatingList(body.ratings);
  } else {
    const saved = guest ? null : await getSettingsRow(env, session.user.sub);
    ratings = saved ? normalizeRatingList(CONTENT_RATINGS.filter((k) => saved.ratings[k])) : normalizeRatingList(null);
  }

  const updates = {};
  const failedIds = [];
  let checked = 0, matched = 0, failed = 0;
  for (let i = 0; i < items.length; i += UPD_CONCURRENCY) {
    const batch = items.slice(i, i + UPD_CONCURRENCY);
    await Promise.all(batch.map(async (it) => {
      const alId = safeAlNum(it && it.al);
      const wantBoth = it && it.src === "both";
      const sources = wantBoth
        ? [{ src: "cz", id: safeIdStr(it.cz) }, { src: "md", id: safeIdStr(it.md) }, { src: "wc", id: safeText(it.wcTitle, 120).trim() }].filter(x => x.id)
        : (() => {
            const src = it && ["cz","wc","rr","ww","wn"].includes(it.src) ? it.src : "md";
            let id = src === "cz" ? safeIdStr(it && it.cz) : src === "wc" ? safeText(it && it.wcTitle, 120).trim() : safeIdStr(it && it.md);
            if (!id) {
              const alt = src === "cz" ? safeIdStr(it && it.md) : safeIdStr(it && it.cz);
              if (alt) return [{ src: src === "cz" ? "md" : "cz", id: alt }];
            }
            return id ? [{ src, id }] : [];
          })();
      if (!alId || !sources.length) { failed++; if (alId) failedIds.push(String(alId)); return; }
      checked++;
      const results = await Promise.all(sources.map(async source => ({
        src: source.src,
        result: await updateSeries(env, alId, source.src, source.id, force, ratings, undefined, guest)
      })).map(p => p.catch(error => ({ error }))));
      const good = results.filter(x => x.result);
      const bad = results.filter(x => x.error);
      if (!good.length) { failed++; failedIds.push(String(alId)); return; }
      matched++;
      const merged = [];
      for (const entry of good) for (const chapter of (entry.result.latest || [])) {
        merged.push({ ...chapter, src: entry.src });
      }
      // Sort before deduping: when the same chapter exists on both providers,
      // retain the copy with the newest actual release timestamp.
      merged.sort((a, b) => Date.parse(b.at || "") - Date.parse(a.at || ""));
      const seen = new Set();
      const newestFirst = merged.filter(chapter => {
        const key = String(chapter.ch || chapter.cid || "");
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (newestFirst.length) updates[String(alId)] = newestFirst.slice(0, 12);
      if (bad.length) { failed++; failedIds.push(String(alId)); }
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
  for (let i = 0; i < favKeys.length; i += 20) {
    const batch = favKeys.slice(i, i + 20).flatMap(k => [
      latestCacheKey(k, "md", ratingKey),
      String(k) + "|md|" + ratingKey,
      String(k) + "|cz|" + ratingKey,
      String(k) + "|wc|" + ratingKey,
      String(k) + "|rr|" + ratingKey,
      String(k) + "|ww|" + ratingKey,
      String(k) + "|wn|" + ratingKey
    ]);
    const rows = await env.DB.prepare(
      `SELECT al_id, latest, checked_at FROM series_latest WHERE al_id IN (${batch.map(() => "?").join(",")})`
    )
      .bind(...batch)
      .all();
    for (const r of rows && rows.results ? rows.results : []) {
      const at = Number(r.checked_at || 0);
      if (now() - at > 60 * 60 * 1000) continue; // stale beyond 1h
      let latest = [];
      try { latest = JSON.parse(r.latest || "[]"); } catch { continue; }
      const cacheParts = String(r.al_id || "").split("|");
      const alKey = cacheParts[0];
      const source = cacheParts.length >= 3 && ["cz","wc","dc","mc","md","clw","cli","clst"].includes(cacheParts[1]) ? cacheParts[1] : "md";
      latest = latest.map(ch => ({ ...ch, src: source }));
      if (latest.length && alKey) {
        const merged = [...(updates[alKey] || []), ...latest];
        // Newest timestamp wins when both providers contain the same chapter.
        merged.sort((a, b) => Date.parse(b.at || "") - Date.parse(a.at || ""));
        const seen = new Set();
        updates[alKey] = merged.filter(ch => {
          const key = String(ch.ch || ch.cid || "");
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        }).slice(0, 12);
        newest = Math.max(newest, at);
      }
    }
  }
  return json({ ok: true, updates, at: newest || now() });
}

// Lightweight cron refresh. The previous version forced up to 250 subrequests
// and parsed 200 libraries per fire, which exceeded the free-plan CPU/subrequest
// limits and got the Worker auto-suspended. This version is deliberately small:
// it scans a capped number of the most recently active libraries, collects the
// favorite series that have a MangaDex/Comizy mapping, and refreshes ONLY those
// whose cache is missing or stale (older than CRON_STALE_MS), least-recently-
// checked first (capped at CRON_MAX_SERIES per fire). It uses the normal cache-
// respecting updateSeries() path (force=false), paced to respect the sources'
// rate limits. Imported titles join this rotation as soon as the client has
// resolved and synced their source mapping (st.md / st.cz), exactly like
// manually bookmarked ones.
//
// Free-plan budget (https://developers.cloudflare.com/workers/platform/limits/):
//   - 50 subrequests per invocation  -> keep source jobs capped at 12 because
//     each experimental HTML catalog check makes two upstream requests
//   - 10 ms CPU per cron invocation  -> CRON_MAX_LIBS stays small: parsing full
//     library JSON blobs is the dominant CPU cost of a fire
//   - 15 min wall clock per fire     -> ~40 paced fetches finish in well under
//     a minute; the D1 overlap lock (below) prevents a slow fire from stacking
const CRON_MAX_LIBS = 20; // libraries parsed per fire (CPU budget: 10 ms cron CPU)
const CRON_MAX_SERIES = 12; // max source jobs; experimental HTML catalogs use 2 subrequests each
const CRON_MAX_JOBS = 400; // max collected jobs; the refresh cap is applied after
// stale-filtering + oldest-first sorting so recently added (e.g. imported)
// series are not starved by a long list of already-fresh favorites.
const CRON_STALE_MS = 45 * 60 * 1000; // 45 min — with a */15 cron this is the
// effective freshness ceiling: a series is re-checked at most every 45 min.
const CRON_CONCURRENCY = 4; // also keeps us under the 6 simultaneous-connection limit
const CRON_FETCH_PACE_MS = 250; // >= ~4 fetch starts/second (MangaDex asks ~5 req/s)
const CRON_LOCK_STALE_MS = 10 * 60 * 1000; // take over a lock stuck > 10 min (crashed run)

// Overlap lock: a single D1 row guards refreshCron() so a slow fire can never
// stack on the next cron fire. Claim is a single atomic INSERT ... ON CONFLICT
// that only succeeds when the lock is free (finished) or stale (crashed run).
// Fail-open: if the lock tables are unavailable, the refresh still runs (the
// old behavior) rather than silently stopping updates.
async function claimCronLock(env, t) {
  const res = await env.DB.prepare(
    `INSERT INTO cron_locks (id, started_at, finished_at) VALUES ('refresh', ?, 0)
     ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at, finished_at = 0
     WHERE cron_locks.finished_at <> 0 OR cron_locks.started_at < ?`
  ).bind(t, t - CRON_LOCK_STALE_MS).run();
  return !!res && !!res.meta && res.meta.changes === 1;
}

async function releaseCronLock(env, t) {
  await env.DB.prepare("UPDATE cron_locks SET finished_at = ? WHERE id = 'refresh'").bind(t).run();
}

// Record per-run stats so fires are observable without live log access.
// Keep the table bounded (~200 most recent runs = ~2 days at */15).
async function recordCronRun(env, startedAt, stats, error) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO cron_runs (started_at, finished_at, duration_ms, scanned, considered, refreshed, failed, skipped_lock, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    startedAt, t, t - startedAt,
    Number(stats.scanned) || 0, Number(stats.considered) || 0,
    Number(stats.refreshed) || 0, Number(stats.failed) || 0,
    stats.skippedLock ? 1 : 0,
    String(error || "").slice(0, 300)
  ).run();
  try {
    await env.DB.prepare(
      "DELETE FROM cron_runs WHERE id NOT IN (SELECT id FROM cron_runs ORDER BY id DESC LIMIT 200)"
    ).run();
  } catch { /* pruning is best-effort */ }
}

async function refreshCron(env) {
  const ratings = ["safe", "suggestive"];
  const ratingKey = normalizeRatingList(ratings).join("-");
  const keyOf = (alId, src) => latestCacheKey(alId, src, ratingKey);

  const rows = await env.DB.prepare(
    "SELECT sub, data FROM libraries ORDER BY updated_at DESC LIMIT " + CRON_MAX_LIBS
  ).all();

  // Build a capped job list (newest libraries first).
  const jobs = [];
  for (const row of rows && rows.results ? rows.results : []) {
    if (jobs.length >= CRON_MAX_JOBS) break;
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
    for (const [al, _f] of Object.entries(fav)) {
      if (jobs.length >= CRON_MAX_JOBS) break;
      const alId = safeAlNum(al);
      if (!alId) continue;
      const mdId = safeIdStr(md[al]) || reverse[alId] || "";
      const czId = safeIdStr(cz[al]);
      // Cron only refreshes concrete provider mappings (MangaDex/Comizy).
      // Title-based providers (WeebCentral) are resolved on demand
      // by POST /updates; running them for every favorite every 15 minutes
      // multiplied jobs per series and starved imported/stale series under the
      // per-fire cap.
      if (czId) jobs.push([alId, "cz", czId]);
      if (mdId) jobs.push([alId, "md", mdId]);
    }
  }
  if (!jobs.length) return { refreshed: 0 };

  // Keep only jobs whose cache entry is missing or stale, so a typical fire
  // refreshes very little. If this lookup fails, fall back to the capped list.
  const targets = [];
  const checkedAtOf = new Map();
  try {
    for (let i = 0; i < jobs.length; i += 50) {
      const slice = jobs.slice(i, i + 50);
      const placeholders = slice.map(() => "?").join(",");
      const res = await env.DB.prepare(
        "SELECT al_id, checked_at FROM series_latest WHERE al_id IN (" + placeholders + ")"
      ).bind(...slice.map((j) => keyOf(j[0], j[1]))).all();
      const fresh = new Set();
      for (const r of res && res.results ? res.results : []) {
        checkedAtOf.set(String(r.al_id), Number(r.checked_at || 0));
        if (now() - Number(r.checked_at || 0) < CRON_STALE_MS) fresh.add(String(r.al_id));
      }
      for (const j of slice) if (!fresh.has(keyOf(j[0], j[1]))) targets.push(j);
    }
  } catch {
    targets.length = 0;
    targets.push(...jobs);
  }
  // Refresh the least-recently-checked series first (never-checked counts as
  // oldest) and only then apply the per-fire cap, so imported series that were
  // just added to a large library still get refreshed instead of being skipped
  // forever behind fresh favorites.
  targets.sort((a, b) => (checkedAtOf.get(keyOf(a[0], a[1])) || 0) - (checkedAtOf.get(keyOf(b[0], b[1])) || 0));
  const capped = targets.slice(0, CRON_MAX_SERIES);

  let done = 0, failed = 0;
  for (let i = 0; i < capped.length; i += CRON_CONCURRENCY) {
    const batch = capped.slice(i, i + CRON_CONCURRENCY);
    await Promise.all(batch.map(async ([alId, src, srcId]) => {
      try {
        await updateSeries(env, alId, src, srcId, false, ratings, CRON_FETCH_PACE_MS);
        done++;
      } catch {
        failed++; // source error/429/timeout: keep going, retry on a later fire
      }
    }));
  }
  return { refreshed: done, failed, scanned: jobs.length, considered: targets.length };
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

// ---- Community submissions (user uploads, admin-reviewed) ----
const SUB_TYPES = ["manga", "manhwa", "manhua", "comic"];
const SUB_WORK_STATUS = ["ongoing", "completed"];
const SUB_RATINGS = ["safe", "suggestive", "erotica", "pornographic"];
const SUB_STATUSES = ["pending", "approved", "rejected", "changes_requested"];
const SUB_MAX_PENDING_PER_USER = 3;
const SUB_MAX_FILES_PER_MIN = 20;
const SUB_MAX_PAGE_BYTES = 5 * 1024 * 1024;
const SUB_MAX_COVER_BYTES = 2 * 1024 * 1024;
const SUB_MAX_PAGES_PER_CHAPTER = 100;
const SUB_MAX_TITLE = 120;
const SUB_MAX_ALT = 200;
const SUB_MAX_DESC = 4000;
const SUB_MAX_NOTE = 1000;
const SUB_MAX_GENRES = 20;
let submissionsTablesReady = false;

function escText(v, max = 200) { return safeText(v, max).trim(); } // raw text; UI renders via textContent (no double-escaping)
function safeEnum(v, list, fallback) { const s = String(v ?? "").trim().toLowerCase(); return list.includes(s) ? s : fallback; }
function safeId(v) { const s = String(v ?? "").trim(); return /^[A-Za-z0-9_-]{10,80}$/.test(s) ? s : ""; }
function safeChapterNum(v) { const s = String(v ?? "").trim().slice(0, 20); return /^[0-9]+(?:\.[0-9]+)?$/.test(s) ? s : ""; }
function normalizeGenres(input) {
  const arr = Array.isArray(input) ? input : typeof input === "string" ? input.split(",") : [];
  const out = [];
  for (const g of arr) { const v = escText(g, 30); if (v && !out.includes(v)) out.push(v); if (out.length >= SUB_MAX_GENRES) break; }
  return out;
}
function parseGenresJson(v) { try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a.map((x)=>safeText(x,30)).filter(Boolean) : []; } catch { return []; } }
function makeId(prefix = "") { return prefix + makeToken().slice(0, 24); }

async function ensureSubmissionsTables(env) {
  // Runs on every call until it verifies success, so a transient failure is
  // retried by the next request instead of being silently skipped.
  await ensureCommentColumns(env);
  if (submissionsTablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY, sub TEXT NOT NULL, user_name TEXT NOT NULL DEFAULT '', user_picture TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL, alt_titles TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'manga', work_status TEXT NOT NULL DEFAULT 'ongoing', genres TEXT NOT NULL DEFAULT '[]',
      content_rating TEXT NOT NULL DEFAULT 'safe', cover_key TEXT NOT NULL DEFAULT '', rights_confirmed INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending', admin_note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      reviewed_at INTEGER NOT NULL DEFAULT 0, reviewed_by TEXT NOT NULL DEFAULT '')`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_submissions_sub ON submissions(sub)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status, updated_at DESC)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sub_chapters (
      id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, number TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sub_chapters_sub ON sub_chapters(submission_id, created_at ASC)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sub_pages (
      id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, chapter_id TEXT NOT NULL, idx INTEGER NOT NULL,
      r2_key TEXT NOT NULL, content_type TEXT NOT NULL DEFAULT 'image/webp', size INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sub_pages_chapter ON sub_pages(chapter_id, idx ASC)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sub_reports (
      id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, reporter_sub TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sub_reports_submission ON sub_reports(submission_id, created_at DESC)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sub_rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)`),
  ]);
  submissionsTablesReady = true;

  // Ensure Anonymous user exists for anonymous comments
  try {
    const existing = await env.DB.prepare("SELECT sub FROM users WHERE sub = 'Anonymous'").first();
    if (!existing) {
      await env.DB.prepare("INSERT INTO users (sub, email, name, picture, created_at, updated_at) VALUES ('Anonymous', 'anonymous@itzmangalol.com', 'Anonymous', '', 0, 0)").run();
    }
  } catch (e) {
    // Table may not exist yet; ignore error
  }
}

async function rateLimit(env, key, limit, windowMs) {
  const t = now();
  // prune old buckets opportunistically (older than 1 hour)
  try { if ((t % 20) === 0) await env.DB.prepare("DELETE FROM sub_rate_limits WHERE window_start < ?").bind(t - 60 * 60 * 1000).run(); } catch {}
  const row = await env.DB.prepare("SELECT count, window_start FROM sub_rate_limits WHERE key = ?").bind(key).first();
  if (!row || (t - Number(row.window_start || 0)) > windowMs) {
    await env.DB.prepare(`INSERT INTO sub_rate_limits (key,count,window_start) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count, window_start=excluded.window_start`).bind(key, 1, t).run();
    return { ok: true, remaining: limit - 1 };
  }
  const count = Number(row.count || 0);
  if (count >= limit) return { ok: false, remaining: 0 };
  await env.DB.prepare("UPDATE sub_rate_limits SET count = count + 1 WHERE key = ?").bind(key).run();
  return { ok: true, remaining: limit - count - 1 };
}

function sniffImageType(bytes) {
  // bytes: Uint8Array
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return { ext: "png", mime: "image/png" };
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return { ext: "webp", mime: "image/webp" };
  return null;
}

async function readUploadFile(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared && declared > maxBytes + 65536) return { error: "File too large" }; // cheap reject before buffering
  const ct = (request.headers.get("content-type") || "").toLowerCase();
  let buf, name = "upload";
  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file") || form.get("cover") || form.get("image");
    if (!file || typeof file.arrayBuffer !== "function") return { error: "Missing file" };
    name = safeText(file.name || "upload", 120);
    if (typeof file.size === "number" && file.size > maxBytes) return { error: "File too large" };
    buf = new Uint8Array(await file.arrayBuffer());
  } else {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > maxBytes) return { error: "File too large" };
    buf = new Uint8Array(ab);
  }
  if (!buf || !buf.length) return { error: "Empty file" };
  if (buf.length > maxBytes) return { error: "File too large" };
  const kind = sniffImageType(buf);
  if (!kind) return { error: "Only jpg, png, webp images are allowed" };
  return { buf, name, ...kind };
}

function requireR2(env) {
  if (!env.UPLOADS) throw new Error("R2 binding UPLOADS is not configured (see backend/wrangler.toml)");
}

function publicUploadUrl(key) { return "/uploads/" + key.split("/").map(encodeURIComponent).join("/"); }

function subRowToApi(r, opts = {}) {
  const out = {
    id: safeText(r.id),
    userId: safeText(r.sub),
    userName: escText(r.user_name, 120),
    userPicture: safeText(r.user_picture || "", 500),
    title: escText(r.title, SUB_MAX_TITLE),
    altTitles: escText(r.alt_titles, SUB_MAX_ALT),
    description: escText(r.description, SUB_MAX_DESC),
    type: safeEnum(r.type, SUB_TYPES, "manga"),
    workStatus: safeEnum(r.work_status, SUB_WORK_STATUS, "ongoing"),
    genres: parseGenresJson(r.genres),
    contentRating: safeEnum(r.content_rating, SUB_RATINGS, "safe"),
    coverKey: safeText(r.cover_key || "", 300),
    coverUrl: r.cover_key ? (opts.signedCoverUrl || publicUploadUrl(safeText(r.cover_key, 300))) : "",
    rightsConfirmed: Number(r.rights_confirmed) === 1,
    status: safeEnum(r.status, SUB_STATUSES, "pending"),
    adminNote: escText(r.admin_note, SUB_MAX_NOTE),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
    reviewedAt: Number(r.reviewed_at || 0),
  };
  if (opts.includeReviewer) out.reviewedBy = escText(r.reviewed_by, 120);
  if (opts.chapterCount != null) out.chapterCount = Number(opts.chapterCount || 0);
  return out;
}

async function getSubmission(env, id) {
  await ensureSubmissionsTables(env);
  const row = await env.DB.prepare("SELECT * FROM submissions WHERE id = ?").bind(id).first();
  return row || null;
}

function canOwnerEdit(status) { return status === "pending" || status === "changes_requested" || status === "rejected" || status === "approved"; }

function normalizeSubmissionInput(body, { partial = false } = {}) {
  const src = body && typeof body === "object" ? body : {};
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(src, k);
  if (!partial || has("title")) out.title = safeText(src.title, SUB_MAX_TITLE).trim();
  if (!partial || has("altTitles")) out.altTitles = safeText(src.altTitles, SUB_MAX_ALT).trim();
  if (!partial || has("description")) out.description = safeText(src.description, SUB_MAX_DESC).trim();
  if (!partial || has("type")) out.type = safeEnum(src.type, SUB_TYPES, "manga");
  if (!partial || has("workStatus")) out.workStatus = safeEnum(src.workStatus, SUB_WORK_STATUS, "ongoing");
  if (!partial || has("genres")) out.genres = normalizeGenres(src.genres);
  if (!partial || has("contentRating")) out.contentRating = safeEnum(src.contentRating, SUB_RATINGS, "safe");
  if (!partial || has("rightsConfirmed")) out.rightsConfirmed = src.rightsConfirmed === true;
  return out;
}

function validateSubmissionInput(input, { partial = false } = {}) {
  if (!partial || "title" in input) { if (!input.title || input.title.length < 2) return "Title is required"; }
  if (!partial || "rightsConfirmed" in input) { if (!input.rightsConfirmed) return "You must confirm you own or have permission to publish this work"; }
  return null;
}

// ---- Submissions: user endpoints ----
async function handleCreateSubmission(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  await ensureSubmissionsTables(env);
  const body = await readJson(request);
  const input = normalizeSubmissionInput(body, { partial: false });
  const err = validateSubmissionInput(input, { partial: false });
  if (err) return json({ ok: false, error: err }, 400);
  const pendingCountRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM submissions WHERE sub = ? AND status = 'pending'").bind(session.user.sub).first();
  if (Number(pendingCountRow && pendingCountRow.c || 0) >= SUB_MAX_PENDING_PER_USER) {
    return json({ ok: false, error: "You already have " + SUB_MAX_PENDING_PER_USER + " pending submissions. Wait for review." }, 429);
  }
  const id = makeId("sub_");
  const t = now();
  await env.DB.prepare(`INSERT INTO submissions (id,sub,user_name,user_picture,title,alt_titles,description,type,work_status,genres,content_rating,cover_key,rights_confirmed,status,admin_note,created_at,updated_at,reviewed_at,reviewed_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending','',?,?,0,'')`)
    .bind(id, session.user.sub, escText(session.user.name,120), safeText(session.user.picture||"",500), input.title, input.altTitles, input.description, input.type, input.workStatus, JSON.stringify(input.genres), input.contentRating, "", input.rightsConfirmed ? 1 : 0, t, t)
    .run();
  const row = await getSubmission(env, id);
  return json({ ok: true, submission: subRowToApi(row) }, 201);
}

async function handlePatchSubmission(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  const curStatus = safeEnum(row.status, SUB_STATUSES, "pending");
  if (!(curStatus === "pending" || curStatus === "changes_requested" || curStatus === "rejected")) {
    return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  }
  const body = await readJson(request);
  const input = normalizeSubmissionInput(body, { partial: true });
  // merge
  const merged = {
    title: "title" in input ? input.title : safeText(row.title, SUB_MAX_TITLE),
    altTitles: "altTitles" in input ? input.altTitles : safeText(row.alt_titles, SUB_MAX_ALT),
    description: "description" in input ? input.description : safeText(row.description, SUB_MAX_DESC),
    type: "type" in input ? input.type : safeEnum(row.type, SUB_TYPES, "manga"),
    workStatus: "workStatus" in input ? input.workStatus : safeEnum(row.work_status, SUB_WORK_STATUS, "ongoing"),
    genres: "genres" in input ? input.genres : parseGenresJson(row.genres),
    contentRating: "contentRating" in input ? input.contentRating : safeEnum(row.content_rating, SUB_RATINGS, "safe"),
    rightsConfirmed: "rightsConfirmed" in input ? input.rightsConfirmed : Number(row.rights_confirmed) === 1,
  };
  const err = validateSubmissionInput(merged, { partial: false });
  if (err) return json({ ok: false, error: err }, 400);
  const t = now();
  // editing after rejection/changes returns to pending for review
  const nextStatus = (curStatus === "approved") ? "pending" : "pending";
  await env.DB.prepare(`UPDATE submissions SET title=?, alt_titles=?, description=?, type=?, work_status=?, genres=?, content_rating=?, rights_confirmed=?, status='pending', admin_note='', updated_at=?, reviewed_at=0, reviewed_by='' WHERE id=?`)
    .bind(merged.title, merged.altTitles, merged.description, merged.type, merged.workStatus, JSON.stringify(merged.genres), merged.contentRating, merged.rightsConfirmed ? 1 : 0, t, id).run();
  const updated = await getSubmission(env, id);
  return json({ ok: true, submission: subRowToApi(updated) });
}

async function handleMySubmissions(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  await ensureSubmissionsTables(env);
  const rows = await env.DB.prepare(
    `SELECT s.*, (SELECT COUNT(*) FROM sub_chapters c WHERE c.submission_id=s.id) AS chapter_count
     FROM submissions s WHERE s.sub = ? ORDER BY s.updated_at DESC LIMIT 100`
  ).bind(session.user.sub).all();
  const items = (rows && rows.results ? rows.results : []).map((r) => subRowToApi(r, { chapterCount: r.chapter_count }));
  return json({ ok: true, submissions: items });
}

async function handleGetSubmission(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  const isOwner = safeText(row.sub) === session.user.sub;
  const isAdmin = isAdminEmail(env, session.user.email);
  const status = safeEnum(row.status, SUB_STATUSES, "pending");
  if (!isOwner && !isAdmin && status !== "approved") return json({ ok: false, error: "Forbidden" }, 403);
  const chRows = await env.DB.prepare(`SELECT c.id,c.number,c.title,c.status,c.created_at,c.updated_at,
      (SELECT COUNT(*) FROM sub_pages p WHERE p.chapter_id=c.id) AS page_count
      FROM sub_chapters c WHERE c.submission_id=? ORDER BY CAST(c.number AS REAL) ASC, c.created_at ASC`).bind(id).all();
  const chapters = (chRows && chRows.results ? chRows.results : []).map((c) => ({
    id: safeText(c.id), number: safeText(c.number, 20), title: escText(c.title, 120),
    status: safeEnum(c.status, ["pending","approved"], "pending"), pageCount: Number(c.page_count || 0),
    createdAt: Number(c.created_at || 0), updatedAt: Number(c.updated_at || 0),
  }));
  return json({ ok: true, submission: subRowToApi(row, { includeReviewer: isAdmin, chapterCount: chapters.length }), chapters });
}
async function handleUploadCover(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const rl = await rateLimit(env, "upload:" + session.user.sub, SUB_MAX_FILES_PER_MIN, 60_000);
  if (!rl.ok) return json({ ok: false, error: "Too many uploads. Please wait a minute." }, 429);
  requireR2(env);
  const up = await readUploadFile(request, SUB_MAX_COVER_BYTES);
  if (up.error) return json({ ok: false, error: up.error }, 400);
  const key = `subs/${id}/cover-${makeToken().slice(0,16)}.${up.ext}`;
  await env.UPLOADS.put(key, up.buf, { httpMetadata: { contentType: up.mime, cacheControl: "public, max-age=31536000, immutable" } });
  // delete old cover (best-effort)
  const oldKey = safeText(row.cover_key || "", 300);
  if (oldKey && oldKey.startsWith(`subs/${id}/`)) { try { await env.UPLOADS.delete(oldKey); } catch {} }
  const t = now();
  await env.DB.prepare("UPDATE submissions SET cover_key=?, updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(key, t, id).run();
  return json({ ok: true, coverKey: key, coverUrl: publicUploadUrl(key) });
}

async function handleCreateChapter(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const body = await readJson(request);
  const number = safeChapterNum(body && body.number);
  const title = escText(body && body.title, 120);
  if (!number) return json({ ok: false, error: "Chapter number is required (e.g. 1 or 1.5)" }, 400);
  const exists = await env.DB.prepare("SELECT id FROM sub_chapters WHERE submission_id=? AND number=?").bind(id, number).first();
  if (exists) return json({ ok: false, error: "Chapter " + number + " already exists" }, 409);
  const cid = makeId("ch_");
  const t = now();
  await env.DB.prepare("INSERT INTO sub_chapters (id,submission_id,number,title,status,created_at,updated_at) VALUES (?,?,?,?, 'pending',?,?)")
    .bind(cid, id, number, title, t, t).run();
  await env.DB.prepare("UPDATE submissions SET updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(t, id).run();
  return json({ ok: true, chapter: { id: cid, number, title, status: "pending", pageCount: 0, createdAt: t, updatedAt: t } }, 201);
}

async function handleDeleteChapter(request, env, id, chapterRef) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const chapterId = await resolveChapterId(env, id, chapterRef);
  const ch = chapterId ? { id: chapterId } : null;
  if (!ch) return json({ ok: false, error: "Chapter not found" }, 404);
  // delete pages from R2
  const pages = await env.DB.prepare("SELECT r2_key FROM sub_pages WHERE chapter_id=? AND submission_id=?").bind(chapterId, id).all();
  requireR2(env);
  for (const p of (pages && pages.results ? pages.results : [])) {
    const k = safeText(p.r2_key, 300);
    if (k.startsWith(`subs/${id}/`)) { try { await env.UPLOADS.delete(k); } catch {} }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sub_pages WHERE chapter_id=? AND submission_id=?").bind(chapterId, id),
    env.DB.prepare("DELETE FROM sub_chapters WHERE id=? AND submission_id=?").bind(chapterId, id),
    env.DB.prepare("UPDATE submissions SET updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(now(), id),
  ]);
  return json({ ok: true });
}

async function resolveChapterId(env, submissionId, chapterIdOrNum) {
  const asId = safeId(chapterIdOrNum);
  if (asId) {
    const ch = await env.DB.prepare("SELECT id FROM sub_chapters WHERE id=? AND submission_id=?").bind(asId, submissionId).first();
    if (ch) return safeText(ch.id);
  }
  const num = safeChapterNum(chapterIdOrNum);
  if (num) {
    const ch = await env.DB.prepare("SELECT id FROM sub_chapters WHERE submission_id=? AND number=?").bind(submissionId, num).first();
    if (ch) return safeText(ch.id);
  }
  return "";
}

async function handleUploadPage(request, env, id, chapterRef) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const chapterId = await resolveChapterId(env, id, chapterRef);
  const ch = chapterId ? { id: chapterId } : null;
  if (!ch) return json({ ok: false, error: "Chapter not found" }, 404);
  const cntRow = await env.DB.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(idx), -1) AS m FROM sub_pages WHERE chapter_id=?").bind(chapterId).first();
  const count = Number(cntRow && cntRow.c || 0);
  if (count >= SUB_MAX_PAGES_PER_CHAPTER) return json({ ok: false, error: "Max " + SUB_MAX_PAGES_PER_CHAPTER + " pages per chapter" }, 400);
  const rl = await rateLimit(env, "upload:" + session.user.sub, SUB_MAX_FILES_PER_MIN, 60_000);
  if (!rl.ok) return json({ ok: false, error: "Too many uploads. Please wait a minute." }, 429);
  requireR2(env);
  const up = await readUploadFile(request, SUB_MAX_PAGE_BYTES);
  if (up.error) return json({ ok: false, error: up.error }, 400);
  const nextIdx = Number(cntRow && cntRow.m != null ? cntRow.m : -1) + 1;
  const key = `subs/${id}/${chapterId}/${String(nextIdx).padStart(4,"0")}-${makeToken().slice(0,10)}.${up.ext}`;
  await env.UPLOADS.put(key, up.buf, { httpMetadata: { contentType: up.mime, cacheControl: "public, max-age=31536000, immutable" } });
  const pid = makeId("pg_");
  const t = now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sub_pages (id,submission_id,chapter_id,idx,r2_key,content_type,size,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(pid, id, chapterId, nextIdx, key, up.mime, up.buf.length, t),
    env.DB.prepare("UPDATE sub_chapters SET updated_at=? WHERE id=?").bind(t, chapterId),
    env.DB.prepare("UPDATE submissions SET updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(t, id),
  ]);
  return json({ ok: true, page: { id: pid, idx: nextIdx, key, url: publicUploadUrl(key), size: up.buf.length } }, 201);
}

async function handleDeletePage(request, env, id, chapterRef, pageId) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const chapterId = await resolveChapterId(env, id, chapterRef);
  if (!chapterId) return json({ ok: false, error: "Chapter not found" }, 404);
  const pg = await env.DB.prepare("SELECT id,r2_key FROM sub_pages WHERE id=? AND chapter_id=? AND submission_id=?").bind(pageId, chapterId, id).first();
  if (!pg) return json({ ok: false, error: "Page not found" }, 404);
  requireR2(env);
  const k = safeText(pg.r2_key, 300);
  if (k.startsWith(`subs/${id}/`)) { try { await env.UPLOADS.delete(k); } catch {} }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sub_pages WHERE id=?").bind(pageId),
    env.DB.prepare("UPDATE submissions SET updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(now(), id),
  ]);
  // reindex remaining pages to keep dense order
  const remaining = await env.DB.prepare("SELECT id FROM sub_pages WHERE chapter_id=? ORDER BY idx ASC, created_at ASC").bind(chapterId).all();
  const stmts = [];
  let i = 0;
  for (const r of (remaining && remaining.results ? remaining.results : [])) { stmts.push(env.DB.prepare("UPDATE sub_pages SET idx=? WHERE id=?").bind(i++, safeText(r.id))); }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true });
}

async function handleReorderPages(request, env, id, chapterRef) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  if (safeText(row.sub) !== session.user.sub) return json({ ok: false, error: "Forbidden" }, 403);
  if (!canOwnerEdit(safeEnum(row.status, SUB_STATUSES, "pending"))) return json({ ok: false, error: "This submission can no longer be edited" }, 400);
  const chapterId = await resolveChapterId(env, id, chapterRef);
  if (!chapterId) return json({ ok: false, error: "Chapter not found" }, 404);
  const body = await readJson(request);
  const order = Array.isArray(body && body.order) ? body.order.map(safeId).filter(Boolean) : [];
  if (!order.length) return json({ ok: false, error: "Missing order" }, 400);
  const rows = await env.DB.prepare("SELECT id FROM sub_pages WHERE chapter_id=? AND submission_id=?").bind(chapterId, id).all();
  const ids = new Set((rows && rows.results ? rows.results : []).map(r => safeText(r.id)));
  if (order.length !== ids.size || order.some(x => !ids.has(x))) return json({ ok: false, error: "Order must include every page exactly once" }, 400);
  const stmts = order.map((pid, idx) => env.DB.prepare("UPDATE sub_pages SET idx=? WHERE id=? AND chapter_id=?").bind(idx, pid, chapterId));
  stmts.push(env.DB.prepare("UPDATE submissions SET updated_at=?, status='pending', admin_note='', reviewed_at=0, reviewed_by='' WHERE id=?").bind(now(), id));
  await env.DB.batch(stmts);
  return json({ ok: true });
}

// ---- Submissions: admin endpoints ----
async function requireAdmin(request, env) {
  const session = await getSession(env, request);
  if (!session) return { error: json({ ok: false, error: "Unauthorized" }, 401) };
  if (!isAdminEmail(env, session.user.email)) return { error: json({ ok: false, error: "Forbidden" }, 403) };
  return { session };
}

async function handleAdminListSubmissions(request, env) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  await ensureSubmissionsTables(env);
  const url = new URL(request.url);
  const status = safeEnum(url.searchParams.get("status") || "pending", ["pending","approved","rejected","changes_requested","all"], "pending");
  const q = status === "all"
    ? `SELECT s.*, (SELECT COUNT(*) FROM sub_chapters c WHERE c.submission_id=s.id) AS chapter_count,
        (SELECT COUNT(*) FROM sub_reports r WHERE r.submission_id=s.id) AS report_count
       FROM submissions s ORDER BY s.updated_at DESC LIMIT 200`
    : `SELECT s.*, (SELECT COUNT(*) FROM sub_chapters c WHERE c.submission_id=s.id) AS chapter_count,
        (SELECT COUNT(*) FROM sub_reports r WHERE r.submission_id=s.id) AS report_count
       FROM submissions s WHERE s.status=? ORDER BY s.updated_at DESC LIMIT 200`;
  const stmt = status === "all" ? env.DB.prepare(q) : env.DB.prepare(q).bind(status);
  const rows = await stmt.all();
  const items = (rows && rows.results ? rows.results : []).map((r) => {
    const it = subRowToApi(r, { includeReviewer: true, chapterCount: r.chapter_count });
    it.reportCount = Number(r.report_count || 0);
    return it;
  });
  // pending count for badge
  const pc = await env.DB.prepare("SELECT COUNT(*) AS c FROM submissions WHERE status='pending'").first();
  return json({ ok: true, submissions: items, pendingCount: Number(pc && pc.c || 0) });
}

async function handleAdminGetSubmission(request, env, id) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  const chRows = await env.DB.prepare(`SELECT c.id,c.number,c.title,c.status,c.created_at,c.updated_at FROM sub_chapters c WHERE c.submission_id=? ORDER BY CAST(c.number AS REAL) ASC, c.created_at ASC`).bind(id).all();
  const chapters = [];
  for (const c of (chRows && chRows.results ? chRows.results : [])) {
    const pRows = await env.DB.prepare("SELECT id,idx,r2_key,content_type,size FROM sub_pages WHERE chapter_id=? ORDER BY idx ASC").bind(safeText(c.id)).all();
    const pages = (pRows && pRows.results ? pRows.results : []).map((p) => ({ id: safeText(p.id), idx: Number(p.idx||0), key: safeText(p.r2_key,300), url: publicUploadUrl(safeText(p.r2_key,300)), contentType: safeText(p.content_type,60), size: Number(p.size||0) }));
    chapters.push({ id: safeText(c.id), number: safeText(c.number,20), title: escText(c.title,120), status: safeEnum(c.status,["pending","approved"],"pending"), pageCount: pages.length, pages, createdAt:Number(c.created_at||0), updatedAt:Number(c.updated_at||0) });
  }
  const repRows = await env.DB.prepare("SELECT id, reason, created_at FROM sub_reports WHERE submission_id=? ORDER BY created_at DESC LIMIT 50").bind(id).all();
  const reports = (repRows && repRows.results ? repRows.results : []).map(r => ({ id: safeText(r.id), reason: escText(r.reason, 500), createdAt: Number(r.created_at||0) }));
  return json({ ok: true, submission: subRowToApi(row, { includeReviewer: true, chapterCount: chapters.length }), chapters, reports });
}

async function handleAdminReviewSubmission(request, env, id) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  const body = await readJson(request);
  const action = safeEnum(body && body.action, ["approve","reject","changes","unpublish"], "");
  const note = escText(body && body.note, SUB_MAX_NOTE);
  if (!action) return json({ ok: false, error: "Invalid action" }, 400);
  if ((action === "reject" || action === "changes") && !note) return json({ ok: false, error: "A note/reason is required" }, 400);
  if (action === "approve") {
    const ch = await env.DB.prepare("SELECT COUNT(*) AS c FROM sub_chapters WHERE submission_id=?").bind(id).first();
    if (Number(ch && ch.c || 0) < 1) return json({ ok: false, error: "Cannot approve a series with no chapters" }, 400);
  }
  const statusMap = { approve: "approved", reject: "rejected", changes: "changes_requested", unpublish: "changes_requested" };
  const newStatus = statusMap[action];
  const t = now();
  await env.DB.prepare("UPDATE submissions SET status=?, admin_note=?, reviewed_at=?, reviewed_by=?, updated_at=? WHERE id=?")
    .bind(newStatus, note, t, safeText(auth.session.user.email,200), t, id).run();
  if (action === "approve") {
    await env.DB.prepare("UPDATE sub_chapters SET status='approved', updated_at=? WHERE submission_id=?").bind(t, id).run();
  }
  const updated = await getSubmission(env, id);
  return json({ ok: true, submission: subRowToApi(updated, { includeReviewer: true }) });
}

async function handleAdminDeleteSubmission(request, env, id) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  const row = await getSubmission(env, id);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  // delete R2 objects under prefix
  requireR2(env);
  let cursor = undefined;
  do {
    const listed = await env.UPLOADS.list({ prefix: `subs/${id}/`, cursor, limit: 500 });
    const keys = (listed.objects || []).map(o => o.key);
    if (keys.length) await Promise.all(keys.map(k => env.UPLOADS.delete(k).catch(()=>{})));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sub_pages WHERE submission_id=?").bind(id),
    env.DB.prepare("DELETE FROM sub_chapters WHERE submission_id=?").bind(id),
    env.DB.prepare("DELETE FROM sub_reports WHERE submission_id=?").bind(id),
    env.DB.prepare("DELETE FROM submissions WHERE id=?").bind(id),
  ]);
  return json({ ok: true, deleted: id });
}

async function handleAdminDeleteReport(request, env, id, reportId) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  await ensureSubmissionsTables(env);
  await env.DB.prepare("DELETE FROM sub_reports WHERE id=? AND submission_id=?").bind(reportId, id).run();
  return json({ ok: true });
}

// ---- Public/community endpoints ----
async function handlePublicSubmissions(request, env) {
  await ensureSubmissionsTables(env);
  const url = new URL(request.url);
  const q = safeText(url.searchParams.get("q"), 120).trim().toLowerCase();
  const type = safeEnum(url.searchParams.get("type") || "", ["","manga","manhwa","manhua","comic"], "");
  const genre = safeText(url.searchParams.get("genre"), 40).trim().toLowerCase();
  const sort = safeEnum(url.searchParams.get("sort") || "updated", ["updated","new","title"], "updated");
  // enforce content filter server-side (query), default safe+suggestive
  const allowed = new Set(normalizeRatingList(url.searchParams.get("ratings")));
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 60), 1), 100);
  const offset = Math.min(Math.max(Number(url.searchParams.get("offset") || 0), 0), 5000);

  let sql = `SELECT s.*, (SELECT COUNT(*) FROM sub_chapters c WHERE c.submission_id=s.id AND c.status='approved') AS chapter_count
             FROM submissions s WHERE s.status='approved'`;
  const params = [];
  if (type) { sql += " AND s.type=?"; params.push(type); }
  // rating filter
  const ratingList = [...allowed];
  sql += ` AND s.content_rating IN (${ratingList.map(()=>"?").join(",")})`;
  params.push(...ratingList);
  if (q) { sql += " AND (LOWER(s.title) LIKE ? OR LOWER(s.alt_titles) LIKE ?)"; params.push(`%${q}%`, `%${q}%`); }
  if (genre) { sql += " AND LOWER(s.genres) LIKE ?"; params.push(`%${genre}%`); }
  sql += sort === "title" ? " ORDER BY LOWER(s.title) ASC" : (sort === "new" ? " ORDER BY s.created_at DESC" : " ORDER BY s.updated_at DESC");
  sql += " LIMIT ? OFFSET ?"; params.push(limit, offset);
  const rows = await env.DB.prepare(sql).bind(...params).all();
  const items = (rows && rows.results ? rows.results : []).map(r => subRowToApi(r, { chapterCount: r.chapter_count }));
  return json({ ok: true, submissions: items });
}

async function handlePublicSubmission(request, env, id) {
  const row = await getSubmission(env, id);
  if (!row || safeEnum(row.status, SUB_STATUSES, "pending") !== "approved") return json({ ok: false, error: "Not found" }, 404);
  // enforce rating filter on detail too
  const url = new URL(request.url);
  const allowed = new Set(normalizeRatingList(url.searchParams.get("ratings")));
  const rating = safeEnum(row.content_rating, SUB_RATINGS, "safe");
  if (!allowed.has(rating)) return json({ ok: false, error: "Not found" }, 404);
  const chRows = await env.DB.prepare(`SELECT c.id,c.number,c.title,c.created_at,c.updated_at,(SELECT COUNT(*) FROM sub_pages p WHERE p.chapter_id=c.id) AS page_count
    FROM sub_chapters c WHERE c.submission_id=? AND c.status='approved' ORDER BY CAST(c.number AS REAL) ASC, c.created_at ASC`).bind(id).all();
  const chapters = (chRows && chRows.results ? chRows.results : []).map((c) => ({
    id: safeText(c.id), number: safeText(c.number,20), title: escText(c.title,120), pageCount: Number(c.page_count||0),
    createdAt: Number(c.created_at||0), updatedAt: Number(c.updated_at||0),
  }));
  return json({ ok: true, submission: subRowToApi(row, { chapterCount: chapters.length }), chapters });
}

async function handlePublicChapterPages(request, env, id, chapterNumOrId) {
  const row = await getSubmission(env, id);
  if (!row || safeEnum(row.status, SUB_STATUSES, "pending") !== "approved") return json({ ok: false, error: "Not found" }, 404);
  const url = new URL(request.url);
  const allowed = new Set(normalizeRatingList(url.searchParams.get("ratings")));
  const rating = safeEnum(row.content_rating, SUB_RATINGS, "safe");
  if (!allowed.has(rating)) return json({ ok: false, error: "Not found" }, 404);
  const num = safeChapterNum(chapterNumOrId);
  let ch = null;
  if (num) {
    ch = await env.DB.prepare("SELECT id,number,title FROM sub_chapters WHERE submission_id=? AND number=? AND status='approved'").bind(id, num).first();
  }
  if (!ch) {
    const cid = safeId(chapterNumOrId);
    if (cid) ch = await env.DB.prepare("SELECT id,number,title FROM sub_chapters WHERE submission_id=? AND id=? AND status='approved'").bind(id, cid).first();
  }
  if (!ch) return json({ ok: false, error: "Not found" }, 404);
  const pRows = await env.DB.prepare("SELECT id,idx,r2_key,content_type FROM sub_pages WHERE chapter_id=? ORDER BY idx ASC").bind(safeText(ch.id)).all();
  const pages = (pRows && pRows.results ? pRows.results : []).map((p) => ({ id: safeText(p.id), idx: Number(p.idx||0), url: publicUploadUrl(safeText(p.r2_key,300)) }));
  return json({ ok: true, submissionId: id, chapter: { id: safeText(ch.id), number: safeText(ch.number,20), title: escText(ch.title,120) }, pages });
}

async function handleReportSubmission(request, env, id) {
  const row = await getSubmission(env, id);
  if (!row || safeEnum(row.status, SUB_STATUSES, "pending") !== "approved") return json({ ok: false, error: "Not found" }, 404);
  // allow anon reports but rate limit by IP-ish token
  const ip = safeText(request.headers.get("CF-Connecting-IP") || "anon", 80);
  const rl = await rateLimit(env, "report:" + ip + ":" + id, 5, 60 * 60 * 1000);
  if (!rl.ok) return json({ ok: false, error: "Too many reports. Try later." }, 429);
  const body = await readJson(request);
  const reason = escText(body && body.reason, 500);
  if (!reason || reason.length < 3) return json({ ok: false, error: "Please provide a reason" }, 400);
  await ensureSubmissionsTables(env);
  // optional session
  let reporter = "";
  try { const s = await getSession(env, request); reporter = s ? safeText(s.user.sub,128) : ""; } catch {}
  await env.DB.prepare("INSERT INTO sub_reports (id,submission_id,reporter_sub,reason,created_at) VALUES (?,?,?,?,?)")
    .bind(makeId("rep_"), id, reporter, reason, now()).run();
  return json({ ok: true });
}

// Serve stored images. Pending files only to owner/admin; approved public.
// No session tokens in URLs (leak risk): clients must fetch with Authorization and use a blob URL.
async function handleServeUpload(request, env, keyParts) {
  requireR2(env);
  const key = keyParts.map((p) => decodeURIComponent(p)).join("/");
  // basic traversal guard
  if (!key.startsWith("subs/") || key.includes("..")) return json({ ok: false, error: "Not found" }, 404);
  const parts = key.split("/");
  const subId = safeId(parts[1] || "");
  if (!subId) return json({ ok: false, error: "Not found" }, 404);
  const row = await getSubmission(env, subId);
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  const status = safeEnum(row.status, SUB_STATUSES, "pending");
  if (status !== "approved") {
    // only owner or admin (Authorization header only; no token in URL)
    const session = await getSession(env, request);
    const isOwner = session && safeText(row.sub) === session.user.sub;
    const isAdmin = session && isAdminEmail(env, session.user.email);
    if (!isOwner && !isAdmin) return json({ ok: false, error: "Not found" }, 404);
  }
  const obj = await env.UPLOADS.get(key);
  if (!obj) return json({ ok: false, error: "Not found" }, 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  if (!headers.get("content-type")) headers.set("content-type", "application/octet-stream");
  headers.set("cache-control", status === "approved" ? "public, max-age=31536000, immutable" : "private, max-age=0, no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(obj.body, { status: 200, headers });
}




function safeSeriesKey(v) {
  const s = String(v ?? "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(s) ? s : "";
}

const MAX_COMMENT_BODY = 2000;
const DEFAULT_COMMENT_LIMIT = 50;
let commentColumnsReady = false;
async function ensureCommentColumns(env) {
  if (commentColumnsReady) return;
  // These migrations must run on comment requests too; they cannot depend on
  // a submissions endpoint having initialized its tables first.
  try {
    // D1/SQLite has no ALTER COLUMN, so comments.sub keeps its NOT NULL
    // constraint: anonymous comments are anchored to the reserved "Anonymous"
    // user row (provisioned in ensureSubmissionsTables), never NULL.
    const info = await env.DB.prepare("PRAGMA table_info(comments)").all();
    const cols = (info && info.results) || [];
    if (!cols.length) return; // comments table not created yet; retry on a later request
    if (!cols.some((c) => c && c.name === "delete_token")) {
      await env.DB.prepare("ALTER TABLE comments ADD COLUMN delete_token TEXT").run();
    }
    // Only mark the migration complete once the expected end state is verified;
    // a failed migration must not be permanently skipped.
    const verify = await env.DB.prepare("PRAGMA table_info(comments)").all();
    commentColumnsReady = ((verify && verify.results) || []).some((c) => c && c.name === "delete_token");
  } catch (e) {
    // Leave commentColumnsReady false so the next request retries.
  }
}
let commentReactionsReady = false;
async function ensureCommentReactions(env) {
  if (commentReactionsReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS comment_reactions (comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE, sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE, vote TEXT NOT NULL CHECK (vote IN ('like','dislike')), updated_at INTEGER NOT NULL, PRIMARY KEY (comment_id, sub))").run();
  commentReactionsReady = true;
}

function safeBody(v) {
  return String(v ?? "").trim().slice(0, MAX_COMMENT_BODY);
}

async function handleGetComments(request, env) {
  await ensureCommentReactions(env);
  const viewer = await getSession(env, request);
  const viewerSub = viewer && viewer.user ? safeText(viewer.user.sub, 128) : "";
  const url = new URL(request.url);
  const alId = safeSeriesKey(url.searchParams.get("alId"));
  const chapterId = safeText(url.searchParams.get("chapterId"), 64);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || DEFAULT_COMMENT_LIMIT), 1), 100);
  const before = safeText(url.searchParams.get("before"), 64);
  const parentId = safeText(url.searchParams.get("parentId"), 100);
  const includeReplies = url.searchParams.get("includeReplies") === "1";
  if (!alId) return json({ ok: false, error: "Missing alId" }, 400);

  let query = `SELECT c.id, c.al_id, c.chapter_id, c.parent_id, c.sub, c.name, c.picture, c.body, c.created_at, c.updated_at, u.public_id,
                 (SELECT COUNT(*) FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.vote = 'like') AS likes,
                 (SELECT COUNT(*) FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.vote = 'dislike') AS dislikes,
                 (SELECT cr.vote FROM comment_reactions cr WHERE cr.comment_id = c.id AND cr.sub = ?) AS my_vote
               FROM comments c LEFT JOIN users u ON u.sub = c.sub WHERE c.al_id = ?`;
  const params = [viewerSub, alId];
  if (chapterId) {
    query += ` AND c.chapter_id = ?`;
    params.push(chapterId);
  } else {
    query += ` AND c.chapter_id = ''`;
  }
  if (parentId) {
    query += ` AND c.parent_id = ?`;
    params.push(parentId);
  } else if (!includeReplies) {
    query += ` AND (c.parent_id IS NULL OR c.parent_id = '')`;
  }
  if (before) {
    query += ` AND c.created_at < ?`;
    params.push(before);
  }
  query += ` ORDER BY c.created_at DESC LIMIT ?`;
  params.push(limit);

  const rows = await env.DB.prepare(query).bind(...params).all();
  const comments = (rows && rows.results ? rows.results : []).map(r => ({
    id: safeText(r.id),
    parentId: safeText(r.parent_id || ""),
    alId: safeText(r.al_id),
    chapterId: safeText(r.chapter_id || ""),
    user: {
      publicId: safeText(r.public_id || "", 80),
      name: safeText(r.name, 120),
      picture: safeText(r.picture || "", 500),
    },
    body: safeText(r.body, MAX_COMMENT_BODY),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
    likes: Number(r.likes || 0),
    dislikes: Number(r.dislikes || 0),
    myVote: r.my_vote === "like" || r.my_vote === "dislike" ? r.my_vote : null,
  }));
  return json({ ok: true, comments, count: comments.length });
}

async function handleDeleteComment(request, env) {
  // Flag-guarded; provisions the comments table prerequisites (Anonymous user,
  // delete_token column) so comment endpoints never depend on a submissions
  // request having initialized them first.
  await ensureSubmissionsTables(env);
  const url = new URL(request.url);
  const commentId = safeText(url.pathname.slice("/comments/".length), 100);
  if (!commentId) return json({ ok: false, error: "Missing comment ID" }, 400);

  const session = await getSession(env, request);

  if (session) {
    // Signed-in user: can delete their own comments (match by sub),
    // or admins can delete any comment
    const isAdmin = isAdminEmail(env, session.user.email);

    if (isAdmin) {
      // Admin: delete any comment by ID
      const result = await env.DB.prepare(
        `DELETE FROM comments WHERE id = ?`
      ).bind(commentId).run();

      // D1 reports the affected row count in meta.changes (not top-level).
      if (!result || !result.meta || result.meta.changes === 0) return json({ ok: false, error: "Comment not found" }, 404);

      return json({ ok: true, deleted: true });
    } else {
      // Non-admin signed-in user: can only delete their own comments
      // The comment's 'sub' field should match session.user.sub
      const result = await env.DB.prepare(
        `DELETE FROM comments WHERE id = ? AND sub = ?`
      ).bind(commentId, session.user.sub).run();

      // D1 reports the affected row count in meta.changes (not top-level).
      if (!result || !result.meta || result.meta.changes === 0) return json({ ok: false, error: "Comment not found or not your own" }, 403);

      return json({ ok: true, deleted: true });
    }
  } else {
    // Anonymous user: verify delete token
    const deleteToken = url.searchParams.get("deleteToken");
    if (!deleteToken) return json({ ok: false, error: "Delete token required" }, 403);

    // Verify the token matches what's stored in the comment's delete_token field
    const result = await env.DB.prepare(
      `SELECT delete_token FROM comments WHERE id = ?`
    ).bind(commentId).first();

    if (!result || !result.delete_token) return json({ ok: false, error: "Comment not found or no delete token" }, 404);

    // Compare the provided token with stored token
    if (result.delete_token !== deleteToken) return json({ ok: false, error: "Invalid delete token" }, 403);

    // Now delete it (also remove the delete_token so it can't be reused)
    const delResult = await env.DB.prepare(
      `DELETE FROM comments WHERE id = ? AND delete_token = ?`
    ).bind(commentId, deleteToken).run();

    // D1 reports the affected row count in meta.changes (not top-level).
    if (!delResult || !delResult.meta || delResult.meta.changes === 0) return json({ ok: false, error: "Delete failed" }, 403);

    return json({ ok: true, deleted: true });
  }
}

async function handleEditComment(request, env, commentId) {
  await ensureSubmissionsTables(env);
  const session = await getSession(env, request);
  const body = await readJson(request);
  const text = safeBody(body && body.body);
  if (!text) return json({ ok: false, error: "Comment is empty" }, 400);
  if (profanityHit(text)) return json({ ok: false, error: "Please keep comments respectful — no inappropriate language." }, 400);
  const row = await env.DB.prepare("SELECT sub, delete_token FROM comments WHERE id = ?").bind(commentId).first();
  if (!row) return json({ ok: false, error: "Comment not found." }, 404);
  // Owners only (admins can delete, not rewrite). Anonymous authors prove it with their one-time token.
  const token = safeText(body && body.deleteToken, 200);
  const owns = row.sub === "Anonymous"
    ? !!(token && row.delete_token && token === row.delete_token)
    : !!(session && session.user.sub === row.sub);
  if (!owns) return json({ ok: false, error: "You can only edit your own comment." }, 403);
  const t = now();
  await env.DB.prepare("UPDATE comments SET body = ?, updated_at = ? WHERE id = ?").bind(text, t, commentId).run();
  return json({ ok: true, body: text, updatedAt: t });
}

async function handleCommentReaction(request, env, commentId) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Sign in to react to comments." }, 401);
  await ensureCommentReactions(env);
  const body = await readJson(request);
  const vote = body && body.vote;
  if (vote !== "like" && vote !== "dislike" && vote !== null) return json({ ok: false, error: "Invalid reaction." }, 400);
  const exists = await env.DB.prepare("SELECT id FROM comments WHERE id = ?").bind(commentId).first();
  if (!exists) return json({ ok: false, error: "Comment not found." }, 404);
  const sub = safeText(session.user.sub, 128);
  const current = await env.DB.prepare("SELECT vote FROM comment_reactions WHERE comment_id = ? AND sub = ?").bind(commentId, sub).first();
  if (vote === null || (current && current.vote === vote)) {
    await env.DB.prepare("DELETE FROM comment_reactions WHERE comment_id = ? AND sub = ?").bind(commentId, sub).run();
  } else {
    await env.DB.prepare("INSERT INTO comment_reactions (comment_id, sub, vote, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(comment_id, sub) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at").bind(commentId, sub, vote, now()).run();
  }
  const counts = await env.DB.prepare("SELECT SUM(CASE WHEN vote = 'like' THEN 1 ELSE 0 END) AS likes, SUM(CASE WHEN vote = 'dislike' THEN 1 ELSE 0 END) AS dislikes FROM comment_reactions WHERE comment_id = ?").bind(commentId).first();
  const updated = await env.DB.prepare("SELECT vote FROM comment_reactions WHERE comment_id = ? AND sub = ?").bind(commentId, sub).first();
  return json({ ok: true, likes: Number(counts && counts.likes || 0), dislikes: Number(counts && counts.dislikes || 0), myVote: updated ? updated.vote : null });
}

async function handlePostComment(request, env) {
  // Flag-guarded; provisions the comments table prerequisites (Anonymous user,
  // delete_token column) so comment endpoints never depend on a submissions
  // request having initialized them first.
  await ensureSubmissionsTables(env);
  const session = await getSession(env, request);
  const isAnonymous = !session;

  const body = await readJson(request);
  const alId = safeSeriesKey(body && body.alId);
  const chapterId = safeText(body && body.chapterId, 64);
  const commentBody = safeBody(body && body.body);
  if (!alId) return json({ ok: false, error: "Missing alId" }, 400);
  if (!commentBody) return json({ ok: false, error: "Comment is empty" }, 400);
  if (profanityHit(commentBody)) return json({ ok: false, error: "Please keep comments respectful — no inappropriate language." }, 400);

  const parentId = safeText(body && body.parentId, 100);
  if (parentId) {
    const parent = await env.DB.prepare("SELECT id FROM comments WHERE id = ? AND al_id = ? AND chapter_id = ? AND (parent_id IS NULL OR parent_id = '')")
      .bind(parentId, alId, chapterId).first();
    if (!parent) return json({ ok: false, error: "Reply target not found in this discussion." }, 404);
  }

  if (isAnonymous) {
    // Anonymous comment: generate delete token, store it in localStorage on frontend, return token once
    const deleteToken = makeToken();

    const id = makeToken();
    const t = now();
    // comments.sub is NOT NULL in D1 and cannot be altered, so anonymous
    // comments anchor to the reserved "Anonymous" user row (FK-valid).
    // The DELETE endpoint still authenticates anonymous deletion via delete token.
    await env.DB.prepare(
      `INSERT INTO comments (id, al_id, chapter_id, sub, name, picture, body, created_at, updated_at, parent_id, delete_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, alId, chapterId, "Anonymous", "Anonymous", "", commentBody, t, t, parentId || null, deleteToken)
      .run();

    return json({
      ok: true,
      comment: {
        id,
        alId,
        chapterId,
        parentId: parentId || null,
        isAnonymous: true,
        deleteToken: deleteToken, // Return token once; save to localStorage frontend
        body: commentBody,
        createdAt: t,
        updatedAt: t,
      },
    }, 201);
  } else {
    // Signed-in user comment
    const id = makeToken();
    const t = now();
    await env.DB.prepare(
      `INSERT INTO comments (id, al_id, chapter_id, sub, name, picture, body, created_at, updated_at, parent_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, alId, chapterId, session.user.sub, session.user.name, session.user.picture, commentBody, t, t, parentId || null)
      .run();

    return json({
      ok: true,
      comment: {
        id,
        alId,
        chapterId,
        parentId: parentId || null,
        isAnonymous: false,
        user: session.user,
        body: commentBody,
        createdAt: t,
        updatedAt: t,
      },
    }, 201);
  }
}

// ---- Profanity filter ----
// Word list: "Google profanity words" — https://github.com/coffee-and-fun/google-profanity-words (data/en.txt).
// Community chat messages and chapter comments containing these words are rejected;
// nicknames are censored (e.g. when set in settings or shown on the board).
const PROFANITY_WORDS_RAW = `
2 girls 1 cup
2g1c
4r5e
5h1t
5hit
a55
a_s_s
acrotomophilia
alabama hot pocket
alaskan pipeline
anal
anilingus
anus
apeshit
ar5e
arrse
arse
arsehole
ass
ass-fucker
ass-hat
ass-pirate
assbag
assbandit
assbanger
assbite
assclown
asscock
asscracker
asses
assface
assfucker
assfukka
assgoblin
asshat
asshead
asshole
assholes
asshopper
assjacker
asslick
asslicker
assmonkey
assmunch
assmuncher
asspirate
assshole
asssucker
asswad
asswhole
asswipe
auto erotic
autoerotic
b!tch
b00bs
b17ch
b1tch
babeland
baby batter
baby juice
ball gag
ball gravy
ball kicking
ball licking
ball sack
ball sucking
ballbag
balls
ballsack
bampot
bangbros
bareback
barely legal
barenaked
bastard
bastardo
bastinado
bbw
bdsm
beaner
beaners
beastial
beastiality
beastility
beaver cleaver
beaver lips
bellend
bestial
bestiality
bi+ch
biatch
big black
big breasts
big knockers
big tits
bimbos
birdlock
bitch
bitcher
bitchers
bitches
bitchin
bitching
black cock
blonde action
blonde on blonde action
bloody
blow job
blow your load
blowjob
blowjobs
blue waffle
blumpkin
boiolas
bollock
bollocks
bollok
bollox
bondage
boner
boob
boobie
boobs
booobs
boooobs
booooobs
booooooobs
booty call
breasts
brown showers
brunette action
buceta
bugger
bukkake
bulldyke
bullet vibe
bullshit
bum
bung hole
bunghole
bunny fucker
busty
butt
butt-pirate
buttcheeks
butthole
buttmunch
buttplug
c0ck
c0cksucker
camel toe
camgirl
camslut
camwhore
carpet muncher
carpetmuncher
cawk
chinc
chink
choad
chocolate rosebuds
chode
cipa
circlejerk
cl1t
cleveland steamer
clit
clitface
clitoris
clits
clover clamps
clusterfuck
cnut
cock
cock-sucker
cockbite
cockburger
cockface
cockhead
cockjockey
cockknoker
cockmaster
cockmongler
cockmongruel
cockmonkey
cockmunch
cockmuncher
cocknose
cocknugget
cocks
cockshit
cocksmith
cocksmoker
cocksuck
cocksucked
cocksucker
cocksucking
cocksucks
cocksuka
cocksukka
cok
cokmuncher
coksucka
coochie
coochy
coon
coons
cooter
coprolagnia
coprophilia
cornhole
cox
crap
creampie
cum
cumbubble
cumdumpster
cumguzzler
cumjockey
cummer
cumming
cums
cumshot
cumslut
cumtart
cunilingus
cunillingus
cunnie
cunnilingus
cunt
cuntface
cunthole
cuntlick
cuntlicker
cuntlicking
cuntrag
cunts
cyalis
cyberfuc
cyberfuck
cyberfucked
cyberfucker
cyberfuckers
cyberfucking
d1ck
dammit
damn
darkie
date rape
daterape
deep throat
deepthroat
dendrophilia
dick
dickbag
dickbeater
dickface
dickhead
dickhole
dickjuice
dickmilk
dickmonger
dickslap
dicksucker
dickwad
dickweasel
dickweed
dickwod
dike
dildo
dildos
dingleberries
dingleberry
dink
dinks
dipshit
dirsa
dirty pillows
dirty sanchez
dlck
dog style
dog-fucker
doggie style
doggiestyle
doggin
dogging
doggy style
doggystyle
dolcett
domination
dominatrix
dommes
donkey punch
donkeyribber
doochbag
dookie
doosh
double dong
double penetration
douche
douchebag
dp action
dry hump
duche
dumb
dumbshit
dumshit
dvda
dyke
eat my ass
ecchi
ejaculate
ejaculated
ejaculates
ejaculating
ejaculatings
ejaculation
ejakulate
erotic
erotism
escort
eunuch
f u c k
f u c k e r
f4nny
f_u_c_k
fag
fagbag
fagg
fagging
faggit
faggitt
faggot
faggs
fagot
fagots
fags
fagtard
fanny
fannyflaps
fannyfucker
fanyy
fart
farted
farting
farty
fatass
fcuk
fcuker
fcuking
fecal
feck
fecker
felatio
felch
felching
fellate
fellatio
feltch
female squirting
femdom
figging
fingerbang
fingerfuck
fingerfucked
fingerfucker
fingerfuckers
fingerfucking
fingerfucks
fingering
fistfuck
fistfucked
fistfucker
fistfuckers
fistfucking
fistfuckings
fistfucks
fisting
flamer
flange
fook
fooker
fool
foot fetish
footjob
frotting
fuck
fuck buttons
fucka
fucked
fucker
fuckers
fuckhead
fuckheads
fuckin
fucking
fuckings
fuckingshitmotherfucker
fuckme
fucks
fucktards
fuckwhit
fuckwit
fudge packer
fudgepacker
fuk
fuker
fukker
fukkin
fuks
fukwhit
fukwit
futanari
fux
fux0r
g-spot
gang bang
gangbang
gangbanged
gangbangs
gay sex
gayass
gaybob
gaydo
gaylord
gaysex
gaytard
gaywad
genitals
giant cock
girl on
girl on top
girls gone wild
goatcx
goatse
god damn
god-dam
god-damned
goddamn
goddamned
gokkun
golden shower
goo girl
gooch
goodpoop
gook
goregasm
gringo
grope
group sex
guido
guro
hand job
handjob
hard core
hardcore
hardcoresex
heeb
hell
hentai
heshe
ho
hoar
hoare
hoe
hoer
homo
homoerotic
honkey
honky
hooker
hore
horniest
horny
hot carl
hot chick
hotsex
how to kill
how to murder
huge fat
humping
incest
intercourse
jack off
jack-off
jackass
jackoff
jail bait
jailbait
jap
jelly donut
jerk
jerk off
jerk-off
jigaboo
jiggaboo
jiggerboo
jism
jiz
jizm
jizz
juggs
kawk
kike
kinbaku
kinkster
kinky
kiunt
knob
knobbing
knobead
knobed
knobend
knobhead
knobjocky
knobjokey
kock
kondum
kondums
kooch
kootch
kum
kumer
kummer
kumming
kums
kunilingus
kunt
kyke
l3i+ch
l3itch
labia
leather restraint
leather straight jacket
lemon party
lesbo
lezzie
lmfao
lolita
lovemaking
lust
lusting
m0f0
m0fo
m45terbate
ma5terb8
ma5terbate
make me come
male squirting
masochist
master-bate
masterb8
masterbat*
masterbat3
masterbate
masterbation
masterbations
masturbate
menage a trois
milf
minge
missionary position
mo-fo
mof0
mofo
mothafuck
mothafucka
mothafuckas
mothafuckaz
mothafucked
mothafucker
mothafuckers
mothafuckin
mothafucking
mothafuckings
mothafucks
mother fucker
motherfuck
motherfucked
motherfucker
motherfuckers
motherfuckin
motherfucking
motherfuckings
motherfuckka
motherfucks
mound of venus
mr hands
muff
muff diver
muffdiver
muffdiving
mutha
muthafecker
muthafuckker
muther
mutherfucker
n1gga
n1gger
nambla
nawashi
nazi
negro
neonazi
nig nog
nigg3r
nigg4h
nigga
niggah
niggas
niggaz
nigger
niggers
niglet
nimphomania
nipple
nipples
nob
nob jokey
nobhead
nobjocky
nobjokey
nsfw images
nude
nudity
numbnuts
nutsack
nympho
nymphomania
octopussy
omorashi
one cup two girls
one guy one jar
orgasim
orgasims
orgasm
orgasms
orgy
p0rn
paedophile
paki
panooch
panties
panty
pawn
pecker
peckerhead
pedobear
pedophile
pegging
penis
penisfucker
phone sex
phonesex
phuck
phuk
phuked
phuking
phukked
phukking
phuks
phuq
piece of shit
pigfucker
pimpis
pis
pises
pisin
pising
pisof
piss
piss pig
pissed
pisser
pissers
pisses
pissflap
pissflaps
pissin
pissing
pissoff
pisspig
playboy
pleasure chest
pole smoker
polesmoker
pollock
ponyplay
poo
poof
poon
poonani
poonany
poontang
poop
poop chute
poopchute
porn
porno
pornography
pornos
prick
pricks
prince albert piercing
pron
pthc
pube
pubes
punanny
punany
punta
pusies
pusse
pussi
pussies
pussy
pussylicking
pussys
pusy
puto
queaf
queef
queerbait
queerhole
quim
raghead
raging boner
rape
raping
rapist
rectum
renob
retard
reverse cowgirl
rimjaw
rimjob
rimming
rosy palm
rosy palm and her 5 sisters
ruski
rusty trombone
s hit
s&m
s.o.b.
s_h_i_t
sadism
sadist
santorum
scat
schlong
scissoring
screwing
scroat
scrote
scrotum
semen
sex
sexo
sexy
sh!+
sh!t
sh1t
shag
shagger
shaggin
shagging
shaved beaver
shaved pussy
shemale
shi+
shibari
shit
shit-ass
shit-bag
shit-bagger
shit-brain
shit-breath
shit-cunt
shit-dick
shit-eating
shit-face
shit-faced
shit-fit
shit-head
shit-heel
shit-hole
shit-house
shit-load
shit-pot
shit-spitter
shit-stain
shitass
shitbag
shitbagger
shitblimp
shitbrain
shitbreath
shitcunt
shitdick
shite
shiteating
shited
shitey
shitface
shitfaced
shitfit
shitfuck
shitfull
shithead
shitheel
shithole
shithouse
shiting
shitings
shitload
shitpot
shits
shitspitter
shitstain
shitted
shitter
shitters
shittiest
shitting
shittings
shitty
shity
shiz
shiznit
shota
shrimping
skank
skeet
slanteye
slut
slutbag
sluts
smeg
smegma
smut
snatch
snowballing
sodomize
sodomy
son-of-a-bitch
spac
spic
spick
splooge
splooge moose
spooge
spread legs
spunk
strap on
strapon
strappado
strip club
style doggy
suck
sucker
sucks
suicide girls
sultry women
swastika
swinger
t1tt1e5
t1tties
tainted love
tard
taste my
tea bagging
teets
teez
testical
testicle
threesome
throating
thundercunt
tied up
tight white
tit
titfuck
tits
titt
tittie5
tittiefucker
titties
titty
tittyfuck
tittywank
titwank
tongue in a
topless
tosser
towelhead
tranny
tribadism
tub girl
tubgirl
turd
tushy
tw4t
twat
twathead
twatlips
twatty
twink
twinkie
two girls one cup
twunt
twunter
undressing
upskirt
urethra play
urophilia
v14gra
v1gra
va-j-j
vag
vagina
venus mound
viagra
vibrator
violet wand
vjayjay
vorarephilia
voyeur
vulva
w00se
wang
wank
wanker
wanky
wet dream
wetback
white power
whoar
whore
willies
willy
wrapping men
wrinkled starfish
xrated
xx
xxx
yaoi
yellow showers
yiffy
zoophilia
🖕
`;

function escapeRegExpSource(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Longest entries first so phrases win over their prefixes in the alternation.
const PROFANITY_ENTRIES = [...new Set(PROFANITY_WORDS_RAW.split("\n").map((w) => w.trim()).filter(Boolean))]
  .sort((a, b) => b.length - a.length);

// Zero-width word boundaries so censoring never eats spaces/punctuation.
const PROFANITY_PATTERN = "(?<!\\w)(" +
  PROFANITY_ENTRIES.map(escapeRegExpSource).join("|") + ")(?!\\w)";
const PROFANITY_REGEX = new RegExp(PROFANITY_PATTERN, "i");
const PROFANITY_REGEX_GLOBAL = new RegExp(PROFANITY_PATTERN, "gi");

// Returns the first offending word/phrase in the text, or null when clean.
function profanityHit(text) {
  const m = PROFANITY_REGEX.exec(String(text || ""));
  return m ? m[1] : null;
}

// Replaces every offending word/phrase with asterisks of the same length.
function censorProfanity(text) {
  return String(text || "").replace(PROFANITY_REGEX_GLOBAL, (match) => "*".repeat(match.length));
}

// ---- Announcement board + community chat ----
const MAX_ANNOUNCEMENT_BODY = 2000;
const MAX_CHAT_BODY = 300;
const BOARD_ANNOUNCEMENTS_LIMIT = 20;
const BOARD_CHAT_LIMIT = 80;
const CHAT_COOLDOWN_MS = 2000;
const CHAT_UNSENT_MS = 10000;
let boardTablesReady = false;

async function ensureBoardTables(env) {
  if (boardTablesReady) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      sub TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC)"
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      sub TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      picture TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
    )`
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at DESC)"
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS chat_reactions (
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      sub TEXT NOT NULL,
      emoji TEXT NOT NULL CHECK (emoji IN ('👍','❤️','😂','😮','😢')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (message_id, sub, emoji)
    )`
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_reactions_message ON chat_reactions(message_id)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS announcement_votes (
      announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
      sub TEXT NOT NULL,
      vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (announcement_id, sub)
    )`
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_announcement_votes_announcement ON announcement_votes(announcement_id)").run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS chat_votes (
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      sub TEXT NOT NULL,
      vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (message_id, sub)
    )`
  ).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_chat_votes_message ON chat_votes(message_id)").run();
  // Existing deployments created chat_messages before deleted_at existed.
  try { await env.DB.prepare("ALTER TABLE chat_messages ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0").run(); } catch {}
  boardTablesReady = true;
}

// Resolve current nicknames for a list of user subs so board/chat display names
// follow nickname changes instead of a stale snapshot. Nicknames live inside the
// per-user library payload (synced via PUT /library); json_extract keeps this
// query small even when libraries are large. Legacy names are censored on read.
async function boardNicknameMap(env, subs) {
  const map = new Map();
  const unique = [...new Set((subs || []).map((s) => safeText(s, 128)).filter(Boolean))];
  if (!unique.length) return map;
  try {
    const placeholders = unique.map(() => "?").join(",");
    const res = await env.DB.prepare(
      `SELECT sub, json_extract(data, '$.nickname') AS nickname FROM libraries WHERE sub IN (${placeholders})`
    ).bind(...unique).all();
    for (const row of res && res.results ? res.results : []) {
      const nick = typeof row.nickname === "string" ? row.nickname.trim() : "";
      if (nick) map.set(safeText(row.sub, 128), censorProfanity(nick).slice(0, 40));
    }
  } catch {}
  return map;
}

async function boardNickname(env, sub) {
  const map = await boardNicknameMap(env, [sub]);
  return map.get(safeText(sub, 128)) || "";
}

// Public: announcements + recent chat messages (marks own/admin messages when signed in).
async function handleGetBoard(request, env) {
  await ensureBoardTables(env);
  const session = await getSession(env, request);
  const tNow = now();
  const cutoff = tNow - CHAT_UNSENT_MS;
  const annRows = await env.DB.prepare(
    "SELECT id, sub, name, body, created_at FROM announcements ORDER BY created_at DESC, id DESC LIMIT ?"
  ).bind(BOARD_ANNOUNCEMENTS_LIMIT).all();
  const chatParentId = safeText(request.query && request.query.parentId, 100);
  const chatRows = await env.DB.prepare(
    `SELECT c.id, c.sub, c.name, c.picture, c.body, c.created_at, c.deleted_at, u.public_id, u.email
     FROM chat_messages c LEFT JOIN users u ON u.sub = c.sub
     WHERE (c.deleted_at = 0 OR c.deleted_at > ?)
       AND (c.parent_id IS NULL OR c.parent_id = ?)
     ORDER BY c.created_at DESC, c.id DESC LIMIT ?`
  ).bind(cutoff, chatParentId || '', BOARD_CHAT_LIMIT).all();
  const annList = annRows && annRows.results ? annRows.results : [];
  const annVoteMap = new Map();
  const annIds = annList.map((r) => safeText(r.id, 100)).filter(Boolean);
  if (annIds.length) {
    const placeholders = annIds.map(() => "?").join(",");
    const voteRows = await env.DB.prepare(
      `SELECT announcement_id, SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END) AS ups, SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END) AS downs, COALESCE(MAX(CASE WHEN sub = ? THEN vote END), 0) AS mine FROM announcement_votes WHERE announcement_id IN (${placeholders}) GROUP BY announcement_id`
    ).bind(session ? session.user.sub : "", ...annIds).all();
    for (const vr of voteRows && voteRows.results ? voteRows.results : []) annVoteMap.set(safeText(vr.announcement_id, 100), {up:Number(vr.ups||0),down:Number(vr.downs||0),mine:Number(vr.mine||0)});
  }
  const chatListRows = chatRows && chatRows.results ? chatRows.results : [];
  const chatIds = chatListRows.map((r) => safeText(r.id, 100)).filter(Boolean);
  const voteMap = new Map();
  if (chatIds.length) {
    const placeholders = chatIds.map(() => "?").join(",");
    const voteRows = await env.DB.prepare(
      `SELECT message_id,
        SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END) AS ups,
        SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END) AS downs,
        COALESCE(MAX(CASE WHEN sub = ? THEN vote END), 0) AS mine
       FROM chat_votes WHERE message_id IN (${placeholders}) GROUP BY message_id`
    ).bind(session ? session.user.sub : "", ...chatIds).all();
    for (const vr of voteRows && voteRows.results ? voteRows.results : []) {
      voteMap.set(safeText(vr.message_id, 100), {up:Number(vr.ups||0),down:Number(vr.downs||0),mine:Number(vr.mine||0)});
    }
  }
  const nicknames = await boardNicknameMap(env, [
    ...annList.map((r) => r.sub),
    ...chatListRows.map((r) => r.sub),
  ]);
  const announcements = annList.map((r) => ({
    id: safeText(r.id),
    name: safeText(nicknames.get(safeText(r.sub, 128)) || r.name || "ItzMangaLoL", 120) || "ItzMangaLoL",
    body: safeText(r.body, MAX_ANNOUNCEMENT_BODY),
    createdAt: Number(r.created_at || 0),
    votes: annVoteMap.get(safeText(r.id, 100)) || {up:0,down:0,mine:0},
  }));
  const chat = chatListRows
    .slice()
    .reverse()
    .map((r) => {
      const deletedAt = Number(r.deleted_at || 0);
      const deleted = deletedAt > 0;
      return {
        id: safeText(r.id),
        votes: voteMap.get(safeText(r.id, 100)) || { up: 0, down: 0, mine: 0 },
        name: safeText(nicknames.get(safeText(r.sub, 128)) || r.name || "Reader", 120) || "Reader",
        picture: safeText(r.picture || "", 500),
        publicId: safeText(r.public_id || "", 80),
        admin: isAdminEmail(env, r.email || ""),
        mine: !!(session && safeText(r.sub, 128) === session.user.sub),
        body: deleted ? "" : safeText(r.body, MAX_CHAT_BODY),
        createdAt: Number(r.created_at || 0),
        deleted,
        deletedAt,
        unsentMs: deleted ? Math.max(0, CHAT_UNSENT_MS - (tNow - deletedAt)) : 0,
      };
    })
    .filter((m) => !m.deleted || m.unsentMs > 0);
  return json({ ok: true, announcements, chat });
}

// Signed-in users can toggle or switch an announcement vote.
async function handleAnnouncementVote(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJson(request);
  const vote = body && body.vote === "up" ? 1 : body && body.vote === "down" ? -1 : 0;
  if (!vote) return json({ ok: false, error: "Vote must be up or down" }, 400);
  await ensureBoardTables(env);
  const announcement = await env.DB.prepare("SELECT id FROM announcements WHERE id = ?").bind(id).first();
  if (!announcement) return json({ ok: false, error: "Announcement not found" }, 404);
  const existing = await env.DB.prepare("SELECT vote FROM announcement_votes WHERE announcement_id = ? AND sub = ?").bind(id, session.user.sub).first();
  if (existing && Number(existing.vote) === vote) {
    await env.DB.prepare("DELETE FROM announcement_votes WHERE announcement_id = ? AND sub = ?").bind(id, session.user.sub).run();
    return json({ ok: true, vote: 0 });
  }
  await env.DB.prepare("INSERT INTO announcement_votes (announcement_id, sub, vote, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(announcement_id, sub) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at").bind(id, session.user.sub, vote, now()).run();
  return json({ ok: true, vote });
}

// Admin only: post an announcement.
async function handlePostAnnouncement(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isAdminEmail(env, session.user.email)) return json({ ok: false, error: "Forbidden" }, 403);
  const body = await readJson(request);
  const text = safeText(body && body.body, MAX_ANNOUNCEMENT_BODY + 1).trim();
  if (!text) return json({ ok: false, error: "Announcement is empty" }, 400);
  if (text.length > MAX_ANNOUNCEMENT_BODY) return json({ ok: false, error: "Announcement is too long" }, 400);
  await ensureBoardTables(env);
  const id = makeToken();
  const t = now();
  const nick = await boardNickname(env, session.user.sub);
  const name = safeText(nick || session.user.name || "ItzMangaLoL", 120) || "ItzMangaLoL";
  await env.DB.prepare(
    "INSERT INTO announcements (id, sub, name, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(id, session.user.sub, name, text, t, t).run();
  return json({ ok: true, announcement: { id, name, body: text, createdAt: t } }, 201);
}

// Admin only: delete an announcement.
async function handleDeleteAnnouncement(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isAdminEmail(env, session.user.email)) return json({ ok: false, error: "Forbidden" }, 403);
  await ensureBoardTables(env);
  await env.DB.prepare("DELETE FROM announcements WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

// Signed-in users only: post a chat message (short cooldown per user).
async function handlePostChat(request, env) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJson(request);
  const text = safeText(body && body.body, MAX_CHAT_BODY + 1).trim();
  const parentId = safeText(body && body.parentId, 100);
  if (!text) return json({ ok: false, error: "Message is empty" }, 400);
  if (text.length > MAX_CHAT_BODY) return json({ ok: false, error: "Message is too long" }, 400);
  if (profanityHit(text)) return json({ ok: false, error: "Please keep the chat respectful — no inappropriate language." }, 400);
  await ensureBoardTables(env);
  const t = now();
  const last = await env.DB.prepare(
    "SELECT created_at FROM chat_messages WHERE sub = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(session.user.sub).first();
  if (last && t - Number(last.created_at || 0) < CHAT_COOLDOWN_MS) {
    return json({ ok: false, error: "Slow down a moment before sending again." }, 429);
  }
  // Housekeeping: remove expired "unsent" tombstones on write.
  try { await env.DB.prepare("DELETE FROM chat_messages WHERE deleted_at > 0 AND deleted_at <= ?").bind(t - CHAT_UNSENT_MS).run(); } catch {}
  const id = makeToken();
  const nick = await boardNickname(env, session.user.sub);
  const name = safeText(nick || session.user.name || "Reader", 120) || "Reader";
  const picture = safeText(session.user.picture || "", 500);
  await env.DB.prepare(
    "INSERT INTO chat_messages (id, sub, name, picture, body, created_at, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, session.user.sub, name, picture, text, t, parentId || null).run();
  return json({
    ok: true,
    message: {
      id,
      name,
      picture,
      publicId: "",
      admin: isAdminEmail(env, session.user.email),
      mine: true,
      body: text,
      createdAt: t,
      parentId: parentId || null,
    },
  }, 201);
}

async function handleChatReaction(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJson(request);
  const emoji = safeText(body && body.emoji, 8);
  const allowed = new Set(["👍", "❤️", "😂", "😮", "😢"]);
  if (!allowed.has(emoji)) return json({ ok: false, error: "Unsupported reaction" }, 400);
  await ensureBoardTables(env);
  const message = await env.DB.prepare("SELECT id FROM chat_messages WHERE id = ? AND deleted_at = 0").bind(id).first();
  if (!message) return json({ ok: false, error: "Message not found" }, 404);
  const existing = await env.DB.prepare("SELECT 1 AS yes FROM chat_reactions WHERE message_id = ? AND sub = ? AND emoji = ?").bind(id, session.user.sub, emoji).first();
  if (existing) {
    await env.DB.prepare("DELETE FROM chat_reactions WHERE message_id = ? AND sub = ? AND emoji = ?").bind(id, session.user.sub, emoji).run();
    return json({ ok: true, active: false, emoji });
  }
  await env.DB.prepare("INSERT INTO chat_reactions (message_id, sub, emoji, created_at) VALUES (?, ?, ?, ?)").bind(id, session.user.sub, emoji, now()).run();
  return json({ ok: true, active: true, emoji });
}

async function handleChatVote(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await readJson(request);
  const vote = body && body.vote === "up" ? 1 : body && body.vote === "down" ? -1 : 0;
  if (!vote) return json({ ok: false, error: "Vote must be up or down" }, 400);
  await ensureBoardTables(env);
  const message = await env.DB.prepare("SELECT id FROM chat_messages WHERE id = ? AND deleted_at = 0").bind(id).first();
  if (!message) return json({ ok: false, error: "Message not found" }, 404);
  const existing = await env.DB.prepare("SELECT vote FROM chat_votes WHERE message_id = ? AND sub = ?").bind(id, session.user.sub).first();
  if (existing && Number(existing.vote) === vote) {
    await env.DB.prepare("DELETE FROM chat_votes WHERE message_id = ? AND sub = ?").bind(id, session.user.sub).run();
    return json({ ok: true, vote: 0 });
  }
  await env.DB.prepare("INSERT INTO chat_votes (message_id, sub, vote, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id, sub) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at").bind(id, session.user.sub, vote, now()).run();
  return json({ ok: true, vote });
}

// Signed-in users: delete own message; admin can delete any message.
// The message turns into an "unsent" tombstone for 10 seconds, then disappears.
async function handleDeleteChat(request, env, id) {
  const session = await getSession(env, request);
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  await ensureBoardTables(env);
  const row = await env.DB.prepare("SELECT sub, deleted_at FROM chat_messages WHERE id = ?").bind(id).first();
  if (!row) return json({ ok: false, error: "Not found" }, 404);
  const admin = isAdminEmail(env, session.user.email);
  if (!admin && safeText(row.sub, 128) !== session.user.sub) {
    return json({ ok: false, error: "Forbidden" }, 403);
  }
  const t = now();
  const prevDeletedAt = Number(row.deleted_at || 0);
  const deletedAt = prevDeletedAt > 0 ? prevDeletedAt : t;
  await env.DB.prepare("UPDATE chat_messages SET deleted_at = ?, body = '' WHERE id = ?").bind(deletedAt, id).run();
  try { await env.DB.prepare("DELETE FROM chat_messages WHERE deleted_at > 0 AND deleted_at <= ?").bind(t - CHAT_UNSENT_MS).run(); } catch {}
  return json({
    ok: true,
    deletedAt,
    unsentMs: Math.max(0, CHAT_UNSENT_MS - (t - deletedAt)),
  });
}

function isProxyPath(pathname) {
  return pathname === "/manga" || pathname.startsWith("/manga/") ||
    pathname === "/chapter" || pathname.startsWith("/chapter/") ||
    pathname.startsWith("/at-home/") ||
    pathname.startsWith("/covers/") || pathname === "/img" ||
    pathname.startsWith("/cz/") || pathname.startsWith("/wc/") ||
    pathname.startsWith("/latest/") ||
    pathname.startsWith("/catalog/") || pathname.startsWith("/comix/") || pathname.startsWith("/asura/") || pathname.startsWith("/ezmanga/") || pathname.startsWith("/mangafreak/") || pathname.startsWith("/flame/");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return withCors(env, request, new Response(null, { status: 204 }));
    }

    try {
      // The dedicated proxy worker has been unreliable at the workers.dev edge;
      // serve the same read-only chapter proxy from this live API worker too so
      // the app can fall back without breaking MangaDex/Comizy/Comix reads.
      if (isProxyPath(url.pathname)) {
        const proxied = await handleProxy(request);
        return withCors(env, request, proxied);
      }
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
      } else if (url.pathname.startsWith("/comments/") && url.pathname.endsWith("/reaction") && request.method === "POST") {
        const commentId = safeText(url.pathname.split("/")[2], 100);
        res = commentId ? await handleCommentReaction(request, env, commentId) : json({ ok: false, error: "Not found" }, 404);
      } else if (url.pathname.startsWith("/comments/")) {
        const commentId = safeText(url.pathname.slice("/comments/".length), 100);
        res = (commentId && request.method === "DELETE")
          ? await handleDeleteComment(request, env, commentId)
          : (commentId && request.method === "PATCH")
          ? await handleEditComment(request, env, commentId)
          : json({ ok: false, error: "Not found" }, 404);
      } else if (request.method === "GET" && url.pathname === "/board") {
        res = await handleGetBoard(request, env);
      } else if (request.method === "POST" && url.pathname === "/announcements") {
        res = await handlePostAnnouncement(request, env);
      } else if (url.pathname.startsWith("/announcements/") && url.pathname.endsWith("/vote") && request.method === "POST") {
        const aid = safeText(url.pathname.split("/")[2], 100);
        res = aid ? await handleAnnouncementVote(request, env, aid) : json({ ok: false, error: "Not found" }, 404);
      } else if (url.pathname.startsWith("/announcements/")) {
        const aid = safeText(url.pathname.slice("/announcements/".length), 100);
        res = (aid && request.method === "DELETE")
          ? await handleDeleteAnnouncement(request, env, aid)
          : json({ ok: false, error: "Not found" }, 404);
      } else if (request.method === "POST" && url.pathname === "/chat") {
        res = await handlePostChat(request, env);
      } else if (/^\/chat\/[^/]+\/reactions$/.test(url.pathname) && request.method === "POST") {
        const cid = safeText(url.pathname.split("/")[2], 100);
        res = cid ? await handleChatReaction(request, env, cid) : json({ ok: false, error: "Not found" }, 404);
      } else if (/^\/chat\/[^/]+\/vote$/.test(url.pathname) && request.method === "POST") {
        const cid = safeText(url.pathname.split("/")[2], 100);
        res = cid ? await handleChatVote(request, env, cid) : json({ ok: false, error: "Not found" }, 404);
      } else if (url.pathname.startsWith("/chat/")) {
        const cid = safeText(url.pathname.slice("/chat/".length), 100);
        res = (cid && request.method === "DELETE")
          ? await handleDeleteChat(request, env, cid)
          : json({ ok: false, error: "Not found" }, 404);
      } else if (request.method === "GET" && url.pathname === "/admin/requests") {
        res = await handleAdminGetRequests(request, env);
      } else if (request.method === "POST" && url.pathname === "/admin/requests") {
        res = await handleAdminUpdateRequest(request, env);
      } else if (request.method === "POST" && url.pathname === "/auth/logout") {
        res = await handleLogout(request, env);
      } else if (request.method === "GET" && url.pathname === "/admin/registration-count") {
        res = await handleAdminGetRegistrationCount(request, env);
      } else if (request.method === "GET" && url.pathname === "/users/me/profile-privacy") {
        res = await handleGetProfilePrivacy(request, env);
      } else if (request.method === "PATCH" && url.pathname === "/users/me/profile-privacy") {
        res = await handlePatchProfilePrivacy(request, env);
      } else if (request.method === "GET" && url.pathname.startsWith("/users/") && url.pathname.endsWith("/profile")) {
        const parts = url.pathname.split("/").filter(Boolean); // [users, :publicId, profile]
        res = parts.length === 3 ? await handleGetPublicProfile(request, env, parts[1]) : json({ ok:false, error:"Not found" }, 404);

      // ---- Community submissions ----
      } else if (request.method === "POST" && url.pathname === "/submissions") {
        res = await handleCreateSubmission(request, env);
      } else if (request.method === "GET" && url.pathname === "/submissions/mine") {
        res = await handleMySubmissions(request, env);
      } else if (request.method === "GET" && url.pathname === "/submissions/public") {
        res = await handlePublicSubmissions(request, env);
      } else if (url.pathname.startsWith("/submissions/")) {
        const parts = url.pathname.split("/").filter(Boolean); // [submissions, :id, ...]
        const sid = safeId(parts[1] || "");
        if (!sid) { res = json({ ok:false, error:"Not found" }, 404); }
        else if (parts.length === 2 && request.method === "GET") {
          // Owner/admin get full detail (incl pending); others get public approved view.
          const authz = request.headers.get("Authorization") || "";
          if (authz) {
            const detail = await handleGetSubmission(request, env, sid);
            // If forbidden/not found for this user, fall back to public approved view.
            if (detail.status === 403 || detail.status === 404) res = await handlePublicSubmission(request, env, sid);
            else res = detail;
          } else {
            res = await handlePublicSubmission(request, env, sid);
          }
        } else if (parts.length === 2 && request.method === "PATCH") {
          res = await handlePatchSubmission(request, env, sid);
        } else if (parts.length === 3 && parts[2] === "cover" && request.method === "POST") {
          res = await handleUploadCover(request, env, sid);
        } else if (parts.length === 3 && parts[2] === "detail" && request.method === "GET") {
          res = await handleGetSubmission(request, env, sid); // owner/admin full detail
        } else if (parts.length === 3 && parts[2] === "chapters" && request.method === "GET") {
          res = await handleGetSubmission(request, env, sid); // owner/admin chapter manager view
        } else if (parts.length === 3 && parts[2] === "chapters" && request.method === "POST") {
          res = await handleCreateChapter(request, env, sid);
        } else if (parts.length === 4 && parts[2] === "chapters" && request.method === "DELETE") {
          res = await handleDeleteChapter(request, env, sid, parts[3]);
        } else if (parts.length === 5 && parts[2] === "chapters" && parts[4] === "pages" && request.method === "POST") {
          res = await handleUploadPage(request, env, sid, parts[3]);
        } else if (parts.length === 5 && parts[2] === "chapters" && parts[4] === "reorder" && request.method === "POST") {
          res = await handleReorderPages(request, env, sid, parts[3]);
        } else if (parts.length === 6 && parts[2] === "chapters" && parts[4] === "pages" && request.method === "DELETE") {
          res = await handleDeletePage(request, env, sid, parts[3], safeId(parts[5]));
        } else if (parts.length === 5 && parts[2] === "chapters" && parts[4] === "pages" && request.method === "GET") {
          // public chapter pages: /submissions/:id/chapters/:number/pages
          res = await handlePublicChapterPages(request, env, sid, parts[3]);
        } else if (parts.length === 3 && parts[2] === "report" && request.method === "POST") {
          res = await handleReportSubmission(request, env, sid);
        } else {
          res = json({ ok:false, error:"Not found" }, 404);
        }

      // ---- Admin: submissions ----
      } else if (request.method === "GET" && url.pathname === "/admin/submissions") {
        res = await handleAdminListSubmissions(request, env);
      } else if (url.pathname.startsWith("/admin/submissions/")) {
        const parts = url.pathname.split("/").filter(Boolean); // [admin, submissions, :id, ...]
        const sid = safeId(parts[2] || "");
        if (!sid) { res = json({ ok:false, error:"Not found" }, 404); }
        else if (parts.length === 3 && request.method === "GET") {
          res = await handleAdminGetSubmission(request, env, sid);
        } else if (parts.length === 4 && parts[3] === "review" && request.method === "POST") {
          res = await handleAdminReviewSubmission(request, env, sid);
        } else if (parts.length === 4 && parts[3] === "unpublish" && request.method === "POST") {
          const body = await readJson(request);
          const note = escText(body && body.note, SUB_MAX_NOTE) || "Unpublished by admin";
          res = await handleAdminReviewSubmission(new Request(request.url, {method:'POST', headers: request.headers, body: JSON.stringify({action:'unpublish', note}) }), env, sid);
        } else if (parts.length === 3 && request.method === "DELETE") {
          res = await handleAdminDeleteSubmission(request, env, sid);
        } else if (parts.length === 5 && parts[3] === "reports" && request.method === "DELETE") {
          res = await handleAdminDeleteReport(request, env, sid, safeId(parts[4]));
        } else {
          res = json({ ok:false, error:"Not found" }, 404);
        }

      // ---- Public upload file serving (approved public; pending owner/admin only) ----
      } else if (request.method === "GET" && url.pathname.startsWith("/uploads/")) {
        const keyParts = url.pathname.replace(/^\/uploads\//, "").split("/").filter(Boolean);
        res = await handleServeUpload(request, env, keyParts);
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
    // 15-minute warm-cache refresh, gated behind ENABLE_CRON. Overlap is
    // prevented by the D1 lock (claimCronLock); every fire — including ones
    // skipped because a previous run still held the lock — is recorded in the
    // cron_runs table and logged to console, so failures stay visible even
    // without a live tail. The handler never throws.
    if (!env || env.ENABLE_CRON !== "1") return;
    const t0 = now();
    let claimed = true;
    try {
      claimed = await claimCronLock(env, t0);
    } catch {
      claimed = true; // fail-open: a missing/broken lock table must not stop updates
    }
    if (!claimed) {
      try { await recordCronRun(env, t0, { scanned: 0, considered: 0, refreshed: 0, failed: 0, skippedLock: 1 }, null); } catch { /* best-effort */ }
      console.log(JSON.stringify({ cron: "refresh", at: t0, skipped: "lock-held" }));
      return;
    }
    let stats = { scanned: 0, considered: 0, refreshed: 0, failed: 0 };
    let error = null;
    try {
      stats = await refreshCron(env);
    } catch (err) {
      error = String((err && err.message) || err || "unknown").slice(0, 300);
      console.error("cron refresh failed: " + error);
    } finally {
      try { await releaseCronLock(env, now()); } catch { /* best-effort */ }
      try { await recordCronRun(env, t0, stats, error); } catch { /* best-effort */ }
    }
    console.log(JSON.stringify({
      cron: "refresh",
      at: t0,
      durationMs: now() - t0,
      scanned: stats.scanned,
      considered: stats.considered,
      refreshed: stats.refreshed,
      failed: stats.failed,
      error: error || undefined,
    }));
  },
};
