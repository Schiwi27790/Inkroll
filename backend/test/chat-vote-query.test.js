// Regression guard for the chat vote aggregate used by the board response.
// Runs the Worker's real /board handler against an in-memory SQLite database
// so syntax, grouping, aggregation, and placeholder bind order are executed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function makeD1(db) {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      let params = [];
      const bound = {
        bind(...values) {
          params = values;
          return bound;
        },
        async first() {
          return statement.get(...params) ?? null;
        },
        async all() {
          return { success: true, results: statement.all(...params), meta: {} };
        },
        async run() {
          const info = statement.run(...params);
          return {
            success: true,
            meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
          };
        },
      };
      return bound;
    },
  };
}

test("chat vote aggregate executes with correct viewer votes and bind order", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(path.resolve(here, "../schema.sql"), "utf8"));

    const now = Date.now();
    const insertUser = db.prepare(
      "INSERT INTO users (sub, email, name, picture, public_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    insertUser.run("viewer", "viewer@example.test", "Viewer", "", "pub-viewer", now, now);
    insertUser.run("other-user", "other@example.test", "Other", "", "pub-other", now, now);
    insertUser.run("third-user", "third@example.test", "Third", "", "pub-third", now, now);
    db.prepare(
      "INSERT INTO sessions (token, sub, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).run("tok-viewer", "viewer", now + 60000, now);

    const insertMessage = db.prepare(
      "INSERT INTO chat_messages (id, sub, name, picture, body, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, 0)"
    );
    insertMessage.run("m1", "viewer", "Viewer", "", "viewer down, other up", now - 4000);
    insertMessage.run("m2", "viewer", "Viewer", "", "viewer up, other down", now - 3000);
    insertMessage.run("m3", "other-user", "Other", "", "only other users voted", now - 2000);
    insertMessage.run("m4", "viewer", "Viewer", "", "no votes", now - 1000);

    const insertVote = db.prepare(
      "INSERT INTO chat_votes (message_id, sub, vote, created_at) VALUES (?, ?, ?, ?)"
    );
    insertVote.run("m1", "viewer", -1, now);
    insertVote.run("m1", "other-user", 1, now);
    insertVote.run("m2", "viewer", 1, now);
    insertVote.run("m2", "other-user", -1, now);
    insertVote.run("m3", "other-user", 1, now);
    insertVote.run("m3", "third-user", -1, now);

    const res = await worker.fetch(
      new Request("https://api.test/board", {
        headers: { Authorization: "Bearer tok-viewer" },
      }),
      { DB: makeD1(db) }
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    const votesById = new Map((data.chat || []).map((m) => [m.id, m.votes]));

    assert.deepEqual(votesById.get("m1"), { up: 1, down: 1, mine: -1 });
    assert.deepEqual(votesById.get("m2"), { up: 1, down: 1, mine: 1 });
    assert.deepEqual(votesById.get("m3"), { up: 1, down: 1, mine: 0 });
    assert.deepEqual(votesById.get("m4"), { up: 0, down: 0, mine: 0 });
  } finally {
    db.close();
  }
});
