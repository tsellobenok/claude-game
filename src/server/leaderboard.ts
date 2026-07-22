import { createServerFn } from '@tanstack/react-start'

export type LeaderRow = { nickname: string; best: number }

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  run(): Promise<unknown>
  all<T = unknown>(): Promise<{ results: T[] }>
}
interface D1Database {
  prepare(query: string): D1PreparedStatement
}

function getDB(): D1Database | null {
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
  await db
    .prepare('CREATE INDEX IF NOT EXISTS idx_scores_best ON scores(best DESC)')
    .run()
  schemaReady = true
}

const devStore = new Map<string, number>()

const MAX_NICK = 20
const TOP_N = 20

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
