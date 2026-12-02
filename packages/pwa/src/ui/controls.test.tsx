import type { Capabilities } from '@agent-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { controlsFor } from './controls.js';

const caps = (over: Partial<Capabilities> = {}): Capabilities => ({
  interrupt: true,
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
  ...over,
});
const open = { phase: 'open' } as const;

describe('controlsFor', () => {
  it('send when online, idle and not closed', () => {
    expect(
      controlsFor({ connection: open, capabilities: caps(), busy: false, closed: false }),
    ).toEqual({
      send: true,
      stop: false,
      context: true,
      modelPicker: false,
      attach: false,
      resume: false,
    });
    const offline = { phase: 'waiting', attempt: 1, retryInMs: 10 } as const;
    expect(
      controlsFor({ connection: offline, capabilities: caps(), busy: false, closed: false }).send,
    ).toBe(false);
    expect(
      controlsFor({ connection: open, capabilities: caps(), busy: false, closed: true }).send,
    ).toBe(false);
  });

  it('stop only when busy and the agent can be interrupted', () => {
    expect(
      controlsFor({ connection: open, capabilities: caps(), busy: true, closed: false }),
    ).toMatchObject({
      send: false,
      stop: true,
    });
    expect(
      controlsFor({
        connection: open,
        capabilities: caps({ interrupt: false }),
        busy: true,
        closed: false,
      }).stop,
    ).toBe(false);
    expect(
      controlsFor({ connection: open, capabilities: undefined, busy: true, closed: false }).stop,
    ).toBe(false);
  });

  it('optional controls follow capability flags', () => {
    const all = caps({ modelSwitch: true, attachments: true, resume: true });
    expect(
      controlsFor({ connection: open, capabilities: all, busy: false, closed: false }),
    ).toMatchObject({
      modelPicker: true,
      attach: true,
      resume: true,
    });
  });
});
