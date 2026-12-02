import { z } from 'zod';
import { Command, Response } from './commands.js';
import { AgentEvent, ProtocolEvent } from './events.js';
import { PROTOCOL_VERSION } from './version.js';

/** JSON Schema (draft 2020-12) for every wire shape, for non-TS consumers and snapshot tests. */
export function protocolJsonSchema(): Record<string, unknown> {
  const schema = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  return {
    version: PROTOCOL_VERSION,
    event: schema(ProtocolEvent),
    agentEvent: schema(AgentEvent),
    command: schema(Command),
    response: schema(Response),
  };
}
