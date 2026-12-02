import { describe, expect, it } from 'vitest';
import { PWA_PROTOCOL } from './index.js';

describe('pwa', () => {
  it('is wired to the protocol package', () => {
    expect(PWA_PROTOCOL).toBeTypeOf('string');
  });
});
