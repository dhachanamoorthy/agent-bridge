import { type AgentEvent, type EventData, RelativePath } from '@agent-bridge/protocol';
import type {
  ContentBlock,
  SessionUpdate,
  ToolCall,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from '@agentclientprotocol/sdk';
import { diffHunks } from './line-diff.js';

/** Tool output kept per result; the rest is cut (the phone shows a preview, not a log viewer). */
const MAX_OUTPUT = 8000;

export function clip(text: string, max = MAX_OUTPUT): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more chars)`;
}

/**
 * Show workspace paths relative to the workspace root (ACP payloads carry absolute paths). Windows
 * roots match with either separator (`C:\w\p\` and `C:/w/p/`), as agents use both.
 */
export function relativize(text: string, cwd: string): string {
  const base = cwd.replace(/[\\/]+$/, '');
  if (!base) return text;
  const roots = new Set([`${base}/`, `${base}\\`]);
  if (base.includes('\\')) {
    const posix = base.replaceAll('\\', '/');
    roots.add(`${posix}/`);
  } else if (/^[A-Za-z]:\//.test(base)) {
    roots.add(`${base.replaceAll('/', '\\')}\\`);
  }
  let out = text;
  for (const root of roots) out = out.split(root).join('');
  return out;
}

function blockText(block: ContentBlock): string | undefined {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link':
      return block.title ?? block.name;
    case 'resource':
      return 'text' in block.resource ? block.resource.text : undefined;
    default:
      return undefined;
  }
}

/** Plain-text rendering of a tool call's content for `tool.result.output`. */
export function contentText(
  content: readonly ToolCallContent[] | null | undefined,
  cwd: string,
): string | undefined {
  if (!content || content.length === 0) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (item.type === 'content') {
      const text = blockText(item.content);
      if (text) parts.push(text);
    } else if (item.type === 'diff') {
      parts.push(`${item.oldText == null ? 'Created' : 'Edited'} ${relativize(item.path, cwd)}`);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function outputText(update: ToolCall | ToolCallUpdate, cwd: string): string | undefined {
  const text = contentText(update.content, cwd);
  if (text !== undefined) return text;
  const raw = update.rawOutput;
  if (typeof raw === 'string' && raw !== '') return raw;
  return undefined;
}

/**
 * A workspace-relative path for a diff card, or undefined for a file outside the workspace (its edit
 * is still summarized in the tool result).
 */
export function workspacePath(path: string, cwd: string): string | undefined {
  const rel = relativize(path, cwd);
  if (rel === path && /^([\\/]|[A-Za-z]:)/.test(path)) return undefined;
  return RelativePath.safeParse(rel).success ? rel : undefined;
}

/** FNV-1a, to remember which diffs were sent without keeping file contents. */
function fingerprint(...parts: string[]): string {
  let h = 0x811c9dc5;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      h ^= part.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}:${parts.map((p) => p.length).join(',')}`;
}

export interface OpenCall {
  name: string;
  summary: string;
  kind: ToolKind | undefined;
}

/**
 * Turns ACP `session/update` notifications into protocol events for one session. Stateful: tracks
 * the open assistant message and open tool calls so a turn can be closed cleanly. Thoughts, plans,
 * modes, usage and the agent's echo of the user's prompt are not shown (ADR 0009). Turn ends are
 * left to the session, which owns the `session/prompt` response.
 */
export class Translator {
  readonly #cwd: string;
  readonly #openCalls = new Map<string, OpenCall>();
  readonly #seenCalls = new Set<string>();
  /** Diffs already sent, so a proposal repeated in later updates shows once. */
  readonly #sentDiffs = new Set<string>();
  /** Our id of the open assistant message, and the agent's own message id for it (if any). */
  #message: { id: string; agentId: string | undefined } | undefined;
  #ids = 0;

  constructor(cwd: string) {
    this.#cwd = cwd;
  }

  /** Events for one update (often none). */
  translate(update: SessionUpdate): AgentEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.#chunk(update.content, update.messageId ?? undefined);
      case 'tool_call':
        return this.#call(update);
      case 'tool_call_update':
        return this.#update(update);
      default:
        return [];
    }
  }

  /** Close everything still open (turn end, interrupt, dispose). */
  closeOpen(): AgentEvent[] {
    const out = this.#closeMessage();
    for (const callId of this.#openCalls.keys()) {
      out.push({ type: 'tool.result', data: { callId, status: 'cancelled' } });
    }
    this.#openCalls.clear();
    return out;
  }

  /**
   * `diff` events for the file edits in a tool call's content (proposed or applied), each once. Used
   * for updates and for the tool call inside a permission request, so a proposed edit shows before
   * the user answers.
   */
  diffs(update: Pick<ToolCallUpdate, 'toolCallId' | 'content'>): AgentEvent[] {
    const out: AgentEvent[] = [];
    for (const item of update.content ?? []) {
      if (item.type !== 'diff') continue;
      const path = workspacePath(item.path, this.#cwd);
      if (!path) continue;
      const key = fingerprint(update.toolCallId, path, item.oldText ?? '\0', item.newText);
      if (this.#sentDiffs.has(key)) continue;
      this.#sentDiffs.add(key);
      const hunks = diffHunks(item.oldText, item.newText);
      if (hunks) out.push({ type: 'diff', data: { path, hunks } });
    }
    return out;
  }

  /** Summary of a tool call the agent announced, for its permission card. */
  describe(callId: string): OpenCall | undefined {
    return this.#openCalls.get(callId);
  }

  #closeMessage(): AgentEvent[] {
    const m = this.#message;
    if (!m) return [];
    this.#message = undefined;
    return [{ type: 'message.done', data: { messageId: m.id } }];
  }

  #chunk(content: ContentBlock, agentId: string | undefined): AgentEvent[] {
    if (content.type !== 'text' || content.text === '') return [];
    const out: AgentEvent[] = [];
    if (this.#message && agentId !== undefined && agentId !== this.#message.agentId) {
      out.push(...this.#closeMessage());
    }
    if (!this.#message) {
      this.#ids += 1;
      this.#message = { id: `m${this.#ids}`, agentId };
    }
    out.push({
      type: 'message.delta',
      data: { messageId: this.#message.id, role: 'assistant', text: content.text },
    });
    return out;
  }

  #call(call: ToolCall): AgentEvent[] {
    // A repeated announcement of a known call is an update (agents may re-send the full call).
    if (this.#seenCalls.has(call.toolCallId)) return this.#update(call);
    this.#seenCalls.add(call.toolCallId);
    const name = call.name || call.kind || 'tool';
    const summary = relativize(call.title, this.#cwd) || name;
    this.#openCalls.set(call.toolCallId, { name, summary, kind: call.kind });
    const out: AgentEvent[] = [
      // Text before a tool call is a finished thought; later text starts a new bubble.
      ...this.#closeMessage(),
      { type: 'status', data: { state: 'running', detail: summary } },
      {
        type: 'tool.call',
        data: {
          callId: call.toolCallId,
          name,
          summary,
          ...(call.rawInput === undefined ? {} : { input: call.rawInput }),
        },
      },
    ];
    out.push(...this.#update(call));
    return out;
  }

  #update(update: ToolCall | ToolCallUpdate): AgentEvent[] {
    const callId = update.toolCallId;
    const open = this.#openCalls.get(callId);
    if (!open) return [];
    if (update.title) open.summary = relativize(update.title, this.#cwd);
    const out = this.diffs(update);
    if (update.status !== 'completed' && update.status !== 'failed') return out;
    this.#openCalls.delete(callId);
    const result: EventData<'tool.result'> = {
      callId,
      status: update.status === 'completed' ? 'ok' : 'error',
    };
    const output = outputText(update, this.#cwd);
    if (output !== undefined) result.output = clip(output);
    out.push({ type: 'tool.result', data: result });
    if (this.#openCalls.size === 0) out.push({ type: 'status', data: { state: 'thinking' } });
    return out;
  }
}
