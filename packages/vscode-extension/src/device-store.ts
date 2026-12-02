import type { DeviceRecord, Logger } from '@agent-bridge/server';

/** The subset of `vscode.SecretStorage` used here. */
export interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
}

/** Paired devices (token hashes only) live in SecretStorage, never in settings (hard rule 8). */
export const DEVICES_KEY = 'agentBridge.devices.v1';

function isRecord(value: unknown): value is DeviceRecord {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.tokenHash === 'string' &&
    /^[0-9a-f]{64}$/.test(v.tokenHash) &&
    typeof v.createdAt === 'number' &&
    (v.lastSeenAt === undefined || typeof v.lastSeenAt === 'number')
  );
}

/** Stored devices; malformed entries (or a malformed blob) are dropped with a warning. */
export async function loadDevices(secrets: SecretStore, log: Logger): Promise<DeviceRecord[]> {
  const raw = await secrets.get(DEVICES_KEY);
  if (raw === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log.warn('stored devices are unreadable; starting with none');
    return [];
  }
  if (!Array.isArray(parsed)) {
    log.warn('stored devices are unreadable; starting with none');
    return [];
  }
  const devices = parsed.filter(isRecord);
  if (devices.length !== parsed.length) log.warn('dropped malformed stored devices');
  return devices.map((d) => {
    const record: DeviceRecord = {
      id: d.id,
      name: d.name,
      tokenHash: d.tokenHash,
      createdAt: d.createdAt,
    };
    if (d.lastSeenAt !== undefined) record.lastSeenAt = d.lastSeenAt;
    return record;
  });
}

/**
 * A `DeviceRegistry.onChange` handler: writes run one after another so an older list never overwrites
 * a newer one. `flush()` resolves once every queued write has finished.
 */
export function createDeviceSaver(
  secrets: SecretStore,
  log: Logger,
): { save(devices: DeviceRecord[]): void; flush(): Promise<void> } {
  let chain: Promise<void> = Promise.resolve();
  return {
    save(devices) {
      const value = JSON.stringify(devices);
      chain = chain
        .then(() => secrets.store(DEVICES_KEY, value))
        .catch((e: unknown) => log.error('saving paired devices failed', { error: e }));
    },
    flush: () => chain,
  };
}
