# ItzMangaLoL Proxy Worker

Read-only HTTP proxy module for the chapter sources used by the site.

`proxy/worker.js` is imported and served in-process by the `itzmangalol-api` backend Worker (`backend/src/index.js`) on `https://itzmangalol-api.jaysw020.workers.dev`; the frontend uses that same host for both API and proxy requests. There is no separate proxy Worker deployment: pushes to `main` touching `proxy/worker.js` deploy through `.github/workflows/deploy-backend.yml`. The former standalone `cool-bread-66ad` Worker is retired (its script was overwritten by the static-site integration) and its deploy config/workflow have been removed.

## Routes

### MangaDex

- `GET /manga/...`, `/chapter/...`, `/at-home/server/...` — passthrough to `https://api.mangadex.org`
- `GET /covers/<path>` — MangaDex cover images (`uploads.mangadex.org`)

### Comizy (preferred followed-update source)

- `GET /cz/titles/search?q=&limit=&page=` — title search
- `GET /cz/titles/by-slug/<slug>?include=details` — title details
- `GET /cz/titles/<id>/chapters?cv=<ms>` — chapter list
- `GET /cz/pages?m=<mangaSlug>&c=<chapterSlug>` — fetches the Comizy reader page and returns parsed page image URLs from `__NEXT_DATA__` (`initialChapter.pages` / `initialChapter.images`)

Only the endpoints above are allowed. Slugs, ids and chapter names are validated with strict regexes before being forwarded.

### Images

- `GET /img?u=<encoded-url>` — proxies chapter/page images.
  - MangaDex hosts: `*.mangadex.network`, `*.mangadex.org`
  - Comizy page hosts: `*.cmzcdna.site`, `*.cmzcdnb.site`
  - Comizy covers: `rx.comizy.io`
  - Comizy image requests send a browser User-Agent and `Referer: https://comizy.io/` (required, otherwise 403).

## CORS

Only these origins are allowed:

- `https://itzmangalol.online`
- `https://www.itzmangalol.online`
- `https://itzmangalol.jaysw020.workers.dev`
- `https://schiwi27790.github.io`

Server-to-server calls from the backend Worker (no `Origin` header) also work; they receive no CORS headers.