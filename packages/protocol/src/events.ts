import { z } from 'zod';
import { Capabilities, Id, RelativePath } from './common.js';

// ---- Event payloads (server -> client). Objects strip unknown fields: tolerated, not rejected. ----

const SessionStarted = z.object({
  agent: z.object({ id: Id, displayName: z.string().min(1) }),
  model: z.string().min(1).optional(),
  capabilities: Capabilities,
  workspace: z.object({ name: z.string().min(1) }),
});

const SessionEnded = z.object({
  reason: z.enum(['completed', 'interrupted', 'error', 'disposed']),
  error: z.string().optional(),
});

const MessageDelta = z.object({
  messageId: Id,
  role: z.enum(['user', 'assistant']),
  text: z.string(),
});

const Usage = z.object({
  inputTokens: z.int().nonnegative().optional(),
  outputTokens: z.int().nonnegative().optional(),
});

const MessageDone = z.object({
  messageId: Id,
  usage: Usage.optional(),
});

const ToolCall = z.object({
  callId: Id,
  name: z.string().min(1),
  /** Human-readable one-liner for the card, e.g. "Read src/app.ts". */
  summary: z.string(),
  input: z.unknown().optional(),
});

const ToolResult = z.object({
  callId: Id,
  status: z.enum(['ok', 'error', 'cancelled']),
  summary: z.string().optional(),
  output: z.string().optional(),
});

const PermissionOption = z.object({
  id: Id,
  label: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
});

const PermissionRequest = z.object({
  requestId: Id,
  /** What the agent wants to do, e.g. "Run shell command". */
  action: z.string().min(1),
  /** The concrete detail, e.g. the command line or file path. */
  detail: z.string(),
  options: z.array(PermissionOption).min(1),
});

/**
 * A `permission.request` is no longer waiting (since 0.3.0): answered (`optionId`, from any device) or
 * withdrawn (no `optionId`: the agent cancelled it, or the turn was interrupted or ended).
 */
const PermissionResolved = z.object({
  requestId: Id,
  optionId: Id.optional(),
});

const Status = z.object({
  state: z.enum(['idle', 'thinking', 'running', 'error']),
  detail: z.string().optional(),
});

const DiffHunk = z.object({
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  lines: z.array(z.string()),
});

/** A file change (proposed or applied) as unified-diff hunks; the PWA renders it as a diff card. */
const Diff = z.object({
  path: RelativePath,
  hunks: z.array(DiffHunk),
});

/** Registry of event types -> payload schema. A new type also goes in both unions below (tests enforce). */
export const eventData = {
  'session.started': SessionStarted,
  'session.ended': SessionEnded,
  'message.delta': MessageDelta,
  'message.done': MessageDone,
  'tool.call': ToolCall,
  'tool.result': ToolResult,
  'permission.request': PermissionRequest,
  'permission.resolved': PermissionResolved,
  status: Status,
  diff: Diff,
} as const;

export type EventType = keyof typeof eventData;
export type EventData<T extends EventType> = z.infer<(typeof eventData)[T]>;

export function isEventType(type: string): type is EventType {
  return Object.hasOwn(eventData, type);
}

// ---- Envelope ----

/** Fields the server stamps on every event. Adapters never set these. */
const EnvelopeHeader = z.object({
  /** Protocol version of the sender. */
  v: z.string().min(1),
  /** Monotonic per session, starting at 1. */
  seq: z.int().min(1),
  sessionId: Id,
  agentId: Id,
  /** Epoch milliseconds. */
  ts: z.int().nonnegative(),
});

/** Envelope with any `type`/`data`; used to classify messages before strict parsing. */
export const LooseEnvelope = EnvelopeHeader.extend({
  type: z.string().min(1),
  data: z.unknown(),
  raw: z.unknown().optional(),
});
export type LooseEnvelope = z.infer<typeof LooseEnvelope>;

/** Agent's original payload, for debugging and renderers that want it. */
const raw = z.unknown().optional();

export const ProtocolEvent = z.discriminatedUnion('type', [
  EnvelopeHeader.extend({ type: z.literal('session.started'), data: SessionStarted, raw }),
  EnvelopeHeader.extend({ type: z.literal('session.ended'), data: SessionEnded, raw }),
  EnvelopeHeader.extend({ type: z.literal('message.delta'), data: MessageDelta, raw }),
  EnvelopeHeader.extend({ type: z.literal('message.done'), data: MessageDone, raw }),
  EnvelopeHeader.extend({ type: z.literal('tool.call'), data: ToolCall, raw }),
  EnvelopeHeader.extend({ type: z.literal('tool.result'), data: ToolResult, raw }),
  EnvelopeHeader.extend({ type: z.literal('permission.request'), data: PermissionRequest, raw }),
  EnvelopeHeader.extend({ type: z.literal('permission.resolved'), data: PermissionResolved, raw }),
  EnvelopeHeader.extend({ type: z.literal('status'), data: Status, raw }),
  EnvelopeHeader.extend({ type: z.literal('diff'), data: Diff, raw }),
]);
export type ProtocolEvent = z.infer<typeof ProtocolEvent>;

/** What an adapter emits; the server stamps the envelope header (seq, ts, ids, v). */
export const AgentEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session.started'), data: SessionStarted, raw }),
  z.object({ type: z.literal('session.ended'), data: SessionEnded, raw }),
  z.object({ type: z.literal('message.delta'), data: MessageDelta, raw }),
  z.object({ type: z.literal('message.done'), data: MessageDone, raw }),
  z.object({ type: z.literal('tool.call'), data: ToolCall, raw }),
  z.object({ type: z.literal('tool.result'), data: ToolResult, raw }),
  z.object({ type: z.literal('permission.request'), data: PermissionRequest, raw }),
  z.object({ type: z.literal('permission.resolved'), data: PermissionResolved, raw }),
  z.object({ type: z.literal('status'), data: Status, raw }),
  z.object({ type: z.literal('diff'), data: Diff, raw }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;
