import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCredentials } from '../state/persist.js';
import { byText, click, mount, submit, type, unmount } from '../testing/dom.js';
import { environment, settle } from '../testing/env.js';
import { FakeHost } from '../testing/fake-host.js';
import { Root } from './root.js';

const mounted: HTMLElement[] = [];
afterEach(async () => {
  for (const el of mounted.splice(0)) await unmount(el);
});

describe('Root', () => {
  it('pairs from a QR link, then connects and runs a chat', async () => {
    const host = new FakeHost();
    const { env, wake } = environment(host, { hash: '#pair=ABCD2345' });
    const el = await mount(<Root env={env} initial={undefined} />);
    mounted.push(el);
    expect(env.clearHash).toHaveBeenCalled();
    const code = el.querySelector('#pair-code') as HTMLInputElement;
    expect(code.value).toBe('ABCD2345');
    expect((el.querySelector('#pair-name') as HTMLInputElement).value).toBe('iPhone');

    await submit(el.querySelector('form') as HTMLFormElement);
    await settle();
    expect(loadCredentials(env.storage)).toEqual({ deviceId: 'd1', token: 'tok' });
    expect(el.querySelector('.conn')?.textContent).toBe('Connected');

    await click(byText(el, 'button', 'Mock'));
    await settle();
    expect(el.textContent).toContain('Mock · demo');

    await type(el.querySelector('textarea') as HTMLTextAreaElement, 'hello');
    await submit(el.querySelector('form') as HTMLFormElement);
    await settle();
    expect(host.last.commands('prompt.send')).toHaveLength(1);

    host.emit('s1', { type: 'status', data: { state: 'running', detail: 'Working' } });
    host.emit('s1', {
      type: 'permission.request',
      data: {
        requestId: 'r1',
        action: 'Run shell command',
        detail: 'ls',
        options: [{ id: 'ok', label: 'Allow once', decision: 'allow' }],
      },
    });
    await settle();
    expect(el.textContent).toContain('Working');
    expect(byText(el, 'button', 'Stop')).toBeDefined();
    await click(byText(el, 'button', 'Allow once'));
    await settle();
    expect(el.textContent).toContain('You chose: Allow once');
    await click(byText(el, 'button', 'Stop'));
    await settle();
    expect(host.last.commands('interrupt')).toHaveLength(1);

    host.emit('s1', { type: 'session.ended', data: { reason: 'error', error: 'crashed' } });
    await settle();
    expect(el.textContent).toContain('Session ended: crashed');

    wake.forEach((w) => {
      w();
    });
    expect(host.last.commands('ping')).toHaveLength(1);

    await click(el.querySelector('button[aria-label="Chats"]') as HTMLElement);
    const drawer = el.querySelector('dialog.sheet-side') as HTMLDialogElement;
    expect(drawer.open).toBe(true);
    await click(byText(drawer, 'button', 'New chat'));
    expect(drawer.open).toBe(false);
    expect(el.querySelector('.header-title')?.textContent).toBe('Agent Bridge');
    await click(byText(el, '.sessions button', /Mock · demo.*ended/));
    expect(el.textContent).toContain('Session ended');
  });

  it('shows pairing errors', async () => {
    const host = new FakeHost();
    const { env } = environment(host, {
      fetch: vi.fn(async () => new Response('no', { status: 401 })),
    });
    const el = await mount(<Root env={env} initial={undefined} />);
    mounted.push(el);
    const pairButton = byText<HTMLButtonElement>(el, 'button', 'Pair');
    expect(pairButton.disabled).toBe(true);
    await submit(el.querySelector('form') as HTMLFormElement);
    expect(env.fetch).not.toHaveBeenCalled();
    await type(el.querySelector('#pair-code') as HTMLInputElement, 'WRONG');
    await type(el.querySelector('#pair-name') as HTMLInputElement, 'Phone');
    await submit(el.querySelector('form') as HTMLFormElement);
    await settle();
    expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/invalid or has expired/);
  });

  it('returns to pairing when the device token is revoked', async () => {
    const host = new FakeHost();
    host.token = 'other';
    const { env } = environment(host);
    env.storage.setItem('agent-bridge.device', JSON.stringify({ deviceId: 'd', token: 'tok' }));
    const el = await mount(<Root env={env} initial={loadCredentials(env.storage)} />);
    mounted.push(el);
    await settle();
    expect(el.querySelector('h1')?.textContent).toBe('Pair this device');
    expect(el.textContent).toContain('needs to be paired again');
    expect(loadCredentials(env.storage)).toBeUndefined();
  });

  it('explains an incompatible protocol and surfaces notices', async () => {
    const host = new FakeHost();
    host.override('hello', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'incompatible_version', message: 'major 1 vs 0' },
      }),
    );
    const { env } = environment(host);
    const el = await mount(<Root env={env} initial={{ deviceId: 'd', token: 'tok' }} />);
    mounted.push(el);
    await settle();
    expect(el.querySelector('h1')?.textContent).toBe('Update needed');
    expect(el.textContent).toContain('major 1 vs 0');

    const ok = new FakeHost();
    ok.override('session.create', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'internal', message: 'agent failed to start' },
      }),
    );
    const second = await mount(
      <Root env={environment(ok).env} initial={{ deviceId: 'd', token: 'tok' }} />,
    );
    mounted.push(second);
    await settle();
    await click(byText(second, 'button', 'Mock'));
    await settle();
    expect(second.querySelector('.notice[role="alert"]')?.textContent).toContain(
      'agent failed to start',
    );
    await click(byText(second, 'button', 'Dismiss'));
    expect(second.querySelector('.notice')).toBeNull();
  });
});
