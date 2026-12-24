// MariManhwa proxy through the real Worker. The HTML below is a SYNTHETIC fixture
// built from the live site's URL patterns; it is not captured markup.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const env = { ALLOWED_ORIGINS: "https://itzmangalol.online" };
const call = path => worker.fetch(new Request("https://api.test" + path, { headers: { Origin: "https://itzmangalol.online" } }), env);
const card = (slug, title, extra = "") => `<article><a href="/manhwa/${slug}"><img alt="Manhwa Cover of ${title}" src="https://s2.cdnrxd.xyz/covers/${slug}.webp"><h3>${title}</h3></a>${extra}</article>`;

async function withUpstream(handler, run) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async url => { seen.push(String(url)); return handler(String(url)); };
  try { await run(seen); } finally { globalThis.fetch = real; }
}
const html = body => new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });

test("romance catalog: routed, filtered by tag, adult and foreign links dropped", async () => {
  const page = card("clean-one", "Clean One") + card("spicy", "Spicy", "<span>+18</span>") + card("clean-two", "Clean &amp; Two") +
    '<a href="https://evil.example/manhwa/x"><h3>Evil</h3></a><a href="/catalog?filters=true&amp;tags=191&amp;page=2">2</a>';
  await withUpstream(() => html(page), async seen => {
    const res = await call("/mari/romance?type=manhwa");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://itzmangalol.online");
    const body = await res.json();
    assert.deepEqual(body.items.map(x => x.title), ["Clean One", "Clean & Two"]);
    assert.equal(body.hasMore, true);
    assert.equal(seen[0], "https://marimanhwa.com/catalog?filters=true&tags=191&types=manhwa");
  });
});

test("series: chapter links are only those on the page", async () => {
  const page = '<h1>Clean One</h1><a href="/manhwa/clean-one/read/2">2</a><a href="/manhwa/clean-one/read/10.5">10.5</a><a href="/manhwa/other/read/3">x</a>';
  await withUpstream(() => html(page), async () => {
    const body = await (await call("/mari/series?type=manhwa&slug=clean-one")).json();
    assert.deepEqual(body.series.chapters.map(c => c.number), ["10.5", "2"]);
  });
});

test("series: adult, missing, blocked and unsafe requests fail cleanly", async () => {
  await withUpstream(() => html('<h1>X</h1><a href="/catalog?tags=259&amp;filters=true">Adult</a>'), async () => {
    assert.equal((await call("/mari/series?type=manhwa&slug=x")).status, 403);
  });
  await withUpstream(() => new Response("", { status: 404 }), async () => {
    assert.equal((await call("/mari/series?type=manhwa&slug=x")).status, 404);
  });
  await withUpstream(() => new Response("", { status: 403 }), async () => {
    assert.equal((await call("/mari/romance")).status, 502);
  });
  await withUpstream(() => html("<p>changed layout</p>"), async () => {
    assert.equal((await call("/mari/romance")).status, 502);
  });
  await withUpstream(() => { throw new Error("must not fetch"); }, async seen => {
    assert.equal((await call("/mari/series?type=manhwa&slug=../x")).status, 400);
    assert.equal((await call("/mari/romance?type=evil")).status, 400);
    assert.equal(seen.length, 0);
  });
});
