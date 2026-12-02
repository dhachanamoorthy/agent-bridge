import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

/** What is persisted per device. Only a hash of the token is ever stored (Phase 6: SecretStorage). */
export interface DeviceRecord {
  id: string;
  name: string;
  /** sha256 hex of the device token. */
  tokenHash: string;
  createdAt: number;
  lastSeenAt?: number;
}

/** Public view of a device (no hash). */
export interface DeviceInfo {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt?: number;
}

export interface PairingCode {
  code: string;
  expiresAt: number;
}

export interface DeviceRegistryOptions {
  /** Previously persisted devices. */
  devices?: readonly DeviceRecord[];
  /** Called with the full device list whenever it changes; persist it. */
  onChange?: (devices: DeviceRecord[]) => void;
  /** Pairing-code lifetime. Default 5 minutes. */
  codeTtlMs?: number;
  now?: () => number;
}

/** Unambiguous upper-case alphabet (no 0/O, 1/I/L). 31^8 ≈ 8.5e11 codes. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const TOKEN_PREFIX = 'ab1_';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Normalize user-typed codes: case-insensitive, separators ignored. */
function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

/**
 * Pairing and device tokens (ADR 0007): a short-lived one-time code is exchanged for a long random
 * per-device token, stored hashed and revocable. Lookups go through the hash, so comparison time does
 * not depend on the secret.
 */
export class DeviceRegistry {
  readonly #devices = new Map<string, DeviceRecord>();
  readonly #byHash = new Map<string, string>();
  readonly #codes = new Map<string, number>();
  readonly #revokeListeners = new Set<(deviceId: string) => void>();
  readonly #opts: DeviceRegistryOptions;
  readonly #now: () => number;

  constructor(opts: DeviceRegistryOptions = {}) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
    for (const d of opts.devices ?? []) {
      this.#devices.set(d.id, { ...d });
      this.#byHash.set(d.tokenHash, d.id);
    }
  }

  /** Issue a one-time pairing code. Several may be outstanding. */
  createPairingCode(): PairingCode {
    this.#pruneCodes();
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    const expiresAt = this.#now() + (this.#opts.codeTtlMs ?? 5 * 60_000);
    this.#codes.set(code, expiresAt);
    return { code, expiresAt };
  }

  /** Exchange a valid code for a new device token. The code is consumed. Undefined if invalid/expired. */
  pair(code: string, deviceName: string): { device: DeviceInfo; token: string } | undefined {
    this.#pruneCodes();
    const key = normalizeCode(code);
    if (!this.#codes.has(key)) return undefined;
    this.#codes.delete(key);
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const record: DeviceRecord = {
      id: randomUUID(),
      name: deviceName.trim().slice(0, 100) || 'Device',
      tokenHash: hashToken(token),
      createdAt: this.#now(),
    };
    this.#devices.set(record.id, record);
    this.#byHash.set(record.tokenHash, record.id);
    this.#changed();
    return { device: toInfo(record), token };
  }

  /** The device owning `token`, or undefined. Updates `lastSeenAt` (not persisted on its own). */
  verify(token: string): DeviceInfo | undefined {
    if (!token.startsWith(TOKEN_PREFIX)) return undefined;
    const id = this.#byHash.get(hashToken(token));
    const record = id === undefined ? undefined : this.#devices.get(id);
    if (!record) return undefined;
    record.lastSeenAt = this.#now();
    return toInfo(record);
  }

  revoke(deviceId: string): boolean {
    const record = this.#devices.get(deviceId);
    if (!record) return false;
    this.#devices.delete(deviceId);
    this.#byHash.delete(record.tokenHash);
    this.#changed();
    this.#notifyRevoke(deviceId);
    return true;
  }

  revokeAll(): void {
    const ids = [...this.#devices.keys()];
    this.#devices.clear();
    this.#byHash.clear();
    this.#codes.clear();
    this.#changed();
    for (const id of ids) this.#notifyRevoke(id);
  }

  /** Listen for revocations (to close live connections). Returns an unsubscribe function. */
  onRevoke(listener: (deviceId: string) => void): () => void {
    this.#revokeListeners.add(listener);
    return () => this.#revokeListeners.delete(listener);
  }

  list(): DeviceInfo[] {
    return [...this.#devices.values()].map(toInfo);
  }

  #pruneCodes(): void {
    const now = this.#now();
    for (const [code, expiresAt] of this.#codes) if (expiresAt <= now) this.#codes.delete(code);
  }

  #notifyRevoke(deviceId: string): void {
    for (const listener of this.#revokeListeners) listener(deviceId);
  }

  #changed(): void {
    this.#opts.onChange?.([...this.#devices.values()].map((d) => ({ ...d })));
  }
}

function toInfo(r: DeviceRecord): DeviceInfo {
  const info: DeviceInfo = { id: r.id, name: r.name, createdAt: r.createdAt };
  if (r.lastSeenAt !== undefined) info.lastSeenAt = r.lastSeenAt;
  return info;
}
