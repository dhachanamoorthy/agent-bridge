import { describe, expectTypeOf, it } from 'vitest';
import type { Command, CommandResult } from './commands.js';
import type { ContextRef } from './common.js';
import type { AgentEvent, ProtocolEvent } from './events.js';

// Checked by `tsc` (pnpm typecheck): unions must narrow on `type`, or consumers lose type safety.
describe('discriminated unions narrow on type', () => {
  it('ProtocolEvent', () => {
    expectTypeOf<Extract<ProtocolEvent, { type: 'message.delta' }>['data']>().toEqualTypeOf<{
      messageId: string;
      role: 'user' | 'assistant';
      text: string;
    }>();
  });

  it('AgentEvent has no envelope header', () => {
    expectTypeOf<Extract<AgentEvent, { type: 'status' }>>().not.toHaveProperty('seq');
    expectTypeOf<Extract<AgentEvent, { type: 'status' }>['data']['state']>().toEqualTypeOf<
      'idle' | 'thinking' | 'running' | 'error'
    >();
  });

  it('Command', () => {
    expectTypeOf<Extract<Command, { type: 'prompt.send' }>['data']['context']>().toEqualTypeOf<
      ContextRef[] | undefined
    >();
    expectTypeOf<CommandResult<'session.create'>>().toEqualTypeOf<{ sessionId: string }>();
  });
});
