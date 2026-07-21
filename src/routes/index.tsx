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
  type State,
  type Status,
} from "../game/runner";
import { ClaudeStatus } from "../game/claude-status";

// Hero sprite sheet (public/spritesheet.png): a 32×32 grid of front-facing
// frames, one animation per row. We blit whole cells and anchor them so the
// creature's ground-contact row lands on the hero's feet and its 24px-wide body
// fills HERO_W — which maps the resting/run pose exactly onto the collision box,
// while taller jump frames stretch upward beyond it (squash & stretch).
const SHEET_SRC = "/spritesheet.png";
const CELL = 32;
const RUN_ROW = 8; // row 9: 16-frame run cycle
const RUN_FRAMES = 16;
// Advance one run frame per this much distance travelled. Keep it at or below
// the ground-scroll per render frame at the SLOWEST run — BASE_SPEED/60fps ≈ 5.3px
// — so a pose never freezes across multiple frames and then snaps (that
// freeze-then-snap reads as the hero hitching/shifting forward, worst at run
// start). ponytail: raise toward 12 for calmer legs, at the cost of a low-speed hitch.
const RUN_STRIDE_PX = 5;
const JUMP_ROW = 5; // row 6: 20-frame jump (launch → apex → land)
const JUMP_FRAMES = 20;
const APPEAR_ROW = 1; // row 2: 20-frame spawn — particles → forming → resting pose
const APPEAR_FRAMES = 20;
const APPEAR_FPS = 18; // one-shot cadence; holds on the last (resting) frame
const DEATH_ROW = 7; // 3rd row from bottom: 16-frame death — dissolves into particles
const DEATH_FRAMES = 16;
const DEATH_FPS = 18; // one-shot cadence; holds on the last frame
const SPRITE_SCALE = HERO_W / 24; // 24px = the run creature's body width in-cell
const CELL_INSET = 4; // creature's left/top-ish inset within its 32px cell
const CELL_BASELINE = 27; // the cell row the creature stands on

const BEST_KEY = "rcr-best";
const NICK_KEY = "rcr-nick";

// A forced sprite pose (appear/death), overriding the default run/jump frame.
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
  warn: string;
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
    warn: v("--nd-warning"),
  };
}

function pad(n: number) {
  return String(n).padStart(6, "0");
}

// Hero sprite. An `anim` override forces a specific pose (spawn appear / death).
// Otherwise: grounded cycles the run row by distance (cadence tracks speed);
// airborne plays the jump row across the arc, keyed off vertical velocity
// (takeoff → apex → land). Whole cells are blitted, anchored so the body sits
// on the collision box.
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
    frame = Math.floor(s.distance / RUN_STRIDE_PX) % RUN_FRAMES;
    heroY = s.y;
  } else {
    row = JUMP_ROW;
    const prog = Math.max(0, Math.min(1, (s.vy + JUMP_V) / (2 * JUMP_V)));
    frame = Math.min(JUMP_FRAMES - 1, Math.floor(prog * JUMP_FRAMES));
    heroY = s.y;
  }
  const size = CELL * SPRITE_SCALE;
  ctx.imageSmoothingEnabled = false;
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

// Background clouds drift by at a fraction of the ground speed (parallax).
// Positions derive from distance, so no state is needed — a fixed set repeats
// across a wide tile. Drawn as vector puffs in a theme color so they read in
// both light and dark (an emoji cloud vanishes on a light background).
const TAU = Math.PI * 2;
const CLOUD_TILE = 1700;
const CLOUD_PARALLAX = 0.35;
// [dx, dy, r] circles making one puff, relative to the cloud anchor.
const CLOUD_CIRCLES: [number, number, number][] = [
  [0, 0, 11],
  [15, 3, 15],
  [34, 0, 11],
  [17, -8, 12],
];
// x = tile position, y = sky height, s = size scale.
const CLOUDS = [
  { x: 140, y: 90, s: 1.1 },
  { x: 520, y: 150, s: 0.8 },
  { x: 820, y: 70, s: 1.4 },
  { x: 1180, y: 120, s: 0.95 },
  { x: 1520, y: 100, s: 0.7 },
];

function addPuff(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
) {
  for (const [dx, dy, r] of CLOUD_CIRCLES) {
    const cx = x + dx * s;
    const cy = y + dy * s;
    const rr = r * s;
    ctx.moveTo(cx + rr, cy); // jump to the arc start so sub-circles aren't connected by a line
    ctx.arc(cx, cy, rr, 0, TAU);
  }
}

function drawClouds(ctx: CanvasRenderingContext2D, s: State, c: Colors) {
  const scroll = (s.distance * CLOUD_PARALLAX) % CLOUD_TILE;
  ctx.fillStyle = c.sec;
  ctx.globalAlpha = 0.25; // subtle, behind the play field
  ctx.beginPath();
  for (let t = 0; t < 2; t++) {
    for (const cl of CLOUDS) {
      const x = cl.x - scroll + t * CLOUD_TILE;
      if (x < -80 || x > s.w + 80) continue;
      addPuff(ctx, x, cl.y, cl.s);
    }
  }
  ctx.fill(); // one fill: overlapping circles blend to a uniform alpha
  ctx.globalAlpha = 1;
}

// Dino-style ground: the line plus scattered pebble-dashes below it that scroll
// with the ground. Deterministic scatter so the field is stable across reloads.
const PEBBLE_TILE = 1280; // fixed decoration tile (independent of field width)
const PEBBLES = scatterPebbles(52, PEBBLE_TILE, 1337);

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

function drawGround(ctx: CanvasRenderingContext2D, s: State, c: Colors) {
  ctx.strokeStyle = c.sec;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, GROUND_Y);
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

// Obstacles are a brick wall: a running-bond pattern clipped to the exact
// hitbox, anchored to the bottom so the ground row is a full course. Fixed
// brick/mortar colors (like the coins) render identically across themes.
const BRICK_H = 11;
const BRICK_W = 22;
const MORTAR = 2;
function drawBricks(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = "#6f4a3d"; // mortar shows through the gaps
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = "#b5482f"; // brick face
  const rowH = BRICK_H + MORTAR;
  const cellW = BRICK_W + MORTAR;
  const bottom = y + h;
  for (let row = 0, by = bottom - rowH; by > y - rowH; by -= rowH, row++) {
    const off = row % 2 ? -cellW / 2 : 0; // stagger alternate courses
    for (let bx = x + off - cellW; bx < x + w + cellW; bx += cellW) {
      ctx.fillRect(bx, by, BRICK_W, BRICK_H);
    }
  }
  ctx.restore();
}

// A stack of three gold coins, centered on (x, y). Drawn bottom-up so upper
// coins overlap lower ones — reads as a stack from the side.
function drawCoinStack(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = 10;
  const ry = 3.6;
  const gap = 5;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#9a6a12"; // dark gold rim
  for (let i = 0; i < 3; i++) {
    const cy = y + gap - i * gap; // i=0 bottom, i=2 top
    ctx.beginPath();
    ctx.ellipse(x, cy, rx, ry, 0, 0, TAU);
    ctx.fillStyle = "#f2c14e"; // gold face
    ctx.fill();
    ctx.stroke();
  }
}

function draw(
  ctx: CanvasRenderingContext2D,
  s: State,
  c: Colors,
  best: number,
  sheet: HTMLImageElement | null,
  anim: HeroAnim | null,
) {
  ctx.clearRect(0, 0, s.w, H);
  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, s.w, H);

  drawClouds(ctx, s, c);
  drawGround(ctx, s, c);

  // Credit pickups — grab one to reset your usage limit (skip collected ones).
  // Drawn as a stack of gold coins (no coin-stack emoji exists, and vector coins
  // render identically across platforms).
  for (const item of s.coffees) {
    if (item.taken) continue;
    drawCoinStack(ctx, item.x, item.y);
  }

  // Obstacles — a brick wall clipped to the exact hitbox, so what you see is
  // what you jump.
  for (const o of s.obstacles) {
    drawBricks(ctx, o.x, GROUND_Y - o.h, o.w, o.h);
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
  // burns tokens; grabbing a credit resets it. Turns red near the limit so the
  // player knows to grab the next coin.
  const trackW = 240;
  const x0 = (s.w - trackW) / 2;
  const segH = 12;
  const segY = 24;
  const danger = s.usage > 0.85;
  const usage = Math.max(0, Math.min(1, s.usage));
  ctx.textAlign = "center";
  ctx.font = "700 11px 'Space Mono', monospace";
  ctx.fillStyle = danger ? c.warn : c.sec;
  ctx.fillText("TOKEN USAGE", s.w / 2, 8);

  const segN = 28;
  const gap = 2;
  const segW = trackW / segN;
  const filled = Math.round(usage * segN);
  for (let i = 0; i < segN; i++) {
    const on = i < filled;
    ctx.fillStyle = on ? (danger ? c.warn : c.accent) : c.sec;
    ctx.globalAlpha = on ? 1 : 0.25;
    ctx.fillRect(x0 + i * segW, segY, segW - gap, segH);
  }
  ctx.globalAlpha = 1;
}

const OBSTACLE_DEATHS = [
  "“You’re absolutely right!” — the obstacle was still there.",
  "You apologized to the obstacle. It did not accept.",
  "Claude suggested a fix. The fix was another obstacle.",
  "You said “let me try a different approach.” There wasn’t one.",
  "Auto-accept was on. You auto-accepted a wall.",
  "The linter flagged you. Fatally.",
  "“One more tool call,” you said. It was not.",
  "/clear did not clear the obstacle.",
  "You met a filing cabinet at full sprint.",
  "A stapler. Really? A stapler took you out.",
  "Ran face-first into a standing meeting.",
  "Death by ergonomic chair. The irony is noted.",
  "Slipped on someone’s oat-milk latte.",
];
const TOKEN_DEATHS = [
  "You hit the 5-hour limit. Touch grass, come back later.",
  "Usage limit reached. Even Claude needs a nap.",
  "Out of tokens. “You’re absolutely right, we should stop.”",
  "Weekly limit exhausted. The obstacles won by forfeit.",
  "Context window full — you ARE the context now.",
  "Out of credits. The limit caught up with you.",
];
const pickDeath = (outOfTokens: boolean) => {
  const pool = outOfTokens ? TOKEN_DEATHS : OBSTACLE_DEATHS;
  return pool[Math.floor(Math.random() * pool.length)];
};

function Game() {
  const { board } = Route.useLoaderData();
  const router = useRouter();
  const submit = useServerFn(submitScore);
  const rename = useServerFn(renameScore);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tapRef = useRef<HTMLDivElement>(null); // jump surface (passive touch listener attaches here)
  const stateRef = useRef<State>(createState());
  const jumpRef = useRef(false);
  const duckRef = useRef(false);
  const dropRef = useRef(false); // tap-in-air fast-fall (touch/click); auto-cleared on landing
  const sheetRef = useRef<HTMLImageElement | null>(null);
  const appearAtRef = useRef<number | null>(null); // when the current appear (spawn) animation started
  const deathAtRef = useRef<number | null>(null); // when the death animation started
  const spawningRef = useRef(false); // true while the restart appear plays, before the run begins
  const bestRef = useRef(0); // best score this browser (localStorage)
  const colorsRef = useRef<Colors | null>(null); // cached theme colors (see below)

  // Nickname (optional, localStorage). A ref mirrors it so the game loop's death
  // handler submits with the current value without re-subscribing the loop.
  const [nickname, setNickname] = useState("");
  const nickRef = useRef("");
  // The name my board row is currently under, so a rename knows what to move from.
  const committedNickRef = useRef("");
  // Keep the loop's dependencies stable via refs so it never restarts mid-run.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const routerRef = useRef(router);
  routerRef.current = router;

  // Responsive play-field width. On narrow (mobile) screens the fixed 1280-wide
  // field renders as a tiny sliver; shrinking it zooms in so the hero stays a
  // usable size. fieldW drives the canvas aspect-ratio; stateRef.w drives the
  // game/draw. Recomputed on resize/rotate.
  const [fieldW, setFieldW] = useState(W);
  useEffect(() => {
    const measure = () => {
      const dw = canvasRef.current?.clientWidth;
      if (!dw) return;
      const w = Math.max(560, Math.min(W, Math.round(dw * 1.7)));
      setFieldW(w);
      stateRef.current.w = w;
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // Load the hero sprite sheet + persisted best once, and cache the theme
  // colors. Reading getComputedStyle every frame forced a style recalc and
  // allocated a fresh object 60×/sec, spiking frame time (and, via the dt-based
  // physics, causing visible jumps). Colors are static per run — read once and
  // refresh only when the light/dark scheme actually flips.
  useEffect(() => {
    bestRef.current = Number(localStorage.getItem(BEST_KEY)) || 0;
    // Give each new browser a random handle so the board isn't full of "anon".
    // It's just a default — editable in the leaderboard below.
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
    return () => {
      img.onload = null;
      scheme.removeEventListener("change", onScheme);
    };
  }, []);
  const [status, setStatus] = useState<Status>("ready");
  const [outOfTokens, setOutOfTokens] = useState(false);
  const [deathLine, setDeathLine] = useState("");
  const [isTouch, setIsTouch] = useState(false); // touch device → tap/swipe hints & gestures

  const begin = useCallback(() => {
    setOutOfTokens(false);
    if (stateRef.current.status === "dead") {
      // Reset the field NOW (fresh, empty, hero at the start) so the
      // materialize plays on a clean field instead of over the frozen death
      // scene with the wall still in front. The loop calls start() to begin
      // running when the appear finishes. setStatus hides the overlay meanwhile.
      Object.assign(stateRef.current, createState(), { w: stateRef.current.w });
      spawningRef.current = true;
      appearAtRef.current = null;
    } else {
      // Ready screen already played the appear — just run.
      start(stateRef.current);
    }
    setStatus("playing");
  }, []);

  const onJump = useCallback(() => {
    if (spawningRef.current) return; // materializing — ignore input until the run begins
    if (stateRef.current.status === "playing") jumpRef.current = true;
    else begin();
  }, [begin]);

  // Tap/click: start/jump on the ground; tap while airborne = fast-fall (the
  // touch analog of ↓/S). dropRef is cleared on landing by the loop.
  const onTap = useCallback(() => {
    if (spawningRef.current) return;
    const s = stateRef.current;
    if (s.status !== "playing") begin();
    else if (s.grounded) jumpRef.current = true;
    else dropRef.current = true;
  }, [begin]);

  // Keyboard: SPACE / ArrowUp / W jumps and starts/restarts; ArrowDown / S fast-falls.
  useEffect(() => {
    // Ignore game keys while typing in a field (e.g. the nickname input), so W/S/
    // Space reach the input instead of being swallowed as controls.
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

  // Touch jump via a PASSIVE native listener. React's onPointerDown is non-passive
  // and, together with iOS's default tap-highlight paint, made the browser drop the
  // rAF frame on the tap — a one-frame hitch on every jump (measured ~30ms vs 17ms).
  // touch-action:none already blocks scroll/zoom, so a passive listener that never
  // preventDefaults is enough; onPointerDown now handles mouse only.
  useEffect(() => {
    const el = tapRef.current;
    if (!el) return;
    const onTouch = () => onTap();
    el.addEventListener("touchstart", onTouch, { passive: true });
    return () => el.removeEventListener("touchstart", onTouch);
  }, [onTap]);

  // Game loop.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0; // unspent real time, fed to the physics in fixed ticks
    let handledDeath = false;
    // Fixed-timestep physics. Advancing in constant FIXED_DT ticks (instead of by
    // the raw frame delta) keeps motion deterministic and frame-rate-independent,
    // and — with the accumulator capped at MAX_CATCHUP — a stalled frame (e.g.
    // touch-handler jank on the jump tap on mobile) can't dump a big delta into one
    // step and lurch the world forward. Excess time beyond the cap is dropped, so a
    // hitch briefly slows the game instead of teleporting it — the fair trade for a
    // runner where a forward lurch means an unearned death.
    const FIXED_DT = 1 / 120; // 120Hz tick: steady on both 60Hz and 120Hz displays
    // Cap the world advance per displayed frame at ~one 60Hz frame (2 ticks). The
    // mobile jump tap consistently delays its own frame to ~30ms (one dropped frame);
    // at the old 1/30 cap that whole 30ms was applied, scrolling the world ~2× that
    // frame — the measured forward lurch (worldΔ ~9–11 vs a normal ~5.5). Capping here
    // turns the dropped frame into an imperceptible slowdown instead of a lurch.
    // ponytail: raise toward 1/30 for less slow-mo on a sustained-low-FPS device, at
    // the cost of the lurch creeping back.
    const MAX_CATCHUP = 1 / 50;
    const loop = (now: number) => {
      const s = stateRef.current;
      const elapsed = (now - last) / 1000;
      last = now;
      if (s.status === "playing") {
        appearAtRef.current = null;
        deathAtRef.current = null;
        acc = Math.min(acc + elapsed, MAX_CATCHUP);
        let alive = true;
        while (acc >= FIXED_DT && alive) {
          const jump = jumpRef.current;
          jumpRef.current = false;
          const next = step(s, FIXED_DT, jump, duckRef.current || dropRef.current);
          if (next.grounded) dropRef.current = false; // one tap-in-air drop per airborne phase
          alive = next.status === "playing";
          acc -= FIXED_DT;
        }
        if (!alive && !handledDeath) {
          handledDeath = true;
          deathAtRef.current = now; // start the death (dissolve) animation
          const sc = score(s);
          const oot = s.usage >= 1;
          setOutOfTokens(oot);
          setDeathLine(pickDeath(oot));
          setStatus("dead");
          if (sc > bestRef.current) {
            bestRef.current = sc;
            localStorage.setItem(BEST_KEY, String(sc));
            // New personal best → submit to the global board and refresh it.
            committedNickRef.current = nickRef.current; // this run's row is under the current name
            submitRef
              .current({ data: { nickname: nickRef.current, score: sc } })
              .then(() => routerRef.current.invalidate())
              .catch(() => {}); // leaderboard is best-effort; a failed submit shouldn't break the game
          }
        }
      } else {
        acc = 0; // idle/ready/dead: don't carry stale time into the next run
        if (spawningRef.current) {
          // Restart spawn: the appear (materialize) plays, then the run begins.
          if (appearAtRef.current === null) appearAtRef.current = now;
          if ((now - appearAtRef.current) / 1000 >= APPEAR_FRAMES / APPEAR_FPS) {
            spawningRef.current = false;
            handledDeath = false;
            appearAtRef.current = null;
            start(s); // status → playing; the next frame runs the game
          }
        } else if (s.status === "ready" && appearAtRef.current === null) {
          appearAtRef.current = now; // initial materialize on the ready screen
        }
      }

      // Sprite override (null → normal run/jump). Appear wins while spawning even
      // though status is still 'dead'; death shows on the dead screen.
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
        anim = { row: DEATH_ROW, frame: f, y: s.y }; // dissolve where it fell
      }
      // Render at device resolution: size the backing store to the displayed
      // size × devicePixelRatio and scale the context, so game code keeps its
      // W×H coordinates while text/edges stay crisp instead of an upscaled
      // 1280-wide bitmap. Only touches canvas.width/height when it changes
      // (resize/DPR), since that clears the buffer.
      const dpr = window.devicePixelRatio || 1;
      const scale = (canvas.clientWidth * dpr) / s.w || 1; // 1 until layout gives a width
      const bw = Math.round(s.w * scale);
      const bh = Math.round(H * scale);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      draw(
        ctx,
        s,
        colorsRef.current ?? readColors(),
        bestRef.current,
        sheetRef.current,
        anim,
      );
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
        {/* Handler lives on the wrapper so taps land even over the ready/dead
            overlay (pointer events bubble up). onTap: start/jump on the ground,
            fast-fall when airborne. */}
        <div
          ref={tapRef}
          className="relative select-none touch-none cursor-pointer"
          style={{ WebkitTapHighlightColor: "transparent" }}
          onPointerDown={(e) => {
            if (e.pointerType !== "mouse") return; // touch → passive touchstart listener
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
              // Dim/blur the field only on death; the ready title screen sits over
              // the clear field.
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
                      {isTouch ? (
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
                  // Move my existing board row to the new name (server merges/no-ops).
                  const to = nickRef.current;
                  const from = committedNickRef.current;
                  if (from === to) return;
                  committedNickRef.current = to;
                  rename({ data: { from, to } })
                    .then(() => router.invalidate())
                    .catch(() => {}); // best-effort, same as submit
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
                  Grab the credits
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  The gold coin stacks reset your token usage. Don't skip them.
                </dd>
              </div>
              <div>
                <dt className="nd-mono text-sm text-[var(--nd-display)] mb-1">
                  Watch your tokens
                </dt>
                <dd className="text-sm text-[var(--nd-secondary)] leading-relaxed">
                  The meter up top fills as you run. Max it out and you're
                  out — grab a credit before it turns red.
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </main>
  );
}
