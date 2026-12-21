# MangaDex proxy Worker (`cool-bread-66ad`)

Tiny Cloudflare Worker that proxies MangaDex API and image requests for ItzMangaLoL.

- API origin: `https://cool-bread-66ad.jaysw020.workers.dev`
- Allows CORS for the app origins:
  - `https://itzmangalol.online` and `https://www.itzmangalol.online`
  - `https://itzmangalol.jaysw020.workers.dev`
  - `https://schiwi27790.github.io`
- Routes:
  - `/covers/...` → `https://uploads.mangadex.org/covers/...`
  - `/img?u=...` → MangaDex image CDN URLs only
  - anything else → `https://api.mangadex.org/...`

It is deployed automatically on pushes touching `proxy/**` via
`.github/workflows/deploy-proxy.yml` (uses the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` GitHub secrets).
