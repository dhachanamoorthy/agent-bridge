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

  it('unknown and reserved events fall back to a generic card; registry can add renderers', async () => {
    const items: TimelineItem[] = [
      { kind: 'event', id: '1', type: 'agent.mood', data: { mood: 'happy' } },
      { kind: 'event', id: '2', type: 'diff', data: { path: 'a.ts', hunks: [] } },
    ];
    const el = await show(items);
    expect(el.querySelectorAll('.card-fallback')).toHaveLength(2);
    expect(el.textContent).toContain('"mood": "happy"');

    const registry: RendererRegistry = {
      ...defaultRegistry,
      events: { diff: ({ item }) => <p class="diff">diff {item.id}</p> },
    };
    const custom = await show(items, ctx(), registry);
    expect(custom.querySelector('.diff')?.textContent).toBe('diff 2');
    expect(custom.querySelectorAll('.card-fallback')).toHaveLength(1);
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
