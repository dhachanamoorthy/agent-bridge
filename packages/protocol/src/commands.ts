import { z } from 'zod';
import { Capabilities, ContextRef, Id, ModelInfo, RelativePath } from './common.js';

// ---- Command payloads (client -> server) and their result payloads (server -> client). ----

const Hello = z.object({
  protocolVersion: z.string().min(1),
  client: z.object({ name: z.string().min(1), version: z.string().min(1) }),
  /** Per-device token from pairing. Sent in the message, never a cookie (hard rule 6). */
  token: z.string().min(1).optional(),
});
const HelloResult = z.object({ protocolVersion: z.string().min(1) });

const SessionCreate = z.object({
  agentId: Id,
  model: z.string().min(1).optional(),
  /** Resume a prior agent session; only valid when the agent reports `resume`. */
  resumeId: Id.optional(),
});
const SessionCreateResult = z.object({ sessionId: Id });

const PromptSend = z.object({
  sessionId: Id,
  text: z.string().min(1).max(100_000),
  context: z.array(ContextRef).max(100).optional(),
});

const Interrupt = z.object({ sessionId: Id });

const PermissionRespond = z.object({
  sessionId: Id,
  requestId: Id,
  optionId: Id,
});

const AgentsList = z.object({});
const AgentsListResult = z.object({
  agents: z.array(
    z.object({
      id: Id,
      displayName: z.string().min(1),
      capabilities: Capabilities,
      models: z.array(ModelInfo).optional(),
    }),
  ),
});

const FilesSearch = z.object({
  query: z.string().max(256),
  limit: z.int().min(1).max(200).optional(),
});
const FilesSearchResult = z.object({
  files: z.array(z.object({ path: RelativePath })),
});

const Sync = z.object({
  sessionId: Id,
  /** Replay every event with seq > afterSeq. 0 replays from the start. */
  afterSeq: z.int().nonnegative(),
});
const SyncResult = z.object({
  /** Highest seq the server holds for the session after replay. */
  lastSeq: z.int().nonnegative(),
});

/** Liveness probe. Browsers cannot see WebSocket ping frames, so clients ping at the app level. */
const Ping = z.object({});

const Empty = z.object({});

/** Registry of command types -> request and result schemas. A new type also goes in `Command` (tests enforce). */
export const commandSchemas = {
  hello: { data: Hello, result: HelloResult },
  'session.create': { data: SessionCreate, result: SessionCreateResult },
  'prompt.send': { data: PromptSend, result: Empty },
  interrupt: { data: Interrupt, result: Empty },
  'permission.respond': { data: PermissionRespond, result: Empty },
  'agents.list': { data: AgentsList, result: AgentsListResult },
  'files.search': { data: FilesSearch, result: FilesSearchResult },
  sync: { data: Sync, result: SyncResult },
  ping: { data: Ping, result: Empty },
} as const;

export type CommandType = keyof typeof commandSchemas;
export type CommandData<T extends CommandType> = z.infer<(typeof commandSchemas)[T]['data']>;
export type CommandResult<T extends CommandType> = z.infer<(typeof commandSchemas)[T]['result']>;

export function isCommandType(type: string): type is CommandType {
  return Object.hasOwn(commandSchemas, type);
}

/** Client-chosen correlation id; echoed in the response. */
const CommandHeader = z.object({ id: Id });

export const LooseCommand = CommandHeader.extend({ type: z.string().min(1), data: z.unknown() });

export const Command = z.discriminatedUnion('type', [
  CommandHeader.extend({ type: z.literal('hello'), data: Hello }),
  CommandHeader.extend({ type: z.literal('session.create'), data: SessionCreate }),
  CommandHeader.extend({ type: z.literal('prompt.send'), data: PromptSend }),
  CommandHeader.extend({ type: z.literal('interrupt'), data: Interrupt }),
  CommandHeader.extend({ type: z.literal('permission.respond'), data: PermissionRespond }),
  CommandHeader.extend({ type: z.literal('agents.list'), data: AgentsList }),
  CommandHeader.extend({ type: z.literal('files.search'), data: FilesSearch }),
  CommandHeader.extend({ type: z.literal('sync'), data: Sync }),
  CommandHeader.extend({ type: z.literal('ping'), data: Ping }),
]);
export type Command = z.infer<typeof Command>;

// ---- Responses ----

export const ErrorCode = z.enum([
  'bad_request',
  'unauthorized',
  'incompatible_version',
  'not_found',
  'unsupported',
  'rate_limited',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/**
 * Reply to a command. `result` is validated against the command's result schema by the caller,
 * which knows what it sent (see `parseResult`).
 */
export const Response = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('response'), id: Id, ok: z.literal(true), result: z.unknown() }),
  z.object({
    type: z.literal('response'),
    id: Id,
    ok: z.literal(false),
    error: z.object({ code: ErrorCode, message: z.string() }),
  }),
]);
export type Response = z.infer<typeof Response>;
