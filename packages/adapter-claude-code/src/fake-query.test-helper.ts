/**
 * A scripted stand-in for the SDK's `query()` (fixture tests). It emits the message shapes the
 * real SDK does with `includePartialMessages`, and asks `canUseTool` before running a tool.
 * Script by the prompt's first word: hello · tool · permission · long · fail · crash.
 */
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue } from './queue.js';
import type { QueryFn, QueryHandle } from './session.js';

const SESSION = 'fake-session';
let uuid = 0;
const nextUuid = (): string => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`;

function msg(m: Record<string, unknown>): SDKMessage {
  return { uuid: nextUuid(), session_id: SESSION, parent_tool_use_id: null, ...m } as SDKMessage;
}

export function streamEvent(event: Record<string, unknown>, parent: string | null = null) {
  return msg({ type: 'stream_event', event, parent_tool_use_id: parent });
}

export function assistant(id: string, content: unknown[], parent: string | null = null) {
  return msg({
    type: 'assistant',
    parent_tool_use_id: parent,
    message: { id, type: 'message', role: 'assistant', model: 'fake', content },
  });
}

export function toolResult(toolUseId: string, content: unknown, isError = false) {
  return msg({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }],
    },
  });
}

function result(ok: boolean, errors: string[] = []): SDKMessage {
  return msg(
    ok
      ? { type: 'result', subtype: 'success', is_error: false, result: 'done' }
      : { type: 'result', subtype: 'error_during_execution', is_error: true, errors },
  );
}

/** The partial-message frames for one streamed text block, then its complete copy. */
function streamedText(apiId: string, chunks: string[]): SDKMessage[] {
  return [
    streamEvent({ type: 'message_start', message: { id: apiId } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
    ...chunks.map((text) =>
      streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    ),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    assistant(apiId, [{ type: 'text', text: chunks.join('') }]),
  ];
}

export interface FakeQueryLog {
  options: Options[];
  prompts: string[];
  interrupts: number;
}

/** Returns a `QueryFn` plus a log of what the session sent it. */
export function fakeQuery(): { query: QueryFn; log: FakeQueryLog } {
  const log: FakeQueryLog = { options: [], prompts: [], interrupts: 0 };
  const query: QueryFn = ({ prompt, options }) => {
    log.options.push(options);
    return new FakeQuery(prompt, options, log);
  };
  return { query, log };
}

class FakeQuery implements QueryHandle {
  readonly #out = new AsyncQueue<SDKMessage>();
  readonly #options: Options;
  readonly #log: FakeQueryLog;
  #abort = new AbortController();
  #closed = false;
  #failure: Error | undefined;
  #turn = 0;

  constructor(input: AsyncIterable<SDKUserMessage>, options: Options, log: FakeQueryLog) {
    this.#options = options;
    this.#log = log;
    void this.#drive(input);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    yield* this.#out;
    if (this.#failure) throw this.#failure;
  }

  interrupt(): Promise<unknown> {
    this.#log.interrupts += 1;
    this.#abort.abort();
    return Promise.resolve(undefined);
  }

  close(): void {
    this.#closed = true;
    this.#abort.abort();
    this.#out.close();
  }

  async #drive(input: AsyncIterable<SDKUserMessage>): Promise<void> {
    for await (const m of input) {
      const content = m.message.content;
      const text = typeof content === 'string' ? content : '';
      this.#log.prompts.push(text);
      this.#abort = new AbortController();
      const word = text.trim().split(/\s+/, 1)[0] ?? '';
      if (word === 'crash') {
        this.#failure = new Error('fake crash');
        this.#out.close();
        return;
      }
      await this.#run(word);
    }
    if (!this.#closed) this.#out.close();
  }

  #emit(...messages: SDKMessage[]): void {
    for (const m of messages) this.#out.push(m);
  }

  async #run(word: string): Promise<void> {
    this.#turn += 1;
    const id = `msg_${this.#turn}`;
    const signal = this.#abort.signal;
    switch (word) {
      case 'tool': {
        this.#emit(
          assistant(`${id}a`, [
            {
              type: 'tool_use',
              id: `tu_${this.#turn}`,
              name: 'Read',
              input: { file_path: 'a.ts' },
            },
          ]),
          toolResult(`tu_${this.#turn}`, [{ type: 'text', text: 'export {}' }]),
          ...streamedText(id, ['Read ', 'it.']),
          result(true),
        );
        return;
      }
      case 'permission': {
        const toolUseID = `tu_${this.#turn}`;
        const input = { command: 'rm -rf build' };
        this.#emit(assistant(`${id}a`, [{ type: 'tool_use', id: toolUseID, name: 'Bash', input }]));
        const canUseTool = this.#options.canUseTool;
        if (!canUseTool) throw new Error('canUseTool missing');
        const decision = await canUseTool('Bash', input, {
          signal,
          toolUseID,
          requestId: `req_${this.#turn}`,
        });
        if (signal.aborted) {
          this.#emit(result(false, ['interrupted']));
          return;
        }
        const allowed = decision?.behavior === 'allow';
        this.#emit(
          toolResult(toolUseID, allowed ? 'removed' : 'denied', !allowed),
          ...streamedText(id, [allowed ? 'Removed.' : 'Not removed.']),
          result(true),
        );
        return;
      }
      case 'withdraw': {
        // The SDK aborts its own ask (e.g. the tool call was superseded) and the turn carries on.
        const toolUseID = `tu_${this.#turn}`;
        const input = { command: 'make' };
        this.#emit(assistant(`${id}a`, [{ type: 'tool_use', id: toolUseID, name: 'Bash', input }]));
        const canUseTool = this.#options.canUseTool;
        if (!canUseTool) throw new Error('canUseTool missing');
        const ask = new AbortController();
        setTimeout(() => ask.abort(), 20);
        await canUseTool('Bash', input, { signal: ask.signal, toolUseID, requestId: 'req_w' });
        this.#emit(
          toolResult(toolUseID, 'skipped', true),
          ...streamedText(id, ['Skipped.']),
          result(true),
        );
        return;
      }
      case 'long': {
        this.#emit(
          streamEvent({ type: 'message_start', message: { id } }),
          streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
          streamEvent({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Working' },
          }),
        );
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        this.#emit(result(false, ['aborted']));
        return;
      }
      case 'fail':
        this.#emit(result(false, ['fake failure']));
        return;
      default:
        this.#emit(...streamedText(id, ['Hello ', 'from ', 'Claude.']), result(true));
    }
  }
}
