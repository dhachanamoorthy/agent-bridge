# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4.

## Status

- [x] **Phase 0 — Scaffold + guardrails.** Workspace, biome, depcruise boundaries (verified: pwa→server fails),
      knip, vitest projects + coverage, lefthook, CI, AGENTS.md, ADRs 0001–0007.
- [ ] **Phase 1 — Protocol** (Opus): envelope `{v, seq, sessionId, agentId, ts, type, data, raw?}`; events
      `session.started/ended`, `message.delta/done`, `tool.call/result`, `permission.request`, `status`, `diff`
      (reserved); commands `hello` (version handshake), `session.create`, `prompt.send`, `interrupt`,
      `permission.respond`, `agents.list`, `files.search`, `sync`; `Capabilities` flags; `AgentAdapter` /
      `AgentSession` interfaces (architecture §5–6). Tolerant parser → `{kind:'unknown'}`; JSON Schema export +
      snapshot. Gate: coverage ≥ 90%, mark protocol "frozen v0" here.
- [ ] **Phase 2 — Mock adapter + testkit** (Sonnet): `runAdapterContract(factory)`; mock scenario DSL
      (`text, delay, tool, permission, error, hang`), scenarios `hello, slow-stream, tool-heavy, permission-storm`.
- [ ] **Phase 3 — Server + context** (Opus): node:http + ws, bind rules, Origin check, pairing code → per-device
      token (hashed), revoke, rate limit; child-process sessions; event log (ring + JSONL) + `sync`; context
      resolution with traversal rejection; redacting logger; static PWA serving. Add `test:integration`.
- [ ] **Phase 4a — PWA core** (Sonnet): transport (backoff, heartbeat, visibility reconnect, sync), pure
      reducer, renderer registry + fallback card, capability-driven controls, pairing screen.
- [ ] **Phase 4b — PWA UI** (Sonnet): header, streaming markdown (marked + DOMPurify), tool/permission cards,
      composer, context picker + chips, session drawer, SW + manifest, a11y, themes. size-limit ≤ 150 KB gz.
- [ ] **Phase 5 — E2E** (Sonnet): Playwright (iPhone/Pixel, Chromium + WebKit) vs server + mock; reconnect
      spec must show zero lost/duplicate events; axe checks. Add CI job.
- [ ] **Phase 6 — VS Code extension** (Opus): commands, status bar, settings, SecretStorage, trust gate,
      vscode-backed context, Tailscale/LAN detection, QR webview; esbuild + vsce; `@vscode/test-cli` tests.
- [ ] **Phase 7 — Claude Code adapter + 0.1** (Opus): check current Agent SDK docs first; fixture-based
      testkit run + opt-in live test (`AB_LIVE=1`); changesets, README quickstart, Marketplace pre-release.

Post-0.1: ACP adapter, headless CLI, generated codemap + check, skills, Open VSX, diff viewer.

## Next

Phase 1. Session prompt:

> Read AGENTS.md and docs/PROGRESS.md only. Implement Phase 1. Read docs/architecture.md §5–6 only.
> Tests alongside code. Finish when `pnpm check` is green, then update docs/PROGRESS.md.

## Known issues / notes

- Packages currently contain placeholder `index.ts` + smoke tests; replace them as each phase lands.
- Add workspace deps (e.g. server → context) only when actually imported, or knip fails.
- `pnpm-workspace.yaml` `minimumReleaseAgeExclude` lists very new packages pnpm flagged; prune over time.
