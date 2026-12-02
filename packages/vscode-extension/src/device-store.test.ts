import { createLogger, type DeviceRecord, type LogRecord } from '@agent-bridge/server';
import { describe, expect, it } from 'vitest';
import { createDeviceSaver, DEVICES_KEY, loadDevices, type SecretStore } from './device-store.js';

function memory(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(DEVICES_KEY, initial);
  const store: SecretStore = {
    get: async (key) => data.get(key),
    store: async (key, value) => {
      data.set(key, value);
    },
  };
  return { data, store };
}

function logger() {
  const records: LogRecord[] = [];
  return { records, log: createLogger({ level: 'debug', sink: (r) => records.push(r) }) };
}

const device: DeviceRecord = { id: 'd1', name: 'Phone', tokenHash: 'a'.repeat(64), createdAt: 1 };

describe('loadDevices', () => {
  it('returns nothing when nothing is stored', async () => {
    expect(await loadDevices(memory().store, logger().log)).toEqual([]);
  });

  it('round-trips with the saver', async () => {
    const { store } = memory();
    const saver = createDeviceSaver(store, logger().log);
    saver.save([{ ...device, lastSeenAt: 5 }]);
    await saver.flush();
    expect(await loadDevices(store, logger().log)).toEqual([{ ...device, lastSeenAt: 5 }]);
  });

  it('drops malformed entries and extra fields', async () => {
    const { log, records } = logger();
    const stored = JSON.stringify([
      { ...device, extra: 'x' },
      { ...device, tokenHash: 'not-a-hash' },
      { id: 'd3' },
      null,
      { ...device, lastSeenAt: 'later' },
    ]);
    expect(await loadDevices(memory(stored).store, log)).toEqual([device]);
    expect(records.map((r) => r.msg)).toEqual(['dropped malformed stored devices']);
  });

  it.each(['{not json', '{"a":1}'])(
    'starts empty when the blob is unreadable: %s',
    async (blob) => {
      const { log, records } = logger();
      expect(await loadDevices(memory(blob).store, log)).toEqual([]);
      expect(records[0]?.level).toBe('warn');
    },
  );
});

describe('createDeviceSaver', () => {
  it('writes in order so the newest list wins', async () => {
    const { data, store } = memory();
    const slow: SecretStore = {
      get: store.get,
      store: (key, value) =>
        new Promise((resolve) =>
          setTimeout(() => resolve(store.store(key, value)), value === '[]' ? 20 : 0),
        ),
    };
    const saver = createDeviceSaver(slow, logger().log);
    saver.save([]);
    saver.save([device]);
    await saver.flush();
    expect(JSON.parse(data.get(DEVICES_KEY) ?? '')).toEqual([device]);
  });

  it('logs a failed write and keeps going', async () => {
    const { log, records } = logger();
    const { data, store } = memory();
    let fail = true;
    const flaky: SecretStore = {
      get: store.get,
      store: async (key, value) => {
        if (fail) {
          fail = false;
          throw new Error('keychain locked');
        }
        await store.store(key, value);
      },
    };
    const saver = createDeviceSaver(flaky, log);
    saver.save([device]);
    saver.save([]);
    await saver.flush();
    expect(records.map((r) => r.msg)).toEqual(['saving paired devices failed']);
    expect(data.get(DEVICES_KEY)).toBe('[]');
  });
});
