import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '../state/reducer.js';
import { byText, click, mount, unmount } from '../testing/dom.js';
import {
  defaultRegistry,
  type RenderContext,
  type RendererRegistry,
  Timeline,
} from './registry.js';

const ctx = (respond = vi.fn(), copy = vi.fn(async () => {})): RenderContext => ({
  capabilities: undefined,
  respond,
  copy,
});
const mounted: HTMLElement[] = [];
async function show(items: TimelineItem[], c = ctx(), registry?: RendererRegistry) {
  const el = await mount(<Timeline items={items} ctx={c} {...(registry ? { registry } : {})} />);
  mounted.push(el);
  return el;
}
afterEach(async () => {
  for (const el of mounted.splice(0)) await unmount(el);
});

const permission = (state: 'pending' | 'answered' | 'closed', answer?: string): TimelineItem => ({
  kind: 'permission',
  id: 'r1',
  action: 'Run shell command',
  detail: 'rm -rf build',
  options: [
    { id: 'allow', label: 'Allow', decision: 'allow' },
    { id: 'deny', label: 'Deny', decision: 'deny' },
  ],
  state,
  ...(answer ? { answer } : {}),
});

describe('Timeline', () => {
  it('renders messages and tool cards (collapsed, with status)', async () => {
    const el = await show([
      { kind: 'message', id: 'u', role: 'user', text: 'hi', done: true },
      { kind: 'message', id: 'a', role: 'assistant', text: 'stream', done: false },
      { kind: 'tool', id: 'c1', name: 'read', summary: 'Read a.ts', input: { path: 'a.ts' } },
      {
        kind: 'tool',
        id: 'c2',
        name: 'bash',
        summary: 'ls',
        result: { callId: 'c2', status: 'error', summary: 'exit 1', output: 'boom' },
      },
    ]);
    expect(el.querySelector('.msg-user .msg-text')?.textContent).toBe('hi');
    expect(el.querySelector('.msg-assistant')?.getAttribute('aria-busy')).toBe('true');
    const tools = el.querySelectorAll('details.card-tool');
    expect(tools).toHaveLength(2);
    expect(tools[0]?.hasAttribute('open')).toBe(false);
    expect(tools[0]?.querySelector('.card-status')?.textContent).toBe('running');
    expect(tools[1]?.querySelector('.card-status')?.textContent).toBe('failed');
    expect(tools[1]?.textContent).toContain('boom');
  });

  it('permission card: buttons while pending, outcome afterwards', async () => {
    const respond = vi.fn();
    const el = await show([permission('pending')], ctx(respond));
    expect(el.textContent).toContain('rm -rf build');
    await click(byText(el, 'button', 'Allow'));
    expect(respond).toHaveBeenCalledWith('r1', 'allow');

    const answered = await show([permission('answered', 'deny')]);
    expect(answered.querySelector('button')).toBeNull();
    expect(answered.textContent).toContain('You chose: Deny');
    const closed = await show([permission('closed')]);
    expect(closed.textContent).toContain('No longer waiting');
  });

  it('unknown events fall back to a generic card; registry can add renderers', async () => {
    const items: TimelineItem[] = [
      { kind: 'event', id: '1', type: 'agent.mood', data: { mood: 'happy' } },
      { kind: 'event', id: '2', type: 'diff', data: { path: 'a.ts', hunks: [] } },
    ];
    const el = await show(items);
    expect(el.querySelectorAll('.card-fallback')).toHaveLength(1);
    expect(el.querySelectorAll('.card-diff')).toHaveLength(1);
    expect(el.textContent).toContain('"mood": "happy"');

    const registry: RendererRegistry = {
      ...defaultRegistry,
      events: { diff: ({ item }) => <p class="diff">diff {item.id}</p> },
    };
    const custom = await show(items, ctx(), registry);
    expect(custom.querySelector('.diff')?.textContent).toBe('diff 2');
    expect(custom.querySelectorAll('.card-fallback')).toHaveLength(1);
  });

  it('renders diffs with line numbers and counts; malformed diffs fall back', async () => {
    const el = await show([
      {
        kind: 'event',
        id: '1',
        type: 'diff',
        data: {
          path: 'src/a.ts',
          hunks: [
            {
              oldStart: 10,
              oldLines: 3,
              newStart: 10,
              newLines: 3,
              lines: [' keep', '-old', '+new', '+more', '\\ No newline at end of file'],
            },
          ],
        },
      },
      { kind: 'event', id: '2', type: 'diff', data: { path: 'b.ts', hunks: [{ oldStart: -1 }] } },
    ]);
    const diff = el.querySelector('.card-diff');
    expect(diff?.querySelector('.diff-path')?.textContent).toBe('src/a.ts');
    expect(diff?.querySelector('.diff-stat')?.textContent).toBe('+2−1');
    expect(diff?.querySelector('.diff-hunk')?.textContent).toBe('@@ -10,3 +10,3 @@');
    const rows = [...(diff?.querySelectorAll('.diff-line:not(.diff-hunk)') ?? [])].map((r) =>
      [...r.querySelectorAll('.diff-ln')].map((n) => n.textContent).join('|'),
    );
    expect(rows).toEqual(['10|10', '11|', '|11', '|12', '|']);
    expect(el.querySelectorAll('.card-fallback')).toHaveLength(1);
  });

  it('collapses long diffs and outputs behind "Show all"', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `+line ${i}`);
    const out = Array.from({ length: 30 }, (_, i) => `out ${i}`).join('\n');
    const el = await show([
      {
        kind: 'event',
        id: '1',
        type: 'diff',
        data: {
          path: 'a',
          hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 60, lines }],
        },
      },
      {
        kind: 'tool',
        id: 'c',
        name: 'bash',
        summary: 'seq',
        result: { callId: 'c', status: 'ok', output: out },
      },
    ]);
    expect(el.querySelectorAll('.card-diff .diff-line')).toHaveLength(40);
    await click(byText(el, '.card-diff button', 'Show all 61 lines'));
    expect(el.querySelectorAll('.card-diff .diff-line')).toHaveLength(61);
    await click(byText(el, '.card-diff button', 'Show less'));
    expect(el.querySelectorAll('.card-diff .diff-line')).toHaveLength(40);
    const output = el.querySelector('.tool-output') as HTMLElement;
    expect(output.textContent?.split('\n')).toHaveLength(20);
    await click(byText(el, '.card-tool button', 'Show all 30 lines'));
    expect(output.textContent?.split('\n')).toHaveLength(30);
  });

  it('formats tool input by its shape, not by tool name', async () => {
    const el = await show([
      {
        kind: 'tool',
        id: '1',
        name: 'anything',
        summary: '',
        input: { command: 'ls -la', description: 'List files', timeout: 5 },
      },
      {
        kind: 'tool',
        id: '2',
        name: 'x',
        summary: '',
        input: { file_path: 'src/a.ts', old_string: 'a\nb', new_string: 'c' },
      },
      { kind: 'tool', id: '3', name: 'y', summary: '', input: { pattern: 'TODO', path: 'src' } },
      { kind: 'tool', id: '4', name: 'z', summary: '', input: { url: 'https://x.dev' } },
      { kind: 'tool', id: '5', name: 'w', summary: '', input: { other: 1 } },
      { kind: 'tool', id: '6', name: 'v', summary: '', input: 'raw' },
      {
        kind: 'tool',
        id: '7',
        name: 'u',
        summary: '',
        input: { file_path: 'n.md', content: 'hello', extra: { deep: true } },
      },
    ]);
    const [shell, edit, search, url, json, raw, write] = [...el.querySelectorAll('.card-tool')];
    expect(shell?.querySelector('.term')?.textContent).toBe('$ ls -la');
    expect(shell?.querySelector('.tool-desc')?.textContent).toBe('List files');
    expect(shell?.querySelector('.tool-args')?.textContent).toBe('timeout5');
    expect(edit?.querySelector('.tag-file')?.textContent).toBe('src/a.ts');
    expect([...(edit?.querySelectorAll('.diff-line') ?? [])].map((l) => l.textContent)).toEqual([
      '-a',
      '-b',
      '+c',
    ]);
    expect(search?.querySelector('.tool-tags')?.textContent).toBe('srcTODO');
    expect(url?.textContent).toContain('https://x.dev');
    expect(json?.querySelector('.tool-json')?.textContent).toContain('"other": 1');
    expect(raw?.querySelector('.tool-json')?.textContent).toBe('"raw"');
    expect(write?.querySelector('.tool-output')?.textContent).toBe('hello');
    expect(write?.querySelector('.tool-args dd')?.textContent).toContain('"deep": true');
  });

  it('shows turn headers, tool durations, usage, copy and failed-prompt actions', async () => {
    const copy = vi.fn(async () => {});
    const retry = vi.fn();
    const edit = vi.fn();
    const el = await show(
      [
        { kind: 'message', id: 'u', role: 'user', text: 'hi', done: true, ts: 0 },
        { kind: 'tool', id: 't', name: 'bash', summary: 'ls', ts: 1000, endTs: 3500 },
        {
          kind: 'message',
          id: 'a',
          role: 'assistant',
          text: 'answer',
          done: true,
          usage: { inputTokens: 1234, outputTokens: 56 },
        },
        { kind: 'message', id: 'l1', role: 'user', text: 'again', done: true, delivery: 'failed' },
        { kind: 'message', id: 'l2', role: 'user', text: 'wait', done: true, delivery: 'sending' },
      ],
      { ...ctx(vi.fn(), copy), agentName: 'Claude', retry, edit },
    );
    const heads = [...el.querySelectorAll('.turn-head .turn-name')].map((h) => h.textContent);
    // A head on each prompt and on the first item of the reply (not on every reply item).
    expect(heads).toEqual(['You', 'Claude', 'You', 'You']);
    expect(el.querySelector('.tool-time')?.textContent).toBe('2.5s');
    expect(el.querySelector('.msg-usage')?.textContent).toBe('↑1.2k ↓56');
    await click(el.querySelector('button[aria-label="Copy message"]') as HTMLElement);
    expect(copy).toHaveBeenCalledWith('answer');
    expect(el.querySelector('.msg-user.is-failed')).not.toBeNull();
    await click(byText(el, '.msg-failed button', 'Retry'));
    expect(retry).toHaveBeenCalledWith('l1');
    await click(byText(el, '.msg-failed button', 'Edit'));
    expect(edit).toHaveBeenCalledWith('l1');
    expect(el.textContent).toContain('sending…');
  });

  it('truncates huge or unserializable fallback data', async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const el = await show([
      { kind: 'event', id: '1', type: 'big', data: 'x'.repeat(10_000) },
      { kind: 'event', id: '2', type: 'loop', data: circular },
      { kind: 'event', id: '3', type: 'nothing', data: undefined },
    ]);
    const bodies = [...el.querySelectorAll('pre')].map((p) => p.textContent ?? '');
    expect(bodies[0]?.length).toBeLessThan(4100);
    expect(bodies[1]).toBe('[object Object]');
    expect(bodies[2]).toBe('undefined');
  });

  it('a renderer that throws degrades to the fallback card', async () => {
    const registry: RendererRegistry = {
      ...defaultRegistry,
      message: () => {
        throw new Error('bad renderer');
      },
    };
    const el = await show(
      [
        { kind: 'message', id: 'a', role: 'assistant', text: 'x', done: true },
        { kind: 'tool', id: 'c', name: 'read', summary: 'ok' },
      ],
      ctx(),
      registry,
    );
    expect(el.querySelector('.card-fallback .card-title')?.textContent).toBe('message');
    expect(el.querySelector('.card-tool')).not.toBeNull();
  });
});
