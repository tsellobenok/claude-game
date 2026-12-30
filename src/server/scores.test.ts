import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test } from "vitest";
import { ensureSchema, parseScore, saveScore, topScores, type D1Database } from "./scores";

// The slice of the D1 API that scores.ts uses, over an in-memory SQLite.
function openDB() {
  const sqlite = new DatabaseSync(":memory:");
  const prepare = (sql: string, args: (string | number)[] = []) => ({
    bind: (...values: (string | number)[]) => prepare(sql, values),
    run: async () => sqlite.prepare(sql).run(...args),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
  });
  const db = {
    prepare,
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      const out = [];
      for (const s of statements) out.push(await s.all());
      return out;
    },
  } as unknown as D1Database;
  return { db, sqlite };
}

const ALICE = "a".repeat(32);
const BOB = "b".repeat(32);

let { db, sqlite } = openDB();
beforeEach(async () => {
  ({ db, sqlite } = openDB());
  await ensureSchema(db);
});

test("a player keeps one row with their best score", async () => {
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 50 });
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 90 });
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 70 });
  expect(await topScores(db)).toEqual([{ nickname: "alice", best: 90 }]);
});

test("a player can rename their own row", async () => {
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 50 });
  expect(await saveScore(db, { playerId: ALICE, nickname: "alicia", best: 50 })).toBe("alicia");
  expect(await topScores(db)).toEqual([{ nickname: "alicia", best: 50 }]);
});

test("a player cannot take or overwrite another player's name", async () => {
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 50 });
  expect(await saveScore(db, { playerId: BOB, nickname: "alice", best: 999 })).toBe(null);
  expect(await topScores(db)).toEqual([{ nickname: "alice", best: 50 }]);
});

test("a refused rename still records the new best under the old name", async () => {
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 50 });
  await saveScore(db, { playerId: BOB, nickname: "bob", best: 10 });
  expect(await saveScore(db, { playerId: BOB, nickname: "alice", best: 30 })).toBe("bob");
  expect(await topScores(db)).toEqual([
    { nickname: "alice", best: 50 },
    { nickname: "bob", best: 30 },
  ]);
});

test("the player id is a secret, so only its hash is stored", async () => {
  await saveScore(db, { playerId: ALICE, nickname: "alice", best: 50 });
  expect(JSON.stringify(sqlite.prepare("SELECT * FROM scores").all())).not.toContain(ALICE);
});

test("a row from before player ids survives the upgrade and goes to whoever matches its score", async () => {
  const old = openDB();
  old.sqlite.exec(
    `CREATE TABLE scores (nickname TEXT PRIMARY KEY, best INTEGER NOT NULL, updated_at INTEGER NOT NULL);
     INSERT INTO scores VALUES ('alice', 80, 0)`,
  );
  await ensureSchema(old.db);
  await ensureSchema(old.db); // every new isolate runs it again
  expect(await saveScore(old.db, { playerId: BOB, nickname: "alice", best: 10 })).toBe(null);
  expect(await saveScore(old.db, { playerId: ALICE, nickname: "alice", best: 80 })).toBe("alice");
  expect(await saveScore(old.db, { playerId: BOB, nickname: "alice", best: 999 })).toBe(null);
  expect(await topScores(old.db)).toEqual([{ nickname: "alice", best: 80 }]);
});

test("the board is limited to the top 20", async () => {
  for (let i = 1; i <= 25; i++)
    await saveScore(db, { playerId: String(i).padStart(32, "0"), nickname: `p${i}`, best: i });
  const board = await topScores(db);
  expect(board).toHaveLength(20);
  expect(board[0]).toEqual({ nickname: "p25", best: 25 });
});

test("parseScore trims and caps the nickname and floors the score", () => {
  expect(parseScore({ playerId: ALICE, nickname: `  ${"x".repeat(30)}`, score: 12.9 })).toEqual({
    playerId: ALICE,
    nickname: "x".repeat(20),
    best: 12,
  });
});

test.each([
  ["no input", undefined],
  ["a blank nickname", { playerId: ALICE, nickname: "   ", score: 5 }],
  ["a malformed player id", { playerId: "nope", nickname: "alice", score: 5 }],
  ["a zero score", { playerId: ALICE, nickname: "alice", score: 0 }],
  ["a score that is not a number", { playerId: ALICE, nickname: "alice", score: "abc" }],
  ["an absurd score", { playerId: ALICE, nickname: "alice", score: 1e9 }],
])("parseScore rejects %s", (_name, input) => {
  expect(() => parseScore(input)).toThrow();
});
