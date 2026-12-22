#!/usr/bin/env node
// Backfill: give already-imported library entries the MangaDex source mapping
// (libraries.data -> md[alId]) that manually bookmarked titles have, so the
// new-chapters cron/client pipeline treats them identically.
//
// Uses the Cloudflare D1 REST API directly (no wrangler needed — wrangler
// doesn't run on Termux/Android).
//
// SAFETY: defaults to a DRY RUN. Nothing is written unless you pass --write.
//
// Token: set CLOUDFLARE_API_TOKEN in the environment, or put it in
// ~/.cloudflare_api_token (chmod 600). Never commit it.
//
// Usage:
//   node scripts/backfill-import-mappings.mjs                 # dry run, all users
//   node scripts/backfill-import-mappings.mjs --limit 5       # dry run, first 5 users
//   node scripts/backfill-import-mappings.mjs --sub <sub>     # dry run, one user
//   node scripts/backfill-import-mappings.mjs --write         # APPLY changes
//
// Options:
//   --db NAME          D1 database name (default: itzmangalol-db)
//   --account ID       Cloudflare account id (default: first account on token)
//   --database-id ID   D1 database id (default: looked up by --db name)
//   --md-api URL       MangaDex proxy base (default: production proxy)
//   --token-file PATH  default ~/.cloudflare_api_token
//   --api-base URL     default https://api.cloudflare.com/client/v4

import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// ---- args -------------------------------------------------------------------

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const WRITE = has("--write");
const LIMIT = Number(val("--limit", "0")) || 0;
const ONLY_SUB = val("--sub", "");
const DB_NAME = val("--db", "itzmangalol-db");
let ACCOUNT = val("--account", "");
let DATABASE_ID = val("--database-id", "");
const MD_API = (val("--md-api", "https://cool-bread-66ad.jaysw020.workers.dev")).replace(/\/+$/, "");
const API_BASE = val("--api-base", "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
const TOKEN_FILE = val("--token-file", path.join(os.homedir(), ".cloudflare_api_token"));

const TOKEN = (process.env.CLOUDFLARE_API_TOKEN || "").trim() ||
  (() => { try { return readFileSync(TOKEN_FILE, "utf8").trim(); } catch { return ""; } })();

if (!TOKEN) {
  console.error("No API token. Set CLOUDFLARE_API_TOKEN or create " + TOKEN_FILE + " (chmod 600).");
  process.exit(1);
}

// ---- Cloudflare D1 REST helpers ----------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cf(pathname, init = {}) {
  const r = await fetch(API_BASE + pathname, {
    ...init,
    headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.success === false) {
    const msg = (j && (j.errors || []).map((e) => e.message).join("; ")) || ("HTTP " + r.status);
    throw new Error("Cloudflare API error: " + msg);
  }
  return j;
}

async function d1Query(sql) {
  const j = await cf(`/accounts/${ACCOUNT}/d1/database/${DATABASE_ID}/query`, {
    method: "POST",
    body: JSON.stringify({ sql }),
  });
  const first = Array.isArray(j.result) ? j.result[0] : j.result;
  return (first && first.results) || [];
}

// ---- matching helpers (mirror the client's mdOf, conservatively) ---------------

const nrmT = (s) => String(s ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

function mdTitlesOf(x) {
  const at = (x && x.attributes) || {};
  const ts = [at.title || {}, ...(Array.isArray(at.altTitles) ? at.altTitles : [])]
    .flatMap((o) => (o && typeof o === "object" ? Object.values(o) : []));
  return ts.filter((v) => typeof v === "string" && v.trim().length >= 2).map((v) => nrmT(v));
}

async function searchMd(title) {
  const url = MD_API + "/manga?limit=100&title=" + encodeURIComponent(title);
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("MangaDex returned " + r.status);
  const j = await r.json().catch(() => null);
  return Array.isArray(j && j.data) ? j.data : [];
}

// ---- main ---------------------------------------------------------------------

console.log(`backfill-import-mappings — ${WRITE ? "WRITE MODE" : "DRY RUN (no changes written)"}`);

// Resolve account + database ids.
let accountId = ACCOUNT;
if (!accountId) {
  const j = await cf("/accounts?per_page=100");
  const list = Array.isArray(j.result) ? j.result : [];
  if (!list.length) { console.error("Token has no accounts."); process.exit(1); }
  accountId = list[0].id;
  console.log(`account: ${list[0].name || accountId} (${accountId})${list.length > 1 ? ` — ${list.length} accounts on this token, use --account to pick` : ""}`);
}
let databaseId = DATABASE_ID;
if (!databaseId) {
  const j = await cf(`/accounts/${accountId}/d1/database?name=${encodeURIComponent(DB_NAME)}`);
  const list = Array.isArray(j.result) ? j.result : [];
  const match = list.find((d) => d.name === DB_NAME) || list[0];
  if (!match) { console.error(`No D1 database named "${DB_NAME}" on this account.`); process.exit(1); }
  databaseId = match.uuid;
}
ACCOUNT = accountId;
DATABASE_ID = databaseId;
console.log(`database: ${DB_NAME} (${DATABASE_ID})  md-api: ${MD_API}\n`);

const rows = await d1Query("SELECT sub, data FROM libraries");
console.log(`libraries rows: ${rows.length}`);

const targets = ONLY_SUB ? rows.filter((r) => r.sub === ONLY_SUB) : rows;
const scanned = LIMIT > 0 ? targets.slice(0, LIMIT) : targets;

const searchCache = new Map(); // title -> candidates
let totalCandidates = 0, totalResolved = 0, totalUnresolved = 0, totalTitleOnly = 0;
const writes = []; // {sub, data}

for (const row of scanned) {
  let lib;
  try { lib = JSON.parse(row.data || "{}"); } catch { console.log(`  sub=${row.sub}: unparseable data, skipped`); continue; }
  const fav = lib && lib.fav && typeof lib.fav === "object" ? lib.fav : {};
  const md = lib.md && typeof lib.md === "object" ? lib.md : null;
  const cz = lib.cz && typeof lib.cz === "object" ? lib.cz : null;
  const mdal = lib.mdal && typeof lib.mdal === "object" ? lib.mdal : {};

  // Reverse map md->al so entries already matched via mdal are not re-processed.
  const alViaMdal = new Set();
  for (const a of Object.values(mdal)) if (a) alViaMdal.add(String(a));

  const candidates = [];
  for (const [alKey, f] of Object.entries(fav)) {
    const al = String(alKey);
    if (!/^\d{1,12}$/.test(al)) continue; // community ids etc.
    if (!f || typeof f !== "object") continue;
    if (md && md[al]) continue;                    // already mapped
    if (cz && cz[al]) continue;                    // already mapped (Comizy)
    if (alViaMdal.has(al)) continue;               // mapped via mdal reverse
    const t = String(f.t || "").trim();
    if (!t) continue;
    candidates.push({ al, t, alts: Array.isArray(f.alts) ? f.alts.map(String).filter(Boolean).slice(0, 3) : [] });
  }
  if (!candidates.length) { console.log(`sub=${row.sub}: nothing to do`); continue; }

  let resolved = 0;
  const userUnresolved = [];

  for (const c of candidates) {
    totalCandidates++;
    const titles = [c.t, ...c.alts.filter((a) => a.toLowerCase() !== c.t.toLowerCase())].slice(0, 3);
    let mdId = "";
    let titleOnlyHit = null;
    for (const t of titles) {
      try {
        if (!searchCache.has(t)) {
          searchCache.set(t, await searchMd(t));
          await sleep(250); // be gentle with the proxy / upstream
        }
        const cands = searchCache.get(t);
        const keys = new Set([c.t, ...c.alts].map(nrmT).filter(Boolean));
        const byAl = cands.find((x) => String((((x || {}).attributes || {}).links || {}).al || "") === c.al);
        if (byAl && byAl.id) { mdId = String(byAl.id); break; }
        if (!titleOnlyHit) {
          const byTitle = cands.find((x) => {
            const links = ((x || {}).attributes || {}).links || {};
            if (links.al && String(links.al) !== c.al) return false; // conflict
            return mdTitlesOf(x).some((k) => keys.has(k));
          });
          if (byTitle && byTitle.id) titleOnlyHit = String(byTitle.id);
        }
      } catch (e) {
        console.log(`  search failed for "${t.slice(0, 40)}": ${e.message}`);
      }
    }
    if (mdId) {
      resolved++;
      totalResolved++;
      if (!lib.md || typeof lib.md !== "object") lib.md = {};
      lib.md[c.al] = mdId;
    } else {
      totalUnresolved++;
      if (titleOnlyHit) totalTitleOnly++;
      userUnresolved.push({ al: c.al, t: c.t.slice(0, 60), titleOnly: titleOnlyHit || null });
    }
  }

  console.log(`sub=${row.sub}: ${candidates.length} unmapped fav entries, ${resolved} resolvable via AniList link`);
  if (userUnresolved.length) {
    console.log(`  unresolved: ${userUnresolved.slice(0, 5).map((u) => `"${u.t}"`).join(", ")}${userUnresolved.length > 5 ? ` (+${userUnresolved.length - 5} more)` : ""}`);
  }
  if (resolved) writes.push({ sub: row.sub, data: JSON.stringify(lib) });
}

console.log(`\ntotals: candidates=${totalCandidates} resolved=${totalResolved} unresolved=${totalUnresolved} (of which ${totalTitleOnly} had a title-only match, NOT applied)`);

if (!WRITE) {
  console.log("\nDRY RUN — nothing written. Re-run with --write to apply:");
  console.log(`  node scripts/backfill-import-mappings.mjs --write${ONLY_SUB ? ` --sub ${ONLY_SUB}` : ""}`);
  process.exit(0);
}

if (!writes.length) {
  console.log("\nnothing to write.");
  process.exit(0);
}

console.log(`\nwriting ${writes.length} libraries...`);
let ok = 0;
for (const w of writes) {
  const escaped = w.data.replace(/'/g, "''");
  const sub = String(w.sub).replace(/'/g, "''");
  try {
    await d1Query(`UPDATE libraries SET data = '${escaped}' WHERE sub = '${sub}'`);
    ok++;
    console.log(`  updated sub=${w.sub}`);
  } catch (e) {
    console.error(`  FAILED sub=${w.sub}: ${e.message}`);
  }
}
console.log(`\ndone: ${ok}/${writes.length} libraries updated.`);
console.log("Clients pick the mappings up on next library pull; the hourly cron then refreshes them like any bookmark.");
