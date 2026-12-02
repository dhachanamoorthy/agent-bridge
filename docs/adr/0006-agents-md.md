# 0006. AGENTS.md as single source of agent instructions

Status: Accepted · 2026-12-02

## Decision

`AGENTS.md` (+ optional per-package files) is canonical; `CLAUDE.md` and `.github/copilot-instructions.md` are pointers. A generated codemap with a CI freshness gate is deferred to post-0.1.

## Why

Avoids divergent instructions; keeps agent context small and verifiable.
