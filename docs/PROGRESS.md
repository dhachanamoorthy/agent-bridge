# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4.

## Status

- [x] **Phase 0 — Scaffold + guardrails.** Workspace, biome, depcruise, knip, vitest + coverage, lefthook, CI,
      AGENTS.md, ADRs 0001–0007.
- [x] **Phase 1 — Protocol v0** (`PROTOCOL_VERSION` 0.2.0; 4a added `ping`). zod 4 schemas, 9 events, 9 commands,
      tolerant parsers, adapter interfaces, JSON Schema snapshot. See `packages/protocol/AGENTS.md`.
- [x] **Phase 2 — Mock adapter + testkit.** `runAdapterContract`, `validateStream`, mock DSL + scenarios
      (`hello, slow-stream, tool-heavy, permission-storm, hang, error, crash`). See `packages/adapter-testkit/AGENTS.md`.
- [x] **Phase 3 — Server + context.** `startServer` (bind/Host/Origin rules, pairing, revoke, rate limit, heartbeat),
      `SessionManager` + `EventLog` (ring + JSONL), `loadChildAdapter`, `createFsContextService`, redacting
      logger, static PWA + CSP. See the packages' AGENTS.md.
- [x] **Phase 4a — PWA core.** Preact 11 + Vite 8. `Transport` (hello, jittered backoff, `ping` heartbeat,
      `wake()` on visibility/online/pageshow, terminal 4401/4400), pure idempotent reducer (seq dedupe, gap →
      re-sync, truncated replay → `missed`), `Client` glue + session-id persistence, renderer registry +
      fallback card + per-item error boundary, `controlsFor`, pairing (`#pair=<code>`, revoke → re-pair).
      Minimal shell UI (agents, chat, composer). 39 KB gz. See `packages/pwa/AGENTS.md`.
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

Phase 4b. Session prompt:

> Read AGENTS.md, docs/PROGRESS.md, packages/protocol/AGENTS.md and packages/pwa/AGENTS.md.
> Implement Phase 4b (PWA UI) on top of the 4a core. Finish when `pnpm check` is green.

## Known issues / notes

- Unimplemented packages keep placeholder `index.ts` + smoke tests until their phase lands.
- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. Server can reuse `validateStream`.
- Server records user prompts as `role: user` delta/done (`user-<n>`). `resume` is untestable until an
  agent-native resume id reaches the client.
- `sessions.list` deferred (4a): PWA keeps session ids per device, rebuilds via `sync(0)`; other devices can't
  discover them. `ping` added (0.2.0): browsers can't see ws pings; an older server's `unsupported` = alive.
- No permission-resolved event: cards close on local answer, turn end or `not_found`; another device's answer
  shows only at turn end. PWA build/size not in CI yet (4b); `main.tsx`/`browserSocket` covered only by E2E.
- Pairing: HTTP `POST /api/pair {code, deviceName}` → `{deviceId, token, protocolVersion}`. Context ignores `DEFAULT_IGNORE` + passed patterns only; `.gitignore` is not read (vscode impl in Phase 6).
- Server tests run the TS worker via `tsx` (dev dep); Phase 6 must bundle `child/worker` and pass `workerPath`.
- Add workspace deps (e.g. server → context) only when actually imported, or knip fails.
- `pnpm-workspace.yaml` `minimumReleaseAgeExclude` lists very new packages pnpm flagged; prune over time.
- Deviations from architecture §5–6: adapters emit `AgentEvent`; `respond(requestId, optionId)`;
  `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries `token`; `response` frame + `ErrorCode`.
- Enums (status state, end reason, error code) are closed: adding a value is a major bump.
