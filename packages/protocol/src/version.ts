/**
 * Protocol semver. Bump on any schema change (see docs/invariants.md):
 * optional field or new event/command type = minor; remove/rename/change meaning or add an enum value = major.
 */
export const PROTOCOL_VERSION = '0.2.0';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export type Compatibility = { ok: true } | { ok: false; reason: string };

/** Peers are compatible when both versions are valid semver with the same major. */
export function checkCompatibility(local: string, remote: string): Compatibility {
  const a = SEMVER.exec(local);
  const b = SEMVER.exec(remote);
  if (!a || !b) return { ok: false, reason: `invalid protocol version: ${!a ? local : remote}` };
  if (a[1] !== b[1]) {
    return { ok: false, reason: `incompatible protocol major: ${local} vs ${remote}` };
  }
  return { ok: true };
}
