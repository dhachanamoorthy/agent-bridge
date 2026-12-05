# Agent Bridge: Architecture Plan (VS Code + PWA)

Dec 2, 2026 · @Moorthy

## 1. Vision, goals and non-goals

The project (Agent Bridge) lets you drive coding agents from a phone while the agent keeps running on your own machine, inside VS Code. Nothing about your repository moves to a vendor-hosted workspace.

**Goals**

- A VS Code extension that sets everything up in one command: server, pairing, agent registry.
- A PWA served by that extension: a clean, Copilot-grade chat panel with streaming, context picker and agent picker.
- Agent-neutral core: Claude Code first, then any ACP-compatible agent, then Copilot and others as their interfaces allow.
- A repository that agents themselves can navigate without guessing: explicit agent files, skills, a generated codemap and recorded decisions.
- Open source, secure by default, easy to extend by writing one adapter.

**Non-goals (v1)**

- Code diff review and file browsing on mobile (reserved in the protocol, built later).
- Hosting or relaying traffic through a cloud service run by this project.
- Replacing any agent's own UI or training or serving models.

**Success criteria**

- From install to first phone message in under 3 minutes.
- A new agent adapter can be added by a contributor in under one day using only the docs in the repo.
- A reconnect after a locked phone loses zero events.
- An agent working on this repo cites real files and symbols: every codemap entry verifies in CI.

## 2. Similar apps and how we differ

Phone control for local coding agents already exists from the vendors and from open-source projects, so this project wins only where they structurally cannot go. The picture below is as of December 2026 and comes from vendor docs, READMEs and store listings; re-check it before each major decision.

| Similar app | What it does | Where traffic goes | Agents |
| --- | --- | --- | --- |
| Claude Code Remote Control | Phone or browser becomes a window into a local Claude Code session | Relayed through Anthropic's API; needs a claude.ai login, not API-key-only | Claude Code |
| GitHub Copilot remote control | Steer Copilot CLI and VS Code sessions from GitHub Mobile or github.com | Through GitHub | Copilot |
| Happy Coder | Open-source mobile and web client with a wrapper CLI, end-to-end encrypted | Encrypted relay server | Claude Code, Codex |
| Happier (a Happy fork) | Same model, wider agent list | Encrypted relay | Claude Code, Codex, Gemini, OpenCode |
| Omnara | Hosted web and mobile command center with voice | Hosted service with an account | Claude Code, Codex |
| CloudCLI UI | Self-hosted web UI for agent CLIs | Self-hosted | Claude Code, Cursor CLI, Codex |
| VibeTunnel | Browser access to terminal sessions | Local server over Tailscale or ngrok | Any terminal agent |
| Copilot Remote Control (VS Code extension) | Extension plus PWA streaming the Copilot chat | Cloudflare tunnel | Copilot |

**How we differ**

1. **Direct path, no relay.** The phone talks to the user's machine over a private network such as Tailscale. No vendor or project server sits in between, so there is nothing to trust except the user's own devices.
2. **No vendor login required.** API keys, enterprise setups and local models work, because the project never depends on a vendor account to bridge sessions.
3. **One chat, any agent.** Adapters let a user pick Claude Code, an ACP agent or later Copilot per session, with the same UI and permission cards. Vendor tools support only their own agent.
4. **Lives inside VS Code.** One command sets up the server, QR pairing and agent checks, and the chat can use editor context (active file, selection, workspace trust) that a terminal wrapper cannot.
5. **An agent-ready repository kit.** The `AGENTS.md`, generated codemap, skills and CI checks from section 7 can be reused in any repo, and none of the apps above offers them.
6. **Open contract and testkit.** Anyone can add an agent by passing the adapter testkit, and the protocol stays mappable to open standards instead of competing with them.

**What we deliberately do not build**

- A hosted cloud, accounts, or any project-run relay.
- Voice features, a native app or a terminal emulator in v1.
- A new standard where ACP or VS Code's open agent protocol already fits.

**Design consequences**

- Treat ACP as the preferred adapter route, and check the VS Code agent host protocol as a possible second.
- Make the private-network setup (Tailscale first) a polished part of onboarding, because the no-relay promise depends on it.
- Keep the PWA install-free and account-free, since that is the visible advantage over store apps with sign-in.

**Validation before heavy investment.** Spend an hour with each of Remote Control, GitHub Mobile remote control and Happy, and write down what annoyed you. Continue only if the no-relay, any-credential and any-agent gaps still matter to real users. Ask five developers whether they would pick this over the vendor option, and why.

**Sources:** [Claude Code Remote Control docs](https://code.claude.com/docs/en/remote-control) · [GitHub changelog on Copilot remote control](https://github.blog/changelog/2026-05-18-remote-control-for-copilot-cli-sessions-now-generally-available-on-mobile-web-and-vs-code/) · [VS Code Wrapped, Universe 2026](https://code.visualstudio.com/blogs/2026/10/28/vscode-wrapped) · [Happy on GitHub](https://github.com/slopus/happy) · [Happier on the App Store](https://apps.apple.com/us/app/-/id6758554297) · [Omnara](https://ycombinator.com/companies/omnara) · [CloudCLI UI](https://github.com/siteboon/claudecodeui) · [VibeTunnel](https://github.com/amantus-ai/vibetunnel) · [Copilot Remote Control extension write-up](https://dev.to/imatulsrivas/i-built-a-vs-code-extension-so-you-can-respond-to-github-copilot-agent-from-your-phone-n0o)

## 3. Architecture principles

Every later decision is checked against these. Where two conflict, the lower number wins.

1. **Local-first and private.** Code, prompts and sessions stay on the user's machine unless the chosen agent itself calls a hosted model. The project never operates a relay.
2. **Secure by default.** No unauthenticated listener, ever. Binding is loopback or a private-network interface only, and every device is paired with a revocable token.
3. **The protocol is the product.** The PWA and server speak one versioned, agent-neutral event schema. Agent specifics live only in adapters.
4. **Capabilities over assumptions.** Adapters declare what they support (interrupt, resume, permissions, attachments). The UI adapts to the flags and never branches on an agent's name.
5. **Drive agents through supported interfaces.** Use SDKs, CLIs and ACP. Do not scrape another extension's webview.
6. **Replayable and idempotent.** Every event has a sequence number, so a client can reconnect and ask for everything after seq N.
7. **Agent-legible repository.** Facts an agent needs must be written down, generated or verifiable in CI. Anything an agent would otherwise guess should be a file.
8. **Small, boring dependencies.** A thin extension host, a small server, a lightweight PWA. Each added dependency needs a recorded reason.

**Constraints**

- The extension runs inside the VS Code extension host, so heavy work goes to a child process.
- Mobile browsers suspend background sockets, so reconnection is a core path, not an edge case.
- Remote VS Code setups (SSH, WSL, Codespaces) change where the server runs. The design must work when the extension host is not on the user's desktop.

## 4. System architecture

&#91;embedded content: architecture · phone, extension host, agents\]

The adapter registry (highlighted) is the only place agent-specific code lives; the server, event log and PWA stay identical for every agent.

**Data flow for one message**

1. The PWA sends the prompt plus context references (file paths, selection), never file contents.
2. The server checks the device token, then the context service resolves references into content on the host.
3. The adapter forwards the prompt to its agent and turns the agent's output into protocol events.
4. Each event gets a sequence number in the event log and streams to every connected device.
5. A permission request pauses the agent until a device answers Allow or Deny.

**Deployment variants**

- Local desktop: extension host and agent run on the same machine as the editor.
- Remote VS Code (SSH, WSL, dev container): the extension's workspace side runs where the code lives, so the server and agents run there too. The pairing link must use that machine's reachable address.
- The server is a separate Node module that the extension spawns, so a headless CLI mode can serve machines with no open editor.

## 5. Protocol and event contract

The protocol package is the single source of truth. It holds TypeScript types, runtime validators (zod or valibot) and a JSON Schema export, so adapters, server and PWA validate the same shapes. It is versioned with semver, and every connection starts with a version handshake.

**Envelope.** Every server-to-client message carries `v`, `seq` (monotonic per session), `sessionId`, `agentId`, `ts`, `type` and `data`. An optional `raw` field keeps the agent's original payload for debugging and for renderers that want it.

| Event type | Purpose | Key fields |
| --- | --- | --- |
| `session.started` / `session.ended` | Lifecycle | agent, model, capabilities, workspace |
| `message.delta` | Streamed text chunk | messageId, role, text |
| `message.done` | Message complete | messageId, usage (optional) |
| `tool.call` / `tool.result` | Agent used a tool | callId, name, summary, status |
| `permission.request` | Agent needs approval | requestId, action, detail, options |
| `permission.resolved` | Request no longer waiting (0.3.0) | requestId, optionId (absent = withdrawn) |
| `status` | Agent state | thinking, running, idle, error |
| `diff` | File change (proposed or applied) | path, hunks |

**Client commands:** `session.create`, `prompt.send` (text plus context references), `interrupt`, `permission.respond`, `agents.list`, `files.search`, `sync` (replay from seq N).

**Rules**

- Unknown event types and unknown fields must be ignored, not rejected, so older clients survive newer adapters.
- Events are append-only. A correction is a new event, never a rewrite.
- Context references are paths or ranges relative to the workspace. File contents are read host-side by the context service.
- Capabilities are a flat flag set (`interrupt`, `resume`, `permissions`, `attachments`, `diffs`, `modelSwitch`) sent in `session.started`.

## 6. Adapter model

An adapter is a small module that turns one agent's interface into protocol events and back. It owns process lifecycle, translation and capability reporting, and nothing else.

```ts
interface AgentAdapter {
  id: string;                       // 'claude-code', 'acp', 'mock'
  displayName: string;
  capabilities(): Capabilities;
  listModels?(): Promise<ModelInfo[]>;
  start(opts: StartOptions): Promise<AgentSession>;
}
interface AgentSession {
  events: AsyncIterable<ProtocolEvent>;   // normalized output
  send(prompt: Prompt): Promise<void>;    // text + resolved context
  interrupt?(): Promise<void>;
  respond?(requestId: string, allow: boolean): Promise<void>;
  dispose(): Promise<void>;
}
```

**Planned adapters**

| Adapter | Mechanism | Notes |
| --- | --- | --- |
| `mock` | Scripted fake stream | Ships first. Drives PWA development and contract tests. |
| `claude-code` | Claude Agent SDK in the workspace | Permission callback maps to `permission.request`; sessions resume by ID. |
| `acp` | Agent Client Protocol over stdio | One generic adapter for every agent that speaks ACP. Verify each target agent's current ACP support before promising it. |
| `copilot` | Whatever interface Microsoft exposes | Do not scrape the Copilot Chat webview. Revisit when a supported headless or ACP route exists. |

**Adapter contract tests.** A shared test suite in `packages/adapter-testkit` runs against every adapter: stream ordering, permission round trip, interrupt, resume, malformed input. A new adapter is accepted when it passes the suite.

**Isolation.** Each session runs in its own child process, so a crashing agent cannot take down the extension host. Adapters never touch the network listener or the event log directly, only the `events` iterator.

## 7. Agent context system: making hallucination hard

Agents invent things when a fact is missing, stale or unverifiable. The repository therefore gives every agent four things: where to look, what is true, what is forbidden, and a way to check. Facts that can be derived from code are generated, not hand-written, and CI fails when they drift.

**Layers**

| Layer | File or tool | Written by | Checked by |
| --- | --- | --- | --- |
| Entry point | `AGENTS.md` at root, plus a short nested `AGENTS.md` per package (nearest file wins) | Human | Lint for length and required headings |
| Tool pointers | `CLAUDE.md`, `.github/copilot-instructions.md` and similar, each a one-line pointer to `AGENTS.md` | Generated | CI diff: pointers must match |
| Architecture | `docs/architecture.md`, `docs/invariants.md`, `docs/glossary.md` | Human | Link and symbol checker |
| Decisions | `docs/adr/NNNN-title.md` | Human, one per decision | Template and index check |
| Codemap | `docs/codemap/*.md` and `codemap.json`: package purpose, public exports, signatures, entry points, dependents | Generated from the TypeScript compiler API | `pnpm codemap:check` fails if stale |
| Skills | `agent/skills/<name>/SKILL.md`, synced to each tool's skill folder | Human | Sync check, plus a dry run of each skill's checklist |
| Boundaries | Import rules (for example dependency-cruiser) | Config | Lint in CI |
| Verification | One command, `pnpm check`: lint, types, tests, codemap, docs links | Config | CI |

**What `AGENTS.md` must contain** (under about 150 lines)

1. One-paragraph purpose and the package map with links into the codemap.
2. Exact commands: install, build, test, check, run the extension.
3. Hard rules: the invariants from section 3 in checkable form ("the PWA never imports an adapter").
4. Workflow: read the nearest `AGENTS.md`, query the codemap before using a symbol, run `pnpm check` before finishing.
5. Honesty rule: if a fact is not in the repo or the codemap, say so and ask. Never invent a file, function or event field.

**Skills to write first**

- `add-adapter`: steps, files to touch, testkit to pass.
- `add-event-type`: protocol change, validators, PWA renderer, migration note.
- `add-ui-component`: design tokens, accessibility checklist, story.
- `debug-reconnect`: how to reproduce and inspect replay problems.
- `write-adr` and `release`.

**Anti-hallucination mechanisms, in order of strength**

1. **Types and validators reject invented shapes.** An event with a made-up field fails runtime validation in tests, so the mistake surfaces at once.
2. **Generated codemap with a freshness gate.** An agent can trust it because CI proves it matches the code. A `codemap query <symbol>` command returns the real path and signature.
3. **Boundary lint.** Wrong-layer imports fail the build instead of relying on the agent's judgement.
4. **Doc references are verified.** Any `path#Symbol` mentioned in docs must resolve, or the docs check fails.
5. **Contract tests.** The adapter testkit and protocol snapshot tests catch behaviour an agent assumed.
6. **Decision records.** Settled questions are written down, so agents do not reopen or contradict them.
7. **Small, stable surfaces.** Short files, consistent naming, one place for each concept.

**In the product.** The context picker pre-selects `AGENTS.md` for the active workspace and shows which instruction files the agent loaded. Later, a small read-only MCP server can expose codemap queries to any agent, so tools without native support still get grounded answers.

## 8. Repository layout

A pnpm monorepo in TypeScript. Dependencies point inward: the protocol depends on nothing, and everything else depends on it.

```
/
├─ AGENTS.md                  entry point for every agent
├─ CLAUDE.md, .github/copilot-instructions.md   generated pointers
├─ agent/skills/              canonical skills, synced to tool folders
├─ docs/
│  ├─ architecture.md  invariants.md  glossary.md
│  ├─ adr/                    one file per decision
│  └─ codemap/                generated, never edited by hand
├─ packages/
│  ├─ protocol/               event schema, validators, version
│  ├─ server/                 HTTP + WebSocket, auth, event log
│  ├─ context/                workspace file search and resolution
│  ├─ adapter-testkit/        shared contract tests
│  ├─ adapter-mock/
│  ├─ adapter-claude-code/
│  ├─ adapter-acp/
│  ├─ pwa/                    mobile chat client
│  └─ vscode-extension/       thin host: commands, webview, packaging
├─ tools/                     codemap generator, doc checks, sync scripts
├─ .github/                   CI, issue and PR templates
└─ SECURITY.md  CONTRIBUTING.md  LICENSE
```

**Allowed dependencies**

| Package | May import |
| --- | --- |
| `protocol` | nothing |
| `context`, `server` | `protocol` |
| `adapter-*` | `protocol`, `adapter-testkit` (tests only) |
| `pwa` | `protocol` only. Never a server or adapter package. |
| `vscode-extension` | `server`, `context`, adapters, `protocol` |

These rules are enforced by lint, not just documented.

## 9. VS Code extension design

The extension is a thin host. It wires VS Code to the server and owns no agent logic.

**Setup in one command.** "Agent Bridge: Start" does the following:

1. Starts the server as a child process on a free port, bound to loopback or a detected private interface.
2. Detects a reachable address (Tailscale, LAN) and builds the pairing link.
3. Opens a webview with the QR code, the link, connected devices and a revoke button.
4. Registers installed adapters and checks that each agent is present (for example, the Claude Code CLI).

**Surfaces**

- Status bar item: stopped, running, number of paired devices, agent state.
- Commands: start, stop, show pairing QR, revoke all devices, choose default agent, open logs.
- Settings: port, bind address, default agent, allowed agents, max session length, log level.
- Output channel for server and adapter logs, with secrets redacted.

**VS Code integration points**

- Workspace file search and reads go through `vscode.workspace` APIs, so ignore files and multi-root workspaces behave as users expect.
- Active editor path and selection are offered as one-tap context.
- Workspace trust: the server refuses to start agents in an untrusted workspace.
- Secrets (pairing keys) live in `SecretStorage`, never in settings files.

**Packaging.** The PWA build is bundled into the extension and served by the server as static files with a service worker. Publish to the VS Code Marketplace and Open VSX, with a pre-release channel for testing.

## 10. PWA design

The goal is a Copilot-grade chat panel that feels native on a phone. Chat is the whole v1 product, so quality here matters more than breadth.

**Stack.** Preact or Svelte with Vite, TypeScript, a small CSS-variable design system, a service worker and web manifest. Target a first load under about 150 KB gzipped.

**Architecture**

- **Transport:** a WebSocket client with backoff, heartbeat and `sync(afterSeq)` on reconnect. It also reconnects when the tab returns to the foreground.
- **State:** a pure reducer folds protocol events into sessions and messages. Same events in, same UI out, which makes it easy to test and replay.
- **Renderer registry:** `type -> component`, with an optional per-agent override. Unknown events fall back to a generic card, so a new agent never breaks the UI.
- **Capabilities:** controls render from the capability flags, never from the agent's name.

**Screens and components**

| Area | Behaviour |
| --- | --- |
| Header | Agent picker, model picker (if supported), connection state, session menu |
| Message list | Streaming markdown, syntax-highlighted code blocks with copy, smooth autoscroll that pauses when the user scrolls up |
| Tool cards | Collapsed by default, show name, one-line summary and status, expand for detail |
| Permission card | Plain-language action, Allow and Deny, optional "allow for this session" |
| Composer | Multiline input, send and stop, attach-context button, draft kept across reloads |
| Context picker | Bottom sheet with search over workspace files, recent files, current editor and selection. Chosen items become removable chips above the input. |
| Session drawer | History, new chat, resume, rename |

**Context picker flow.** The PWA sends `files.search` with a query, the host returns paths only, and the user taps to add. On send, the PWA transmits references and the host reads the content. The phone never downloads source files, which also keeps the picker fast on slow networks.

**Quality bar**

- Accessibility: labelled controls, focus order, 44 px touch targets, reduced-motion support, screen-reader announcements for streaming.
- Mobile details: safe-area insets, keyboard-aware composer, pull to reconnect, dark and light themes.
- Resilience: offline shell, clear states for disconnected, reconnecting and agent error, and optimistic send with retry.
- Later: diff viewer and read-only file browser, using the reserved `diff` event.

## 11. Security and threat model

This tool can read files and run commands on a developer's machine, so a leaked pairing token is equivalent to remote code execution. Security is a first-class requirement, not a later hardening step.

| Threat | Mitigation |
| --- | --- |
| Someone on the network reaches the server | Bind to loopback or a private interface only. Refuse `0.0.0.0` unless the user opts in with a warning. |
| Stolen or guessed pairing token | Long random tokens, shown once via QR, short expiry for unused pairings, per-device keys, one-click revoke, rate limiting on failures. |
| Cross-site requests from a malicious web page | Strict `Origin` checks on WebSocket upgrade, no permissive CORS, tokens in headers rather than cookies. |
| Agent runs a destructive command | Permission requests surface on the phone, risky actions require approval by default, and the workspace trust check gates startup. |
| Prompt injection from repository files | Treat file content as data. Show tool calls clearly before approval. Never auto-approve shell commands from the PWA. |
| Path traversal in context references | The host resolves every path against workspace roots and rejects anything outside them or matching ignore rules. |
| Secrets in logs or events | Redact tokens and common secret patterns before logging. Respect ignore files when searching. |
| Server reachable from the internet through an opt-in tunnel (ADR 0011) | The server stays on loopback. The tunnel is machine-scoped and off by default. Pairing codes are single-use and expire after 5 minutes. Failures are limited per client address taken from the proxy headers, which are trusted only from loopback peers. Device tokens can be revoked. |
| TLS ends at a third party (Cloudflare quick tunnel) | The README documents this. The `ssh` tunnel to the user's own server keeps TLS end to end. |
| Plain HTTP on a LAN | Recommend Tailscale or another encrypted overlay. Offer optional TLS. Document the risk of plain LAN use. |
| Malicious or buggy adapter | Adapters run in child processes with a minimal environment, and capabilities are declared and enforced. |

**Process:** publish `SECURITY.md` with a private disclosure address, pin dependencies, run dependency and secret scanning in CI, and write a short threat-model document that is reviewed with each major release. This is a design plan, not a security audit, so get an independent review before a 1.0 release.

## 12. Quality strategy and CI guardrails

The same gates protect human and agent contributions. `pnpm check` runs locally and in CI, and no pull request merges without it passing.

| Gate | What it catches |
| --- | --- |
| Type check and lint | Type errors, forbidden imports between packages |
| Unit tests | Reducer logic, protocol validators, context path resolution |
| Protocol snapshot tests | Accidental breaking changes to events |
| Adapter contract tests | Adapters that stream out of order, drop permissions or ignore interrupt |
| PWA component and end-to-end tests | Broken streaming, reconnect and replay (Playwright against the mock adapter) |
| Extension integration tests | Start, pair, stop flows inside a real VS Code instance |
| Codemap and docs check | Stale codemap, dead links, references to symbols that do not exist |
| Bundle size budget | PWA growth beyond the agreed limit |
| Security scans | Vulnerable dependencies, committed secrets |

**Test strategy.** Build the mock adapter first and treat it as the backbone of testing. It can script slow streams, dropped sockets, long tool calls and permission storms, so the hard mobile cases are tested without any real agent.

**Review rules for agent-written changes.** The PR template asks which `AGENTS.md` and skill were followed, what was verified, and which codemap entries changed. Reviewers reject changes that add facts to docs without a generated or checked source.

**Definition of done:** tests added, `pnpm check` green, docs and ADR updated where behaviour or a decision changed, and the changelog entry written.

## 13. Roadmap and milestones

&#91;embedded content: roadmap · 5 phases, 5 gates\]

Seven weeks reach a public 0.1 release; extensibility work continues after it (the dashed outlines mark work after the public release).

**Assumptions**

- One full-time engineer. For part-time work, scale the calendar, not the scope.
- Weeks count from kickoff, not from fixed dates.
- The mock adapter lets PWA and server work proceed in parallel with the Claude adapter, so a second contributor can start the Claude adapter in week 2.
- Agent files, the codemap generator and CI land in week 1, before feature code, so every later change is made in a grounded repository.
- The Copilot route is research only until Microsoft exposes a supported headless or ACP interface.

## 14. Risks, open questions and decisions

**Risks**

| Risk | Impact | Response |
| --- | --- | --- |
| Copilot exposes no supported way to drive it headlessly | The "works with Copilot" goal slips | Ship Claude and ACP first, treat Copilot as research, and never scrape its webview |
| Mobile browsers suspend sockets | Lost messages, confusing state | Sequence numbers, `sync` replay, and tests with scripted disconnects in the mock adapter |
| A leaked pairing token | Remote code execution on the host | Short-lived tokens, per-device keys, revoke, private-network binding, approvals for risky actions |
| Agent SDKs and ACP change quickly | Adapter breakage | Pin versions, keep adapters thin, run the testkit on a schedule against latest releases |
| Remote VS Code setups change where the server runs | Pairing links point to the wrong machine | Resolve the address on the machine that hosts the workspace, and document SSH, WSL and dev container behaviour |
| Codemap and docs drift | Agents trust stale facts | Generated codemap with a CI freshness gate |

**Open questions for you**

- License (MIT or Apache-2.0), plus a check that "Agent Bridge" is free on GitHub, npm and the VS Code Marketplace.
- Should the server also run headless without VS Code from the start, or only after 0.1?
- Local models only, or is calling a hosted model API from the machine acceptable as the default?
- Is the PWA Preact or Svelte? Pick what the first contributors know best.
- Which ACP agents do you want supported at launch, once their current ACP support is confirmed?

**Initial decision records to write (ADRs)**

1. Monorepo with pnpm workspaces.
2. Agent-neutral event protocol, versioned, validated at runtime.
3. Adapters as the only agent-specific code, tested by a shared testkit.
4. PWA served by the extension, with no hosted relay.
5. Context sent as references, resolved on the host.
6. `AGENTS.md` as the single source for tool-specific instruction files, with a generated codemap as the grounding layer.
7. Private-network binding and token pairing as the default security model.
