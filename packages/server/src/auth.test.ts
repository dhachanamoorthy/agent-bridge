import { describe, expect, it, vi } from 'vitest';
import { type DeviceRecord, DeviceRegistry, hashToken } from './auth.js';

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('DeviceRegistry', () => {
  it('exchanges a one-time code for a token and stores only its hash', () => {
    const c = clock();
    const onChange = vi.fn<(d: DeviceRecord[]) => void>();
    const reg = new DeviceRegistry({ now: c.now, onChange });
    const { code, expiresAt } = reg.createPairingCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(expiresAt).toBe(1000 + 5 * 60_000);

    const paired = reg.pair(`${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`, '  Pixel  ');
    expect(paired?.token).toMatch(/^ab1_[A-Za-z0-9_-]{43}$/);
    expect(paired?.device).toMatchObject({ name: 'Pixel', createdAt: 1000 });
    expect(reg.pair(code, 'again')).toBeUndefined();

    const saved = onChange.mock.lastCall?.[0] ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]?.tokenHash).toBe(hashToken(paired?.token ?? ''));
    expect(JSON.stringify(saved)).not.toContain(paired?.token);
  });

  it('expires codes and defaults blank names', () => {
    const c = clock();
    const reg = new DeviceRegistry({ now: c.now, codeTtlMs: 100 });
    const expired = reg.createPairingCode().code;
    c.advance(100);
    expect(reg.pair(expired, 'x')).toBeUndefined();
    const fresh = reg.createPairingCode().code;
    expect(reg.pair(fresh, '   ')?.device.name).toBe('Device');
    expect(reg.pair('WRONG123', 'x')).toBeUndefined();
  });

  it('verifies tokens, tracks lastSeen, revokes and notifies', () => {
    const c = clock();
    const reg = new DeviceRegistry({ now: c.now });
    const a = reg.pair(reg.createPairingCode().code, 'A');
    const b = reg.pair(reg.createPairingCode().code, 'B');
    if (!a || !b) throw new Error('pairing failed');
    c.advance(5);
    expect(reg.verify(a.token)).toMatchObject({ id: a.device.id, lastSeenAt: 1005 });
    expect(reg.verify('ab1_nope')).toBeUndefined();
    expect(reg.verify('not-a-token')).toBeUndefined();

    const revoked: string[] = [];
    const stop = reg.onRevoke((id) => revoked.push(id));
    expect(reg.revoke(a.device.id)).toBe(true);
    expect(reg.revoke(a.device.id)).toBe(false);
    expect(reg.verify(a.token)).toBeUndefined();
    expect(reg.list().map((d) => d.name)).toEqual(['B']);

    reg.revokeAll();
    expect(reg.list()).toEqual([]);
    expect(revoked).toEqual([a.device.id, b.device.id]);
    stop();
    reg.revokeAll();
    expect(revoked).toHaveLength(2);
  });

  it('restores persisted devices', () => {
    const first = new DeviceRegistry();
    let saved: DeviceRecord[] = [];
    const reg = new DeviceRegistry({ onChange: (d) => (saved = d) });
    const paired = reg.pair(reg.createPairingCode().code, 'Phone');
    expect(first.list()).toEqual([]);
    const restored = new DeviceRegistry({ devices: saved });
    expect(restored.verify(paired?.token ?? '')?.name).toBe('Phone');
  });
});
