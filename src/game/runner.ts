// Coffee Run — pure game logic. No React, no canvas, no DOM: just state in,
// state out, so the physics and collision are unit-testable. The route
// component owns the requestAnimationFrame loop, input, and drawing.

// Logical play field (drawing scales this to the real canvas size). Wide band
// like the Chrome dino runner; the canvas fills the page width. Extra height
// over the old 320 is headroom above the ground (jump apex is ~127px).
// W is the DEFAULT/desktop width; the actual field width lives on State.w so it
// can shrink on narrow (mobile) screens — a smaller field zooms in, keeping the
// hero a usable size instead of a tiny sliver.
export const W = 1280
export const H = 440
export const GROUND_Y = 390 // top of the ground line; play area is above it (50px ground strip below)
export const AV_X = 90 // avatar's fixed horizontal position
// Hero is a sprite (public/spritesheet.png, front-facing) — wider than tall.
// The collision box IS the drawn footprint, so the hitbox matches the pixels.
export const HERO_W = 42
export const HERO_H = 28

const GRAVITY = 2400 // px/s²
const DROP_COEFF = 3 // fast-fall gravity multiplier while Down is held (Chrome dino)
export const JUMP_V = 780 // upward px/s on jump (apex ≈ 127px, air time ≈ 0.65s)
const BASE_SPEED = 320 // px/s
const ACCEL = 12 // speed gained per second
const MAX_SPEED = 720
const COFFEE_R = 13
const COFFEE_BONUS = 25
// Token usage: px of running that burns the meter from empty to the limit
// (~14s at base speed). Coffee resets it to 0. Coffee gaps scale with speed, so
// the meter gets scarier as the run speeds up. ponytail: tune this one knob.
const USAGE_SPAN = 4500

export type Obstacle = { x: number; w: number; h: number }
export type Coffee = { x: number; y: number; taken: boolean }
export type Status = 'ready' | 'playing' | 'dead'

export type State = {
  status: Status
  w: number // current play-field width (px); responsive — see W above
  t: number // seconds elapsed this run
  speed: number
  y: number // avatar top (y grows downward); grounded at GROUND_Y - HERO_H
  vy: number
  grounded: boolean
  obstacles: Obstacle[]
  coffees: Coffee[]
  distance: number
  bonus: number
  usage: number // token usage, 0→1; run ends at 1 unless a coffee resets it
  nextObstacleAt: number // distance at which to spawn the next obstacle
  nextCoffeeAt: number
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
    coffees: [],
    distance: 0,
    bonus: 0,
    usage: 0,
    nextObstacleAt: 500,
    nextCoffeeAt: 700,
  }
}

/** Distance-based score, so a run's number keeps climbing. */
export function score(s: State): number {
  return Math.floor(s.distance / 20) + s.bonus
}

/** Reset to a fresh run and start playing (keeping the current field width). */
export function start(s: State): void {
  const fresh = createState()
  Object.assign(s, fresh, { status: 'playing', w: s.w })
}

function between(rand: () => number, lo: number, hi: number): number {
  return lo + rand() * (hi - lo)
}

function avatarHitsObstacle(s: State): boolean {
  const ay = s.y
  for (const o of s.obstacles) {
    const oy = GROUND_Y - o.h
    if (AV_X < o.x + o.w && AV_X + HERO_W > o.x && ay < oy + o.h && ay + HERO_H > oy)
      return true
  }
  return false
}

/**
 * Advance one frame. `jump` is true only on the frame the jump key/tap fires.
 * `rand` is injectable so tests stay deterministic (defaults to Math.random).
 */
export function step(
  s: State,
  dt: number,
  jump: boolean,
  fastFall = false,
  rand: () => number = Math.random,
): State {
  if (s.status !== 'playing') return s
  // Clamp dt so a backgrounded tab can't teleport the avatar through obstacles.
  dt = Math.min(dt, 0.05)

  s.t += dt
  s.speed = Math.min(MAX_SPEED, BASE_SPEED + s.t * ACCEL)
  s.distance += s.speed * dt
  s.usage = Math.min(1, s.usage + (s.speed * dt) / USAGE_SPAN)

  // Jump: only when standing on the ground.
  if (jump && s.grounded) {
    s.vy = -JUMP_V
    s.grounded = false
  }
  // Fast-fall: holding Down mid-air snaps out of the rise and drops at
  // DROP_COEFF× gravity — the Chrome dino's speed-drop.
  if (fastFall && !s.grounded) {
    if (s.vy < 0) s.vy = 0
    s.vy += GRAVITY * (DROP_COEFF - 1) * dt
  }
  // Gravity + integrate vertical position.
  s.vy += GRAVITY * dt
  s.y += s.vy * dt
  if (s.y >= groundTop) {
    s.y = groundTop
    s.vy = 0
    s.grounded = true
  }

  // Move + cull obstacles / coffees.
  const shift = s.speed * dt
  for (const o of s.obstacles) o.x -= shift
  for (const c of s.coffees) c.x -= shift
  s.obstacles = s.obstacles.filter((o) => o.x + o.w > 0)
  s.coffees = s.coffees.filter((c) => c.x + COFFEE_R > 0)

  // Spawn obstacles. Gap scales with speed so it stays clearable (~1.3–2.2s).
  if (s.distance >= s.nextObstacleAt) {
    s.obstacles.push({ x: s.w, w: between(rand, 18, 34), h: between(rand, 22, 55) })
    s.nextObstacleAt = s.distance + between(rand, s.speed * 1.3, s.speed * 2.2)
  }
  // Spawn coffees at jump-reachable heights.
  if (s.distance >= s.nextCoffeeAt) {
    s.coffees.push({ x: s.w, y: GROUND_Y - between(rand, 55, 120), taken: false })
    s.nextCoffeeAt = s.distance + between(rand, s.speed * 1.5, s.speed * 3.5)
  }

  // Coffee pickups (circle vs hero, approximated by center distance).
  const cx = AV_X + HERO_W / 2
  const cy = s.y + HERO_H / 2
  for (const c of s.coffees) {
    if (c.taken) continue
    const dx = c.x - cx
    const dy = c.y - cy
    if (dx * dx + dy * dy < (COFFEE_R + HERO_W / 2) ** 2) {
      c.taken = true
      s.bonus += COFFEE_BONUS
      s.usage = 0 // usage-limit reset
    }
  }

  if (avatarHitsObstacle(s) || s.usage >= 1) s.status = 'dead'
  return s
}
