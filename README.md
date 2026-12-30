# Run, Claude! Run!

A one-button endless runner. Jump the brick walls, dodge the flying 429s and
500s, and grab coins to reset your token usage before it runs out.

**[Play it in your browser](https://claude-game.tsellobenok.dev)**

![The hero jumps over a flying 503 error, with a brick wall and a coin ahead](docs/screenshot.png)

> Unofficial fan game. Not affiliated with or endorsed by Anthropic. "Claude" is
> a trademark of Anthropic.

## Play

| Action         | Keyboard            | Touch / mouse  |
| -------------- | ------------------- | -------------- |
| Start and jump | `Space`, `↑` or `W` | Tap            |
| Drop fast      | `↓` or `S`          | Tap in mid-air |

## Run it locally

You need Node 22.13 or later and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # http://localhost:5678, leaderboard kept in memory
pnpm preview    # production build on the Workers runtime with a local database
```

```bash
pnpm test       # game logic and leaderboard SQL
pnpm typecheck
pnpm lint       # oxlint
pnpm format     # oxfmt, rewrites files in place
```

## How it is built

[TanStack Start](https://tanstack.com/start) on Cloudflare Workers, with a D1
database for the leaderboard.

- `src/game/runner.ts`: game rules (physics, collisions, spawns). No DOM.
- `src/game/render.ts`: draws one frame of the game state on a canvas.
- `src/game/death-lines.ts`: the jokes. New ones are welcome.
- `src/routes/index.tsx`: the page: input, the game loop and the leaderboard UI.
- `src/server/scores.ts`: leaderboard rules and SQL.
- `src/server/leaderboard.ts`: the server functions the page calls.
- `public/spritesheet.png`: the hero, a 32×32 grid with one animation per row.

## Leaderboard

Your nickname and best score are public. The browser also stores a random player
id, and the server keeps only a hash of it. That id is what lets you rename your
row, so clearing your browser data means losing control of the name.

Scores are calculated in the browser, so a determined person can fake one. The
server limits how often scores can be sent and rejects absurd values, but it does
not replay runs.

## Deploy your own

```bash
pnpm wrangler d1 create run-claude-run   # put the printed database_id in wrangler.jsonc
pnpm run deploy
```

The tables are created on the first request.

## Contributing

Issues and pull requests are welcome. `pnpm install` turns on a pre-commit hook
that checks the format and runs the linter; `pnpm format` fixes the format.
Before you open a pull request, run the checks that CI runs:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## License

The source code is under the [MIT license](LICENSE). The images in `public/` are
not covered by it.
