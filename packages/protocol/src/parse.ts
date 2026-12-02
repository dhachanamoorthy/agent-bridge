import type { z } from 'zod';
import {
  Command,
  type CommandResult,
  type CommandType,
  commandSchemas,
  isCommandType,
  LooseCommand,
  Response,
} from './commands.js';
import { AgentEvent, isEventType, LooseEnvelope, ProtocolEvent } from './events.js';

/**
 * Outcome of parsing an untrusted wire value.
 * - `ok`: known type, valid payload (unknown fields stripped).
 * - `unknown`: well-formed envelope with a type this version does not know — ignore it, don't fail.
 * - `invalid`: malformed; the caller should drop it (and may report `bad_request`).
 */
export type Parsed<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'unknown'; type: string }
  | { kind: 'invalid'; error: string };

function invalid(error: z.ZodError): { kind: 'invalid'; error: string } {
  return { kind: 'invalid', error: error.issues.map(formatIssue).join('; ') };
}

function formatIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String).join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

function classify<T>(
  input: unknown,
  loose: z.ZodType<{ type: string }>,
  isKnown: (type: string) => boolean,
  strict: z.ZodType<T>,
): Parsed<T> {
  const envelope = loose.safeParse(input);
  if (!envelope.success) return invalid(envelope.error);
  if (!isKnown(envelope.data.type)) return { kind: 'unknown', type: envelope.data.type };
  const parsed = strict.safeParse(input);
  return parsed.success ? { kind: 'ok', value: parsed.data } : invalid(parsed.error);
}

/** Parse a server -> client event. */
export function parseEvent(input: unknown): Parsed<ProtocolEvent> {
  return classify(input, LooseEnvelope, isEventType, ProtocolEvent);
}

/** Parse a client -> server command. */
export function parseCommand(input: unknown): Parsed<Command> {
  return classify(input, LooseCommand, isCommandType, Command);
}

/** Parse an adapter's output (before the server stamps the envelope). Unknown types are invalid. */
export function parseAgentEvent(input: unknown): Parsed<AgentEvent> {
  const parsed = AgentEvent.safeParse(input);
  return parsed.success ? { kind: 'ok', value: parsed.data } : invalid(parsed.error);
}

/** Parse a response frame. Validate its `result` with `parseResult` once the command is known. */
export function parseResponse(input: unknown): Parsed<Response> {
  const parsed = Response.safeParse(input);
  return parsed.success ? { kind: 'ok', value: parsed.data } : invalid(parsed.error);
}

/** Validate a successful response's `result` against the schema of the command that was sent. */
export function parseResult<T extends CommandType>(
  type: T,
  result: unknown,
): Parsed<CommandResult<T>> {
  const parsed = commandSchemas[type].result.safeParse(result);
  return parsed.success
    ? { kind: 'ok', value: parsed.data as CommandResult<T> }
    : invalid(parsed.error);
}

export type ServerMessage =
  | { kind: 'event'; event: ProtocolEvent }
  | { kind: 'response'; response: Response }
  | { kind: 'unknown'; type: string }
  | { kind: 'invalid'; error: string };

/** Parse anything the server sends to a client: a response (`type: 'response'`) or an event. */
export function parseServerMessage(input: unknown): ServerMessage {
  if (isRecord(input) && input.type === 'response') {
    const r = parseResponse(input);
    return r.kind === 'ok' ? { kind: 'response', response: r.value } : r;
  }
  const e = parseEvent(input);
  return e.kind === 'ok' ? { kind: 'event', event: e.value } : e;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
