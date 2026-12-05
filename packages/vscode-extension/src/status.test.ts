import { describe, expect, it } from 'vitest';
import type { BridgeState } from './bridge.js';
import { statusModel } from './status.js';

const running = (devices: number, localOnly = false): BridgeState => ({
  status: 'running',
  serverUrl: 'http://100.64.0.1:7420',
  phoneUrl: 'http://100.64.0.1:7420',
  bindKind: 'tailscale',
  localOnly,
  agents: [{ id: 'mock', displayName: 'Mock agent' }],
  devices: Array.from({ length: devices }, (_, i) => ({ id: `d${i}`, name: 'P', createdAt: 0 })),
});

describe('statusModel', () => {
  it('stopped starts on click', () => {
    expect(statusModel({ status: 'stopped' })).toMatchObject({
      command: 'agentBridge.start',
      error: false,
    });
  });

  it('starting spins', () => {
    expect(statusModel({ status: 'starting' }).text).toContain('loading~spin');
  });

  it('running counts devices and opens pairing', () => {
    expect(statusModel(running(1))).toMatchObject({
      text: '$(broadcast) 1 device',
      command: 'agentBridge.showPairing',
    });
    expect(statusModel(running(2)).text).toBe('$(broadcast) 2 devices');
    expect(statusModel(running(0)).tooltip).toContain('Agents: Mock agent');
    expect(statusModel(running(0, true)).tooltip).toContain('this computer only');
    expect(statusModel(running(0)).tooltip).not.toContain('this computer only');
  });

  it('marks a public tunnel', () => {
    const model = statusModel({ ...running(1), tunnel: 'ssh' } as BridgeState);
    expect(model.text).toBe('$(globe) 1 device');
    expect(model.tooltip).toContain('Public through a tunnel');
  });

  it('error shows the message and opens the log', () => {
    expect(statusModel({ status: 'error', message: 'port busy' })).toMatchObject({
      command: 'agentBridge.openLogs',
      error: true,
      tooltip: expect.stringContaining('port busy'),
    });
  });
});
