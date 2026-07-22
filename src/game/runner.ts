
export const W = 1280
export const H = 440
export const GROUND_Y = 390
export const AV_X = 90
export const HERO_W = 42
export const HERO_H = 28

const GRAVITY = 2400
const DROP_COEFF = 3
export const JUMP_V = 780
const BASE_SPEED = 320
const ACCEL = 12
const MAX_SPEED = 720
const COIN_R = 13
const COIN_BONUS = 25
const START_LIMIT = 4500

const FLYER_W = 46
const FLYER_H = 26
const FLYER_GAP = 14
const FLYER_Y = GROUND_Y - FLYER_GAP - FLYER_H
const FLYER_LABELS = ['429', '500', '503']
const FLYER_AFTER = 900
const FLYER_CHANCE = 0.35
export const FLYER_SPEED_MULT = 1.5

export const BRICK = 24
const WALL_SIZES: [number, number][] = [
  [1, 1],
  [1, 2],
  [2, 2],
  [3, 2],
  [4, 2],
  [1, 3],
  [2, 3],
]

export type Obstacle = { x: number; w: number; h: number; y?: number; label?: string; seed?: number }
export type Coin = { x: number; y: number; taken: boolean }
export type Status = 'ready' | 'playing' | 'dead'

export type State = {
  status: Status
  w: number
  t: number
  speed: number
  y: number
  vy: number
  grounded: boolean
  obstacles: Obstacle[]
  coins: Coin[]
  distance: number
  bonus: number
  used: number
  limit: number
  usage: number
  nextObstacleAt: number
  nextCoinAt: number
  killedBy: 'wall' | 'flyer' | 'tokens' | null
}

const groundTop = GROUND_Y - HERO_H

export function createState(): State {
  return {
    status: 'ready',
    w: W,
    t: 0,
    speed: BASE_SPEED,
    y: groundTop,
    vy: 0,
    grounded: true,
    obstacles: [],
    coins: [],
    distance: 0,
    bonus: 0,
    used: 0,
    limit: START_LIMIT,
    usage: 0,
    nextObstacleAt: 500,
    nextCoinAt: 700,
    killedBy: null,
  }
}

export function score(s: State): number {
  return Math.floor(s.distance / 20) + s.bonus
}

export function start(s: State): void {
  const fresh = createState()
  Object.assign(s, fresh, { status: 'playing', w: s.w })
}

function between(rand: () => number, lo: number, hi: number): number {
  return lo + rand() * (hi - lo)
}

function firstHitObstacle(s: State): Obstacle | null {
  const ay = s.y
  for (const o of s.obstacles) {
    const oy = o.y ?? GROUND_Y - o.h
    if (AV_X < o.x + o.w && AV_X + HERO_W > o.x && ay < oy + o.h && ay + HERO_H > oy)
      return o
  }
  return null
}

export function step(
  s: State,
  dt: number,
  jump: boolean,
  fastFall = false,
  rand: () => number = Math.random,
): State {
  if (s.status !== 'playing') return s
  dt = Math.min(dt, 0.05)

  s.t += dt
  s.speed = Math.min(MAX_SPEED, BASE_SPEED + s.t * ACCEL)
  s.distance += s.speed * dt
  s.used += s.speed * dt
  s.usage = Math.min(1, s.used / s.limit)

  if (jump && s.grounded) {
    s.vy = -JUMP_V
    s.grounded = false
  }
  if (fastFall && !s.grounded) {
    if (s.vy < 0) s.vy = 0
    s.vy += GRAVITY * (DROP_COEFF - 1) * dt
  }
  s.vy += GRAVITY * dt
  s.y += s.vy * dt
  if (s.y >= groundTop) {
    s.y = groundTop
    s.vy = 0
    s.grounded = true
  }

  const shift = s.speed * dt
  for (const o of s.obstacles) o.x -= o.y !== undefined ? shift * FLYER_SPEED_MULT : shift
  for (const c of s.coins) c.x -= shift
  s.obstacles = s.obstacles.filter((o) => o.x + o.w > 0)
  s.coins = s.coins.filter((c) => c.x + COIN_R > 0)

  if (s.distance >= s.nextObstacleAt) {
    if (s.distance > FLYER_AFTER && rand() < FLYER_CHANCE) {
      const label = FLYER_LABELS[Math.floor(rand() * FLYER_LABELS.length)]
      s.obstacles.push({ x: s.w, w: FLYER_W, h: FLYER_H, y: FLYER_Y, label, seed: rand() })
    } else {
      const [cols, rows] = WALL_SIZES[Math.floor(rand() * WALL_SIZES.length)]
      s.obstacles.push({ x: s.w, w: cols * BRICK, h: rows * BRICK })
    }
    s.nextObstacleAt = s.distance + between(rand, s.speed * 1.3, s.speed * 2.2)
  }
  if (s.distance >= s.nextCoinAt) {
    s.coins.push({ x: s.w, y: GROUND_Y - between(rand, 55, 120), taken: false })
    s.nextCoinAt = s.distance + between(rand, s.speed * 1.5, s.speed * 3.5)
  }

  const cx = AV_X + HERO_W / 2
  const cy = s.y + HERO_H / 2
  for (const c of s.coins) {
    if (c.taken) continue
    const dx = c.x - cx
    const dy = c.y - cy
    if (dx * dx + dy * dy < (COIN_R + HERO_W / 2) ** 2) {
      c.taken = true
      s.bonus += COIN_BONUS
      s.used = 0
      s.usage = 0
    }
  }

  const hit = firstHitObstacle(s)
  if (hit) {
    s.status = 'dead'
    s.killedBy = hit.y !== undefined ? 'flyer' : 'wall'
  } else if (s.usage >= 1) {
    s.status = 'dead'
    s.killedBy = 'tokens'
  }
  return s
}
