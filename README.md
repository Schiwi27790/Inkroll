# ItzMangaLoL

A web manga/manhwa/manhua reader.

## Features
- Browse and search titles
- Comizy is the preferred source for followed-chapter update checks, with MangaDex checked as a secondary source and fallback; chapter reading remains available from the matching provider
- Save series to your personal library
- Continue reading history
- Google sign-in
- Optional cloud sync backend (Cloudflare Worker + D1)

## Frontend
The site is a static `index.html` hosted on Cloudflare Workers and served on `itzmangalol.online` and `www.itzmangalol.online`; pushes to `main` deploy it automatically via Cloudflare Workers Builds. The page-level CSP in `<meta>` handles resource restrictions; browsers ignore `frame-ancestors` in `<meta>`, so clickjacking protection must come from an HTTP response header.

The frontend talks to the canonical `itzmangalol-api` Worker (`https://itzmangalol-api.jaysw020.workers.dev`) for both the backend API and the in-process chapter/image proxy routes (`/manga`, `/cz`, `/latest`, `/img`, etc.).

Clickjacking header (Cloudflare dashboard → Rules → Transform Rules → Modify response header, applied to `itzmangalol.online` and `www.itzmangalol.online`):
```
Content-Security-Policy: frame-ancestors 'none'
X-Frame-Options: DENY
```
Browsers enforce both the `<meta>` policy and this header policy. Cloudflare Web Analytics and challenge scripts are explicitly allowed in the `<meta>` CSP; if Web Analytics is disabled in Cloudflare, the two `cloudflareinsights.com` allowances can also be removed.

## Backend and proxy
See [`backend/README.md`](backend/README.md). The `itzmangalol-api` Worker serves cloud sync (D1), the API, and the shared chapter/image proxy module (`proxy/worker.js`) in-process. Pushes to `main` touching `backend/**` or `proxy/worker.js` deploy it automatically through `.github/workflows/deploy-backend.yml`.

To override the default sync API (not normally needed; the frontend defaults to the canonical API worker), run in the browser console on the site:
```js
localStorage.setItem('itzmangalol_sync_api','https://YOUR-WORKER-URL')
location.reload()
```
