# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4.

## Status

- [x] **Phase 0 — Scaffold + guardrails.** Workspace, biome, depcruise boundaries (verified: pwa→server fails),
      knip, vitest projects + coverage, lefthook, CI, AGENTS.md, ADRs 0001–0007.
- [x] **Phase 1 — Protocol. FROZEN v0 (`PROTOCOL_VERSION` 0.1.0).** zod 4 schemas for envelope, 9 events,
      8 commands (+ typed results), `response` frame, `ContextRef`, `Capabilities`; tolerant parsers
      (`ok`/`unknown`/`invalid`); `AgentAdapter`/`AgentSession`; JSON Schema snapshot; 100% coverage (gate 90%).
      See `packages/protocol/AGENTS.md`.
- [x] **Phase 2 — Mock adapter + testkit.** `runAdapterContract(name, opts)` (metadata, lifecycle, turns,
      permissions, interrupt, dispose), pure `validateStream`, `EventRecorder`; mock DSL
      (`text, delay, tool, permission, error, hang`) + scenarios `hello, slow-stream, tool-heavy,
      permission-storm, hang, error, crash`; `timeScale`. Contract text in `packages/adapter-testkit/AGENTS.md`.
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

Phase 3. Session prompt:

> Read AGENTS.md, docs/PROGRESS.md, packages/protocol/AGENTS.md and packages/adapter-testkit/AGENTS.md.
> Implement Phase 3 (server + context) against the mock adapter. Finish when `pnpm check` is green.

## Known issues / notes

- Packages not yet implemented still have placeholder `index.ts` + smoke tests; replace them as each phase lands.
- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. Server can reuse `validateStream`.
- Open for Phase 3: adapters do not echo the user prompt — the server must record it (e.g. a `role: user`
  `message.delta`/`done` pair). `resume` is untestable until an agent-native resume id reaches the client.
- Add workspace deps (e.g. server → context) only when actually imported, or knip fails.
- `pnpm-workspace.yaml` `minimumReleaseAgeExclude` lists very new packages pnpm flagged; prune over time.
- Phase 1 deviations from architecture §5–6 (sketch, not ADR): adapters emit `AgentEvent` (no envelope);
  `AgentSession.respond(requestId, optionId)` instead of `allow: boolean`, since `permission.request`
  carries options; `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries the device `token`;
  added `response` frame + `ErrorCode`. Phase 3 may refine `hello`/auth fields (minor bump if additive).
- Enums (status state, end reason, error code) are closed: adding a value is a major bump.
