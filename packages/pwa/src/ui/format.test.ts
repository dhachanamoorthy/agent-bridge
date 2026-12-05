import { describe, expect, it } from 'vitest';
import { compactNumber, duration, relativeTime } from './format.js';

describe('format', () => {
  it('relative times', () => {
    const now = Date.UTC(2026, 11, 3, 12);
    expect(relativeTime(now + 5000, now)).toBe('now');
    expect(relativeTime(now - 30_000, now)).toBe('now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5m');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3h');
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2d');
    expect(relativeTime(now - 30 * 86_400_000, now)).toMatch(/\w/);
  });

  it('compact numbers', () => {
    expect(compactNumber(950)).toBe('950');
    expect(compactNumber(1000)).toBe('1k');
    expect(compactNumber(1234)).toBe('1.2k');
    expect(compactNumber(34_567)).toBe('35k');
    expect(compactNumber(1_500_000)).toBe('1.5M');
  });

  it('durations', () => {
    expect(duration(-5)).toBe('0ms');
    expect(duration(340)).toBe('340ms');
    expect(duration(4000)).toBe('4s');
    expect(duration(4200)).toBe('4.2s');
    expect(duration(65_000)).toBe('1m 05s');
  });
});
