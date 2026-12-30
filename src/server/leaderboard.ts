import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'
import {
  ensureSchema,
  parseScore,
  saveScore,
  topScores,
  TOP_N,
  type D1Database,
  type LeaderRow,
} from './scores'

export type { LeaderRow }

// Global leaderboard backed by Cloudflare D1 (one row per player = their best).
// The bindings are exposed by Nitro's cloudflare-module handler on
// globalThis.__env__. In `vite dev` (node emulation) there are none, so we fall
// back to an in-memory store — scores don't persist across restarts, but the UI
// works. `wrangler dev` (pnpm preview) and production use real D1.
type Env = {
  DB?: D1Database
  SCORE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
}
const getEnv = () => (globalThis as { __env__?: Env }).__env__ ?? {}

// Dev fallback, keyed by player id. ponytail: in-memory, resets on server
// restart — fine for local dev; real persistence needs D1.
const devStore = new Map<string, LeaderRow>()

let schemaReady = false
async function getDB(): Promise<D1Database | null> {
  const db = getEnv().DB ?? null
  if (db && !schemaReady) {
    await ensureSchema(db)
    schemaReady = true
  }
  return db
}

// The board is global and identical for everyone, so cache it in the isolate for
// a few seconds: a burst of page loads shares one DB read instead of one each.
// Busted on every write so your own new score shows immediately.
// ponytail: per-isolate + TTL, so it's eventually consistent by a few seconds —
// fine for a leaderboard. The index in ensureSchema is what actually caps billing;
// this just trims round-trips (and reads) under load.
const LEADER_TTL_MS = 10_000
let leaderCache: { at: number; rows: LeaderRow[] } | null = null

export const getLeaderboard = createServerFn({ method: 'GET' }).handler(
  async (): Promise<LeaderRow[]> => {
    if (leaderCache && Date.now() - leaderCache.at < LEADER_TTL_MS) return leaderCache.rows
    const db = await getDB()
    if (!db) return [...devStore.values()].sort((a, b) => b.best - a.best).slice(0, TOP_N)
    leaderCache = { at: Date.now(), rows: await topScores(db) }
    return leaderCache.rows
  },
)

// Saves a new best and handles renames: both mean "this player's row should look
// like this". savedAs is the name the row is under now; it differs from the
// requested one (or is null, no row) when another player already has that name.
export const submitScore = createServerFn({ method: 'POST' })
  .validator(parseScore)
  .handler(async ({ data }): Promise<{ savedAs: string | null }> => {
    const { SCORE_LIMITER } = getEnv()
    if (SCORE_LIMITER) {
      const key = getRequestHeader('cf-connecting-ip') ?? 'unknown'
      if (!(await SCORE_LIMITER.limit({ key })).success) throw new Error('rate limited')
    }
    const db = await getDB()
    if (!db) {
      const mine = devStore.get(data.playerId)
      const taken = [...devStore.values()].some((r) => r !== mine && r.nickname === data.nickname)
      const savedAs = taken ? (mine?.nickname ?? null) : data.nickname
      const best = Math.max(data.best, mine?.best ?? 0)
      if (savedAs !== null) devStore.set(data.playerId, { nickname: savedAs, best })
      return { savedAs }
    }
    const savedAs = await saveScore(db, data)
    leaderCache = null
    return { savedAs }
  })
