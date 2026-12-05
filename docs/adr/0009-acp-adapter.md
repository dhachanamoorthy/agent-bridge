# 0009. One generic ACP adapter, user-configured agents, no client fs or terminal

Status: Accepted · 2026-12-05

## Decision

`adapter-acp` speaks the Agent Client Protocol (v1) over stdio through `@agentclientprotocol/sdk`
(pinned). It is one generic adapter: the user lists ACP agents in `agentBridge.acpAgents`
(`{id, name, command, args}`), and each entry becomes its own agent in the picker. No agent presets
ship. Agent Bridge advertises no client capabilities: `fs.readTextFile`, `fs.writeTextFile` and
`terminal` are all `false`. Every `session/request_permission` goes to the phone and waits for an
answer; Agent Bridge never selects an `allow_*` option on its own.

## Why

ACP agents change their launch flags and install routes often, and architecture.md asks that each
agent's ACP support be verified before it is promised: a generic, configured command promises
nothing we have not checked. Offering fs or terminal would make the host read, write and execute on
the agent's behalf, a second permission and path-policy surface beside hard rules 5 and 7. Without
them the agent uses its own tools and asks through `session/request_permission`, which maps directly
onto `permission.request`.

## Consequences

- An agent that needs client fs/terminal to work at all will refuse or degrade; revisit with a new
  ADR (fs read behind the context resolver's root and ignore rules is the likely first step).
- `allow_always` / `reject_always` options are shown as offered; remembering the choice is the
  agent's job, not ours.
- Thoughts, plans, modes, config options and usage updates are not shown in this version.
- The configured command runs with the user's environment in the workspace `cwd`. It is the user's
  own setting (like `claudeCodePath`), and the workspace must be trusted.
- Updating the pinned SDK is deliberate: re-read its `types.gen.d.ts`, rerun the fixture tests.
