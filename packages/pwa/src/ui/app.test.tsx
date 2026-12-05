import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSessions, loadTheme } from '../state/persist.js';
import { byText, click, mount, unmount } from '../testing/dom.js';
import { environment, settle } from '../testing/env.js';
import { FakeHost } from '../testing/fake-host.js';
import { Root } from './root.js';

const mounted: HTMLElement[] = [];
afterEach(async () => {
  for (const el of mounted.splice(0)) await unmount(el);
});

const paired = { deviceId: 'd', token: 'tok' };

async function start(host = new FakeHost(), over = {}) {
  const { env } = environment(host, over);
  const el = await mount(<Root env={env} initial={paired} />);
  mounted.push(el);
  await settle();
  return { el, env, host };
}

async function newChat(el: HTMLElement) {
  await click(byText(el, '.agent-row button', 'Mock'));
  await settle();
}

const menu = (el: HTMLElement) => el.querySelector('button[aria-label="Chats"]') as HTMLElement;
const drawer = (el: HTMLElement) => el.querySelector('dialog.sheet-side') as HTMLDialogElement;

describe('App', () => {
  it('applies the saved theme at startup and switches theme from the drawer', async () => {
    const { el, env } = await start();
    expect(env.applyTheme).toHaveBeenCalledWith('system');
    await click(menu(el));
    const dark = drawer(el).querySelector('input[value="dark"]') as HTMLInputElement;
    await act(() => {
      dark.click();
    });
    expect(env.applyTheme).toHaveBeenLastCalledWith('dark');
    expect(loadTheme(env.storage)).toBe('dark');
    await click(byText(drawer(el), 'button', 'Close'));
    expect(drawer(el).open).toBe(false);
  });

  it('names chats after the first prompt, renames and removes them in the drawer', async () => {
    const { el, env, host } = await start();
    await newChat(el);
    expect(el.querySelector('.empty')).not.toBeNull();
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'user-1', role: 'user', text: 'Fix the login bug' },
    });
    await settle();
    expect(el.querySelector('.header-title')?.textContent).toBe('Fix the login bug');
    expect(el.querySelector('.header-sub')?.textContent).toBe('Mock · demo');

    await click(menu(el));
    const d = drawer(el);
    expect(d.querySelector('[aria-current="page"]')?.textContent).toContain('Fix the login bug');
    await click(d.querySelector('button[aria-label="Rename Fix the login bug"]') as HTMLElement);
    const input = d.querySelector('#rename-input') as HTMLInputElement;
    await act(() => {
      input.value = 'Login';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => {
      (d.querySelector('form.rename') as HTMLFormElement).dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    expect(el.querySelector('.header-title')?.textContent).toBe('Login');
    expect(loadSessions(env.storage).sessions[0]?.title).toBe('Login');

    await click(d.querySelector('button[aria-label="Rename Login"]') as HTMLElement);
    await click(byText(d, 'button', 'Cancel'));
    expect(d.querySelector('#rename-input')).toBeNull();

    await click(
      d.querySelector('button[aria-label="Remove Login from this device"]') as HTMLElement,
    );
    expect(d.textContent).toContain('No chats on this device yet.');
    expect(el.querySelector('.header-title')?.textContent).toBe('Agent Bridge');
    expect(loadSessions(env.storage).sessions).toEqual([]);
  });

  it('opens a chat from the drawer and shows its status badge', async () => {
    const { el, host } = await start();
    await newChat(el);
    host.emit('s1', {
      type: 'permission.request',
      data: {
        requestId: 'r1',
        action: 'Run ls',
        detail: 'ls',
        options: [{ id: 'ok', label: 'Allow', decision: 'allow' }],
      },
    });
    await settle();
    await click(menu(el));
    await click(byText(drawer(el), 'button', 'New chat'));
    expect(el.querySelector('.badge-needs-you')).not.toBeNull();
    await click(menu(el));
    await click(byText(drawer(el), '.session-pick', /Mock · demo/));
    expect(drawer(el).open).toBe(false);
    expect(el.textContent).toContain('Permission needed');
  });

  it('starts a chat with the chosen model when the agent supports switching', async () => {
    const host = new FakeHost();
    const caps = {
      interrupt: true,
      resume: false,
      permissions: true,
      attachments: false,
      diffs: false,
      modelSwitch: true,
    };
    host.override('agents.list', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: true,
        result: {
          agents: [
            {
              id: 'mock',
              displayName: 'Mock',
              capabilities: caps,
              models: [{ id: 'big', displayName: 'Big' }],
            },
            { id: 'plain', displayName: 'Plain', capabilities: { ...caps, modelSwitch: false } },
          ],
        },
      }),
    );
    const { el } = await start(host);
    expect(el.querySelector('select[aria-label="Model for Plain"]')).toBeNull();
    const select = el.querySelector('select[aria-label="Model for Mock"]') as HTMLSelectElement;
    await act(() => {
      select.value = 'big';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await newChat(el);
    expect(host.last.commands('session.create').at(-1)?.data).toEqual({
      agentId: 'mock',
      model: 'big',
    });
  });

  it('says when no agents are available', async () => {
    const host = new FakeHost();
    host.override('agents.list', (s, cmd) =>
      s.push({ type: 'response', id: cmd.id, ok: true, result: { agents: [] } }),
    );
    const { el } = await start(host);
    expect(el.textContent).toContain('No agents are available');
  });

  it('renders replies as markdown with working copy buttons', async () => {
    const { el, env, host } = await start();
    await newChat(el);
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a1', role: 'assistant', text: 'Run this:\n\n```sh\nls -la\n```\n' },
    });
    await settle();
    expect(el.querySelector('.msg-assistant')?.classList.contains('is-streaming')).toBe(true);
    const copy = el.querySelector('button[data-copy]') as HTMLButtonElement;
    await click(copy);
    await settle();
    expect(env.copy).toHaveBeenCalledWith('ls -la');
    expect(copy.textContent).toBe('Copied');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1600));
    });
    expect(copy.textContent).toBe('Copy');

    vi.mocked(env.copy).mockRejectedValueOnce(new Error('denied'));
    await click(copy);
    await settle();
    expect(copy.textContent).toBe('Copy failed');
    // Clicks elsewhere in the message are ignored.
    await click(el.querySelector('.md') as HTMLElement);
    expect(env.copy).toHaveBeenCalledTimes(2);
  });

  it('stops following the stream when scrolled up and jumps back on request', async () => {
    const { el, host } = await start();
    await newChat(el);
    const main = el.querySelector('main.session') as HTMLElement;
    Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 500 });
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a1', role: 'assistant', text: 'one' },
    });
    await settle();
    expect(main.scrollTop).toBe(2000);
    expect(el.querySelector('.jump')).toBeNull();

    await act(() => {
      main.scrollTop = 100;
      main.dispatchEvent(new Event('scroll'));
    });
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a1', role: 'assistant', text: ' two' },
    });
    await settle();
    expect(main.scrollTop).toBe(100);
    await click(byText(el, 'button', 'Jump to latest'));
    expect(main.scrollTop).toBe(2000);
    expect(el.querySelector('.jump')).toBeNull();
  });

  it('guards permission buttons against a double tap', async () => {
    const host = new FakeHost();
    let reply: () => void = () => {};
    host.override('permission.respond', (s, cmd) => {
      reply = () => s.push({ type: 'response', id: cmd.id, ok: true, result: {} });
    });
    const { el } = await start(host);
    await newChat(el);
    host.emit('s1', {
      type: 'permission.request',
      data: {
        requestId: 'r1',
        action: 'Run ls',
        detail: 'ls',
        options: [
          { id: 'ok', label: 'Allow', decision: 'allow' },
          { id: 'no', label: 'Deny', decision: 'deny' },
        ],
      },
    });
    await settle();
    await click(byText(el, 'button', 'Allow'));
    expect(byText<HTMLButtonElement>(el, 'button', 'Deny').disabled).toBe(true);
    await click(byText(el, 'button', 'Allow'));
    expect(host.last.commands('permission.respond')).toHaveLength(1);
    reply();
    await settle();
    expect(el.textContent).toContain('You chose: Allow');
    expect(el.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe('');
  });

  it('offers Retry while reconnecting', async () => {
    const { el, host } = await start();
    expect(el.querySelector('.header .btn-ghost:last-child')?.textContent).not.toBe('Retry');
    host.last.serverClose(1006);
    await settle();
    expect(el.querySelector('.conn')?.textContent).toBe('Reconnecting…');
    const sockets = host.sockets.length;
    await click(byText(el, 'button', 'Retry'));
    await settle();
    expect(host.sockets.length).toBe(sockets + 1);
    expect(el.querySelector('.conn')?.textContent).toBe('Connected');
  });

  it('docks the chat list as a sidebar on wide screens and handles shortcuts', async () => {
    const keys = new Set<(e: KeyboardEvent) => void>();
    const press = (init: KeyboardEventInit) =>
      act(() => {
        for (const l of keys) l(new KeyboardEvent('keydown', { cancelable: true, ...init }));
      });
    const { el } = await start(new FakeHost(), {
      media: () => ({ matches: () => true, subscribe: () => () => {} }),
      onKeyDown: (l: (e: KeyboardEvent) => void) => {
        keys.add(l);
        return () => keys.delete(l);
      },
    });
    expect(el.querySelector('.app.is-wide aside.sidebar nav[aria-label="Chats"]')).not.toBeNull();
    expect(menu(el)).toBeNull();
    expect(drawer(el)).toBeNull();
    await newChat(el);
    expect(el.querySelector('.sidebar .session-pick[aria-current="page"]')).not.toBeNull();
    // Enter sends on a fine pointer: the hint says so.
    expect(el.querySelector('.composer-hint')?.textContent).toContain('send');
    await press({ key: '/' });
    expect(document.activeElement?.id).toBe('prompt');
    await press({ key: 'k', metaKey: true });
    expect(document.activeElement?.classList.contains('session-pick')).toBe(true);
    await press({ key: ',', ctrlKey: true });
    const settings = el.querySelector('dialog[aria-label="Settings"]') as HTMLDialogElement;
    expect(settings.open).toBe(true);
    expect(settings.textContent).toContain('Keyboard shortcuts');
    await click(byText(settings, 'button', 'Done'));
    await press({ key: 'n', code: 'KeyN', altKey: true });
    expect(el.querySelector('.home')).not.toBeNull();
  });

  it('opens the drawer with Mod+K on narrow screens and settings from the drawer', async () => {
    const keys = new Set<(e: KeyboardEvent) => void>();
    const { el } = await start(new FakeHost(), {
      media: (q: string) => ({ matches: () => q.includes('pointer'), subscribe: () => () => {} }),
      onKeyDown: (l: (e: KeyboardEvent) => void) => {
        keys.add(l);
        return () => keys.delete(l);
      },
    });
    await act(() => {
      for (const l of keys) l(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    });
    expect(drawer(el).open).toBe(true);
    await click(byText(drawer(el), 'button', 'Settings'));
    expect(drawer(el).open).toBe(false);
    expect((el.querySelector('dialog[aria-label="Settings"]') as HTMLDialogElement).open).toBe(
      true,
    );
  });

  it('unpairs from settings and returns to the pairing screen', async () => {
    const { el, env } = await start();
    await click(menu(el));
    await click(byText(drawer(el), 'button', 'Settings'));
    const settings = el.querySelector('dialog[aria-label="Settings"]') as HTMLElement;
    expect(settings.textContent).toContain('h'); // origin from ws://h/ws
    await click(byText(settings, 'button', 'Unpair this device'));
    await click(byText(settings, 'button', 'Unpair now'));
    await settle();
    expect(el.querySelector('#pair-code')).not.toBeNull();
    expect(env.storage.getItem('agent-bridge.device')).toBeNull();
  });

  it('shows a skeleton while history syncs, not the empty state', async () => {
    const host = new FakeHost();
    let reply: () => void = () => {};
    const { el, env } = await start(host);
    await newChat(el);
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'user-1', role: 'user', text: 'earlier' },
    });
    await settle();
    // Reload: the session is restored from storage and synced from 0.
    host.override('sync', (s, cmd) => {
      reply = () => {
        for (const e of host.logs.get('s1') ?? []) s.push(e);
        s.push({ type: 'response', id: cmd.id, ok: true, result: { lastSeq: 2 } });
      };
    });
    const again = await mount(<Root env={env} initial={paired} />);
    mounted.push(again);
    await settle();
    expect(again.querySelector('.skeleton')).not.toBeNull();
    expect(again.querySelector('.empty')).toBeNull();
    reply();
    await settle();
    expect(again.querySelector('.skeleton')).toBeNull();
    expect(again.querySelector('.msg-user')?.textContent).toContain('earlier');
  });

  it('a prompt the host rejects can be edited back into the composer', async () => {
    const host = new FakeHost();
    const { el } = await start(host);
    await newChat(el);
    host.override('prompt.send', (s, cmd) =>
      s.push({
        type: 'response',
        id: cmd.id,
        ok: false,
        error: { code: 'bad_request', message: 'a turn is already running' },
      }),
    );
    const box = el.querySelector('#prompt') as HTMLTextAreaElement;
    await act(() => {
      box.value = 'please';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(byText(el, 'button', 'Send'));
    await settle();
    expect(box.value).toBe('');
    expect(el.querySelector('.msg-user.is-failed')?.textContent).toContain('please');
    expect(el.querySelector('.notice[role="alert"]')?.textContent).toContain('already running');
    await click(byText(el, '.msg-failed button', 'Edit'));
    await settle();
    expect(el.querySelector('.msg-user')).toBeNull();
    expect(box.value).toBe('please');
  });

  it('highlights finished code blocks', async () => {
    const { el, host } = await start();
    await newChat(el);
    host.emit('s1', {
      type: 'message.delta',
      data: { messageId: 'a1', role: 'assistant', text: '```ts\nconst a = 1;\n```' },
    });
    await settle();
    expect(el.querySelector('code.hljs')).toBeNull();
    host.emit('s1', { type: 'message.done', data: { messageId: 'a1' } });
    await vi.waitFor(() => expect(el.querySelector('code.hljs .hljs-keyword')).not.toBeNull());
    expect(el.querySelector('code.hljs')?.textContent).toBe('const a = 1;');
  });
});
