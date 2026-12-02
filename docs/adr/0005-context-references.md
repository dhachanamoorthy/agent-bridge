# 0005. Context sent as references, resolved on the host

Status: Accepted · 2026-12-02

## Decision

The PWA sends workspace-relative paths/ranges; the host reads content, confining paths to workspace roots and honouring ignore rules.

## Why

Source never travels to the phone; path traversal is checked in one place; fast on slow networks.
