import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function env(count = 0) {
  const sql = [];
  const prepare = (q) => ({
    bind() { return this; },
    async first() { return /sub_rate_limits/.test(q) && count ? { count, window_start: Date.now() } : null; },
    async all() { return { results: [] }; },
    async run() { sql.push(q); return { meta: { changes: 1 } }; },
  });
  return { sql, DB: { prepare, batch: async () => [] } };
}
const check = (e, items) => worker.fetch(new Request("https://api.test/updates", {
  method: "POST", headers: { "Content-Type": "application/json", Origin: "https://itzmangalol.online" },
  body: JSON.stringify({ items, force: true }),
}), e, { waitUntil() {} });

test("a guest can check updates, in small batches", async () => {
  const r = await check(env(), Array.from({ length: 20 }, (_, i) => ({ al: i + 1 })));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).failedIds.length, 6);
});

test("a guest who checks too often is limited", async () => {
  const r = await check(env(60), [{ al: 1 }]);
  assert.equal(r.status, 429);
});
