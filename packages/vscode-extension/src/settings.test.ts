import { describe, expect, it } from 'vitest';
import { DEFAULT_PORT, normalizeBaseUrl, readSettings } from './settings.js';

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
