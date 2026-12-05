# AGENTS.md — Agent Bridge

Agent Bridge lets you drive a coding agent (Claude Code first, ACP later) from your phone while it runs on
your own machine inside VS Code. A VS Code extension starts a local server bound to loopback or a private
network (Tailscale), pairs devices with revocable tokens, and serves a PWA chat client. No relay, no vendor
login. Full design: `docs/architecture.md` (read only when a fact below is missing).

## Start here (every session)

1. Read this file and `docs/PROGRESS.md` (current phase, next steps, known issues).
2. Read the nearest `packages/<pkg>/AGENTS.md` if one exists.
3. Code against `packages/protocol` types; do not read other packages' internals unless you are changing them.
4. Run `pnpm check` before finishing, then update `docs/PROGRESS.md` (≤40 lines: done / next / issues).

## Commands

| Task                 | Command                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| Install              | `pnpm install` (Node ≥22, pnpm ≥10)                                          |
| Full gate (CI)       | `pnpm check` — biome, tsc, depcruise, knip, vitest + coverage                |
| Fast gate            | `pnpm check:fast` (no coverage; runs on pre-push)                            |
| Tests only           | `pnpm test` · one package: `pnpm vitest run --project @agent-bridge/<pkg>`   |
| Integration tests    | `pnpm test:integration` (`*.integration.test.ts`: real sockets/processes)    |
| E2E (Playwright)     | `pnpm test:e2e` (builds the PWA; see `e2e/AGENTS.md`)                        |
| Extension (VS Code)  | `pnpm test:vscode` (real VS Code; see `packages/vscode-extension/AGENTS.md`) |
| Claude Code live     | `AB_LIVE=1 pnpm vitest run --project @agent-bridge/adapter-claude-code live` |
| Package .vsix        | `pnpm package:vsix`                                                          |
| Release notes        | `pnpm changeset` (add) · `pnpm changeset version` (bump + CHANGELOG)         |
| Auto-fix lint/format | `pnpm format`                                                                |
| Boundaries only      | `pnpm deps`                                                                  |

## Package map (`packages/`, all named `@agent-bridge/<dir>`)

| Package               | Purpose                                                                       | May import                    |
| --------------------- | ----------------------------------------------------------------------------- | ----------------------------- |
| `protocol`            | Event envelope, events, commands, zod validators, version, adapter interfaces | nothing                       |
| `context`             | Resolve context references to content; file search (host side)                | protocol                      |
| `server`              | HTTP + WebSocket, pairing/auth, event log + replay, session manager           | protocol, context             |
| `adapter-testkit`     | Contract suite all adapters must pass                                         | protocol                      |
| `adapter-mock`        | Scripted fake agent; backbone of tests                                        | protocol (+ testkit in tests) |
| `adapter-claude-code` | Claude Agent SDK adapter                                                      | protocol (+ testkit in tests) |
| `adapter-acp`         | Generic Agent Client Protocol adapter (stdio), user-configured agents         | protocol (+ testkit in tests) |
| `pwa`                 | Preact + Vite mobile chat client                                              | protocol **only**             |
| `vscode-extension`    | Thin host: commands, pairing QR, spawns server                                | anything                      |

Boundaries are enforced by `.dependency-cruiser.cjs`; a violation fails `pnpm check`.
`e2e/` (`@agent-bridge/e2e`) holds the Playwright suite; it is a test harness, not a product package.

## Hard rules (checkable)

1. The PWA never imports `server`, `context` or any adapter.
2. Agent-specific code lives only in `adapter-*`. UI branches on capability flags, never on `agentId`.
3. Every wire message is validated with the `protocol` zod schemas. Unknown event types and unknown fields are
   **ignored, not rejected**. Events are append-only; a correction is a new event.
4. Every event has a monotonic per-session `seq`; clients recover with `sync(afterSeq)`.
5. The phone sends context **references** (workspace-relative paths/ranges), never file contents. The host
   resolves them and rejects paths outside workspace roots or matching ignore rules.
6. No unauthenticated listener. Bind loopback or a private interface; `0.0.0.0` only with explicit opt-in.
   WebSocket upgrades check `Origin`; tokens go in headers/messages, never cookies.
7. Never auto-approve shell commands. Permission requests pause the agent until a device answers.
8. Secrets are never logged: use the redacting logger. Pairing secrets live in VS Code `SecretStorage`.
9. Each agent session runs in a child process; adapters never touch the network listener or event log.
10. New runtime dependency ⇒ one-line reason in the PR and, if architectural, an ADR.
11. No `any`, no non-null `!`, no `console` (biome enforces). Tests sit next to code as `*.test.ts(x)`.

## Workflow conventions

- TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). ESM only.
- Workspace packages export `./src/index.ts` directly (no build step for internal use).
- Prefer pure functions + injected I/O so logic is unit-testable without sockets or VS Code.
- Coverage: protocol, server auth/log, context, PWA reducer ≥ 90%; others ≥ 75%.
- Settled decisions are in `docs/adr/`. Do not contradict an ADR; write a new one to supersede it.

## Honesty rule

If a fact (file, symbol, event field, command, SDK API) is not in this repo or verifiable from it, say so and
ask, or check the official docs. Never invent a file, function, event type or field.
