# 0007. Private-network binding and token pairing

Status: Accepted · 2026-12-02 · Amended by 0011 (opt-in public tunnels)

## Decision

Bind loopback or a private interface by default; pair with a short-lived one-time code exchanged for a per-device revocable token; Origin checks on WebSocket upgrade.

## Why

A leaked token equals remote code execution, so the default must be safe.
