import { test, expect } from 'vitest'
import { createState, start, step, score, GROUND_Y, HERO_W, HERO_H, AV_X, W } from './runner'

const groundTop = GROUND_Y - HERO_H
const noRand = () => 0.5 // deterministic: no spawns fire early, no randomness in tests

test('step is a no-op until the game is started', () => {
  const s = createState()
  step(s, 1, true, false, noRand)
  expect(s.status).toBe('ready')
  expect(s.distance).toBe(0)
})

test('start resets to a fresh playing run', () => {
  const s = createState()
  s.distance = 999
  s.bonus = 50
  start(s)
  expect(s.status).toBe('playing')
  expect(s.distance).toBe(0)
  expect(s.bonus).toBe(0)
})

test('gravity pulls a jumping avatar back to the ground', () => {
  const s = createState()
  start(s)
  step(s, 0.016, true, false, noRand) // jump
  expect(s.y).toBeLessThan(groundTop) // rose off the ground
  expect(s.grounded).toBe(false)
  for (let i = 0; i < 120; i++) step(s, 0.016, false, false, noRand) // ~2s of falling
  expect(s.y).toBe(groundTop) // landed
  expect(s.grounded).toBe(true)
})

test('fast-fall drops the avatar quicker than gravity alone', () => {
  const a = createState()
  const b = createState()
  start(a)
  start(b)
  step(a, 0.016, true, false, noRand) // both jump
  step(b, 0.016, true, false, noRand)
  for (let i = 0; i < 8; i++) {
    step(a, 0.016, false, true, noRand) // a holds Down (fast-fall)
    step(b, 0.016, false, false, noRand)
  }
  expect(a.y).toBeGreaterThan(b.y) // a is lower — dropped faster
})

test('score climbs as distance accumulates', () => {
  const s = createState()
  start(s)
  for (let i = 0; i < 60; i++) step(s, 0.016, false, false, noRand)
  expect(score(s)).toBeGreaterThan(0)
})

test('running into an obstacle ends the run', () => {
  const s = createState()
  start(s)
  s.obstacles = [{ x: AV_X, w: 30, h: 40 }] // overlapping the grounded avatar
  step(s, 0.016, false, false, noRand)
  expect(s.status).toBe('dead')
})

test('a clear path keeps the run alive', () => {
  const s = createState()
  start(s)
  s.obstacles = [{ x: W, w: 30, h: 40 }] // far to the right
  step(s, 0.016, false, false, noRand)
  expect(s.status).toBe('playing')
})

test('an obstacle just past the hero footprint is a miss', () => {
  const s = createState()
  start(s)
  s.obstacles = [{ x: AV_X + HERO_W + 8, w: 4, h: 40 }] // right of the hero, out of reach
  step(s, 0.016, false, false, noRand)
  expect(s.status).toBe('playing')
})

test('a flying error uses its own top and can end the run', () => {
  const s = createState()
  start(s)
  // Flyer floating low, overlapping the grounded hero's box (o.y set, not ground-anchored).
  s.obstacles = [{ x: AV_X, w: 46, h: 26, y: GROUND_Y - 40, label: '500' }]
  step(s, 0.016, false, false, noRand)
  expect(s.status).toBe('dead')
  expect(s.killedBy).toBe('flyer')
})

test('a flying error floating above the hero is cleared by staying grounded', () => {
  const s = createState()
  start(s)
  // Box sits entirely above the standing hero (bottom above groundTop) — a miss.
  s.obstacles = [{ x: AV_X, w: 46, h: 26, y: GROUND_Y - HERO_H - 30, label: '429' }]
  step(s, 0.016, false, false, noRand)
  expect(s.status).toBe('playing')
})

test('token usage climbs as Claude runs', () => {
  const s = createState()
  start(s)
  step(s, 0.05, false, false, noRand)
  expect(s.usage).toBeGreaterThan(0)
})

test('grabbing a coin resets the token usage', () => {
  const s = createState()
  start(s)
  s.used = s.limit * 0.8 // 80% through the budget
  s.usage = 0.8
  s.obstacles = []
  s.coins = [{ x: AV_X + HERO_W / 2, y: groundTop + HERO_H / 2, taken: false }] // on the hero
  step(s, 0.016, false, false, noRand)
  expect(s.used).toBe(0) // meter reset
  expect(s.usage).toBe(0)
  expect(s.status).toBe('playing')
})

test('burning all tokens ends the run', () => {
  const s = createState()
  start(s)
  s.used = s.limit - 1 // one step short of the limit
  s.obstacles = []
  s.coins = []
  step(s, 0.05, false, false, noRand) // pushes used past the limit
  expect(s.usage).toBe(1)
  expect(s.status).toBe('dead')
})

test('dt is clamped so a stalled tab cannot tunnel through obstacles', () => {
  const s = createState()
  start(s)
  s.obstacles = [{ x: AV_X + 200, w: 20, h: 40 }]
  step(s, 100, false, false, noRand) // huge dt (backgrounded tab)
  // clamped to 0.05s → obstacle moved < ~36px, nowhere near the avatar
  expect(s.status).toBe('playing')
})
