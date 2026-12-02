import type { ContextRef } from '@agent-bridge/protocol';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type KeyValueStore, loadDraft, loadRecentFiles, saveDraft } from '../state/persist.js';
import { byText, click, mount, submit, type, unmount } from '../testing/dom.js';
import { Composer } from './composer.js';
import { parseRange, refLabel } from './context-picker.js';
import type { ControlSet } from './controls.js';

const mounted: HTMLElement[] = [];
afterEach(async () => {
  for (const el of mounted.splice(0)) await unmount(el);
});

const controls = (over: Partial<ControlSet> = {}): ControlSet => ({
  send: true,
  stop: false,
  context: true,
  modelPicker: false,
  attach: false,
  resume: false,
  ...over,
});

function memory(): KeyValueStore {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

/** Wait past the picker's search debounce. */
const debounce = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });

async function show(vnode: preact.ComponentChild) {
  const el = await mount(vnode);
  mounted.push(el);
  return {
    el,
    textarea: el.querySelector('textarea') as HTMLTextAreaElement,
    form: el.querySelector('form') as HTMLFormElement,
  };
}

describe('Composer', () => {
  it('sends trimmed-nonempty text and clears the draft only on success', async () => {
    const onSend = vi.fn(async () => false);
    const { el, textarea, form } = await show(
      <Composer controls={controls()} onSend={onSend} onStop={vi.fn()} />,
    );
    const send = byText<HTMLButtonElement>(el, 'button', 'Send');
    expect(send.disabled).toBe(true);
    await type(textarea, '   ');
    await submit(form);
    expect(onSend).not.toHaveBeenCalled();
    await type(textarea, 'hello');
    expect(send.disabled).toBe(false);
    await submit(form);
    expect(onSend).toHaveBeenCalledWith('hello', []);
    expect(textarea.value).toBe('hello');
    onSend.mockResolvedValue(true);
    await submit(form);
    expect(textarea.value).toBe('');
  });

  it('shows Stop instead of Send while the agent can be interrupted', async () => {
    const onStop = vi.fn();
    const { el } = await show(
      <Composer
        controls={controls({ send: false, stop: true })}
        onSend={vi.fn()}
        onStop={onStop}
      />,
    );
    await click(byText(el, 'button', 'Stop'));
    expect(onStop).toHaveBeenCalled();
  });

  it('shows progress while sending and sends with Ctrl/⌘+Enter', async () => {
    let accept: (ok: boolean) => void = () => {};
    const onSend = vi.fn(() => new Promise<boolean>((r) => (accept = r)));
    const { el, textarea } = await show(
      <Composer controls={controls()} onSend={onSend} onStop={vi.fn()} />,
    );
    await type(textarea, 'go');
    await act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onSend).not.toHaveBeenCalled();
    await act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
      );
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(byText<HTMLButtonElement>(el, 'button', 'Sending…').disabled).toBe(true);
    await act(async () => accept(true));
    expect(textarea.value).toBe('');
  });

  it('keeps the draft (text + references) per session across remounts', async () => {
    const storage = memory();
    saveDraft(storage, 's1', { text: 'saved', context: [{ kind: 'file', path: 'a.ts' }] });
    const { el, textarea } = await show(
      <Composer
        controls={controls()}
        draftKey="s1"
        storage={storage}
        onSend={vi.fn(async () => true)}
        onStop={vi.fn()}
      />,
    );
    expect(textarea.value).toBe('saved');
    expect(el.querySelector('.chip-label')?.textContent).toBe('a.ts');
    await type(textarea, 'changed');
    expect(loadDraft(storage, 's1').text).toBe('changed');
    await submit(el.querySelector('form') as HTMLFormElement);
    // The send resolves after `act`, so the save effect runs on the next animation frame.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(loadDraft(storage, 's1')).toEqual({ text: '', context: [] });
    expect(loadRecentFiles(storage)).toEqual(['a.ts']);
  });

  it('attaches context from the picker as removable chips and sends references', async () => {
    const storage = memory();
    const search = vi.fn(async (q: string) => [`src/${q}.ts`, 'README.md']);
    const onSend = vi.fn(async (_t: string, _c: ContextRef[]) => true);
    const { el, textarea } = await show(
      <Composer
        controls={controls()}
        draftKey="s1"
        storage={storage}
        onSend={onSend}
        onStop={vi.fn()}
        search={search}
      />,
    );
    const dialog = el.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(false);
    await click(el.querySelector('button[aria-label="Add context"]') as HTMLElement);
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Type to search your workspace.');

    const query = dialog.querySelector('#picker-query') as HTMLInputElement;
    await type(query, 'app');
    expect(dialog.textContent).toContain('Searching…');
    await debounce();
    expect(search).toHaveBeenCalledWith('app', 50);
    expect(dialog.textContent).toContain('2 files');
    const item = byText<HTMLButtonElement>(dialog, 'button', /src\/app\.ts/);
    await click(item);
    expect(item.getAttribute('aria-pressed')).toBe('true');
    await click(byText(dialog, 'button', /README\.md/));
    await click(byText(dialog, 'button', /README\.md/));
    expect([...el.querySelectorAll('.chip-label')].map((c) => c.textContent)).toEqual([
      'src/app.ts',
    ]);

    // Line ranges: `path:10-20` searches the path and attaches a range reference.
    await type(query, 'lib:3-5');
    await debounce();
    expect(search).toHaveBeenLastCalledWith('lib', 50);
    await click(byText(dialog, 'button', /src\/lib\.ts:3-5/));
    await click(byText(dialog, 'button', 'Done'));
    expect(dialog.open).toBe(false);

    await click(el.querySelector('button[aria-label="Remove src/app.ts"]') as HTMLElement);
    await type(textarea, 'explain');
    await submit(el.querySelector('form') as HTMLFormElement);
    expect(onSend).toHaveBeenCalledWith('explain', [
      { kind: 'range', path: 'src/lib.ts', startLine: 3, endLine: 5 },
    ]);
    expect(el.querySelector('.chip')).toBeNull();

    // Recent picks are offered when the query is empty.
    await click(el.querySelector('button[aria-label="Add context"]') as HTMLElement);
    expect(dialog.textContent).toContain('Recent');
    expect(byText(dialog, 'button', /src\/lib\.ts/)).toBeDefined();
  });

  it('handles empty and failed searches, and disables the picker when offline', async () => {
    const search = vi.fn(async (): Promise<string[]> => []);
    const { el } = await show(
      <Composer controls={controls()} onSend={vi.fn()} onStop={vi.fn()} search={search} />,
    );
    await click(el.querySelector('button[aria-label="Add context"]') as HTMLElement);
    const query = el.querySelector('#picker-query') as HTMLInputElement;
    await type(query, 'zzz');
    await debounce();
    expect(el.textContent).toContain('No matching files.');
    search.mockRejectedValueOnce(new Error('offline'));
    await type(query, 'yyy');
    await debounce();
    expect(el.textContent).not.toContain('Searching…');

    const off = await show(
      <Composer
        controls={controls({ context: false, send: false })}
        onSend={vi.fn()}
        onStop={vi.fn()}
        search={search}
      />,
    );
    expect(
      (off.el.querySelector('button[aria-label="Add context"]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('closes the picker on Escape (dialog close) and on a backdrop tap', async () => {
    const { el } = await show(
      <Composer controls={controls()} onSend={vi.fn()} onStop={vi.fn()} search={vi.fn()} />,
    );
    const add = el.querySelector('button[aria-label="Add context"]') as HTMLElement;
    const dialog = el.querySelector('dialog') as HTMLDialogElement;
    await click(add);
    await act(() => dialog.close());
    expect(dialog.open).toBe(false);
    await click(add);
    expect(dialog.open).toBe(true);
    await click(dialog);
    expect(dialog.open).toBe(false);
  });
});

describe('context references', () => {
  it('parses path:line and path:start-end, rejecting bad ranges', () => {
    expect(parseRange('a.ts:4')).toEqual({ kind: 'range', path: 'a.ts', startLine: 4, endLine: 4 });
    expect(parseRange(' a.ts:2-9 ')).toEqual({
      kind: 'range',
      path: 'a.ts',
      startLine: 2,
      endLine: 9,
    });
    expect(parseRange('a.ts')).toBeUndefined();
    expect(parseRange('a.ts:0')).toBeUndefined();
    expect(parseRange('a.ts:9-2')).toBeUndefined();
  });

  it('labels references', () => {
    expect(refLabel({ kind: 'file', path: 'a' })).toBe('a');
    expect(refLabel({ kind: 'range', path: 'a', startLine: 1, endLine: 1 })).toBe('a:1');
    expect(refLabel({ kind: 'range', path: 'a', startLine: 1, endLine: 3 })).toBe('a:1-3');
  });
});
