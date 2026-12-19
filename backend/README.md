# ItzMangaLoL Backend (Cloudflare Worker + D1)

This backend provides real Google-signin-backed account sessions and cloud-synced library/history for ItzMangaLoL.

## What it does
- Verifies Google ID tokens (`POST /auth/google`)
- Creates a session token for the signed-in user
- Stores/loads that user's library in D1 (`GET/PUT /library`)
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

3. Apply schema:
   ```bash
   wrangler d1 execute itzmangalol-db --file=./schema.sql
   ```

4. Confirm vars in `wrangler.toml`:
   - `GOOGLE_CLIENT_ID` = your Google Web OAuth client ID
   - `ALLOWED_ORIGINS` = `https://schiwi27790.github.io,https://itzmangalol.jaysw020.workers.dev` (or your site origins)

5. Deploy:
   ```bash
   wrangler deploy
   ```
   Note the deployed worker URL, e.g. `https://itzmangalol-backend.<your-subdomain>.workers.dev`

## Connect frontend
On the site, set the backend URL once (browser console):
```js
localStorage.setItem('itzmangalol_sync_api','https://YOUR-WORKER-URL')
location.reload()
```

After that, Google sign-in will use the backend and the user's library/history will sync across devices.

## Notes
- The frontend still keeps a local copy for speed/offline fallback.
- CORS is restricted by `ALLOWED_ORIGINS`.
- The Google client ID in frontend code is public by design; do NOT put secrets in frontend code.
