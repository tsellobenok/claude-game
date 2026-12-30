import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useRef, useState } from "react";
import { getLeaderboard, submitScore } from "../server/leaderboard";
import {
  createFrameClock,
  createState,
  start,
  step,
  score,
  W,
  H,
  GROUND_Y,
  HERO_H,
  type State,
  type Status,
} from "../game/runner";
import {
  draw,
  drawCrashLightning,
  enlargeArt,
  pad,
  readColors,
  shakeOffset,
  APPEAR_FPS,
  APPEAR_FRAMES,
  APPEAR_ROW,
  BRICK_SRC,
  COIN_SRC,
  CRASH_T,
  DEATH_FPS,
  DEATH_FRAMES,
  DEATH_ROW,
  SHEET_SRC,
  type Colors,
  type HeroAnim,
} from "../game/render";
import { pickDeath } from "../game/death-lines";
import { ClaudeStatus } from "../game/claude-status";

const BEST_KEY = "rcr-best";
const NICK_KEY = "rcr-nick";
const ID_KEY = "rcr-id";
const DEATH_RESTART_LOCK_MS = 1000;

export const Route = createFileRoute("/")({
  // The leaderboard is optional: a database failure must not take the game down.
  loader: async () => ({
    board: await getLeaderboard().catch((e: unknown) => {
      console.error("leaderboard unavailable", e);
      return null;
    }),
  }),
  component: Game,
});

// 128 random bits as hex. Not crypto.randomUUID(): browsers only have that on
// https, and testing on a phone over the local network is plain http.
const newPlayerId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

function Game() {
  const { board } = Route.useLoaderData();
  const router = useRouter();
  const submit = useServerFn(submitScore);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tapRef = useRef<HTMLDivElement>(null); // jump surface (passive touch listener attaches here)
  const stateRef = useRef<State>(createState());
  const jumpRef = useRef(false);
  const duckRef = useRef(false);
  const dropRef = useRef(false); // tap-in-air fast-fall (touch/click); auto-cleared on landing
  const sheetRef = useRef<HTMLCanvasElement | null>(null);
  const coinRef = useRef<HTMLCanvasElement | null>(null);
  const brickRef = useRef<HTMLCanvasElement | null>(null);
  // Death crash effect: wall → screen shake, flyer → red lightning overlay.
  const crashRef = useRef<{ kind: "wall" | "flyer"; at: number; seed: number } | null>(null);
  const appearAtRef = useRef<number | null>(null); // when the current appear (spawn) animation started
  const deathAtRef = useRef<number | null>(null); // when the death animation started
  const restartReadyAtRef = useRef(0); // ignore restart input until the death screen has been visible
  const restartUnlockTimerRef = useRef<number | null>(null);
  const spawningRef = useRef(false); // true while the restart appear plays, before the run begins
  const bestRef = useRef(0); // best score this browser (localStorage)
  const colorsRef = useRef<Colors | null>(null); // cached theme colors (see below)
  const canvasWidthRef = useRef<number | null>(null); // cached canvas content width to avoid DOM layout reads in the loop

  const [status, setStatus] = useState<Status>("ready");
  const [outOfTokens, setOutOfTokens] = useState(false);
  const [deathLine, setDeathLine] = useState("");
  const [restartLocked, setRestartLocked] = useState(false);
  const [isTouch, setIsTouch] = useState(false); // touch device → tap hints

  // `draft` is the text in the input. nickRef is the name in use (a ref, because
  // the game loop reads it). `nickname` is the name our board row is under, or ""
  // when that name turned out to belong to someone else.
  const [draft, setDraft] = useState("");
  const [nickname, setNickname] = useState("");
  const [nickError, setNickError] = useState("");
  const nickRef = useRef("");
  const playerIdRef = useRef(""); // secret that proves which board row is ours

  const commitNick = (name: string) => {
    nickRef.current = name;
    localStorage.setItem(NICK_KEY, name);
    setNickname(name);
    setNickError("");
  };

  // Puts this browser's best on the global board under `name`. Best-effort: a
  // failure shows next to the nickname and never interrupts the game.
  const save = async (name: string) => {
    try {
      const { savedAs } = await submit({
        data: { playerId: playerIdRef.current, nickname: name, score: bestRef.current },
      });
      if (savedAs === name) commitNick(name);
      else {
        setNickname(savedAs ?? "");
        setNickError(`“${name}” is taken, pick another name`);
      }
      await router.invalidate();
    } catch {
      setNickError("could not save to the leaderboard");
    }
  };
  // Keep the loop's dependencies stable via a ref so it never restarts mid-run.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  // Responsive play-field width. On narrow (mobile) screens the fixed 1280-wide
  // field renders as a tiny sliver; shrinking it zooms in so the hero stays a
  // usable size. fieldW drives the canvas aspect-ratio; stateRef.w drives the
  // game/draw. Recomputed on resize/rotate.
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
    setDraft(savedNick);
    setNickname(savedNick);
    nickRef.current = savedNick;
    const savedId = localStorage.getItem(ID_KEY);
    playerIdRef.current = savedId ?? newPlayerId();
    if (!savedId) {
      localStorage.setItem(ID_KEY, playerIdRef.current);
      // A best without an id dates from before player ids: claim that board row.
      if (bestRef.current > 0) void saveRef.current(savedNick);
    }
    setIsTouch(window.matchMedia("(pointer: coarse)").matches);
    colorsRef.current = readColors();
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      colorsRef.current = readColors();
    };
    scheme.addEventListener("change", onScheme);
    // decode() finishes the image work now instead of inside the first drawImage.
    for (const [src, ref] of [
      [SHEET_SRC, sheetRef],
      [COIN_SRC, coinRef],
      [BRICK_SRC, brickRef],
    ] as const) {
      const img = new Image();
      img.src = src;
      img.decode().then(
        () => (ref.current = enlargeArt(img)),
        () => console.error("could not load", src),
      );
    }
    return () => scheme.removeEventListener("change", onScheme);
  }, []);

  const begin = useCallback(() => {
    if (stateRef.current.status === "dead") {
      if (performance.now() < restartReadyAtRef.current) return;
      setOutOfTokens(false);
      if (restartUnlockTimerRef.current !== null) {
        window.clearTimeout(restartUnlockTimerRef.current);
        restartUnlockTimerRef.current = null;
      }
      setRestartLocked(false);
      // Reset the field NOW (fresh, empty, hero at the start) so the
      // materialize plays on a clean field instead of over the frozen death
      // scene with the wall still in front. The loop calls start() to begin
      // running when the appear finishes. setStatus hides the overlay meanwhile.
      Object.assign(stateRef.current, createState(), { w: stateRef.current.w });
      spawningRef.current = true;
      appearAtRef.current = null;
    } else {
      // Ready screen already played the appear — just run.
      setOutOfTokens(false);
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
      if (e.metaKey || e.ctrlKey || e.altKey) return; // browser shortcuts, e.g. Cmd+S
      if (e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") {
        e.preventDefault();
        // A key held through death should not auto-restart after the lockout.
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
    // Opaque canvas: draw() fills the whole surface every frame anyway, and
    // alpha:false lets the compositor skip blending it with the page.
    const ctx = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !ctx) return;
    let raf = 0;
    let last = performance.now();
    let handledDeath = false;
    let settledAt = 0; // last draw of a finished start or death animation, 0 = moving
    const frameClock = createFrameClock();
    // Skip the screen shake and the full-screen flash for players who ask for less motion.
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const loop = (now: number) => {
      const s = stateRef.current;
      const elapsed = (now - last) / 1000;
      last = now;
      const frameDt = frameClock(elapsed);

      if (s.status === "playing") {
        appearAtRef.current = null;
        deathAtRef.current = null;
        const jump = jumpRef.current;
        jumpRef.current = false;
        const next = step(s, frameDt, jump, duckRef.current || dropRef.current);
        if (next.grounded) dropRef.current = false; // one tap-in-air drop per airborne phase
        const alive = next.status === "playing";

        if (!alive && !handledDeath) {
          handledDeath = true;
          deathAtRef.current = now; // start the death (dissolve) animation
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
            void saveRef.current(nickRef.current); // new personal best → global board
          }
        }
      } else {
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
      // 1280-wide bitmap. Uses cached canvasWidthRef to avoid DOM layout reads.
      const dpr = window.devicePixelRatio || 1;
      const clientW = canvasWidthRef.current || canvas.clientWidth || s.w;
      const bw = Math.max(1, Math.round(clientW * dpr));
      const scale = bw / s.w || 1; // exact backing-store scale after integer pixel rounding
      const bh = Math.max(1, Math.round(H * scale));
      const resized = canvas.width !== bw || canvas.height !== bh;
      if (resized) {
        canvas.width = bw;
        canvas.height = bh;
      }
      // The start and death screens stop moving when their animation ends. Redraw
      // them a few times a second (a font or theme can still change) instead of on
      // every frame, which would also re-run the death screen's full-size blur.
      const settled =
        anim !== null &&
        anim.frame === (anim.row === DEATH_ROW ? DEATH_FRAMES : APPEAR_FRAMES) - 1;
      if (settled && settledAt && !resized && now - settledAt < 250) {
        raf = requestAnimationFrame(loop);
        return;
      }
      settledAt = settled ? now : 0;
      // Wall bump: shake the whole scene via the transform's translation.
      const crash = reducedMotion.matches ? null : crashRef.current;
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
      // API-error bump: red lightning flash over the drawn scene.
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
                value={draft}
                onChange={(e) => setDraft(e.currentTarget.value)}
                onBlur={() => {
                  const name = draft.trim();
                  setDraft(name || nickRef.current);
                  if (!name || (name === nickRef.current && !nickError)) return;
                  if (bestRef.current > 0) void save(name);
                  else commitNick(name); // nothing on the board to rename yet
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                maxLength={20}
                aria-invalid={!!nickError}
                aria-describedby="nick-error"
                className="nd-mono text-sm text-right bg-transparent border-b border-[var(--nd-border-visible)] focus:border-[var(--nd-display)] outline-none px-2 py-1 w-44 text-[var(--nd-primary)] placeholder:text-[var(--nd-secondary)]"
              />
            </div>
          </div>
          <p
            id="nick-error"
            role="status"
            className="nd-mono text-xs text-right mb-3 empty:hidden text-[var(--nd-danger)]"
          >
            {nickError}
          </p>
          {board === null ? (
            <p className="nd-label text-center">leaderboard is offline — the game still works</p>
          ) : board.length === 0 ? (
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

        <footer className="nd-label text-center">
          Unofficial fan game. Not affiliated with or endorsed by Anthropic.
        </footer>
      </div>
    </main>
  );
}
