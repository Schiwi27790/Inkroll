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
  // Default: allow the GitHub Pages origin used by this project.
  const defaults = ["https://schiwi27790.github.io","https://itzmangalol.jaysw020.workers.dev"];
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
    upd: src.upd && typeof src.upd === "object" ? src.upd : {},
    chk: typeof src.chk === "string" ? src.chk.slice(0, 60) : "",
    chkAt: Number.isFinite(Number(src.chkAt)) ? Number(src.chkAt) : 0,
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

  return json({ ok: true, token, user, library });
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
      } else if (request.method === "POST" && url.pathname === "/auth/logout") {
        res = await handleLogout(request, env);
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
};
