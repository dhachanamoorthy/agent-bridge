# 0003. Adapters are the only agent-specific code

Status: Accepted · 2026-12-02

## Decision

Each agent is an `AgentAdapter` in its own package, run per session in a child process, accepted only when it passes `adapter-testkit`. UI adapts via capability flags.

## Why

Adding an agent never touches server or PWA; crashes are isolated.
