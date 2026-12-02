# 0001. Monorepo with pnpm workspaces

Status: Accepted · 2026-12-02

## Decision

One pnpm workspace in TypeScript; internal packages export `src/index.ts` directly, no build step for internal use.

## Why

Shared protocol types across server, adapters, PWA and extension with one lockfile and one `pnpm check`.
