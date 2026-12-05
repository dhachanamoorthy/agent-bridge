# packages/adapter-claude-code — Claude Code via the Claude Agent SDK

`createClaudeCodeAdapter({ executable?, query? })`, id `claude-code`. One SDK `query()` per session in
streaming-input mode; a turn is one `send` until the SDK's `result` message. SDK pinned at `0.3.332`
(read its `sdk.d.ts` before changing behavior; do not guess SDK fields).

| File                         | Holds                                                                     |
| ---------------------------- | ------------------------------------------------------------------------- |
| `src/adapter.ts`             | Capabilities, model aliases, SDK `Options` (see ADR 0008)                 |
| `src/session.ts`             | `ClaudeCodeSession`: input queue, turn lifecycle, `canUseTool` ⇄ respond  |
| `src/translate.ts`           | `Translator`: SDK messages → protocol events, tracks open text/tool calls |
| `src/instructions.ts`        | Workspace CLAUDE.md text appended to the system prompt (ADR 0010)         |
| `src/describe.ts`            | Tool summaries, permission actions/details, clipping (pure)               |
| `src/fake-query.test-helper` | Scripted fake `query()` emitting real SDK message shapes (fixture tests)  |

## Mapping

- `stream_event` text blocks → `message.delta`/`message.done` (`includePartialMessages: true`); a complete
  `assistant` text block is shown only if its message was not streamed. Thinking blocks are not shown.
- `assistant` `tool_use` → `status: running` + `tool.call` (summary from `describe.ts`); `user`
  `tool_result` → `tool.result` (`is_error` → `error`, output clipped to 8000 chars).
- `canUseTool` → `permission.request` with `allow`/`deny`; it waits for `respond`. Deny tells the model
  "The user denied this from Agent Bridge." Interrupt/dispose deny every pending ask.
- `result` → turn-end `status` (`idle`, `idle`+`interrupted`, or `error` with the SDK's errors).
- Messages with `parent_tool_use_id` (subagents) are not shown; their parent Task/Agent card stands in.
- An SDK stream error or exit ends the session with `reason: error`.

## Rules

- `permissionMode: 'default'` always: never `bypassPermissions`, `acceptEdits` or `auto` (hard rule 7).
  `settingSources: ['user']` only (ADR 0010): the user's own allow rules apply; a repo's
  `.claude/settings*.json` (allow rules, hooks, MCP) never loads. `instructions.ts` appends the root
  `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` to the system prompt (no `@` imports).
- Bundled (in the .vsix) the SDK cannot find its per-platform binary: the extension passes `executable`.
- `resume: false` until a resume id reaches the client; `modelSwitch: false` (model fixed per session).

## Tests

- `contract.test.ts`: the testkit against the fake `query()`. `session.test.ts`, `translate.test.ts`.
- Live (opt-in, spends tokens on your login): `AB_LIVE=1 pnpm vitest run --project
  @agent-bridge/adapter-claude-code live` (`AB_CLAUDE_PATH=` to use a specific `claude`).
