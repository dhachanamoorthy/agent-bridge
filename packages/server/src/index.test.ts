import { describe, expect, it } from 'vitest';
import { SERVER_PROTOCOL } from './index.js';

describe('server', () => {
  it('is wired to the protocol package', () => {
    expect(SERVER_PROTOCOL).toBeTypeOf('string');
  });
});
