import type { State } from "./runner";

// The one-liner under GAME OVER, picked by what ended the run.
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

export const pickDeath = (s: State) => {
  const pool =
    s.usage >= 1
      ? TOKEN_DEATHS
      : s.killedBy === "flyer"
        ? FLYER_DEATHS
        : OBSTACLE_DEATHS;
  return pool[Math.floor(Math.random() * pool.length)];
};
