// Coin Run — pure game logic. No React, no canvas, no DOM: just state in,
// state out, so the physics and collision are unit-testable. The route
// component owns the requestAnimationFrame loop, input, and drawing.

// Logical play field (drawing scales this to the real canvas size). Wide band
// like the Chrome dino runner; the canvas fills the page width. Extra height
// over the old 320 is headroom above the ground (jump apex is ~127px).
// W is the DEFAULT/desktop width; the actual field width lives on State.w so it
// can shrink on narrow (mobile) screens — a smaller field zooms in, keeping the
// hero a usable size instead of a tiny sliver.
export const W = 1280;
export const H = 440;
export const GROUND_Y = 390; // top of the ground line; play area is above it (50px ground strip below)
export const AV_X = 90; // avatar's fixed horizontal position
// Hero is a sprite (public/spritesheet.png, front-facing) — wider than tall.
// The collision box IS the drawn footprint, so the hitbox matches the pixels.
export const HERO_W = 42;
export const HERO_H = 28;

const GRAVITY = 2400; // px/s²
const DROP_COEFF = 3; // fast-fall gravity multiplier while Down is held (Chrome dino)
export const JUMP_V = 780; // upward px/s on jump (apex ≈ 127px, air time ≈ 0.65s)
const JUMP_TIME = (2 * JUMP_V) / GRAVITY; // seconds in the air
export const BASE_SPEED = 320; // px/s
const ACCEL = 12; // speed gained per second
export const MAX_SPEED = 720;
const COIN_R = 13;
const COIN_BONUS = 25;
// Token budget: you burn tokens as you run and die when used ≥ limit. The
// starting limit is ~14s of running at base speed; grabbing a coin resets the
// meter (used → 0), buying you the full budget again. Coin gaps scale with
// speed, so the budget gets scarier as the run speeds up.
// Change this one number to make runs longer or shorter.
const START_LIMIT = 4500;

// Flying HTTP errors (the runner's "pterodactyls"). They float a small gap off
// the ground so the box still overlaps the standing hero (must jump) while
// reading as airborne — you clear them like a low wall. Walls teach first, so
// flyers only start mixing in after a warm-up distance.
const FLYER_W = 46;
const FLYER_H = 26;
const FLYER_GAP = 14; // px of clear air below the badge
const FLYER_Y = GROUND_Y - FLYER_GAP - FLYER_H; // box top
const FLYER_LABELS = ["429", "500", "503"];
const FLYER_AFTER = 900;
const FLYER_CHANCE = 0.35; // share of obstacles that fly
// Flyers close in faster than the ground scrolls — they're flying AT you.
// flyerSpawnX() keeps them from catching up with the obstacle ahead.
export const FLYER_SPEED_MULT = 1.5;

// Ground obstacles are brick walls — stacks of the stone tile (public/brick.png).
// Each is sized in WHOLE bricks (BRICK px each) so the renderer tiles them with
// no brick clipped in half, and the collision box equals the drawn wall — "what
// you see is what you jump". Add or resize walls in WALL_SIZES only.
export const BRICK = 24; // display px per brick tile (16px art)
// [cols, rows] in bricks — varied like the dino runner's cacti: lone blocks and
// clusters, short and tall. Kept jumpable (apex ≈127px): tall walls stay narrow
// and wide walls stay short, so the hero always has a window to clear them.
const WALL_SIZES: [number, number][] = [
  [1, 1], // 24×24  — a lone low block
  [1, 2], // 24×48  — a single tall
  [2, 2], // 48×48
  [3, 2], // 72×48  — a wide cluster
  [4, 2], // 96×48  — wider cluster
  [1, 3], // 24×72  — a lone tall spike
  [2, 3], // 48×72  — a tall cluster
];

// A flyer floats, so it carries its own box-top `y` and a `label` (the status
// code); a brick wall has no `y` and no label, and sits on the ground.
// seed: stable per-obstacle random [0,1) — animation desync only (flyers).
export type Obstacle = {
  x: number;
  w: number;
  h: number;
  y?: number;
  label?: string;
  seed?: number;
};
export type Coin = { x: number; y: number; taken: boolean };
export type Status = "ready" | "playing" | "dead";

export type State = {
  status: Status;
  w: number; // current play-field width (px); responsive — see W above
  t: number; // seconds elapsed this run
  speed: number;
  y: number; // avatar top (y grows downward); grounded at GROUND_Y - HERO_H
  vy: number;
  grounded: boolean;
  obstacles: Obstacle[];
  coins: Coin[];
  distance: number;
  bonus: number;
  used: number; // tokens burned so far (grows as you run; a coin resets it)
  limit: number; // token budget (fixed at START_LIMIT)
  usage: number; // derived used/limit, 0→1 — the HUD meter; run ends at 1
  nextObstacleAt: number; // distance at which to spawn the next obstacle
  nextCoinAt: number;
  killedBy: "wall" | "flyer" | "tokens" | null; // what ended the run (picks the death line)
};

const groundTop = GROUND_Y - HERO_H;

export function createState(): State {
  return {
    status: "ready",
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
  };
}

/** Distance-based score, so a run's number keeps climbing. */
export function score(s: State): number {
  return Math.floor(s.distance / 20) + s.bonus;
}

/** Reset to a fresh run and start playing (keeping the current field width). */
export function start(s: State): void {
  const fresh = createState();
  Object.assign(s, fresh, { status: "playing", w: s.w });
}

function between(rand: () => number, lo: number, hi: number): number {
  return lo + rand() * (hi - lo);
}

const obstacleSpeed = (s: State, o: Obstacle) =>
  o.y !== undefined ? s.speed * FLYER_SPEED_MULT : s.speed; // flyers close in faster

// Where a new flyer spawns. It outruns the ground, so from the right edge it can
// catch up with the wall ahead and reach the hero before a jump over that wall
// has landed: an unavoidable death. Push it back until it arrives at least one
// full jump after everything already on the field has passed.
function flyerSpawnX(s: State): number {
  const passed = s.obstacles.map((o) => (o.x + o.w - AV_X) / obstacleSpeed(s, o));
  const arriveAt = Math.max(0, ...passed) + JUMP_TIME;
  return Math.max(s.w, AV_X + HERO_W + arriveAt * s.speed * FLYER_SPEED_MULT);
}

function firstHitObstacle(s: State): Obstacle | null {
  const ay = s.y;
  for (const o of s.obstacles) {
    const oy = o.y ?? GROUND_Y - o.h; // flyers carry their own top; walls sit on the ground
    if (AV_X < o.x + o.w && AV_X + HERO_W > o.x && ay < oy + o.h && ay + HERO_H > oy) return o;
  }
  return null;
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
  if (s.status !== "playing") return s;
  // Clamp dt so a backgrounded tab can't teleport the avatar through obstacles.
  dt = Math.min(dt, 0.05);

  s.t += dt;
  s.speed = Math.min(MAX_SPEED, BASE_SPEED + s.t * ACCEL);
  s.distance += s.speed * dt;
  s.used += s.speed * dt;
  s.usage = Math.min(1, s.used / s.limit);

  // Jump: only when standing on the ground.
  if (jump && s.grounded) {
    s.vy = -JUMP_V;
    s.grounded = false;
  }
  // Fast-fall: holding Down mid-air snaps out of the rise and drops at
  // DROP_COEFF× gravity — the Chrome dino's speed-drop.
  if (fastFall && !s.grounded) {
    if (s.vy < 0) s.vy = 0;
    s.vy += GRAVITY * (DROP_COEFF - 1) * dt;
  }
  // Gravity + integrate vertical position.
  s.vy += GRAVITY * dt;
  s.y += s.vy * dt;
  if (s.y >= groundTop) {
    s.y = groundTop;
    s.vy = 0;
    s.grounded = true;
  }

  // Move + cull obstacles / coins.
  const shift = s.speed * dt;
  for (const o of s.obstacles) o.x -= obstacleSpeed(s, o) * dt;
  for (const c of s.coins) c.x -= shift;
  s.obstacles = s.obstacles.filter((o) => o.x + o.w > 0);
  s.coins = s.coins.filter((c) => c.x + COIN_R > 0);

  // Spawn obstacles. Gap scales with speed so it stays clearable (~1.3–2.2s).
  // Once warmed up, some spawns are flying errors instead of walls.
  if (s.distance >= s.nextObstacleAt) {
    if (s.distance > FLYER_AFTER && rand() < FLYER_CHANCE) {
      const label = FLYER_LABELS[Math.floor(rand() * FLYER_LABELS.length)];
      s.obstacles.push({
        x: flyerSpawnX(s),
        w: FLYER_W,
        h: FLYER_H,
        y: FLYER_Y,
        label,
        seed: rand(),
      });
    } else {
      const [cols, rows] = WALL_SIZES[Math.floor(rand() * WALL_SIZES.length)];
      s.obstacles.push({ x: s.w, w: cols * BRICK, h: rows * BRICK });
    }
    s.nextObstacleAt = s.distance + between(rand, s.speed * 1.3, s.speed * 2.2);
  }
  // Spawn coins at jump-reachable heights.
  if (s.distance >= s.nextCoinAt) {
    s.coins.push({ x: s.w, y: GROUND_Y - between(rand, 55, 120), taken: false });
    s.nextCoinAt = s.distance + between(rand, s.speed * 1.5, s.speed * 3.5);
  }

  // Coin pickups (circle vs hero, approximated by center distance).
  const cx = AV_X + HERO_W / 2;
  const cy = s.y + HERO_H / 2;
  for (const c of s.coins) {
    if (c.taken) continue;
    const dx = c.x - cx;
    const dy = c.y - cy;
    if (dx * dx + dy * dy < (COIN_R + HERO_W / 2) ** 2) {
      c.taken = true;
      s.bonus += COIN_BONUS;
      s.used = 0; // reset the meter — a fresh budget
      s.usage = 0;
    }
  }

  const hit = firstHitObstacle(s);
  if (hit) {
    s.status = "dead";
    s.killedBy = hit.y !== undefined ? "flyer" : "wall";
  } else if (s.usage >= 1) {
    s.status = "dead";
    s.killedBy = "tokens";
  }
  return s;
}

/**
 * Turns raw frame gaps into steady time steps. rAF timestamps wobble by ~1 ms
 * while frames appear at exact vsync intervals, so raw gaps make the world speed
 * oscillate visibly. This learns the display's real frame time (any refresh rate)
 * and returns whole multiples of it, so dropped frames still advance fully.
 */
export function createFrameClock() {
  let frame = 1 / 60;
  return (elapsed: number): number => {
    if (elapsed <= 0) return 0;
    const frames = Math.max(1, Math.round(elapsed / frame));
    frame += (elapsed / frames - frame) * 0.05;
    return frames * frame;
  };
}
