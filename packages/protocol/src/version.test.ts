import { describe, expect, it } from 'vitest';
import { checkCompatibility, PROTOCOL_VERSION } from './version.js';

describe('PROTOCOL_VERSION', () => {
  it('is semver', () => {
    expect(PROTOCOL_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('checkCompatibility', () => {
  it.each([
    ['0.1.0', '0.1.0', true],
    ['0.1.0', '0.4.2', true],
    ['1.2.3', '1.0.0', true],
    ['0.1.0', '1.0.0', false],
    ['2.0.0', '1.9.9', false],
  ])('%s vs %s -> %s', (a, b, ok) => {
    expect(checkCompatibility(a, b).ok).toBe(ok);
  });

  it('explains a major mismatch', () => {
    expect(checkCompatibility('1.0.0', '2.0.0')).toEqual({
      ok: false,
      reason: 'incompatible protocol major: 1.0.0 vs 2.0.0',
    });
  });

  it.each([
    ['x', '1.0.0', 'x'],
    ['1.0.0', '1.0', '1.0'],
  ])('rejects invalid version %s / %s', (a, b, bad) => {
    expect(checkCompatibility(a, b)).toEqual({
      ok: false,
      reason: `invalid protocol version: ${bad}`,
    });
  });
});
