# packages/adapter-acp — any agent that speaks ACP on stdio

`createAcpAdapter({ id, displayName, command, args?, env?, connect? })`: one generic adapter (ADR 0009);
the extension makes one per `agentBridge.acpAgents` entry. ACP v1 through `@agentclientprotocol/sdk`
pinned at `2.12.1` (read its `dist/v1/schema/types.gen.d.ts` before changing behavior; do not guess
fields). One agent process per session; a turn is one `session/prompt` until its response.

| File                         | Holds                                                                    |
| ---------------------------- | ------------------------------------------------------------------------ |
| `src/adapter.ts`             | Options, capabilities, `start` → `AcpSession.open`                       |
| `src/session.ts`             | Handshake, turn lifecycle, permissions ⇄ `respond`, cancel, stop reasons |
| `src/line-diff.ts`           | Old/new text → unified-diff hunks (pure, no dependency)                  |
| `src/translate.ts`           | `Translator`: `session/update` → protocol events (pure, stateful)        |
| `src/transport.ts`           | `spawnConnector`: child process + `ndJsonStream`, stderr tail on exit    |
| `src/fake-agent.test-helper` | Scripted ACP agent (the SDK's `agent()` app), connected in-process       |

## Mapping

- `initialize` offers **no** client capabilities (fs read/write and terminal are `false`); protocol
  version must equal the SDK's `PROTOCOL_VERSION` (1). `session/new` with the workspace `cwd`, no MCP
  servers. `auth_required` (-32000) → "sign in by running it once in a terminal".
- `agent_message_chunk` text → `message.delta`; a new agent `messageId` or a tool call closes the
  message. Thoughts, plans, modes, usage, commands and user-message echoes are not shown.
- `tool_call` → `status: running` + `tool.call` (summary = title, workspace paths made relative);
  `tool_call_update` completed/failed → `tool.result` (text content, "Edited/Created <path>" for diffs,
  string `rawOutput`; clipped to 8000 chars).
- `diff` content (old/new text) → a `diff` event with unified hunks (`line-diff.ts`: LCS, 3 lines of
  context, one replace block past 2M cells, skipped past 3000 lines), each distinct edit once. A diff in
  a permission request's tool call is emitted just before `permission.request` (proposal first).
  Files outside the workspace get no diff (path must pass `RelativePath`), only the text summary.
- `session/request_permission` → `permission.request`; options keep the agent's labels and order, ids
  become `o1…`, `allow_*` → allow, `reject_*` → deny. It waits for `respond` (hard rule 7).
- Interrupt: answer pending asks `cancelled`, notify `session/cancel`, wait ≤10 s for the response.
- Stop reasons: `end_turn` → idle, `cancelled` → idle/interrupted, `max_tokens`/`max_turn_requests`/
  `refusal` → error. A rejected prompt → error status (session continues). Process exit → `session.ended`
  error with exit code and stderr tail.

## Rules

- Never select an `allow_*` option without the phone. Never offer fs/terminal without a new ADR.
- No shell: `command` + `args` are spawned as given. `resume: false`, `diffs: true`, `modelSwitch: false`.

## Tests

- `contract.test.ts`: the testkit against the fake agent. `session.test.ts`, `translate.test.ts`.
- `transport.integration.test.ts`: a real ACP agent script over stdio in a child process.
