# 0002. Agent-neutral, versioned, runtime-validated protocol

Status: Accepted · 2026-12-02

## Decision

`packages/protocol` owns the envelope, events and commands as zod schemas with a JSON Schema export and semver version handshake. Unknown types/fields are ignored.

## Why

One contract for all agents and clients; validation catches invented shapes; tolerance keeps old clients working.
