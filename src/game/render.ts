// Canvas renderer: draws one frame of a runner State. It never changes the state.
import {
  score,
  AV_X,
  BASE_SPEED,
  BRICK,
  GROUND_Y,
  H,
  HERO_H,
  HERO_W,
  JUMP_V,
  MAX_SPEED,
  type Obstacle,
  type State,
} from "./runner";

// The images are small pixel art drawn at fractional sizes (1.75× and up).
// Smoothing the originals blurs every edge, and turning smoothing off makes the
// pixels uneven. So each image is enlarged once at load with hard edges, and
// smoothing the enlarged copy only softens the last device pixel of an edge.
// ponytail: 4 covers a 2× screen (3.5×); raise it if denser screens look soft.
const ART_SCALE = 4;
export function enlargeArt(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth * ART_SCALE;
  c.height = img.naturalHeight * ART_SCALE;
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// Hero sprite sheet (public/spritesheet.png): a 32×32 grid of front-facing
// frames, one animation per row. We blit whole cells and anchor them so the
// creature's ground-contact row lands on the hero's feet and its 24px-wide body
// fills HERO_W — which maps the resting/run pose exactly onto the collision box,
// while taller jump frames stretch upward beyond it (squash & stretch).
export const SHEET_SRC = "/spritesheet.png";
const CELL = 32;
const RUN_ROW = 8; // row 9: 16-frame run cycle
const RUN_FRAMES = 16;
const JUMP_ROW = 5; // row 6: 20-frame jump (launch → apex → land)
const JUMP_FRAMES = 20;
export const APPEAR_ROW = 1; // row 2: 20-frame spawn — particles → forming → resting pose
export const APPEAR_FRAMES = 20;
export const APPEAR_FPS = 18; // one-shot cadence; holds on the last (resting) frame
export const DEATH_ROW = 7; // 3rd row from bottom: 16-frame death — dissolves into particles
export const DEATH_FRAMES = 16;
export const DEATH_FPS = 18; // one-shot cadence; holds on the last frame
const SPRITE_SCALE = HERO_W / 24; // 24px = the run creature's body width in-cell
const CELL_INSET = 4; // creature's left/top-ish inset within its 32px cell
const CELL_BASELINE = 27; // the cell row the creature stands on

// A forced sprite pose (appear/death), overriding the default run/jump frame.
export type HeroAnim = { row: number; frame: number; y: number };

export type Colors = {
  bg: string;
  ink: string;
  sec: string;
  border: string;
  accent: string;
  claude: string;
};

export function readColors(): Colors {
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

export function pad(n: number) {
  return String(n).padStart(6, "0");
}

// Cosmetic running token counter: climbs with distance, never resets. ~1 token
// per px travelled reads like a real session's usage ticking up.
function fmtTokens(n: number) {
  return (n / 1000).toFixed(1) + "K";
}

// Hero sprite. An `anim` override forces a specific pose (spawn appear / death).
// Otherwise: grounded cycles the run row by distance (cadence tracks speed);
// airborne plays the jump row across the arc, keyed off vertical velocity
// (takeoff → apex → land). Whole cells are blitted, anchored so the body sits
// on the collision box.
function drawHero(
  ctx: CanvasRenderingContext2D,
  sheet: HTMLCanvasElement | null,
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
    // Smooth speed-proportional FPS cadence (14 to 24 FPS) so run sprite poses
    // advance smoothly frame-by-frame without skipping frames or hitching.
    const runFps = 14 + ((s.speed - BASE_SPEED) / (MAX_SPEED - BASE_SPEED)) * 10;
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
    frame * CELL * ART_SCALE,
    row * CELL * ART_SCALE,
    CELL * ART_SCALE,
    CELL * ART_SCALE,
    AV_X - CELL_INSET * SPRITE_SCALE,
    heroY + HERO_H - CELL_BASELINE * SPRITE_SCALE,
    size,
    size,
  );
}

// Background clouds drift by at a fraction of the ground speed (parallax).
// Positions derive from distance, so no state is needed — a fixed set repeats
// across a wide tile. Pixel line-art: each cloud is a hollow outline drawn as
// squares in one theme grey (hazed for depth), so it reads in light and dark.
const TAU = Math.PI * 2;
const CLOUD_TILE = 1700;
const CLOUD_PX = 2.4; // base square size (scaled per cloud & layer)
// Cloud bitmaps: a '2'-filled silhouette (opaque bg, so a nearer cloud occludes
// those behind it), space = air. drawCloudSprite auto-outlines every air-facing
// edge, so the shape is just the blob — no hand-traced border needed. Fluffy
// cumulus: bumpy tops and scalloped bottoms. Big, small puff, wide, tall.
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
// x = tile position, y = sky height, s = size scale, shape = index into SHAPES.
const CLOUDS = [
  { x: 140, y: 90, s: 1.1, shape: 0 },
  { x: 520, y: 150, s: 0.8, shape: 1 },
  { x: 820, y: 70, s: 1.4, shape: 2 },
  { x: 1180, y: 120, s: 0.95, shape: 3 },
  { x: 1520, y: 100, s: 0.7, shape: 1 },
];

// Parallax cloud layers, far → near. Slower + smaller reads as farther; `haze`
// blends the tones toward the background (aerial perspective) so distant layers
// recede — all still fully opaque. yShift: far clouds sit higher in the sky.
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

// The outline grey: secondary color hazed toward the background for depth.
function cloudLine(c: Colors, haze: number): string {
  return rgbStr(mixRgb(hexToRgb(c.sec), hexToRgb(c.bg), haze));
}

// Blit one cloud at (ox, oy) with px-sized cells: first the opaque body (every
// solid cell in bg, so a nearer cloud occludes those behind it), then a thin
// outline — CLOUD_LINE_W-thick strips along each cell edge that faces air, so a
// chunky near-cloud cell reads as the ground's 2px stroke instead of a fat
// border. Where a cell is already ≤ CLOUD_LINE_W (far, small clouds) the strips
// meet and it stays a full cell, same as before. Cell edges snap to whole
// *device* pixels (edge*scale integer) — otherwise adjacent squares meet on a
// fractional pixel, the canvas anti-aliases both sides, and the seam reads as a grid.
const CLOUD_LINE_W = 2; // logical units, matches drawGround's lineWidth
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

  ctx.fillStyle = fill; // opaque body
  for (let r = 0; r < rows.length; r++) {
    const y0 = edge(oy, r);
    const yh = edge(oy, r + 1) - y0;
    for (let col = 0; col < rows[r].length; col++) {
      if (!solid(r, col)) continue;
      const x0 = edge(ox, col);
      ctx.fillRect(x0, y0, edge(ox, col + 1) - x0, yh);
    }
  }

  ctx.fillStyle = line; // thin outline along air-facing cell edges
  for (let r = 0; r < rows.length; r++) {
    const y0 = edge(oy, r);
    const y1 = edge(oy, r + 1);
    const lh = Math.min(snap(y0 + CLOUD_LINE_W) - y0, y1 - y0);
    for (let col = 0; col < rows[r].length; col++) {
      if (!solid(r, col)) continue;
      const x0 = edge(ox, col);
      const x1 = edge(ox, col + 1);
      const lw = Math.min(snap(x0 + CLOUD_LINE_W) - x0, x1 - x0);
      if (!solid(r - 1, col)) ctx.fillRect(x0, y0, x1 - x0, lh); // top
      if (!solid(r + 1, col)) ctx.fillRect(x0, y1 - lh, x1 - x0, lh); // bottom
      if (!solid(r, col - 1)) ctx.fillRect(x0, y0, lw, y1 - y0); // left
      if (!solid(r, col + 1)) ctx.fillRect(x1 - lw, y0, lw, y1 - y0); // right
    }
  }
}

// Baked cloud sprites. A cloud is a static bitmap that only scrolls, but
// drawCloudSprite paints it cell-by-cell — ~10k fillRects per frame across the
// three layers, the single biggest draw cost. Bake each (shape, size, color,
// device-scale) combo into an offscreen canvas once and blit it; theme flips
// and resizes just bake fresh entries. Cleared if it ever outgrows the ~15
// live combos so a flappy DPR can't leak canvases.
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
  const snap = (v: number) => Math.round(v * scale) / scale; // device-pixel align, like the bake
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
  for (const layer of CLOUD_LAYERS) drawCloudLayer(ctx, s, c, layer); // far → near
}

// Dino-style ground: the line (with occasional little hills) plus scattered
// pebble-dashes below it, all scrolling with the ground. Deterministic scatter
// so the field is stable across reloads.
const PEBBLE_TILE = 1280; // fixed decoration tile (independent of field width)
const PEBBLES = scatterPebbles(52, PEBBLE_TILE, 1337);
// Trapezoid bumps in the ground line. Sorted by x so the ground polyline runs
// strictly left→right when we thread them in.
const BUMPS = scatterBumps(4, PEBBLE_TILE, 4242);

function scatterPebbles(count: number, tile: number, seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return Array.from({ length: count }, () => ({
    x: rnd() * tile,
    dy: 5 + rnd() * 16, // px below the ground line
    w: 3 + rnd() * 7,
    h: 1 + Math.round(rnd() * 2),
  }));
}

function scatterBumps(count: number, tile: number, seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const GAP = 220; // clear flat ground required between (and around) hills
  const all = Array.from({ length: count }, () => {
    const w = 14 + rnd() * 44; // plateau width
    const rise = 4 + Math.round(rnd() * 6); // ramp run on each side
    return { x: rnd() * tile, w, h: 3 + Math.round(rnd() * 5), rise };
  }).sort((a, b) => a.x - b.x);
  // Greedily drop any hill that starts before the previous one's footprint + GAP
  // clears — so hills never touch. The wrap guard keeps the last hill from
  // colliding with the first one's copy in the next tile.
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
      ctx.lineTo(bx, GROUND_Y); // hug the baseline up to the hill…
      ctx.lineTo(bx + b.rise, GROUND_Y - b.h);
      ctx.lineTo(bx + b.rise + b.w, GROUND_Y - b.h);
      ctx.lineTo(bx + b.rise * 2 + b.w, GROUND_Y); // …and back down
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

// Stable hash of two ints → [0,1). Deterministic so procedural texture doesn't
// flicker frame-to-frame (used by the flyer's pixel shimmer + lightning jitter).
function brickRnd(a: number, b: number) {
  let s = ((a * 73856093) ^ (b * 19349663)) >>> 0;
  s = (s ^ (s >>> 13)) >>> 0;
  return (s % 1024) / 1024;
}

const DANGER = "#e5484d"; // danger-red, for the near-limit token meter

// A brick wall — the stone tile (public/brick.png, 16px) tiled across the exact
// hitbox in whole bricks (w and h are multiples of BRICK from runner.ts, so no
// brick is clipped in half). A dark mortar backing fills the tile's rounded-corner
// gaps so the wall reads solid in both light and dark. Drawn to (x, y, w, h) — the
// hitbox — so what you see is what you jump.
const WALL_MORTAR = "#20242c"; // fixed dark backing behind the bricks
function drawBrickWall(
  ctx: CanvasRenderingContext2D,
  brick: HTMLCanvasElement | null,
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

// A flying HTTP error — a pixelated storm cloud that shines red and throws
// lightning, with the status code glowing at its heart. It bobs on a sine
// (visual only) while a red bloom pulses and a bolt strobes from its base on
// the beat; phase is offset by the flyer's spawn seed so they don't lockstep.
// Fixed storm-red palette so it reads the same in light/dark, like the bricks.
const FLYER_PULSE_HZ = 0.8; // glow/lightning pulses per second
const FLYER_BOB = 5; // px of vertical bob
const FLY_PX = 2; // pixel-art cell size
const FLY_HI = "#f4a9ac"; // lit rim
const FLY_TOP = "#e5484d"; // sunlit crown
const FLY_MID = "#a3161d"; // storm body
const FLY_DIM = "#7c1016"; // lower body
const FLY_LOW = "#4a0c10"; // shadowed underside
// Dark → light tone ladder; the lightning flash lifts cells up this ladder.
const FLY_TONES = [FLY_LOW, FLY_DIM, FLY_MID, FLY_TOP, FLY_HI];
const FLY_SPARK = "#ffd3d3"; // shimmer specks ("shining")
const FLY_BOLT = "#fff2f2"; // lightning core
const FLY_GLOW = "#ff2d2d"; // red bloom + bolt halo
// Cloud lobes (cx,cy,r) relative to the box top-left. ponytail: tuned to the
// fixed FLYER_W×FLYER_H (46×26); retune these if that box changes.
const FLY_LOBES: [number, number, number][] = [
  [12, 15, 10],
  [23, 11, 12],
  [35, 15, 10],
  [23, 18, 11],
];

// Flyer cell map, built once (the lobes and the 46×26 box are fixed): which
// FLY_PX cells are cloud, and their base shading — light from the top-left, a
// cell whose up-left neighbourhood is air catches the light, one whose
// underside is air falls into shadow, so shading follows the lobe curves.
// Precomputing it leaves the per-frame loop as just strike/shimmer overrides
// and fillRects instead of ~1.5k lobe distance checks per flyer per frame.
type FlyCell = { i: number; j: number; tone: number };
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
      const rx = i * FLY_PX + FLY_PX / 2; // cell centre, box-relative
      const ry = j * FLY_PX + FLY_PX / 2;
      if (!inside(rx, ry)) continue;
      const frac = ry / h; // 0 crown .. 1 base
      let tone = 2; // FLY_MID
      if (!inside(rx, ry + FLY_PX * 2)) tone = 0;
      else if (frac > 0.62) tone = 1;
      else if (!inside(rx - FLY_PX * 2, ry - FLY_PX * 2)) tone = 4;
      else if (frac < 0.3) tone = 3;
      cells.push({ i, j, tone });
    }
  }
  return cells;
}

// The body is ~330 cells plus a blurred glow, too much to repaint every frame.
// Bake it once per glow step at the current scale; only flickering cells are live.
const FLY_GLOW_STEPS = 6;
let flyArt: {
  scale: number;
  cells: FlyCell[];
  shimmer: FlyCell[]; // the cells that sparkle
  bodies: HTMLCanvasElement[]; // by glow step
} | null = null;
const FLY_PAD = 36; // device px around the body for the glow

function flyBody(w: number, h: number, scale: number, step: number): HTMLCanvasElement {
  if (flyArt?.scale !== scale) {
    const cells = buildFlyCells(w, h);
    const shimmer = cells.filter((c) => brickRnd(c.i, c.j) < 0.16);
    flyArt = { scale, cells, shimmer, bodies: [] };
  }
  const baked = flyArt.bodies[step];
  if (baked) return baked;
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * scale) + FLY_PAD * 2;
  c.height = Math.ceil(h * scale) + FLY_PAD * 2;
  const ctx = c.getContext("2d")!;
  ctx.setTransform(scale, 0, 0, scale, FLY_PAD, FLY_PAD);
  ctx.shadowColor = FLY_GLOW;
  ctx.shadowBlur = 8 + (step / (FLY_GLOW_STEPS - 1)) * 10;
  ctx.fillStyle = FLY_MID;
  ctx.beginPath();
  for (const [lx, ly, r] of FLY_LOBES) ctx.arc(lx, ly, r, 0, TAU);
  ctx.fill();
  ctx.shadowBlur = 0;
  for (const cell of flyArt.cells) {
    ctx.fillStyle = FLY_TONES[cell.tone];
    fillFlyCell(ctx, cell, 0, 0, scale);
  }
  return (flyArt.bodies[step] = c);
}

// Cell edges sit on device pixels, so neighbours never leave a seam.
function fillFlyCell(
  ctx: CanvasRenderingContext2D,
  { i, j }: FlyCell,
  x: number,
  y: number,
  scale: number,
) {
  const edge = (n: number) => Math.round(n * FLY_PX * scale) / scale;
  ctx.fillRect(x + edge(i), y + edge(j), edge(i + 1) - edge(i), edge(j + 1) - edge(j));
}

function drawErrorFlyer(ctx: CanvasRenderingContext2D, o: Obstacle, t: number) {
  const { w, h } = o;
  const scale = ctx.getTransform().a || 1;
  const snap = (v: number) => Math.round(v * scale) / scale; // whole device pixels
  const seed = Math.floor((o.seed ?? 0) * 1024);
  const phase = t * FLYER_PULSE_HZ * TAU + (o.seed ?? 0) * TAU;
  const x = snap(o.x);
  const y = snap((o.y ?? 0) + Math.sin(phase) * FLYER_BOB);
  const glow = 0.5 + 0.5 * Math.sin(phase);

  const sv = Math.sin(phase * 2);
  const strike = sv > 0.55 ? (sv - 0.55) / 0.45 : 0;
  const strikeN = Math.floor(phase / Math.PI);
  const bx = x + w / 2 + (brickRnd(strikeN, seed) - 0.5) * 16;
  const fy = y + h * 0.7;

  const body = flyBody(w, h, scale, Math.round(glow * (FLY_GLOW_STEPS - 1)));
  const pad = FLY_PAD / scale;
  ctx.drawImage(body, x - pad, y - pad, body.width / scale, body.height / scale);

  // A strike lights up the cells around it.
  if (strike > 0) {
    const rr = 6 + strike * 14;
    for (const cell of flyArt!.cells) {
      const dx = x + (cell.i + 0.5) * FLY_PX - bx;
      const dy = y + (cell.j + 0.5) * FLY_PX - fy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) continue;
      const lift = d2 < rr * rr * 0.25 ? 2 : brickRnd(cell.i + strikeN, cell.j) < 0.6 ? 1 : 0;
      if (!lift) continue;
      ctx.fillStyle = FLY_TONES[Math.min(4, cell.tone + lift)];
      fillFlyCell(ctx, cell, x, y, scale);
    }
  }
  ctx.fillStyle = FLY_SPARK;
  for (const cell of flyArt!.shimmer)
    if (Math.sin(phase * 3 + cell.i) > 0.6) fillFlyCell(ctx, cell, x, y, scale);

  ctx.save();
  if (strike > 0.15) {
    ctx.shadowColor = FLY_GLOW;
    ctx.shadowBlur = 6 + strike * 10;
    ctx.fillStyle = FLY_BOLT;
    // One path, one fill: every shadowed fillRect pays a full blur pass, and a
    // dozen of them per strike was a visible frame spike on each strike.
    ctx.beginPath();
    let lx = bx;
    const side = brickRnd(strikeN, 5) < 0.5 ? -1 : 1;
    for (let sIdx = 0; sIdx < 9; sIdx++) {
      const jag = brickRnd(strikeN + sIdx, seed);
      lx += jag < 0.33 ? -FLY_PX : jag > 0.66 ? FLY_PX : 0;
      const ly = y + h - 2 + sIdx * FLY_PX;
      const cw = sIdx < 3 ? FLY_PX * 2 : FLY_PX; // tapers as it falls
      ctx.rect(snap(lx), snap(ly), cw, FLY_PX);
      if (sIdx === 3 && brickRnd(strikeN, 7) > 0.3) {
        for (let bIdx = 1; bIdx <= 3; bIdx++)
          ctx.rect(
            snap(lx + side * bIdx * FLY_PX),
            snap(ly + bIdx * FLY_PX),
            FLY_PX,
            FLY_PX,
          );
      }
    }
    ctx.fill();
  }
  ctx.restore();

  // Status code — the error's identity — glowing white in the storm.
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

// Full-screen crash effect when the run ends on an API error: a hot flash,
// then a red wash, while big pixel bolts (the flyer's bolt style, screen-sized
// cells) tear down to the ground. k runs 0→1 over CRASH_T; seed re-rolls per
// death so every crash strikes differently.
export const CRASH_T = 0.6; // seconds
export function drawCrashLightning(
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
  const B = 6; // bolt cell — chunky, it's a screen-sized strike
  const steps = Math.ceil(GROUND_Y / B);
  const grown = Math.ceil(steps * Math.min(1, k * 4)); // bolts race downward
  ctx.beginPath(); // one shadowed fill for all ~200 bolt cells (see drawErrorFlyer)
  for (let b = 0; b < 3; b++) {
    let lx = w * (0.2 + 0.3 * b) + (brickRnd(seed, b) - 0.5) * 80;
    for (let i = 0; i < grown; i++) {
      const jag = brickRnd(seed + b * 97 + i, b);
      lx += jag < 0.33 ? -B : jag > 0.66 ? B : 0;
      const cw = i < steps / 3 ? B * 2 : B; // tapers as it falls
      ctx.rect(Math.round(lx), i * B, cw, B);
    }
  }
  ctx.fill();
  ctx.restore();
}

// Screen shake on a wall bump: a decaying two-axis wobble applied to the
// canvas transform. Returns the {x, y} offset for a given age in seconds.
const SHAKE_T = 0.45;
const SHAKE_AMP = 7; // px at impact
export function shakeOffset(age: number) {
  if (age >= SHAKE_T) return null;
  const k = (1 - age / SHAKE_T) * SHAKE_AMP;
  return { x: Math.sin(age * 90) * k, y: Math.cos(age * 73) * k };
}

// A coin pickup — grab it to reset your token usage. Drawn from the spinning
// coin sprite (public/coin.png): 12 frames of 16px, cycled by time so every
// coin on screen spins. Scaled up and centered on (x, y); the grab hitbox is
// the runner's COIN_R circle.
export const COIN_SRC = "/coin.png";
export const BRICK_SRC = "/brick.png";
const COIN_CELL = 16; // sprite frame size (px)
const COIN_FRAMES = 12; // 192px sheet / 16px
const COIN_FPS = 14; // spin cadence
const COIN_SIZE = 28; // drawn diameter (px)
function drawCoin(
  ctx: CanvasRenderingContext2D,
  coin: HTMLCanvasElement | null,
  x: number,
  y: number,
  t: number,
) {
  if (!coin) return;
  const frame = Math.floor(t * COIN_FPS) % COIN_FRAMES;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(
    coin,
    frame * COIN_CELL * ART_SCALE,
    0,
    COIN_CELL * ART_SCALE,
    COIN_CELL * ART_SCALE,
    x - COIN_SIZE / 2,
    y - COIN_SIZE / 2,
    COIN_SIZE,
    COIN_SIZE,
  );
}

export function draw(
  ctx: CanvasRenderingContext2D,
  s: State,
  c: Colors,
  best: number,
  sheet: HTMLCanvasElement | null,
  coin: HTMLCanvasElement | null,
  brick: HTMLCanvasElement | null,
  anim: HeroAnim | null,
) {
  // Overdraw past the edges so the screen-shake transform never reveals a
  // cleared stripe at the canvas border. The opaque bg fill IS the clear.
  ctx.fillStyle = c.bg;
  ctx.fillRect(-16, -16, s.w + 32, H + 32);

  drawClouds(ctx, s, c);
  drawGround(ctx, s, c);

  // Coin pickups — grab one to reset your token usage (skip collected ones).
  for (const item of s.coins) {
    if (item.taken) continue;
    drawCoin(ctx, coin, item.x, item.y, s.t);
  }

  // Obstacles — brick walls sitting on the ground (what you see is what you
  // jump), plus flying errors that float low across the path.
  for (const o of s.obstacles) {
    if (o.x > s.w + 20) continue; // flyers can wait far off-screen
    if (o.y !== undefined) drawErrorFlyer(ctx, o, s.t);
    else drawBrickWall(ctx, brick, o.x, GROUND_Y - o.h, o.w, o.h);
  }

  // Player — animated sprite hero (spawn/death pose while not playing).
  drawHero(ctx, sheet, s, anim);

  // HUD.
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

  // Token usage meter — a segmented bar. Segments light up left-to-right as Claude
  // burns tokens; grabbing a coin resets it. Turns red near the limit so the
  // player knows to grab the next coin.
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
