import { createServerFn } from '@tanstack/react-start'

// Global leaderboard backed by Cloudflare D1 (one row per nickname = their best).
// The D1 binding is exposed by Nitro's cloudflare-module handler on
// globalThis.__env__. In `vite dev` (node emulation) there's no binding, so we
// fall back to an in-memory store — scores don't persist across restarts, but
// the UI works. `wrangler dev` (pnpm preview) and production use real D1.

export type LeaderRow = { nickname: string; best: number }

// Minimal D1 surface we use — avoids pulling in @cloudflare/workers-types.
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  run(): Promise<unknown>
  all<T = unknown>(): Promise<{ results: T[] }>
}
interface D1Database {
  prepare(query: string): D1PreparedStatement
}

function getDB(): D1Database | null {
  // Nitro's cloudflare-module handler puts the Worker env (bindings) here.
  const env = (globalThis as { __env__?: Record<string, D1Database | undefined> }).__env__
  return env?.DB ?? null
}

let schemaReady = false
async function ensureSchema(db: D1Database) {
  if (schemaReady) return
  await db
    .prepare(
      'CREATE TABLE IF NOT EXISTS scores (nickname TEXT PRIMARY KEY, best INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    )
    .run()
  // Without this, `ORDER BY best DESC LIMIT 20` scans EVERY row — and D1 bills on
  // rows scanned, so leaderboard read cost would grow with the player count. The
  // index lets it read ~20 rows regardless of table size. This is the one change
  // that keeps the game free at scale.
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_scores_best ON scores(best DESC)')
    .run()
  schemaReady = true
}

// Dev fallback (node emulation, no D1 binding). ponytail: in-memory, resets on
// server restart — fine for local dev; real persistence needs D1.
const devStore = new Map<string, number>()

const MAX_NICK = 20
const TOP_N = 20

// The board is global and identical for everyone, so cache it in the isolate for
// a few seconds: a burst of page loads shares one DB read instead of one each.
// Busted on every write so your own new score shows immediately.
// ponytail: per-isolate + TTL, so it's eventually consistent by a few seconds —
// fine for a leaderboard. The index in ensureSchema is what actually caps billing;
// this just trims round-trips (and reads) under load.
const LEADER_TTL_MS = 10_000
let leaderCache: { at: number; rows: LeaderRow[] } | null = null
const bustLeaderCache = () => {
  leaderCache = null
}

export const getLeaderboard = createServerFn({ method: 'GET' }).handler(
  async (): Promise<LeaderRow[]> => {
    const db = getDB()
    if (!db) {
      return [...devStore.entries()]
        .map(([nickname, best]) => ({ nickname, best }))
        .sort((a, b) => b.best - a.best)
        .slice(0, TOP_N)
    }
    await ensureSchema(db)
    if (leaderCache && Date.now() - leaderCache.at < LEADER_TTL_MS) return leaderCache.rows
    const { results } = await db
      .prepare(`SELECT nickname, best FROM scores ORDER BY best DESC LIMIT ${TOP_N}`)
      .all<LeaderRow>()
    leaderCache = { at: Date.now(), rows: results }
    return results
  },
)

// Rename a board entry old → new so a name change is reflected on the leaderboard
// without waiting for the next score. Merges into an existing `new` row (keeps the
// higher best), since the board is keyed by nickname. No-op if `from` has no row.
export const renameScore = createServerFn({ method: 'POST' })
  .validator((input: unknown): { from: string; to: string } => {
    const o = (input ?? {}) as { from?: unknown; to?: unknown }
    const norm = (v: unknown) => (typeof v === 'string' ? v : '').trim().slice(0, MAX_NICK) || 'anon'
    return { from: norm(o.from), to: norm(o.to) }
  })
  .handler(async ({ data }): Promise<{ ok: true }> => {
    if (data.from === data.to) return { ok: true }
    const db = getDB()
    if (!db) {
      const cur = devStore.get(data.from)
      if (cur !== undefined) {
        devStore.set(data.to, Math.max(cur, devStore.get(data.to) ?? 0))
        devStore.delete(data.from)
      }
      return { ok: true }
    }
    await ensureSchema(db)
    // Move `from`'s best onto `to` (keeping the higher on collision), then drop `from`.
    await db
      .prepare(
        `INSERT INTO scores (nickname, best, updated_at)
         SELECT ?2, best, ?3 FROM scores WHERE nickname = ?1
         ON CONFLICT(nickname) DO UPDATE SET best = MAX(scores.best, excluded.best), updated_at = ?3`,
      )
      .bind(data.from, data.to, Date.now())
      .run()
    await db.prepare('DELETE FROM scores WHERE nickname = ?1').bind(data.from).run()
    bustLeaderCache()
    return { ok: true }
  })

// Client reports its own score, so it's capped + integer-validated. The nickname
// is trimmed/length-capped; blank → "anon". ponytail: no replay verification —
// the cap is the ceiling; it's an office game.
export const submitScore = createServerFn({ method: 'POST' })
  .validator((input: unknown): LeaderRow => {
    const o = (input ?? {}) as { nickname?: unknown; score?: unknown }
    const best = Math.floor(Number(o.score))
    if (!Number.isFinite(best) || best < 0 || best > 1_000_000) throw new Error('invalid score')
    const nickname = (typeof o.nickname === 'string' ? o.nickname : '').trim().slice(0, MAX_NICK) || 'anon'
    return { nickname, best }
  })
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const db = getDB()
    if (!db) {
      if (data.best > (devStore.get(data.nickname) ?? 0)) devStore.set(data.nickname, data.best)
      return { ok: true }
    }
    await ensureSchema(db)
    // Keep the best per nickname; only overwrite when the new run beats it.
    await db
      .prepare(
        `INSERT INTO scores (nickname, best, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(nickname) DO UPDATE SET best = ?2, updated_at = ?3 WHERE excluded.best > scores.best`,
      )
      .bind(data.nickname, data.best, Date.now())
      .run()
    bustLeaderCache()
    return { ok: true }
  })
