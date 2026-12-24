// Regression guard for the chat vote aggregate used by the board response.
// SQLite MAX ignores NULL values, so another user's vote must not mask the
// signed-in viewer's -1 vote. Keep the SQL expression and its semantics pinned.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerSource = readFileSync(path.resolve(here, "../src/index.js"), "utf8");

test("chat vote aggregate preserves the viewer's downvote alongside another user's vote", () => {
  assert.match(
    workerSource,
    /COALESCE\(MAX\(CASE WHEN sub = \? THEN vote END\), 0\) AS mine/,
    "the board query must ignore non-viewer rows instead of substituting zero"
  );

  // Mirrors SQLite MAX(CASE WHEN ... THEN vote END): unmatched rows are NULL
  // and MAX ignores them; COALESCE supplies zero only when no viewer row exists.
  const votes = [
    { sub: "viewer", vote: -1 },
    { sub: "another-user", vote: 1 },
  ];
  const viewerValues = votes
    .filter((row) => row.sub === "viewer")
    .map((row) => row.vote)
    .filter((value) => value !== null && value !== undefined);
  const mine = viewerValues.length ? Math.max(...viewerValues) : 0;

  assert.equal(mine, -1);
});
