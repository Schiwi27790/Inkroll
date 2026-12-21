# ItzMangaLoL

A web manga/manhwa/manhua reader.

## Features
- Browse and search titles
- MangaDex chapters, with Comizy as an automatic fallback source for series that are missing or incomplete on MangaDex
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
