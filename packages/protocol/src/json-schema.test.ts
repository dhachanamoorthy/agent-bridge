import { describe, expect, it } from 'vitest';
import { protocolJsonSchema } from './json-schema.js';

describe('protocolJsonSchema', () => {
  /**
   * Any wire change shows up as a diff here. If the diff is intended, bump PROTOCOL_VERSION per
   * docs/invariants.md and update with `pnpm vitest run --project @agent-bridge/protocol -u`.
   */
  it('matches the committed snapshot', async () => {
    const json = `${JSON.stringify(protocolJsonSchema(), null, 2)}\n`;
    await expect(json).toMatchFileSnapshot('../schema/protocol.schema.json');
  });
});
