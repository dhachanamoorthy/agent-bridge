import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import {
  type AgentEvent,
  PROTOCOL_VERSION,
  type ProtocolEvent,
  parseEvent,
} from '@agent-bridge/protocol';

export interface EventLogOptions {
  sessionId: string;
  agentId: string;
  /** Events kept in memory for fast `sync`. Default 5000. */
  capacity?: number;
  /** Append-only JSONL file; lets `sync` replay events older than the ring. */
  file?: string;
  now?: () => number;
}

/**
 * Per-session append-only log (hard rule 4). Stamps the envelope with a monotonic `seq` starting at 1.
 * Recent events live in a ring buffer; with `file`, every event is also appended as one JSON line.
 */
export class EventLog {
  readonly #opts: EventLogOptions;
  readonly #capacity: number;
  readonly #ring: ProtocolEvent[] = [];
  readonly #now: () => number;
  #fd: number | undefined;
  #seq = 0;

  constructor(opts: EventLogOptions) {
    this.#opts = opts;
    this.#capacity = Math.max(1, opts.capacity ?? 5000);
    this.#now = opts.now ?? Date.now;
    if (opts.file) this.#fd = openSync(opts.file, 'a', 0o600);
  }

  get lastSeq(): number {
    return this.#seq;
  }

  append(event: AgentEvent): ProtocolEvent {
    // Spreading keeps the discriminated union intact; header fields override anything the adapter set.
    const stamped = {
      ...event,
      v: PROTOCOL_VERSION,
      seq: ++this.#seq,
      sessionId: this.#opts.sessionId,
      agentId: this.#opts.agentId,
      ts: this.#now(),
    } as ProtocolEvent;
    this.#ring.push(stamped);
    if (this.#ring.length > this.#capacity) this.#ring.shift();
    if (this.#fd !== undefined) writeSync(this.#fd, `${JSON.stringify(stamped)}\n`);
    return stamped;
  }

  /**
   * Every held event with `seq > afterSeq`, in order. Older than the ring falls back to the file; without
   * one, the replay starts at the oldest event still in memory (the client sees the gap in `seq`).
   */
  replay(afterSeq: number): ProtocolEvent[] {
    const oldest = this.#ring[0]?.seq ?? this.#seq + 1;
    if (afterSeq + 1 >= oldest || !this.#opts.file) {
      return this.#ring.filter((e) => e.seq > afterSeq);
    }
    const fromFile: ProtocolEvent[] = [];
    for (const line of readFileSync(this.#opts.file, 'utf8').split('\n')) {
      if (line === '') continue;
      const parsed = parseEvent(JSON.parse(line));
      if (parsed.kind === 'ok' && parsed.value.seq > afterSeq && parsed.value.seq < oldest) {
        fromFile.push(parsed.value);
      }
    }
    return [...fromFile, ...this.#ring];
  }

  close(): void {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
  }
}
