import { describe, expect, it } from 'vitest';
import { FailureRateLimiter } from './rate-limit.js';

describe('FailureRateLimiter', () => {
  it('blocks after maxFailures inside the window, then unblocks', () => {
    let t = 0;
    const rl = new FailureRateLimiter({
      maxFailures: 3,
      windowMs: 100,
      blockMs: 1000,
      now: () => t,
    });
    expect(rl.fail('ip')).toBe(false);
    expect(rl.fail('ip')).toBe(false);
    expect(rl.isBlocked('other')).toBe(false);
    expect(rl.fail('ip')).toBe(true);
    expect(rl.isBlocked('ip')).toBe(true);
    rl.succeed('ip'); // success while blocked does not lift the block
    expect(rl.isBlocked('ip')).toBe(true);
    t = 1000;
    expect(rl.isBlocked('ip')).toBe(false);
    expect(rl.isBlocked('ip')).toBe(false);
  });

  it('forgets failures outside the window and after success', () => {
    let t = 0;
    const rl = new FailureRateLimiter({ maxFailures: 2, windowMs: 100, now: () => t });
    rl.fail('ip');
    t = 150;
    expect(rl.fail('ip')).toBe(false);
    rl.succeed('ip');
    expect(rl.fail('ip')).toBe(false);
    expect(new FailureRateLimiter().isBlocked('x')).toBe(false);
  });
});
