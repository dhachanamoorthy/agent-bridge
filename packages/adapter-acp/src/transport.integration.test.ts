import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventRecorder, isTurnEnd, validateStream } from '@agent-bridge/adapter-testkit';
import type { AgentEvent } from '@agent-bridge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAcpAdapter } from './adapter.js';
import { spawnConnector } from './transport.js';

const sdk = import.meta.resolve('@agentclientprotocol/sdk');

/** A minimal real ACP agent on stdio: echoes the prompt with its cwd and one env var. */
const AGENT = `
import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdk)};
let cwd = '';
agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }))
  .onRequest('session/new', ({ params }) => { cwd = params.cwd; return { sessionId: 's1' }; })
  .onRequest('session/prompt', async ({ params, client }) => {
    const text = params.prompt[0].text;
    if (text === 'die') { process.stderr.write('fatal: gone'); process.exit(3); }
    await client.notify('session/update', { sessionId: 's1', update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'echo ' + text + ' in ' + process.cwd() + ' ' + process.env.AB_ACP_TEST },
    } });
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`;

describe('ACP over a real child process', () => {
  let dir: string;
  let script: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ab-acp-'));
    script = join(dir, 'agent.mjs');
    await writeFile(script, AGENT);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const adapter = () =>
    createAcpAdapter({
      id: 'stdio',
      displayName: 'Stdio agent',
      command: process.execPath,
      args: [script],
      env: { AB_ACP_TEST: 'env-ok' },
    });

  it('runs a turn over stdio in the workspace, with the configured env', async () => {
    const session = await adapter().start({ cwd: dir });
    const rec = new EventRecorder(session.events);
    await session.send({ text: 'hi', context: [] });
    await rec.waitFor(isTurnEnd, { timeoutMs: 5000, what: 'turn end' });
    const text = (rec.events as AgentEvent[])
      .map((e) => (e.type === 'message.delta' ? e.data.text : ''))
      .join('');
    expect(text).toMatch(/^echo hi in .*ab-acp-.* env-ok$/);
    await session.dispose();
    await rec.waitForClose(5000);
    expect(rec.events.at(-1)).toEqual({ type: 'session.ended', data: { reason: 'disposed' } });
    expect(validateStream(rec.events)).toEqual([]);
  }, 20_000);

  it('ends the session with the exit code and stderr when the agent dies', async () => {
    const session = await adapter().start({ cwd: dir });
    const rec = new EventRecorder(session.events);
    await session.send({ text: 'die', context: [] });
    await rec.waitForClose(5000);
    const last = rec.events.at(-1);
    expect(last).toMatchObject({ type: 'session.ended', data: { reason: 'error' } });
    expect(JSON.stringify(last)).toMatch(/exited \(code 3\): fatal: gone/);
    expect(validateStream(rec.events)).toEqual([]);
  }, 20_000);

  it('explains a command that cannot start', async () => {
    const missing = createAcpAdapter({
      id: 'missing',
      displayName: 'Missing',
      command: join(dir, 'no-such-agent'),
    });
    await expect(missing.start({ cwd: dir })).rejects.toThrow(
      /Missing could not start: could not start/,
    );
  }, 20_000);

  it('close stops a running agent and reports no error', async () => {
    const t = spawnConnector({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
    })(dir);
    t.close();
    t.close();
    await expect(t.exited).resolves.toBeUndefined();
  }, 20_000);
});
