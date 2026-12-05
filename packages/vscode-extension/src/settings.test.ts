import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PORT,
  normalizeBaseUrl,
  offerRestart,
  readAcpAgents,
  readSettings,
} from './settings.js';

const from = (values: Record<string, unknown>) => readSettings((key) => values[key]);

describe('readSettings', () => {
  it('uses safe defaults', () => {
    expect(from({})).toEqual({
      port: DEFAULT_PORT,
      bindAddress: 'auto',
      allowAllInterfaces: false,
      hostnames: [],
      allowedAgents: [],
      logLevel: 'info',
      autoStart: false,
      enableMockAgent: false,
      acpAgents: [],
    });
  });

  it('reads valid values and trims strings', () => {
    expect(
      from({
        port: 0,
        bindAddress: ' tailscale ',
        allowAllInterfaces: true,
        hostnames: ['box.ts.net', ' ', 3],
        pairingUrl: 'https://box.tailnet.ts.net/',
        defaultAgent: 'mock',
        allowedAgents: ['mock'],
        logLevel: 'debug',
        autoStart: true,
        claudeCodePath: ' /opt/claude ',
        enableMockAgent: true,
      }),
    ).toEqual({
      port: 0,
      bindAddress: 'tailscale',
      allowAllInterfaces: true,
      hostnames: ['box.ts.net'],
      pairingUrl: 'https://box.tailnet.ts.net',
      defaultAgent: 'mock',
      allowedAgents: ['mock'],
      logLevel: 'debug',
      autoStart: true,
      claudeCodePath: '/opt/claude',
      enableMockAgent: true,
      acpAgents: [],
    });
  });

  it.each([[-1], [65536], [1.5], ['7420']])('rejects port %j', (port) => {
    expect(from({ port }).port).toBe(DEFAULT_PORT);
  });

  it('ignores bad enums, truthy non-booleans and blank strings', () => {
    const s = from({
      logLevel: 'loud',
      allowAllInterfaces: 'yes',
      defaultAgent: '  ',
      hostnames: 'x',
    });
    expect(s.logLevel).toBe('info');
    expect(s.allowAllInterfaces).toBe(false);
    expect(s.defaultAgent).toBeUndefined();
    expect(s.hostnames).toEqual([]);
  });
});

describe('readAcpAgents', () => {
  it('keeps valid entries and drops malformed, reserved or duplicate ids', () => {
    expect(readAcpAgents(undefined)).toEqual([]);
    expect(readAcpAgents({ id: 'x' })).toEqual([]);
    expect(
      readAcpAgents([
        {
          id: 'my-agent',
          name: ' My Agent ',
          command: ' /bin/agent ',
          args: ['--acp', 3],
          env: { A: '1', B: 2 },
        },
        { id: 'plain', command: 'plain' },
        { id: 'my-agent', command: 'dup' },
        { id: 'claude-code', command: 'x' },
        { id: 'mock', command: 'x' },
        { id: 'Bad Id', command: 'x' },
        { id: 'no-command' },
        { id: 'empty-env', command: 'x', env: { A: 1 } },
        { id: 'array-env', command: 'x', env: ['A'] },
        null,
        'x',
      ]),
    ).toEqual([
      { id: 'my-agent', name: 'My Agent', command: '/bin/agent', args: ['--acp'], env: { A: '1' } },
      { id: 'plain', name: 'plain', command: 'plain', args: [] },
      { id: 'empty-env', name: 'empty-env', command: 'x', args: [] },
      { id: 'array-env', name: 'array-env', command: 'x', args: [] },
    ]);
  });

  it('is read as part of the settings', () => {
    expect(from({ acpAgents: [{ id: 'a', command: 'b' }] }).acpAgents).toEqual([
      { id: 'a', name: 'a', command: 'b', args: [] },
    ]);
  });
});

describe('normalizeBaseUrl', () => {
  it.each([
    ['https://box.ts.net', 'https://box.ts.net'],
    ['https://box.ts.net/', 'https://box.ts.net'],
    ['http://10.0.0.2:7420/bridge/', 'http://10.0.0.2:7420/bridge'],
    ['ftp://box', undefined],
    ['https://u:p@box', undefined],
    ['https://box/?q=1', undefined],
    ['https://box/#x', undefined],
    ['not a url', undefined],
    [undefined, undefined],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeBaseUrl(input)).toBe(expected);
  });
});

describe('contributed settings', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as {
    contributes: { configuration: { properties: Record<string, { scope?: string }> } };
  };
  const props = manifest.contributes.configuration.properties;

  // A workspace's .vscode/settings.json must not open the network or pick a command to run.
  it.each([
    'bindAddress',
    'allowAllInterfaces',
    'hostnames',
    'pairingUrl',
    'claudeCodePath',
    'acpAgents',
  ])('agentBridge.%s is machine scoped', (key) => {
    expect(props[`agentBridge.${key}`]?.scope).toBe('machine');
  });
});

describe('offerRestart', () => {
  const changed =
    (...keys: string[]) =>
    (section: string) =>
      keys.some((k) => k === section || k.startsWith(`${section}.`));

  it('offers a restart for settings that need one', () => {
    expect(offerRestart(changed('agentBridge.port'), false)).toBe(true);
    expect(offerRestart(changed('agentBridge.defaultAgent'), false)).toBe(true);
  });

  it('skips other extensions, live-applied settings and its own default-agent write', () => {
    expect(offerRestart(changed('editor.fontSize'), false)).toBe(false);
    expect(offerRestart(changed('agentBridge.logLevel'), false)).toBe(false);
    expect(offerRestart(changed('agentBridge.autoStart'), false)).toBe(false);
    expect(offerRestart(changed('agentBridge.defaultAgent'), true)).toBe(false);
    // Only that write is suppressed.
    expect(offerRestart(changed('agentBridge.port'), true)).toBe(true);
  });
});
