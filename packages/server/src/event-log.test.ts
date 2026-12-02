import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AgentEvent, PROTOCOL_VERSION, parseEvent } from '@agent-bridge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { EventLog } from './event-log.js';

const status = (detail: string): AgentEvent => ({
  type: 'status',
  data: { state: 'running', detail },
});
const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('EventLog', () => {
  it('stamps a valid envelope with monotonic seq', () => {
    const log = new EventLog({ sessionId: 's1', agentId: 'mock', now: () => 42 });
    const a = log.append(status('a'));
    const b = log.append({ ...status('b'), seq: 99 } as unknown as AgentEvent);
    expect(a).toMatchObject({
      v: PROTOCOL_VERSION,
      seq: 1,
      sessionId: 's1',
      agentId: 'mock',
      ts: 42,
    });
    expect(b.seq).toBe(2);
    expect(parseEvent(a).kind).toBe('ok');
    expect(log.lastSeq).toBe(2);
    expect(log.replay(0).map((e) => e.seq)).toEqual([1, 2]);
    expect(log.replay(1).map((e) => e.seq)).toEqual([2]);
    expect(log.replay(2)).toEqual([]);
    expect(new EventLog({ sessionId: 's', agentId: 'a' }).replay(0)).toEqual([]);
  });

  it('keeps only `capacity` events in memory without a file', () => {
    const log = new EventLog({ sessionId: 's', agentId: 'a', capacity: 2 });
    for (const d of ['a', 'b', 'c']) log.append(status(d));
    expect(log.replay(0).map((e) => e.seq)).toEqual([2, 3]);
  });

  it('replays older events from the JSONL file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ab-log-'));
    dirs.push(dir);
    const file = join(dir, 's.jsonl');
    const log = new EventLog({ sessionId: 's', agentId: 'a', capacity: 2, file });
    for (const d of ['a', 'b', 'c', 'd']) log.append(status(d));
    expect(log.replay(0).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(log.replay(1).map((e) => e.seq)).toEqual([2, 3, 4]);
    expect(log.replay(3).map((e) => e.seq)).toEqual([4]);
    log.close();
    log.close();
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(4);
  });
});
