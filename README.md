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
The site is a static `index.html` (GitHub Pages).

## Backend (optional, for cross-device sync)
See [`backend/README.md`](backend/README.md).

Quick connect after deploying backend (browser console on the site):
```js
localStorage.setItem('itzmangalol_sync_api','https://YOUR-WORKER-URL')
location.reload()
```
