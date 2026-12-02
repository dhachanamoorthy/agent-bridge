import type { Capabilities } from '@agent-bridge/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { byText, click, mount, submit, type, unmount } from '../testing/dom.js';
import { Composer, type ControlSet, controlsFor } from './controls.js';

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

describe('Composer', () => {
  const mounted: HTMLElement[] = [];
  afterEach(async () => {
    for (const el of mounted.splice(0)) await unmount(el);
  });
  const controls = (over: Partial<ControlSet> = {}): ControlSet => ({
    send: true,
    stop: false,
    modelPicker: false,
    attach: false,
    resume: false,
    ...over,
  });

  it('sends trimmed-nonempty text and clears the draft only on success', async () => {
    const onSend = vi.fn(async () => false);
    const el = await mount(<Composer controls={controls()} onSend={onSend} onStop={vi.fn()} />);
    mounted.push(el);
    const textarea = el.querySelector('textarea') as HTMLTextAreaElement;
    const form = el.querySelector('form') as HTMLFormElement;
    const send = byText<HTMLButtonElement>(el, 'button', 'Send');
    expect(send.disabled).toBe(true);
    await type(textarea, '   ');
    await submit(form);
    expect(onSend).not.toHaveBeenCalled();
    await type(textarea, 'hello');
    expect(send.disabled).toBe(false);
    await submit(form);
    expect(onSend).toHaveBeenCalledWith('hello');
    expect(textarea.value).toBe('hello');
    onSend.mockResolvedValue(true);
    await submit(form);
    expect(textarea.value).toBe('');
  });

  it('shows Stop instead of Send while the agent can be interrupted', async () => {
    const onStop = vi.fn();
    const el = await mount(
      <Composer
        controls={controls({ send: false, stop: true })}
        onSend={vi.fn()}
        onStop={onStop}
      />,
    );
    mounted.push(el);
    await click(byText(el, 'button', 'Stop'));
    expect(onStop).toHaveBeenCalled();
  });
});
