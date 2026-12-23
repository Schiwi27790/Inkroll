// Multi-source latest feed proxy tests: normalized latest endpoints and image
// host allowlist exercised through the real Worker fetch handler.

import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const env = { ALLOWED_ORIGINS: "https://itzmangalol.online" };
const ORIGIN = "https://itzmangalol.online";

function req(path) {
  return new Request("https://api.test" + path, { headers: { Origin: ORIGIN } });
}

function comizyHtml() {
  const data = {
    props: {
      pageProps: {
        items: [
          {
            slug: "comizy-one",
            name: "Comizy One",
            cover: "https://rx.comizy.io/covers/one.webp",
            updatedAt: "2026-12-23T09:00:00.000Z",
            latestChapters: [
              { name: "Chapter 12", date: "2026-12-23T09:00:00.000Z" },
              { name: "Chapter 11", date: "2026-12-20T00:00:00.000Z" },
            ],
          },
        ],
        pagination: { has_next: true },
      },
    },
  };
  return `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

function weebHtml() {
  return `<article class="card" data-tip="WC Hit">
  <a href="/series/01ABCDEFGHJKLMNPQRSTUVWX/wc-hit"><picture><img src="https://temp.compsci88.com/cover/fallback/wc.jpg" alt=""></picture></a>
  <a href="/chapters/01MAGEAAMFS07AN3XEQN8AF4V2">
    <div class="flex-1 truncate font-semibold text-lg">WC Hit</div>
    <span>Episode 44</span>
    <time datetime="2026-12-23T03:15:00Z">now</time>
  </a>
</article>`;
}

test("GET /latest/comizy normalizes Next.js latest items and paginates", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(comizyHtml(), { status: 200, headers: { "content-type": "text/html" } });
  };
  try {
    const res = await worker.fetch(req("/latest/comizy?page=2"), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
    assert.match(res.headers.get("cache-control") || "", /max-age=120/);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.source, "comizy");
    assert.equal(j.page, 2);
    assert.equal(j.hasMore, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://comizy.io/latest?page=2");
    assert.deepEqual(j.items, [
      {
        slug: "comizy-one",
        title: "Comizy One",
        cover: "https://rx.comizy.io/covers/one.webp",
        chapter: "12",
        at: "2026-12-23T09:00:00.000Z",
      },
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("GET /latest/weebcentral parses latest-update articles", async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(weebHtml(), { status: 200, headers: { "content-type": "text/html" } });
  };
  try {
    const res = await worker.fetch(req("/latest/weebcentral?page=3"), env);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.source, "weebcentral");
    assert.equal(j.page, 3);
    assert.equal(j.hasMore, true);
    assert.equal(calls[0], "https://weebcentral.com/latest-updates/3");
    assert.deepEqual(j.items, [
      {
        seriesId: "01ABCDEFGHJKLMNPQRSTUVWX",
        title: "WC Hit",
        cover: "https://temp.compsci88.com/cover/fallback/wc.jpg",
        chapter: "44",
        at: "2026-12-23T03:15:00.000Z",
        url: "https://weebcentral.com/chapters/01MAGEAAMFS07AN3XEQN8AF4V2",
        seriesUrl: "https://weebcentral.com/series/01ABCDEFGHJKLMNPQRSTUVWX",
      },
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("GET /latest/* beyond max page returns an empty terminal page without upstream fetch", async () => {
  const origFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called++;
    return new Response("{}", { status: 200 });
  };
  try {
    const res = await worker.fetch(req("/latest/comizy?page=101"), env);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.hasMore, false);
    assert.deepEqual(j.items, []);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("GET /img proxies WeebCentral covers with the required referer and rejects other hosts", async () => {
  const origFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, init = {}) => {
    seen = { url: String(url), headers: init.headers || {} };
    return new Response("IMG", { status: 200, headers: { "content-type": "image/jpeg" } });
  };
  try {
    const target = "https://temp.compsci88.com/cover/fallback/wc.jpg";
    const res = await worker.fetch(req("/img?u=" + encodeURIComponent(target)), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.equal(await res.text(), "IMG");
    assert.equal(seen.url, target);
    assert.equal(seen.headers.Referer, "https://weebcentral.com/");

    const bad = await worker.fetch(req("/img?u=" + encodeURIComponent("https://evil.example/x.jpg")), env);
    assert.equal(bad.status, 400);
  } finally {
    globalThis.fetch = origFetch;
  }
});
