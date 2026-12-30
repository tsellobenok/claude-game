// Leaderboard storage and input rules, kept free of framework code so the real
// SQL can be tested against an in-memory SQLite (see scores.test.ts).

export type LeaderRow = { nickname: string; best: number };
export type ScoreInput = { playerId: string; nickname: string; best: number };

// Minimal D1 surface we use — avoids pulling in @cloudflare/workers-types.
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<unknown>;
  all<T = unknown>(): Promise<{ results: T[] }>;
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<{ results: T[] }[]>;
}

export const MAX_NICK = 20;
export const TOP_N = 20;

/** Validates an untrusted request body. Throws on anything the UI never sends. */
export function parseScore(input: unknown): ScoreInput {
  const o = (input ?? {}) as { playerId?: unknown; nickname?: unknown; score?: unknown };
  if (typeof o.playerId !== "string" || !/^[0-9a-f]{32}$/.test(o.playerId))
    throw new Error("invalid player id");
  const nickname = (typeof o.nickname === "string" ? o.nickname : "").trim().slice(0, MAX_NICK);
  if (!nickname) throw new Error("invalid nickname");
  // The client reports its own score, so this is a sanity cap and not cheat
  // protection. Real protection would replay the run on the server: step() is
  // deterministic, so a random seed and an input log are enough to do that.
  const best = Math.floor(Number(o.score));
  if (!(best >= 1 && best <= 1_000_000)) throw new Error("invalid score");
  return { playerId: o.playerId, nickname, best };
}

export async function ensureSchema(db: D1Database): Promise<void> {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS scores (nickname TEXT PRIMARY KEY, best INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    )
    .run();
  // Added after launch. SQLite has no ADD COLUMN IF NOT EXISTS, so every run
  // after the first one lands in the catch.
  await db
    .prepare("ALTER TABLE scores ADD COLUMN owner TEXT")
    .run()
    .catch((e: unknown) => {
      if (!/duplicate column/i.test(String(e))) throw e;
    });
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_owner ON scores(owner)").run();
  // Without this, `ORDER BY best DESC LIMIT 20` scans EVERY row — and D1 bills on
  // rows scanned, so leaderboard read cost would grow with the player count. The
  // index lets it read ~20 rows regardless of table size. This is the one change
  // that keeps the game free at scale.
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_scores_best ON scores(best DESC)").run();
}

// The player id is the only proof of ownership, so a leaked table must not
// reveal it. It is 128 random bits, so a plain hash is enough.
async function hashId(playerId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(playerId));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Stores a player's best score under `nickname`, renaming their row if needed.
 * Returns the name the row is under now. If `nickname` belongs to someone else,
 * that is the old name (the row still gets the new best), or null without a row.
 */
export async function saveScore(db: D1Database, input: ScoreInput): Promise<string | null> {
  const { nickname, best } = input;
  const owner = await hashId(input.playerId);
  const now = Date.now();
  // D1 runs a batch in order, as one transaction.
  const results = await db.batch<{ nickname: string }>([
    // Rows from before player ids have no owner. The first player who reports at
    // least that score under that name gets the row.
    db
      .prepare(
        `UPDATE scores SET owner = ?1 WHERE nickname = ?2 AND owner IS NULL AND best <= ?3
         AND NOT EXISTS (SELECT 1 FROM scores WHERE owner = ?1)`,
      )
      .bind(owner, nickname, best),
    db
      .prepare("UPDATE scores SET best = MAX(best, ?2), updated_at = ?3 WHERE owner = ?1")
      .bind(owner, best, now),
    // OR IGNORE: a name or an owner that already has a row leaves the table as is.
    db.prepare("UPDATE OR IGNORE scores SET nickname = ?2 WHERE owner = ?1").bind(owner, nickname),
    db
      .prepare(
        "INSERT OR IGNORE INTO scores (nickname, best, updated_at, owner) VALUES (?1, ?2, ?3, ?4)",
      )
      .bind(nickname, best, now, owner),
    db.prepare("SELECT nickname FROM scores WHERE owner = ?1").bind(owner),
  ]);
  return results[results.length - 1].results[0]?.nickname ?? null;
}

export async function topScores(db: D1Database): Promise<LeaderRow[]> {
  const { results } = await db
    .prepare(`SELECT nickname, best FROM scores ORDER BY best DESC LIMIT ${TOP_N}`)
    .all<LeaderRow>();
  return results;
}
