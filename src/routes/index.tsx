import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getLeaderboard,
  renameScore,
  submitScore,
} from "../server/leaderboard";
import {
  createState,
  start,
  step,
  score,
  W,
  H,
  GROUND_Y,
  HERO_W,
  HERO_H,
  AV_X,
  JUMP_V,
  BRICK,
  type State,
  type Status,
  type Obstacle,
} from "../game/runner";
import { ClaudeStatus } from "../game/claude-status";

const SHEET_SRC = "/spritesheet.png";
const CELL = 32;
const RUN_ROW = 8;
const RUN_FRAMES = 16;
const JUMP_ROW = 5;
const JUMP_FRAMES = 20;
const APPEAR_ROW = 1;
const APPEAR_FRAMES = 20;
const APPEAR_FPS = 18;
const DEATH_ROW = 7;
const DEATH_FRAMES = 16;
const DEATH_FPS = 18;
const SPRITE_SCALE = HERO_W / 24;
const CELL_INSET = 4;
const CELL_BASELINE = 27;

const BEST_KEY = "rcr-best";
const NICK_KEY = "rcr-nick";
const DEATH_RESTART_LOCK_MS = 1000;

type HeroAnim = { row: number; frame: number; y: number };

export const Route = createFileRoute("/")({
  loader: async () => ({ board: await getLeaderboard() }),
  component: Game,
});

type Colors = {
  bg: string;
  ink: string;
  sec: string;
  border: string;
  accent: string;
  claude: string;
};

function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    bg: v("--nd-bg"),
    ink: v("--nd-display"),
    sec: v("--nd-secondary"),
    border: v("--nd-border-visible"),
    accent: v("--nd-accent"),
    claude: v("--nd-claude"),
  };
}

function pad(n: number) {
  return String(n).padStart(6, "0");
}

function fmtTokens(n: number) {
  return (n / 1000).toFixed(1) + "K";
}

function drawHero(
  ctx: CanvasRenderingContext2D,
  sheet: HTMLImageElement | null,
  s: State,
  anim: HeroAnim | null,
) {
  if (!sheet) return;
  let row: number, frame: number, heroY: number;
  if (anim) {
    row = anim.row;
    frame = anim.frame;
    heroY = anim.y;
  } else if (s.grounded) {
    row = RUN_ROW;
    const runFps = 14 + ((s.speed - 320) / (720 - 320)) * 10;
    frame = Math.floor(s.t * runFps) % RUN_FRAMES;
    heroY = s.y;
  } else {
    row = JUMP_ROW;
    const prog = Math.max(0, Math.min(1, (s.vy + JUMP_V) / (2 * JUMP_V)));
    frame = Math.min(JUMP_FRAMES - 1, Math.floor(prog * JUMP_FRAMES));
    heroY = s.y;
  }
  const size = CELL * SPRITE_SCALE;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(
    sheet,
    frame * CELL,
    row * CELL,
    CELL,
    CELL,
    AV_X - CELL_INSET * SPRITE_SCALE,
    heroY + HERO_H - CELL_BASELINE * SPRITE_SCALE,
    size,
    size,
  );
}

const TAU = Math.PI * 2;
const CLOUD_TILE = 1700;
const CLOUD_PX = 2.4;
const CLOUD_SHAPES = [
  [
    "               22222222222",
    "              2222222222222   22222",
    "      22222   2222222222222222222222",
    "     2222222  22222222222222222222222",
    "    222222222 222222222222222222222222",
    "   22222222222222222222222222222222222222",
    "   2222222222222222222222222222222222222222",
    "  22222222222222222222222222222222222222222",
    "  22222222222222222222222222222222222222222",
    " 2222222222222222222222222222222222222222222",
    " 2222222222222222222222222222222222222222222",
    " 2222222222222222222222222222222222222222222",
  ],
  [
    "         22222",
    "        2222222",
    "     2222222222222",
    "    222222222222222",
    "    222222222222222",
    "   22222222222222222",
    "   22222222222222222",
    "   22222222222222222",
    "   22222222222222222",
  ],
  [
    "                    222222222",
    "                   22222222222",
    "              222 2222222222222 222",
    "     222    2222222222222222222222222    222",
    "   2222222  2222222222222222222222222  2222222",
    "   2222222  2222222222222222222222222  2222222",
    "   2222222 222222222222222222222222222 2222222",
    "  222222222222222222222222222222222222222222222",
    "  222222222222222222222222222222222222222222222",
  ],
  [
    "           2222222",
    "          222222222",
    "         22222222222",
    "      22222222222222222",
    "    222222222222222222222",
    "    222222222222222222222",
    "    222222222222222222222",
    "   22222222222222222222222",
    "   22222222222222222222222",
    "   22222222222222222222222",
    "   22222222222222222222222",
  ],
];
const CLOUDS = [
  { x: 140, y: 90, s: 1.1, shape: 0 },
  { x: 520, y: 150, s: 0.8, shape: 1 },
  { x: 820, y: 70, s: 1.4, shape: 2 },
  { x: 1180, y: 120, s: 0.95, shape: 3 },
  { x: 1520, y: 100, s: 0.7, shape: 1 },
];

const CLOUD_LAYERS = [
  { parallax: 0.15, scale: 0.55, haze: 0.32, xShift: 300, yShift: -24 },
  { parallax: 0.28, scale: 0.8, haze: 0.16, xShift: 950, yShift: 4 },
  { parallax: 0.45, scale: 1.1, haze: 0, xShift: 0, yShift: 34 },
];
type CloudLayer = (typeof CLOUD_LAYERS)[number];

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "").trim();
  const s = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  const n = parseInt(s, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
type Rgb = [number, number, number];
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const rgbStr = ([r, g, b]: Rgb) =>
  `rgb(${Math.max(0, Math.min(255, Math.round(r)))},${Math.max(0, Math.min(255, Math.round(g)))},${Math.max(0, Math.min(255, Math.round(b)))})`;

function cloudLine(c: Colors, haze: number): string {
  return rgbStr(mixRgb(hexToRgb(c.sec), hexToRgb(c.bg), haze));
}

const CLOUD_LINE_W = 2;
function drawCloudSprite(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  px: number,
  line: string,
  fill: string,
  rows: string[],
) {
  const scale = ctx.getTransform().a || 1;
  const edge = (o: number, i: number) => Math.round((o + i * px) * scale) / scale;
  const snap = (v: number) => Math.round(v * scale) / scale;
  const solid = (r: number, col: number) =>
    r >= 0 && r < rows.length && col >= 0 && col < rows[r].length && rows[r][col] !== " ";

  ctx.fillStyle = fill;
  for (let r = 0; r < rows.length; r++) {
    const y0 = edge(oy, r);
    const yh = edge(oy, r + 1) - y0;
    for (let col = 0; col < rows[r].length; col++) {
      if (!solid(r, col)) continue;
      const x0 = edge(ox, col);
      ctx.fillRect(x0, y0, edge(ox, col + 1) - x0, yh);
    }
  }

  ctx.fillStyle = line;
  for (let r = 0; r < rows.length; r++) {
    const y0 = edge(oy, r);
    const y1 = edge(oy, r + 1);
    const lh = Math.min(snap(y0 + CLOUD_LINE_W) - y0, y1 - y0);
    for (let col = 0; col < rows[r].length; col++) {
      if (!solid(r, col)) continue;
      const x0 = edge(ox, col);
      const x1 = edge(ox, col + 1);
      const lw = Math.min(snap(x0 + CLOUD_LINE_W) - x0, x1 - x0);
      if (!solid(r - 1, col)) ctx.fillRect(x0, y0, x1 - x0, lh);
      if (!solid(r + 1, col)) ctx.fillRect(x0, y1 - lh, x1 - x0, lh);
      if (!solid(r, col - 1)) ctx.fillRect(x0, y0, lw, y1 - y0);
      if (!solid(r, col + 1)) ctx.fillRect(x1 - lw, y0, lw, y1 - y0);
    }
  }
}

const cloudCache = new Map<string, HTMLCanvasElement>();
function bakedCloud(
  shape: number,
  px: number,
  line: string,
  fill: string,
  scale: number,
): HTMLCanvasElement {
  const roundedScale = Math.round(scale * 1000) / 1000;
  const roundedPx = Math.round(px * 1000) / 1000;
  const key = `${shape}|${roundedPx}|${line}|${fill}|${roundedScale}`;
  let c = cloudCache.get(key);
  if (!c) {
    if (cloudCache.size > 48) cloudCache.clear();
    const rows = CLOUD_SHAPES[shape];
    const cols = Math.max(...rows.map((r) => r.length));
    c = document.createElement("canvas");
    c.width = Math.ceil(cols * px * scale);
    c.height = Math.ceil(rows.length * px * scale);
    const bctx = c.getContext("2d")!;
    bctx.scale(scale, scale);
    drawCloudSprite(bctx, 0, 0, px, line, fill, rows);
    cloudCache.set(key, c);
  }
  return c;
}

function drawCloudLayer(
  ctx: CanvasRenderingContext2D,
  s: State,
  c: Colors,
  layer: CloudLayer,
) {
  const color = cloudLine(c, layer.haze);
  const scroll = (s.distance * layer.parallax + layer.xShift) % CLOUD_TILE;
  const scale = ctx.getTransform().a || 1;
  const snap = (v: number) => Math.round(v * scale) / scale;
  for (let t = 0; t < 2; t++) {
    for (const cl of CLOUDS) {
      const px = CLOUD_PX * cl.s * layer.scale;
      const ox = cl.x - scroll + t * CLOUD_TILE;
      const sprite = bakedCloud(cl.shape, px, color, c.bg, scale);
      const w = sprite.width / scale;
      if (ox + w < -40 || ox > s.w + 40) continue;
      ctx.drawImage(sprite, snap(ox), snap(cl.y + layer.yShift), w, sprite.height / scale);
    }
  }
}

function drawClouds(ctx: CanvasRenderingContext2D, s: State, c: Colors) {
  for (const layer of CLOUD_LAYERS) drawCloudLayer(ctx, s, c, layer);
}

const PEBBLE_TILE = 1280;
const PEBBLES = scatterPebbles(52, PEBBLE_TILE, 1337);
const BUMPS = scatterBumps(4, PEBBLE_TILE, 4242);

function scatterPebbles(count: number, tile: number, seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return Array.from({ length: count }, () => ({
    x: rnd() * tile,
    dy: 5 + rnd() * 16,
    w: 3 + rnd() * 7,
    h: 1 + Math.round(rnd() * 2),
  }));
}

function scatterBumps(count: number, tile: number, seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const GAP = 220;
  const all = Array.from({ length: count }, () => {
    const w = 14 + rnd() * 44;
    const rise = 4 + Math.round(rnd() * 6);
    return { x: rnd() * tile, w, h: 3 + Math.round(rnd() * 5), rise };
  }).sort((a, b) => a.x - b.x);
  const kept: typeof all = [];
  let end = -Infinity;
  for (const b of all) {
    if (b.x < end + GAP) continue;
    kept.push(b);
    end = b.x + b.rise * 2 + b.w;
  }
  if (kept.length > 1 && end + GAP > kept[0].x + tile) kept.pop();
  return kept;
}

function drawGround(ctx: CanvasRenderingContext2D, s: State, c: Colors) {
  ctx.strokeStyle = c.sec;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, GROUND_Y);
  const gScroll = s.distance % PEBBLE_TILE;
  for (let t = 0; t < 2; t++) {
    for (const b of BUMPS) {
      const bx = b.x - gScroll + t * PEBBLE_TILE;
      if (bx + b.rise * 2 + b.w < 0 || bx > s.w) continue;
      ctx.lineTo(bx, GROUND_Y);
      ctx.lineTo(bx + b.rise, GROUND_Y - b.h);
      ctx.lineTo(bx + b.rise + b.w, GROUND_Y - b.h);
      ctx.lineTo(bx + b.rise * 2 + b.w, GROUND_Y);
    }
  }
  ctx.lineTo(s.w, GROUND_Y);
  ctx.stroke();

  const scroll = s.distance % PEBBLE_TILE;
  ctx.fillStyle = c.sec;
  for (let t = 0; t < 2; t++) {
    for (const p of PEBBLES) {
      const x = p.x - scroll + t * PEBBLE_TILE;
      if (x < -12 || x > s.w + 12) continue;
      ctx.fillRect(x, GROUND_Y + p.dy, p.w, p.h);
    }
  }
}

function brickRnd(a: number, b: number) {
  let s = ((a * 73856093) ^ (b * 19349663)) >>> 0;
  s = (s ^ (s >>> 13)) >>> 0;
  return (s % 1024) / 1024;
}

const DANGER = "#e5484d";

const WALL_MORTAR = "#20242c";
function drawBrickWall(
  ctx: CanvasRenderingContext2D,
  brick: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.fillStyle = WALL_MORTAR;
  ctx.fillRect(x, y, w, h);
  if (!brick) return;
  ctx.imageSmoothingEnabled = true;
  const cols = Math.round(w / BRICK);
  const rows = Math.round(h / BRICK);
  for (let r = 0; r < rows; r++)
    for (let cx = 0; cx < cols; cx++)
      ctx.drawImage(brick, x + cx * BRICK, y + r * BRICK, BRICK, BRICK);
}

const FLYER_PULSE_HZ = 0.8;
const FLYER_BOB = 5;
const FLY_PX = 2;
const FLY_HI = "#f4a9ac";
const FLY_TOP = "#e5484d";
const FLY_MID = "#a3161d";
const FLY_DIM = "#7c1016";
const FLY_LOW = "#4a0c10";
const FLY_TONES = [FLY_LOW, FLY_DIM, FLY_MID, FLY_TOP, FLY_HI];
const FLY_SPARK = "#ffd3d3";
const FLY_BOLT = "#fff2f2";
const FLY_GLOW = "#ff2d2d";
const FLY_LOBES: [number, number, number][] = [
  [12, 15, 10],
  [23, 11, 12],
  [35, 15, 10],
  [23, 18, 11],
];

type FlyCell = { i: number; j: number; tone: number };
let flyCells: FlyCell[] | null = null;
function buildFlyCells(w: number, h: number): FlyCell[] {
  const inside = (rx: number, ry: number) => {
    for (const [lx, ly, r] of FLY_LOBES) {
      const dx = rx - lx;
      const dy = ry - ly;
      if (dx * dx + dy * dy <= r * r) return true;
    }
    return false;
  };
  const cells: FlyCell[] = [];
  const cols = Math.ceil(w / FLY_PX) + 2;
  const rows = Math.ceil(h / FLY_PX) + 2;
  for (let i = -1; i < cols; i++) {
    for (let j = -1; j < rows; j++) {
      const rx = i * FLY_PX + FLY_PX / 2;
      const ry = j * FLY_PX + FLY_PX / 2;
      if (!inside(rx, ry)) continue;
      const frac = ry / h;
      let tone = 2;
      if (!inside(rx, ry + FLY_PX * 2)) tone = 0;
      else if (frac > 0.62) tone = 1;
      else if (!inside(rx - FLY_PX * 2, ry - FLY_PX * 2)) tone = 4;
      else if (frac < 0.3) tone = 3;
      cells.push({ i, j, tone });
    }
  }
  return cells;
}

function drawErrorFlyer(ctx: CanvasRenderingContext2D, o: Obstacle, t: number) {
  const { x, w, h } = o;
  const seed = Math.floor((o.seed ?? 0) * 1024);
  const phase = t * FLYER_PULSE_HZ * TAU + (o.seed ?? 0) * TAU;
  const y = (o.y ?? 0) + Math.sin(phase) * FLYER_BOB;
  const glow = 0.5 + 0.5 * Math.sin(phase);

  const sv = Math.sin(phase * 2);
  const strike = sv > 0.55 ? (sv - 0.55) / 0.45 : 0;
  const strikeN = Math.floor(phase / Math.PI);
  const bx = x + w / 2 + (brickRnd(strikeN, seed) - 0.5) * 16;
  const fy = y + h * 0.7;

  ctx.save();
  ctx.shadowColor = FLY_GLOW;
  ctx.shadowBlur = 8 + glow * 10;
  ctx.fillStyle = FLY_MID;
  ctx.beginPath();
  for (const [lx, ly, r] of FLY_LOBES) ctx.arc(x + lx, y + ly, r, 0, TAU);
  ctx.fill();
  ctx.shadowBlur = 0;

  if (!flyCells) flyCells = buildFlyCells(w, h);
  for (const cell of flyCells) {
    const px = x + cell.i * FLY_PX;
    const py = y + cell.j * FLY_PX;
    let tone = cell.tone;
    if (strike > 0) {
      const dx = px + FLY_PX / 2 - bx;
      const dy = py + FLY_PX / 2 - fy;
      const rr = 6 + strike * 14;
      if (dx * dx + dy * dy < rr * rr) {
        const core = dx * dx + dy * dy < rr * rr * 0.25;
        tone = Math.min(
          4,
          tone + (core ? 2 : brickRnd(cell.i + strikeN, cell.j) < 0.6 ? 1 : 0),
        );
      }
    }
    let col = FLY_TONES[tone];
    if (brickRnd(cell.i, cell.j) < 0.16 && Math.sin(phase * 3 + cell.i) > 0.6)
      col = FLY_SPARK;
    ctx.fillStyle = col;
    ctx.fillRect(Math.round(px), Math.round(py), FLY_PX, FLY_PX);
  }

  if (strike > 0.15) {
    ctx.shadowColor = FLY_GLOW;
    ctx.shadowBlur = 6 + strike * 10;
    ctx.fillStyle = FLY_BOLT;
    ctx.beginPath();
    let lx = bx;
    const side = brickRnd(strikeN, 5) < 0.5 ? -1 : 1;
    for (let sIdx = 0; sIdx < 9; sIdx++) {
      const jag = brickRnd(strikeN + sIdx, seed);
      lx += jag < 0.33 ? -FLY_PX : jag > 0.66 ? FLY_PX : 0;
      const ly = y + h - 2 + sIdx * FLY_PX;
      const cw = sIdx < 3 ? FLY_PX * 2 : FLY_PX;
      ctx.rect(Math.round(lx), Math.round(ly), cw, FLY_PX);
      if (sIdx === 3 && brickRnd(strikeN, 7) > 0.3) {
        for (let bIdx = 1; bIdx <= 3; bIdx++)
          ctx.rect(
            Math.round(lx + side * bIdx * FLY_PX),
            Math.round(ly + bIdx * FLY_PX),
            FLY_PX,
            FLY_PX,
          );
      }
    }
    ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.shadowColor = FLY_GLOW;
  ctx.shadowBlur = 6;
  ctx.fillStyle = "#fff";
  ctx.font = "700 14px 'Space Mono', monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(o.label ?? "", x + w / 2, y + h / 2);
  ctx.restore();
}

const CRASH_T = 0.6;
function drawCrashLightning(
  ctx: CanvasRenderingContext2D,
  w: number,
  k: number,
  seed: number,
) {
  const fade = 1 - k;
  ctx.save();
  ctx.globalAlpha = k < 0.12 ? 0.75 : 0.3 * fade;
  ctx.fillStyle = k < 0.12 ? "#ffd7d7" : FLY_GLOW;
  ctx.fillRect(0, 0, w, H);

  ctx.globalAlpha = Math.min(1, fade * 2);
  ctx.shadowColor = FLY_GLOW;
  ctx.shadowBlur = 16;
  ctx.fillStyle = FLY_BOLT;
  const B = 6;
  const steps = Math.ceil(GROUND_Y / B);
  const grown = Math.ceil(steps * Math.min(1, k * 4));
  ctx.beginPath();
  for (let b = 0; b < 3; b++) {
    let lx = w * (0.2 + 0.3 * b) + (brickRnd(seed, b) - 0.5) * 80;
    for (let i = 0; i < grown; i++) {
      const jag = brickRnd(seed + b * 97 + i, b);
      lx += jag < 0.33 ? -B : jag > 0.66 ? B : 0;
      const cw = i < steps / 3 ? B * 2 : B;
      ctx.rect(Math.round(lx), i * B, cw, B);
    }
  }
  ctx.fill();
  ctx.restore();
}

const SHAKE_T = 0.45;
const SHAKE_AMP = 7;
function shakeOffset(age: number) {
  if (age >= SHAKE_T) return null;
  const k = (1 - age / SHAKE_T) * SHAKE_AMP;
  return { x: Math.sin(age * 90) * k, y: Math.cos(age * 73) * k };
}

const COIN_SRC = "/coin.png";
const BRICK_SRC = "/brick.png";
const COIN_CELL = 16;
const COIN_FRAMES = 12;
const COIN_FPS = 14;
const COIN_SIZE = 28;
function drawCoin(
  ctx: CanvasRenderingContext2D,
  coin: HTMLImageElement | null,
  x: number,
  y: number,
  t: number,
) {
  if (!coin) return;
  const frame = Math.floor(t * COIN_FPS) % COIN_FRAMES;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(
    coin,
    frame * COIN_CELL,
    0,
    COIN_CELL,
    COIN_CELL,
    x - COIN_SIZE / 2,
    y - COIN_SIZE / 2,
    COIN_SIZE,
    COIN_SIZE,
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  s: State,
  c: Colors,
  best: number,
  sheet: HTMLImageElement | null,
  coin: HTMLImageElement | null,
  brick: HTMLImageElement | null,
  anim: HeroAnim | null,
) {
  ctx.fillStyle = c.bg;
  ctx.fillRect(-16, -16, s.w + 32, H + 32);

  drawClouds(ctx, s, c);
  drawGround(ctx, s, c);

  for (const item of s.coins) {
    if (item.taken) continue;
    drawCoin(ctx, coin, item.x, item.y, s.t);
  }

  for (const o of s.obstacles) {
    if (o.y !== undefined) drawErrorFlyer(ctx, o, s.t);
    else drawBrickWall(ctx, brick, o.x, GROUND_Y - o.h, o.w, o.h);
  }

  drawHero(ctx, sheet, s, anim);

  ctx.font = "700 22px 'Space Mono', monospace";
  ctx.textBaseline = "top";
  ctx.fillStyle = c.ink;
  ctx.textAlign = "left";
  ctx.fillText(pad(score(s)), 16, 14);
  if (best > 0) {
    ctx.fillStyle = c.sec;
    ctx.textAlign = "right";
    ctx.fillText("BEST " + pad(best), s.w - 16, 14);
  }

  const trackW = 240;
  const x0 = (s.w - trackW) / 2;
  const segH = 12;
  const segY = 24;
  const danger = s.usage > 0.85;
  const usage = Math.max(0, Math.min(1, s.usage));
  ctx.font = "700 11px 'Space Mono', monospace";
  ctx.fillStyle = danger ? DANGER : c.sec;
  ctx.textAlign = "left";
  ctx.fillText("TOKEN USAGE", x0, 8);
  ctx.textAlign = "right";
  ctx.fillText(fmtTokens(s.distance), x0 + trackW, 8);

  const segN = 28;
  const gap = 2;
  const segW = trackW / segN;
  const filled = Math.round(usage * segN);
  for (let i = 0; i < segN; i++) {
    const on = i < filled;
    ctx.fillStyle = on ? (danger ? DANGER : c.claude) : c.sec;
    ctx.globalAlpha = on ? 1 : 0.25;
    ctx.fillRect(x0 + i * segW, segY, segW - gap, segH);
  }
  ctx.globalAlpha = 1;
}

const OBSTACLE_DEATHS = [
  "Claude found the root cause. It was the wall, still in production.",
  "You accepted the diff without reading it. The diff added a wall.",
  "Auto-accept was on. So was auto-impact.",
  "Plan mode had a five-step jump strategy. Step six was the wall.",
  "TodoWrite: [ ] jump the wall. Still unchecked.",
  "/clear cleared the chat. It did not clear the collision box.",
  "CLAUDE.md said “avoid obstacles.” Nobody loaded the file.",
  "A PreToolUse hook blocked your jump as an unsafe operation.",
  "You spawned a subagent to jump. It returned a summary.",
  "Claude read 400 files and missed the wall in the first one.",
  "“All tests pass!” — because no one tested jumping.",
  "Claude fixed the failing test by deleting the assertion.",
  "You asked for a small refactor. Claude moved the wall into a shared helper.",
  "The code review caught a typo. The wall caught everything else.",
  "Claude grepped for “wall” five times. It was in the first result.",
  "You hit Esc to interrupt. Physics declined.",
  "“This should be a quick fix,” you said, seconds before impact.",
  "The bug was one pixel wide. Claude rewrote the renderer.",
  "You told Claude “just make it work.” It made a wall.",
  "The wall passed CI. You did not.",
  "Claude suggested a different approach. Same jump, new confidence.",
  "You updated CLAUDE.md mid-run and forgot to run.",
  "The TODO said “handle wall later.” Later arrived at 720 px/sec.",
  "Claude hallucinated jumpOverWall(). TypeScript was not impressed.",
  "You asked for fewer questions. The wall asked none.",
  "The implementation matched the plan. The plan did not mention gravity.",
  "Your branch was up to date. Your reaction time was not.",
  "Claude renamed the wall to ObstacleService. You still hit it.",
  "The fix worked locally, where the wall had not spawned yet.",
  "You reviewed the generated code. You forgot to review the road.",
];
const TOKEN_DEATHS = [
  "You typed “ultrathink” for a one-line typo fix.",
  "Auto-compact summarized away the part where you landed.",
  "The context window filled with three copies of the same file.",
  "You asked for a tiny refactor and pasted the whole monorepo.",
  "Five parallel Claude sessions later, one shared limit remained.",
  "Your CLAUDE.md was 8,000 tokens. It loaded every single time.",
  "The MCP server returned 40k tokens of schema and no answer.",
  "You spent the last tokens explaining why you needed more tokens.",
  "Weekly limit exhausted. The walls won by forfeit.",
  "Usage limit reached — the only wall you cannot jump.",
  "You upgraded to Max. The prompt upgraded too.",
  "Context full. The wall is now “background information.”",
  "Cache miss on your last hope.",
  "You /compact-ed and still ran dry.",
  "You burned the budget asking Claude to name the budget variable.",
  "Every subagent had notes. Every note had tokens.",
  "The usage bar filled. Life imitates the HUD.",
  "Ran out mid-sentence. Cla—",
  "You asked Claude to “just refactor everything.” It did, expensively.",
  "The limit resets later. The wall arrived now.",
  "You pasted the stack trace, the logs, and your entire feelings folder.",
  "Out of tokens. The final answer is left as an exercise.",
  "You spent it all on one enormous prompt and one tiny mistake.",
  "The model remembered the repo. It forgot your remaining quota.",
  "Your session needed a smaller task. You gave it a rewrite.",
  "The context was concise until the dependency tree joined.",
  "You hit the token limit AND the wall. Efficient.",
  "The last token was used to say “almost done.”",
  "Max plan energy, free plan pacing.",
  "Compaction helped. The budget did not.",
];
const FLYER_DEATHS = [
  "500 Internal Server Error. External runner problem.",
  "429 Too Many Requests. One request was “please do not die.”",
  "503 Service Unavailable. So was your jump.",
  "529 Overloaded. Same, honestly.",
  "You retried the jump. The error retried harder.",
  "Exponential backoff delayed the pain, not the impact.",
  "The stack trace pointed directly at your timing.",
  "Claude suggested retrying with a smaller prompt. The 500 disagreed.",
  "The API returned malformed JSON and a perfectly formed collision.",
  "You caught the exception. The exception caught you back.",
  "The request timed out. The obstacle did not.",
  "The status page said operational. Your run was not.",
];
const pickDeath = (s: State) => {
  const pool =
    s.usage >= 1
      ? TOKEN_DEATHS
      : s.killedBy === "flyer"
        ? FLYER_DEATHS
        : OBSTACLE_DEATHS;
  return pool[Math.floor(Math.random() * pool.length)];
};

function Game() {
  const { board } = Route.useLoaderData();
  const router = useRouter();
  const submit = useServerFn(submitScore);
  const rename = useServerFn(renameScore);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tapRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<State>(createState());
  const jumpRef = useRef(false);
  const duckRef = useRef(false);
  const dropRef = useRef(false);
  const sheetRef = useRef<HTMLImageElement | null>(null);
  const coinRef = useRef<HTMLImageElement | null>(null);
  const brickRef = useRef<HTMLImageElement | null>(null);
  const crashRef = useRef<{ kind: "wall" | "flyer"; at: number; seed: number } | null>(null);
  const appearAtRef = useRef<number | null>(null);
  const deathAtRef = useRef<number | null>(null);
  const restartReadyAtRef = useRef(0);
  const restartUnlockTimerRef = useRef<number | null>(null);
  const spawningRef = useRef(false);
  const bestRef = useRef(0);
  const colorsRef = useRef<Colors | null>(null);
  const canvasWidthRef = useRef<number | null>(null);

  const [nickname, setNickname] = useState("");
  const nickRef = useRef("");
  const committedNickRef = useRef("");
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const routerRef = useRef(router);
  routerRef.current = router;

  const [fieldW, setFieldW] = useState(W);
  useEffect(() => {
    const measure = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const css = getComputedStyle(canvas);
      const borderX =
        parseFloat(css.borderLeftWidth || "0") +
        parseFloat(css.borderRightWidth || "0");
      const dw = rect.width > 0 ? rect.width - borderX : canvas.clientWidth;
      if (!dw) return;
      canvasWidthRef.current = dw;
      const w = Math.max(560, Math.min(W, Math.round(dw * 1.7)));
      if (stateRef.current.w !== w) setFieldW(w);
      stateRef.current.w = w;
    };
    measure();
    const ro =
      typeof ResizeObserver !== "undefined" && canvasRef.current
        ? new ResizeObserver(measure)
        : null;
    if (canvasRef.current) ro?.observe(canvasRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    bestRef.current = Number(localStorage.getItem(BEST_KEY)) || 0;
    let savedNick = localStorage.getItem(NICK_KEY);
    if (!savedNick) {
      savedNick = `runner-${Math.random().toString(36).slice(2, 7)}`;
      localStorage.setItem(NICK_KEY, savedNick);
    }
    setNickname(savedNick);
    nickRef.current = savedNick;
    committedNickRef.current = savedNick;
    setIsTouch(window.matchMedia("(pointer: coarse)").matches);
    colorsRef.current = readColors();
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      colorsRef.current = readColors();
    };
    scheme.addEventListener("change", onScheme);
    const img = new Image();
    img.onload = () => {
      sheetRef.current = img;
    };
    img.src = SHEET_SRC;
    const coin = new Image();
    coin.onload = () => {
      coinRef.current = coin;
    };
    coin.src = COIN_SRC;
    const brick = new Image();
    brick.onload = () => {
      brickRef.current = brick;
    };
    brick.src = BRICK_SRC;
    return () => {
      img.onload = null;
      coin.onload = null;
      brick.onload = null;
      scheme.removeEventListener("change", onScheme);
    };
  }, []);
  const [status, setStatus] = useState<Status>("ready");
  const [outOfTokens, setOutOfTokens] = useState(false);
  const [deathLine, setDeathLine] = useState("");
  const [restartLocked, setRestartLocked] = useState(false);
  const [isTouch, setIsTouch] = useState(false);

  const begin = useCallback(() => {
    if (stateRef.current.status === "dead") {
      if (performance.now() < restartReadyAtRef.current) return;
      setOutOfTokens(false);
      if (restartUnlockTimerRef.current !== null) {
        window.clearTimeout(restartUnlockTimerRef.current);
        restartUnlockTimerRef.current = null;
      }
      setRestartLocked(false);
      Object.assign(stateRef.current, createState(), { w: stateRef.current.w });
      spawningRef.current = true;
      appearAtRef.current = null;
    } else {
      setOutOfTokens(false);
      start(stateRef.current);
    }
    setStatus("playing");
  }, []);

  const onJump = useCallback(() => {
    if (spawningRef.current) return;
    if (stateRef.current.status === "playing") jumpRef.current = true;
    else begin();
  }, [begin]);

  const onTap = useCallback(() => {
    if (spawningRef.current) return;
    const s = stateRef.current;
    if (s.status !== "playing") begin();
    else if (s.grounded) jumpRef.current = true;
    else dropRef.current = true;
  }, [begin]);

  useEffect(() => {
    const isTyping = (e: Event) => {
      const el = e.target as HTMLElement | null;
      return (
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable)
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") {
        e.preventDefault();
        if (stateRef.current.status !== "playing" && e.repeat) return;
        onJump();
      } else if (e.code === "ArrowDown" || e.code === "KeyS") {
        e.preventDefault();
        duckRef.current = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (e.code === "ArrowDown" || e.code === "KeyS") duckRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [onJump]);

  useEffect(() => {
    return () => {
      if (restartUnlockTimerRef.current !== null) {
        window.clearTimeout(restartUnlockTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = tapRef.current;
    if (!el) return;
    const onTouch = () => onTap();
    el.addEventListener("touchstart", onTouch, { passive: true });
    return () => el.removeEventListener("touchstart", onTouch);
  }, [onTap]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !ctx) return;
    let raf = 0;
    let last = performance.now();
    let handledDeath = false;
    let refreshDt = 1 / 60;
    let refreshCandidate = refreshDt;
    let refreshCandidateFrames = 0;

    const REFRESH_RATES = [1 / 240, 1 / 144, 1 / 120, 1 / 90, 1 / 75, 1 / 60];
    const SNAP_TOLERANCE = 0.0028;
    const SWITCH_TOLERANCE = 0.0012;
    const SWITCH_AFTER_FRAMES = 12;
    const nearestRefreshDt = (elapsed: number): number => {
      let best = REFRESH_RATES[0];
      let bestDiff = Math.abs(elapsed - best);
      for (const rate of REFRESH_RATES.slice(1)) {
        const diff = Math.abs(elapsed - rate);
        if (diff < bestDiff) {
          best = rate;
          bestDiff = diff;
        }
      }
      return best;
    };
    const getFrameDt = (elapsed: number): number => {
      if (elapsed <= 0) return refreshDt;
      if (Math.abs(elapsed - refreshDt) <= SNAP_TOLERANCE) return refreshDt;

      const nearest = nearestRefreshDt(elapsed);
      if (Math.abs(elapsed - nearest) <= SWITCH_TOLERANCE) {
        if (nearest === refreshCandidate) refreshCandidateFrames++;
        else {
          refreshCandidate = nearest;
          refreshCandidateFrames = 1;
        }
        if (refreshCandidateFrames >= SWITCH_AFTER_FRAMES) refreshDt = nearest;
        return nearest;
      }

      refreshCandidateFrames = 0;
      const missedFrames = Math.round(elapsed / refreshDt);
      if (
        missedFrames > 1 &&
        Math.abs(elapsed - missedFrames * refreshDt) <= SNAP_TOLERANCE
      ) {
        return missedFrames * refreshDt;
      }

      return Math.max(elapsed, 0.001);
    };
    const loop = (now: number) => {
      const s = stateRef.current;
      const elapsed = (now - last) / 1000;
      last = now;
      const frameDt = getFrameDt(elapsed);

      if (s.status === "playing") {
        appearAtRef.current = null;
        deathAtRef.current = null;
        const jump = jumpRef.current;
        jumpRef.current = false;
        const next = step(s, frameDt, jump, duckRef.current || dropRef.current);
        if (next.grounded) dropRef.current = false;
        const alive = next.status === "playing";

        if (!alive && !handledDeath) {
          handledDeath = true;
          deathAtRef.current = now;
          if (s.killedBy === "wall" || s.killedBy === "flyer")
            crashRef.current = {
              kind: s.killedBy,
              at: now,
              seed: Math.floor(Math.random() * 1024),
            };
          const sc = score(s);
          restartReadyAtRef.current = now + DEATH_RESTART_LOCK_MS;
          setRestartLocked(true);
          if (restartUnlockTimerRef.current !== null) {
            window.clearTimeout(restartUnlockTimerRef.current);
          }
          restartUnlockTimerRef.current = window.setTimeout(() => {
            restartUnlockTimerRef.current = null;
            setRestartLocked(false);
          }, DEATH_RESTART_LOCK_MS);
          setOutOfTokens(s.usage >= 1);
          setDeathLine(pickDeath(s));
          setStatus("dead");
          if (sc > bestRef.current) {
            bestRef.current = sc;
            localStorage.setItem(BEST_KEY, String(sc));
            committedNickRef.current = nickRef.current;
            submitRef
              .current({ data: { nickname: nickRef.current, score: sc } })
              .then(() => routerRef.current.invalidate())
              .catch(() => {});
          }
        }
      } else {
        if (spawningRef.current) {
          if (appearAtRef.current === null) appearAtRef.current = now;
          if ((now - appearAtRef.current) / 1000 >= APPEAR_FRAMES / APPEAR_FPS) {
            spawningRef.current = false;
            handledDeath = false;
            appearAtRef.current = null;
            start(s);
          }
        } else if (s.status === "ready" && appearAtRef.current === null) {
          appearAtRef.current = now;
        }
      }

      let anim: HeroAnim | null = null;
      if (appearAtRef.current !== null && s.status !== "playing") {
        const f = Math.min(
          APPEAR_FRAMES - 1,
          Math.floor(((now - appearAtRef.current) / 1000) * APPEAR_FPS),
        );
        anim = { row: APPEAR_ROW, frame: f, y: GROUND_Y - HERO_H };
      } else if (s.status === "dead" && deathAtRef.current !== null) {
        const f = Math.min(
          DEATH_FRAMES - 1,
          Math.floor(((now - deathAtRef.current) / 1000) * DEATH_FPS),
        );
        anim = { row: DEATH_ROW, frame: f, y: s.y };
      }
      const dpr = window.devicePixelRatio || 1;
      const clientW = canvasWidthRef.current || canvas.clientWidth || s.w;
      const bw = Math.max(1, Math.round(clientW * dpr));
      const scale = bw / s.w || 1;
      const bh = Math.max(1, Math.round(H * scale));
      const resized = canvas.width !== bw || canvas.height !== bh;
      if (resized) {
        canvas.width = bw;
        canvas.height = bh;
      }
      const crash = crashRef.current;
      const shake =
        crash?.kind === "wall" ? shakeOffset((now - crash.at) / 1000) : null;
      ctx.setTransform(
        scale,
        0,
        0,
        scale,
        (shake?.x ?? 0) * scale,
        (shake?.y ?? 0) * scale,
      );
      draw(
        ctx,
        s,
        colorsRef.current ?? readColors(),
        bestRef.current,
        sheetRef.current,
        coinRef.current,
        brickRef.current,
        anim,
      );
      if (crash?.kind === "flyer") {
        const k = (now - crash.at) / 1000 / CRASH_T;
        if (k < 1) drawCrashLightning(ctx, s.w, k, crash.seed);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <main className="min-h-dvh grid place-items-start p-4 sm:p-8">
      <div className="w-full space-y-8">
        <div className="flex justify-end">
          <ClaudeStatus />
        </div>
        <div
          ref={tapRef}
          className="relative select-none touch-none cursor-pointer"
          style={{ WebkitTapHighlightColor: "transparent" }}
          onPointerDown={(e) => {
            if (e.pointerType !== "mouse") return;
            onTap();
          }}
        >
          <canvas
            ref={canvasRef}
            className="w-full h-auto rounded-xl border border-[var(--nd-border)]"
            style={{ aspectRatio: `${fieldW} / ${H}` }}
          />

          {status !== "playing" && (
            <div
              className="absolute inset-0 grid place-items-center text-center px-4 rounded-xl"
              style={
                status === "dead"
                  ? {
                      background:
                        "color-mix(in srgb, var(--nd-bg) 68%, transparent)",
                      backdropFilter: "blur(3px)",
                      WebkitBackdropFilter: "blur(3px)",
                    }
                  : undefined
              }
            >
              <div className="space-y-4">
                {status === "ready" ? (
                  <div className="space-y-3">
                    <div className="nd-display text-3xl sm:text-6xl leading-tight uppercase">
                      Run, Claude! Run!
                    </div>
                    <p className="text-base sm:text-xl text-[var(--nd-secondary)]">
                      {isTouch ? (
                        "Tap to run"
                      ) : (
                        <>
                          Press{" "}
                          <span className="nd-mono text-[var(--nd-display)]">
                            SPACE
                          </span>{" "}
                          to run
                        </>
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <div className="nd-display text-3xl sm:text-7xl">
                        {outOfTokens ? "OUT OF TOKENS" : "GAME OVER"}
                      </div>
                      <p className="text-lg sm:text-2xl text-[var(--nd-secondary)] max-w-2xl mx-auto text-balance">
                        {deathLine}
                      </p>
                    </div>
                    <p className="text-base sm:text-xl text-[var(--nd-secondary)]">
                      {restartLocked ? (
                        "Restart available in 1s"
                      ) : isTouch ? (
                        "Tap to run again"
                      ) : (
                        <>
                          Press{" "}
                          <span className="nd-mono text-[var(--nd-display)]">
                            SPACE
                          </span>{" "}
                          to run again
                        </>
                      )}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <hr className="border-0 border-t border-[var(--nd-border)]" />

        <div className="grid gap-8 lg:grid-cols-2 lg:items-start">
          <section className="w-full">
          <div className="flex items-center justify-between gap-3 mb-5">
            <div>
              <h2 className="nd-display text-xl sm:text-2xl">LEADERBOARD</h2>
              <div className="nd-label mt-2">global top 20</div>
            </div>
            <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-2.5">
              <label htmlFor="nick" className="nd-label">
                you are
              </label>
              <input
                id="nick"
                value={nickname}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  setNickname(v);
                  nickRef.current = v;
                  localStorage.setItem(NICK_KEY, v);
                }}
                onBlur={() => {
                  const to = nickRef.current;
                  const from = committedNickRef.current;
                  if (from === to) return;
                  committedNickRef.current = to;
                  rename({ data: { from, to } })
                    .then(() => router.invalidate())
                    .catch(() => {});
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                maxLength={20}
                placeholder="anon"
                className="nd-mono text-sm text-right bg-transparent border-b border-[var(--nd-border-visible)] focus:border-[var(--nd-display)] outline-none px-2 py-1 w-44 text-[var(--nd-primary)] placeholder:text-[var(--nd-secondary)]"
              />
            </div>
          </div>
          {board.length === 0 ? (
            <p className="nd-label text-center">no scores yet — be the first</p>
          ) : (
            <ol className="space-y-1.5 w-full">
              {board.map((r, i) => {
                const isMe = !!nickname && r.nickname === nickname;
                return (
                  <li
                    key={`${r.nickname}-${i}`}
                    className="flex items-center gap-3 rounded-md px-3 py-1.5 border border-[var(--nd-border)]"
                    style={
                      isMe
                        ? { background: "var(--nd-surface-raised)" }
                        : undefined
                    }
                  >
                    <span className="nd-mono text-xs text-left text-[var(--nd-secondary)]">
                      {i + 1}
                    </span>
                    <span className="flex-1 min-w-0 truncate text-sm text-[var(--nd-primary)]">
                      {r.nickname}
                      {isMe && (
                        <span className="nd-label ml-2 !text-[var(--nd-accent)]">
                          you
                        </span>
                      )}
                    </span>
                    <span className="nd-mono text-sm text-[var(--nd-display)]">
                      {pad(r.best)}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          </section>

          <hr className="border-0 border-t border-[var(--nd-border)] lg:hidden" />

          <section className="w-full">
            <div className="mb-5">
              <h2 className="nd-display text-xl sm:text-2xl">HOW TO PLAY</h2>
              <div className="nd-label mt-2">the manual</div>
            </div>
            <dl className="space-y-4">
              <div>
                <dt className="nd-mono text-sm text-[var(--nd-display)] mb-1">
                  Jump the walls
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  {isTouch ? (
                    <>
                      Tap to jump, tap again mid-air to drop fast. Clip a brick
                      wall and the run's over.
                    </>
                  ) : (
                    <>
                      <span className="nd-mono text-[var(--nd-display)]">
                        SPACE
                      </span>{" "}
                      to jump,{" "}
                      <span className="nd-mono text-[var(--nd-display)]">↓</span>{" "}
                      /{" "}
                      <span className="nd-mono text-[var(--nd-display)]">S</span>{" "}
                      to drop fast. Clip a brick wall and the run's over.
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt className="nd-mono text-sm text-[var(--nd-display)] mb-1">
                  Dodge the errors
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  Flying{" "}
                  <span className="nd-mono text-[var(--nd-display)]">500</span>{" "}
                  and{" "}
                  <span className="nd-mono text-[var(--nd-display)]">429</span>{" "}
                  errors float low across your path — jump them like walls.
                </dd>
              </div>
              <div>
                <dt className="nd-mono text-sm text-[var(--nd-display)] mb-1">
                  Grab the coins
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  The spinning gold coins reset your token usage. Don't skip
                  them.
                </dd>
              </div>
              <div>
                <dt className="nd-mono text-sm text-[var(--nd-display)] mb-1">
                  Watch your tokens
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  The meter up top fills as you run. Max it out and you're
                  out — grab a coin before it turns red.
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </main>
  );
}
