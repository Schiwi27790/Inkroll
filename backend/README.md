# ItzMangaLoL Backend (Cloudflare Worker + D1)

This backend provides real Google-signin-backed account sessions and cloud-synced library/history for ItzMangaLoL.

## What it does
- Verifies Google ID tokens (`POST /auth/google`)
- Creates a session token for the signed-in user
- Stores/loads that user's library in D1 (`GET/PUT /library`)
- Serves cached new-chapter updates for a user's saved series (`GET /updates`) and forces a refresh (`POST /updates`)
- Refreshes chapter-update cache on a 15-minute cron (`scheduled`) so updates are automatic
- Checks Comizy first for followed-series chapter updates, then MangaDex as a secondary source; results are ordered by actual release timestamps and deduplicated across providers
- Collects reader series requests from the floating "Request" button (`POST /requests`, public)
- Lets the admin review requests in-app (`GET /admin/requests`, `POST /admin/requests` — only the official admin Gmail, set via the `ADMIN_EMAIL` var)
- Serves the public Board (`GET /board`) with admin announcements (`POST /announcements`, `DELETE /announcements/:id`) and signed-in community chat (`POST /chat`, `DELETE /chat/:id`)
- Deleted chat messages show as an "unsent" placeholder for 10 seconds, then disappear; board display names follow each user's current nickname from their settings
- Profanity filter (Google profanity word list, https://github.com/coffee-and-fun/google-profanity-words): chat messages and chapter comments containing flagged words are rejected; nicknames are censored on save and on board display
- Supports logout (`POST /auth/logout`)

## Setup (Cloudflare)
1. Install Wrangler (on a machine with Node/npm access):
   ```bash
   npm i -g wrangler
   wrangler login
   ```
2. Create the D1 database:
   ```bash
   cd backend
   wrangler d1 create itzmangalol-db
   ```
   Copy the database `id` into `wrangler.toml` (`database_id`).

3. Apply schema (also run this again when `schema.sql` adds tables, e.g. `series_latest` for automatic updates):
   ```bash
   wrangler d1 execute itzmangalol-db --file=./schema.sql
   ```

4. Confirm vars in `wrangler.toml`:
   - `GOOGLE_CLIENT_ID` = your Google Web OAuth client ID
   - `ALLOWED_ORIGINS` = `https://itzmangalol.online,https://www.itzmangalol.online,https://schiwi27790.github.io,https://itzmangalol.jaysw020.workers.dev` (or your site origins)
   - `MD_API` (optional) = external proxy base for outbound chapter-source fetches; when unset the backend serves the proxy routes (`/manga`, `/chapter`, `/at-home`, `/covers`, `/img`, `/cz`, `/wc`, `/latest`, `/catalog`, `/comix`, `/asura`, `/ezmanga`, `/mangafreak`, `/flame`) in-process using `proxy/worker.js`

5. Deploy:
   ```bash
   wrangler deploy
   ```
   The Worker is deployed as `itzmangalol-api` at `https://itzmangalol-api.jaysw020.workers.dev`; it is the canonical host for both the backend API and the in-process proxy routes. The GitHub Actions workflow `.github/workflows/deploy-backend.yml` deploys it automatically on pushes to `main` touching `backend/**` or `proxy/worker.js` (applying `schema.sql` and ensuring D1/R2 resources first).

6. Confirm the cron trigger is active (it is defined in `wrangler.toml` as `*/15 * * * *`). In Cloudflare dashboard you can also verify under Worker → Triggers. The cron keeps the `series_latest` cache warm so users see updates without a manual per-series browser check.

## Connect frontend
On the site, set the backend URL once (browser console):
```js
localStorage.setItem('itzmangalol_sync_api','https://YOUR-WORKER-URL')
location.reload()
```

After that, Google sign-in will use the backend and the user's library/history will sync across devices.

## Notes
- MangaFreak and Flame Comics are read-only catalog integrations. Their chapter links open on the original source site; the app does not proxy their reader images.
- The frontend still keeps a local copy for speed/offline fallback.
- CORS is restricted by `ALLOWED_ORIGINS`.
- The Google client ID in frontend code is public by design; do NOT put secrets in frontend code.
