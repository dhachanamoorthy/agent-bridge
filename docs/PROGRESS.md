# Progress (hand-off between sessions — keep ≤ 60 lines)

Decisions: Preact + Vite PWA · MVP = mock + Claude Code adapters (ACP post-0.1) · MIT · headless CLI post-0.1.
Toolchain: pnpm 12, TypeScript 6.0 (TS 7.0 lacks the API dependency-cruiser needs), Biome 2, Vitest 5, zod 4,
Playwright 1.65. Post-0.1: ACP adapter, headless CLI, generated codemap + check, skills, Open VSX, diff viewer.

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
- [x] **Phase 4a — PWA core.** Transport (backoff, `ping`, `wake()`), pure idempotent reducer, `Client`,
      renderer registry + fallback, `controlsFor`, pairing. See `packages/pwa/AGENTS.md`.
- [x] **Phase 4b — PWA UI.** Header (connection + Retry), drawer (history, new chat, rename, remove, theme),
      model picker (`modelSwitch`), streaming markdown (marked + DOMPurify, copy buttons), tool/permission
      cards, composer (drafts, chips, Ctrl/⌘+Enter), context picker (`files.search`, recents, `path:a-b`),
      autoscroll + jump, SR announcer, SW offline shell + manifest + icons, light/dark/system. 73 KB gz;
      `size` script + CI build/size step.
- [x] **Phase 5 — E2E.** `e2e/`: Playwright, iPhone/WebKit + Pixel/Chromium vs real server + child mock.
      Pairing, chat flows, lossless reconnect (wire + DOM), SW offline shell, axe AA light/dark; CI `e2e`
      job. Fixed light `--ok`/`--warn` contrast. See `e2e/AGENTS.md`.
- [ ] **Phase 6 — VS Code extension** (Opus): commands, status bar, settings, SecretStorage, trust gate,
      vscode-backed context, Tailscale/LAN detection, QR webview; esbuild + vsce; `@vscode/test-cli` tests.
- [ ] **Phase 7 — Claude Code adapter + 0.1** (Opus): check current Agent SDK docs first; fixture-based
      testkit run + opt-in live test (`AB_LIVE=1`); changesets, README quickstart, Marketplace pre-release.

## Next

Phase 6. Session prompt:

> Read AGENTS.md and docs/PROGRESS.md. Implement Phase 6 (VS Code extension, see Status; bundle
> `child/worker` too). Finish when `pnpm check`, `pnpm test:e2e` and the extension tests are green.

## Known issues / notes

- Contract decisions (Phase 2): a turn ends with `status` idle/error or `session.ended`; open messages/tool
  calls must be closed before it; `send` resolves on acceptance. User prompts are logged as `role: user`
  delta/done (`user-<n>`). `resume` is untestable until an agent-native resume id reaches the client.
- `sessions.list` deferred (4a): session ids live per device (rebuilt via `sync(0)`). `ping` (0.2.0): an
  older server's `unsupported` = alive. Enums (status, end reason, error code) are closed: new value = major.
- No permission-resolved event: cards close on local answer, turn end or `not_found`; other devices see an
  answer at turn end; after a reload the chosen option is not shown. `main.tsx`/`sw.ts` are E2E-only.
- E2E: WebKit can deliver a frame after its socket closed (replay resends it; harmless). Preact reuses
  the Send node as Stop, so a tap mid-transition interrupts (minor; distinct keys would fix).
- 4b deferrals: no syntax highlighting (copy only, bundle budget); no optimistic user bubble (draft kept until
  `prompt.send` is accepted; the server echoes the prompt); no "resume" in the drawer (needs a resume id);
  no current-editor/selection or AGENTS.md preselect in the picker (needs host API, Phase 6). SW needs a
  secure context: plain-http Tailscale/LAN gets no offline shell (Tailscale Serve https does).
- happy-dom breaks DOMPurify (NodeIterator); `markdown.test.ts` runs in jsdom (dev dep). Server tests and
  E2E run the TS worker via `tsx`; Phase 6 must bundle `child/worker` and pass `workerPath`.
- Pairing: HTTP `POST /api/pair {code, deviceName}` → `{deviceId, token, protocolVersion}`. Context ignores `DEFAULT_IGNORE` + passed patterns only; `.gitignore` is not read (vscode impl in Phase 6).
- `minimumReleaseAgeExclude` (pnpm-workspace): prune over time. Placeholder packages keep smoke tests.
- Deviations from architecture §5–6: adapters emit `AgentEvent`; `respond(requestId, optionId)`;
  `StartOptions` = `{cwd, model?, resumeId?}`; `hello` carries `token`; `response` frame + `ErrorCode`.
