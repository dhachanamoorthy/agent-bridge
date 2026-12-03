import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PROTOCOL_VERSION,
  type ProtocolEvent,
  parseServerMessage,
  type Response,
} from '@agent-bridge/protocol';
import * as vscode from 'vscode';
import WebSocket from 'ws';
import type { AgentBridgeTestApi } from '../src/vscode/extension.js';

/** Runs inside VS Code (`pnpm test:vscode`) against the bundled extension in out/. */

interface Client {
  call(type: string, data?: unknown): Promise<Response>;
  until(pred: (e: ProtocolEvent) => boolean): Promise<ProtocolEvent>;
  closed: Promise<number>;
  close(): void;
}

function connect(baseUrl: string): Promise<Client> {
  const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/ws`);
  const events: ProtocolEvent[] = [];
  const pending = new Map<string, (r: Response) => void>();
  let watchers: { pred: (e: ProtocolEvent) => boolean; resolve: (e: ProtocolEvent) => void }[] = [];
  let n = 0;
  ws.on('message', (data) => {
    const msg = parseServerMessage(JSON.parse(data.toString()));
    if (msg.kind === 'response') pending.get(msg.response.id)?.(msg.response);
    if (msg.kind !== 'event') return;
    events.push(msg.event);
    const event = msg.event;
    watchers = watchers.filter((w) => {
      if (!w.pred(event)) return true;
      w.resolve(event);
      return false;
    });
  });
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
  return new Promise((resolve, reject) => {
    ws.once('error', reject);
    ws.once('open', () =>
      resolve({
        closed,
        close: () => ws.close(),
        call: (type, data = {}) =>
          new Promise((done) => {
            const id = `r${++n}`;
            pending.set(id, done);
            ws.send(JSON.stringify({ id, type, data }));
          }),
        until: (pred) => {
          const found = events.find(pred);
          return found
            ? Promise.resolve(found)
            : new Promise((done) => watchers.push({ pred, resolve: done }));
        },
      }),
    );
  });
}

async function hello(c: Client, token: string): Promise<Response> {
  return c.call('hello', {
    protocolVersion: PROTOCOL_VERSION,
    client: { name: 'vscode-test', version: '1' },
    token,
  });
}

function result<T>(r: Response): T {
  assert.ok(r.ok, `command failed: ${JSON.stringify(r)}`);
  return r.result as T;
}

describe('Agent Bridge extension', () => {
  let api: AgentBridgeTestApi;
  let token: string;
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const privateFile = join(root, 'private-notes.txt');

  function serverUrl(): string {
    const state = api.bridge.state;
    assert.equal(state.status, 'running');
    return state.serverUrl;
  }

  before(async () => {
    await writeFile(privateFile, 'Ignored by .gitignore; the phone must not see this.\n');
    const ext = vscode.extensions.getExtension<AgentBridgeTestApi>('agent-bridge.agent-bridge');
    assert.ok(ext, 'extension is installed');
    api = await ext.activate();
  });

  after(async () => {
    await vscode.commands.executeCommand('agentBridge.stop');
    await rm(privateFile, { force: true });
  });

  it('registers its commands and starts stopped', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      'start',
      'stop',
      'showPairing',
      'revokeAll',
      'chooseDefaultAgent',
      'openLogs',
    ]) {
      assert.ok(commands.includes(`agentBridge.${id}`), id);
    }
    assert.equal(api.bridge.state.status, 'stopped');
  });

  it('starts, shows a pairing code and serves the PWA', async () => {
    await vscode.commands.executeCommand('agentBridge.start');
    const url = serverUrl();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const pairing = api.shownPairing();
    assert.ok(pairing, 'the pairing panel shows a code');
    assert.ok(pairing.link.startsWith(`${url}/#pair=`));
    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<!doctype html>/i);

    const res = await fetch(`${url}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairing.code, deviceName: 'Test phone' }),
    });
    assert.equal(res.status, 200);
    token = ((await res.json()) as { token: string }).token;
    const state = api.bridge.state;
    assert.ok(state.status === 'running' && state.devices.some((d) => d.name === 'Test phone'));
  });

  it('chats with the bundled mock agent in a child process', async () => {
    const c = await connect(serverUrl());
    result(await hello(c, token));
    const { agents } = result<{ agents: { id: string }[] }>(await c.call('agents.list'));
    // The fixture enables the mock; Claude Code is listed too where its CLI is installed.
    assert.ok(agents.some((a) => a.id === 'mock'));
    const { sessionId } = result<{ sessionId: string }>(
      await c.call('session.create', { agentId: 'mock' }),
    );
    result(await c.call('prompt.send', { sessionId, text: 'hello' }));
    await c.until((e) => e.type === 'message.done' && !e.data.messageId.startsWith('user-'));
    await c.until((e) => e.type === 'status' && e.data.state === 'idle');
    c.close();
  });

  it('searches the workspace through VS Code, honouring .gitignore', async () => {
    const c = await connect(serverUrl());
    result(await hello(c, token));
    const search = async (query: string) =>
      result<{ files: { path: string }[] }>(await c.call('files.search', { query })).files.map(
        (f) => f.path,
      );
    assert.deepEqual(await search('app'), ['src/app.ts']);
    assert.deepEqual(await search('private-notes'), []);
    c.close();
  });

  it('keeps paired devices across a restart (SecretStorage)', async () => {
    await vscode.commands.executeCommand('agentBridge.stop');
    assert.equal(api.bridge.state.status, 'stopped');
    await vscode.commands.executeCommand('agentBridge.start');
    const c = await connect(serverUrl());
    result(await hello(c, token));
    c.close();
  });

  it('revoking every device disconnects it and refuses its token', async () => {
    const c = await connect(serverUrl());
    result(await hello(c, token));
    api.bridge.revokeAll();
    assert.equal(await c.closed, 4401);
    const again = await connect(serverUrl());
    const refused = await hello(again, token);
    assert.equal(refused.ok, false);
    again.close();
  });
});
