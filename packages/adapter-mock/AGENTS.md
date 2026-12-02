# packages/adapter-mock — scripted fake agent

`createMockAdapter({ scenarios?, defaultScenario?, timeScale? })`. The prompt's first word picks a scenario
(case-insensitive), else `hello`. `timeScale: 0` removes all delays (tests); `Infinity` durations still hang.

Built-in scenarios (`src/scenarios.ts`): `hello` (echoes prompt + context paths), `slow-stream`, `tool-heavy`,
`permission-storm` (5 approvals), `hang` (tool that never finishes — for interrupt), `error` (turn fails,
session survives), `crash` (session ends with `reason: error`).

DSL (`src/dsl.ts`): `text(s, {chunkSize, chunkDelayMs})`, `delay(ms)`, `tool(name, summary, {input, output,
status, durationMs})`, `permission(action, detail, {options, onAllow, onDeny})`, `error(msg, {fatal})`, `hang()`.

- Every emitted event goes through `parseAgentEvent`; an invalid one ends the session with `reason: error`.
- IDs are deterministic per session: `m<n>`, `c<n>`, `p<n>`.
- One turn at a time: `send` during a turn rejects.
- Tests: `contract.test.ts` runs the testkit (instant and timed); `session.test.ts` covers mock specifics.
