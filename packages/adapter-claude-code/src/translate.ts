import type { AgentEvent, EventData } from '@agent-bridge/protocol';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { clip, resultText, toolSummary } from './describe.js';

type Status = EventData<'status'>;

function record(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/**
 * Turns Agent SDK messages into protocol events for one session. Stateful: tracks open text
 * messages and tool calls so a turn can be closed cleanly. Only the main thread is shown;
 * subagent traffic (`parent_tool_use_id` set) is summarized by its parent Task/Agent tool card.
 * Turn ends (`result`) are left to the session, which knows about interrupts.
 */
export class Translator {
  readonly #cwd: string;
  /** Streamed text blocks, keyed `${apiMessageId}:${index}` → protocol messageId. */
  readonly #openText = new Map<string, string>();
  /** API message ids whose text arrived as stream events (complete copies are then skipped). */
  readonly #streamed = new Set<string>();
  readonly #openCalls = new Set<string>();
  readonly #seenCalls = new Set<string>();
  #apiMessageId = '';
  #ids = 0;

  constructor(cwd: string) {
    this.#cwd = cwd;
  }

  /** Events for one SDK message (often none). */
  translate(msg: SDKMessage): AgentEvent[] {
    switch (msg.type) {
      case 'stream_event':
        return msg.parent_tool_use_id === null ? this.#stream(record(msg.event)) : [];
      case 'assistant':
        return msg.parent_tool_use_id === null ? this.#assistant(msg.message) : [];
      case 'user':
        return msg.parent_tool_use_id === null ? this.#toolResults(msg.message.content) : [];
      default:
        return [];
    }
  }

  /** Close everything still open (turn end, interrupt, dispose). */
  closeOpen(): AgentEvent[] {
    const out: AgentEvent[] = [];
    for (const callId of this.#openCalls) {
      out.push({ type: 'tool.result', data: { callId, status: 'cancelled' } });
    }
    for (const messageId of this.#openText.values()) {
      out.push({ type: 'message.done', data: { messageId } });
    }
    this.#openCalls.clear();
    this.#openText.clear();
    this.#streamed.clear();
    return out;
  }

  #messageId(): string {
    this.#ids += 1;
    return `m${this.#ids}`;
  }

  #stream(event: Record<string, unknown>): AgentEvent[] {
    switch (event.type) {
      case 'message_start': {
        const id = record(event.message).id;
        this.#apiMessageId = typeof id === 'string' ? id : '';
        return [];
      }
      case 'content_block_start': {
        if (record(event.content_block).type !== 'text') return [];
        this.#openText.set(`${this.#apiMessageId}:${String(event.index)}`, this.#messageId());
        this.#streamed.add(this.#apiMessageId);
        return [];
      }
      case 'content_block_delta': {
        const delta = record(event.delta);
        const messageId = this.#openText.get(`${this.#apiMessageId}:${String(event.index)}`);
        if (delta.type !== 'text_delta' || typeof delta.text !== 'string' || !messageId) return [];
        if (delta.text === '') return [];
        return [
          { type: 'message.delta', data: { messageId, role: 'assistant', text: delta.text } },
        ];
      }
      case 'content_block_stop': {
        const key = `${this.#apiMessageId}:${String(event.index)}`;
        const messageId = this.#openText.get(key);
        if (!messageId) return [];
        this.#openText.delete(key);
        return [{ type: 'message.done', data: { messageId } }];
      }
      default:
        return [];
    }
  }

  #assistant(message: { id: string; content: readonly unknown[] }): AgentEvent[] {
    const out: AgentEvent[] = [];
    for (const raw of message.content) {
      const block = record(raw);
      if (block.type === 'text' && typeof block.text === 'string') {
        // Without partial messages (or if streaming missed it), show the complete text once.
        if (this.#streamed.has(message.id) || block.text === '') continue;
        const messageId = this.#messageId();
        out.push(
          { type: 'message.delta', data: { messageId, role: 'assistant', text: block.text } },
          { type: 'message.done', data: { messageId } },
        );
      } else if (block.type === 'tool_use' && typeof block.id === 'string') {
        const callId = block.id;
        if (this.#seenCalls.has(callId) || typeof block.name !== 'string') continue;
        this.#seenCalls.add(callId);
        this.#openCalls.add(callId);
        const summary = toolSummary(block.name, record(block.input), this.#cwd);
        const running: Status = { state: 'running', detail: summary };
        out.push(
          { type: 'status', data: running },
          { type: 'tool.call', data: { callId, name: block.name, summary, input: block.input } },
        );
      }
    }
    return out;
  }

  #toolResults(content: unknown): AgentEvent[] {
    if (!Array.isArray(content)) return [];
    const out: AgentEvent[] = [];
    for (const raw of content) {
      const block = record(raw);
      const callId = block.tool_use_id;
      if (block.type !== 'tool_result' || typeof callId !== 'string') continue;
      if (!this.#openCalls.delete(callId)) continue;
      const result: EventData<'tool.result'> = {
        callId,
        status: block.is_error === true ? 'error' : 'ok',
      };
      const text = resultText(block.content);
      if (text !== undefined) result.output = clip(text);
      out.push({ type: 'tool.result', data: result });
    }
    if (out.length > 0 && this.#openCalls.size === 0) {
      out.push({ type: 'status', data: { state: 'thinking' } });
    }
    return out;
  }
}
