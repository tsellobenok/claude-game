# Run, Claude! Run!

A one-button endless runner. Jump obstacles, grab time ⏳ to reset your usage
limit, and don't burn all your tokens. Best score is kept in `localStorage`.

```bash
pnpm install
pnpm dev      # http://localhost:5678
```

- `src/game/runner.ts` — pure game logic (physics, collision, spawns), unit-tested.
- `src/routes/index.tsx` — canvas rendering, input, and the game loop.
- `public/spritesheet.png` — the hero sprite (32×32 grid, one animation per row).

```bash
pnpm test     # run the game-logic tests
pnpm build    # production build
```
