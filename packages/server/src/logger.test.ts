import { describe, expect, it } from 'vitest';
import { createLogger, type LogRecord, redact, redactText, silentLogger } from './logger.js';

describe('redact', () => {
  it('drops secret keys at any depth, case-insensitively', () => {
    const out = redact({
      token: 'ab1_abc',
      nested: { Authorization: 'Bearer x', list: [{ password: 'p' }], ok: 1 },
      pairingCode: 'ABCD2345',
      deviceId: 'd1',
    });
    expect(out).toEqual({
      token: '[redacted]',
      nested: { Authorization: '[redacted]', list: [{ password: '[redacted]' }], ok: 1 },
      pairingCode: '[redacted]',
      deviceId: 'd1',
    });
  });

  it.each([
    ['token ab1_AAAAAAAAAAAAAAAAAAAAAAAA here', 'token [redacted] here'],
    ['Authorization: Bearer abc.def-ghi', 'Authorization: [redacted]'],
    ['key sk-ant-0123456789abcdefABCD', 'key [redacted]'],
    ['ghp_0123456789abcdefghij0123', '[redacted]'],
    ['AKIAABCDEFGHIJKLMNOP', '[redacted]'],
    ['a -----BEGIN RSA PRIVATE KEY-----\nxyz\n-----END RSA PRIVATE KEY----- b', 'a [redacted] b'],
    ['nothing secret', 'nothing secret'],
  ])('redacts text %j', (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it('handles errors, cycles and primitives', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(redact(cyclic)).toEqual({ a: 1, self: '[circular]' });
    expect(redact(new TypeError('bad Bearer xyz'))).toEqual({
      name: 'TypeError',
      message: 'bad [redacted]',
    });
    expect(redact(null)).toBeNull();
    expect(redact(3)).toBe(3);
  });
});

describe('createLogger', () => {
  it('filters by level, merges child fields and redacts message and fields', () => {
    const records: LogRecord[] = [];
    const log = createLogger({ level: 'info', sink: (r) => records.push(r), now: () => 7 });
    log.debug('hidden');
    log.info('plain');
    log.child({ deviceId: 'd1' }).warn('auth Bearer abc', { token: 'ab1_x', n: 1 });
    log.error('boom');
    expect(records).toEqual([
      { ts: 7, level: 'info', msg: 'plain' },
      {
        ts: 7,
        level: 'warn',
        msg: 'auth [redacted]',
        fields: { deviceId: 'd1', token: '[redacted]', n: 1 },
      },
      { ts: 7, level: 'error', msg: 'boom' },
    ]);
  });

  it('writes JSON lines to stderr by default', () => {
    const writes: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      writes.push(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      createLogger({ level: 'debug' }).debug('hi', { password: 'x' });
    } finally {
      process.stderr.write = original;
    }
    expect(JSON.parse(writes[0] ?? '')).toMatchObject({
      msg: 'hi',
      fields: { password: '[redacted]' },
    });
    silentLogger.error('nothing happens');
  });
});
