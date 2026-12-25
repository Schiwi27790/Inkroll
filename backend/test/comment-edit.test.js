import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function env(row) {
  const writes = [];
  const stmt = (sql) => ({
    bind(...a) { this.args = a; return this; },
    async first() { return /FROM comments WHERE id/.test(sql) ? row : null; },
    async all() { return { results: [] }; },
    async run() { if (/^UPDATE comments/.test(sql)) writes.push(this.args); return { meta: { changes: 1 } }; },
  });
  return { writes, DB: { prepare: stmt, batch: async () => [] } };
}
const patch = (e, body) => worker.fetch(new Request("https://api.test/comments/c1", {
  method: "PATCH", headers: { "Content-Type": "application/json", Origin: "https://itzmangalol.online" }, body: JSON.stringify(body),
}), e, { waitUntil() {} });

test("anonymous author edits with their token", async () => {
  const e = env({ sub: "Anonymous", delete_token: "tok" });
  const r = await patch(e, { body: "fixed", deleteToken: "tok" });
  assert.equal(r.status, 200);
  assert.equal(e.writes[0][0], "fixed");
});

test("wrong token or another user's comment is refused", async () => {
  for (const row of [{ sub: "Anonymous", delete_token: "tok" }, { sub: "someone", delete_token: null }]) {
    const e = env(row);
    const r = await patch(e, { body: "hijack", deleteToken: "bad" });
    assert.equal(r.status, 403);
    assert.equal(e.writes.length, 0);
  }
});
