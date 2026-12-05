# 0008. Claude Code runs through the user's own CLI, with manual approvals

Status: Accepted · 2026-12-02 · Settings sources amended by 0010

## Decision

The `claude-code` adapter uses the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned) and points
it at the `claude` executable already installed on the machine (`pathToClaudeCodeExecutable`), found on
`PATH`, in the usual install locations, or via `agentBridge.claudeCodePath`. The SDK's own per-platform
binary is not shipped. Sessions always run with `permissionMode: 'default'`, so every ask goes to
`canUseTool` and from there to the phone. The mock agent is opt-in (`agentBridge.enableMockAgent`).

## Why

The SDK ships Claude Code as ~175 MB per-platform optional packages; a single .vsix cannot carry them
all, and per-platform .vsix files would multiply the release work. The user's CLI already has their
login, settings and updates. Manual permission mode keeps hard rule 7: Agent Bridge never auto-approves,
and the SDK's `auto` classifier is never enabled on the user's behalf.

## Consequences

- Claude Code must be installed; without it the agent is not offered and Start explains why.
- An installed CLI much older than the pinned SDK may reject an option; the session then ends with the
  SDK's error, shown on the phone and in the log. The adapter keeps its option set small for this reason.
- Updating the pinned SDK is a deliberate change: re-read its types, run the fixture and live tests.
