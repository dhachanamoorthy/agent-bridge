import { describe, expect, it } from 'vitest';
import { clip, contentText, relativize, Translator, workspacePath } from './translate.js';

const CWD = '/work/demo';

describe('helpers', () => {
  it('clips long text and says how much was cut', () => {
    expect(clip('abc', 5)).toBe('abc');
    expect(clip('abcdefgh', 3)).toBe('abc\n… (5 more chars)');
  });

  it('relativizes workspace paths and leaves others alone', () => {
    expect(relativize(`Read ${CWD}/src/a.ts and /etc/hosts`, CWD)).toBe(
      'Read src/a.ts and /etc/hosts',
    );
    expect(relativize(`${CWD}/x`, `${CWD}/`)).toBe('x');
    expect(relativize('/a/b', '/')).toBe('/a/b');
    expect(relativize('/a/b', '')).toBe('/a/b');
  });

  it('relativizes Windows paths with either separator', () => {
    const win = 'C:\\work\\proj';
    expect(relativize('Edit C:\\work\\proj\\src\\a.ts', win)).toBe('Edit src\\a.ts');
    expect(relativize('Read C:/work/proj/src/a.ts', win)).toBe('Read src/a.ts');
    expect(relativize('Edit C:\\work\\proj\\a.ts', 'C:/work/proj/')).toBe('Edit a.ts');
    expect(relativize('C:\\work\\projects\\x', win)).toBe('C:\\work\\projects\\x');
  });

  it('renders tool content as text', () => {
    expect(contentText(undefined, CWD)).toBeUndefined();
    expect(contentText([], CWD)).toBeUndefined();
    expect(
      contentText(
        [
          { type: 'content', content: { type: 'text', text: 'out' } },
          { type: 'content', content: { type: 'resource_link', name: 'n', uri: 'file:///x' } },
          {
            type: 'content',
            content: { type: 'resource_link', name: 'n', title: 'Title', uri: 'file:///x' },
          },
          {
            type: 'content',
            content: { type: 'resource', resource: { uri: 'file:///r', text: 'res' } },
          },
          {
            type: 'content',
            content: { type: 'resource', resource: { uri: 'file:///b', blob: 'AA==' } },
          },
          { type: 'content', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } },
          { type: 'diff', path: `${CWD}/a.ts`, oldText: 'x', newText: 'y' },
          { type: 'diff', path: `${CWD}/new.ts`, newText: 'y' },
          { type: 'terminal', terminalId: 't1' },
        ],
        CWD,
      ),
    ).toBe('out\nn\nTitle\nres\nEdited a.ts\nCreated new.ts');
    expect(contentText([{ type: 'terminal', terminalId: 't1' }], CWD)).toBeUndefined();
  });
});

describe('Translator', () => {
  it('streams agent text into one message until something else happens', () => {
    const t = new Translator(CWD);
    const text = (s: string) =>
      t.translate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: s } });
    expect(text('Hel')).toEqual([
      { type: 'message.delta', data: { messageId: 'm1', role: 'assistant', text: 'Hel' } },
    ]);
    expect(text('')).toEqual([]);
    expect(text('lo')[0]).toMatchObject({ data: { messageId: 'm1', text: 'lo' } });
    expect(t.closeOpen()).toEqual([{ type: 'message.done', data: { messageId: 'm1' } }]);
    expect(t.closeOpen()).toEqual([]);
  });

  it("starts a new message when the agent's message id changes", () => {
    const t = new Translator(CWD);
    const say = (text: string, messageId?: string) =>
      t.translate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
        ...(messageId ? { messageId } : {}),
      });
    say('a', 'x');
    say('b', 'x');
    say('c');
    expect(say('d', 'y')).toEqual([
      { type: 'message.done', data: { messageId: 'm1' } },
      { type: 'message.delta', data: { messageId: 'm2', role: 'assistant', text: 'd' } },
    ]);
  });

  it('ignores non-text chunks and updates it does not show', () => {
    const t = new Translator(CWD);
    expect(
      t.translate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: 'AA==', mimeType: 'image/png' },
      }),
    ).toEqual([]);
    expect(
      t.translate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } }),
    ).toEqual([]);
    expect(
      t.translate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hi' } }),
    ).toEqual([]);
    expect(t.translate({ sessionUpdate: 'plan', entries: [] })).toEqual([]);
  });

  it('opens a tool call (closing open text first) and closes it on completion', () => {
    const t = new Translator(CWD);
    t.translate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Let me look' },
    });
    expect(
      t.translate({
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: `Read ${CWD}/src/a.ts`,
        kind: 'read',
        rawInput: { path: `${CWD}/src/a.ts` },
      }),
    ).toEqual([
      { type: 'message.done', data: { messageId: 'm1' } },
      { type: 'status', data: { state: 'running', detail: 'Read src/a.ts' } },
      {
        type: 'tool.call',
        data: {
          callId: 'c1',
          name: 'read',
          summary: 'Read src/a.ts',
          input: { path: `${CWD}/src/a.ts` },
        },
      },
    ]);
    expect(t.describe('c1')).toEqual({ name: 'read', summary: 'Read src/a.ts', kind: 'read' });
    expect(
      t.translate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'in_progress',
        title: 'Reading',
      }),
    ).toEqual([]);
    expect(t.describe('c1')?.summary).toBe('Reading');
    expect(
      t.translate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'x'.repeat(9000) } }],
      }),
    ).toEqual([
      {
        type: 'tool.result',
        data: { callId: 'c1', status: 'ok', output: `${'x'.repeat(8000)}\n… (1000 more chars)` },
      },
      { type: 'status', data: { state: 'thinking' } },
    ]);
    // Late or unknown updates are ignored.
    expect(
      t.translate({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' }),
    ).toEqual([]);
    expect(
      t.translate({ sessionUpdate: 'tool_call_update', toolCallId: 'zz', status: 'failed' }),
    ).toEqual([]);
  });

  it('handles a call announced already finished, failures and raw output', () => {
    const t = new Translator(CWD);
    const done = t.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: '',
      status: 'failed',
      rawOutput: 'boom',
    });
    expect(done).toEqual([
      { type: 'status', data: { state: 'running', detail: 'tool' } },
      { type: 'tool.call', data: { callId: 'c1', name: 'tool', summary: 'tool' } },
      { type: 'tool.result', data: { callId: 'c1', status: 'error', output: 'boom' } },
      { type: 'status', data: { state: 'thinking' } },
    ]);
    // A repeated tool_call for a finished id is an update of nothing.
    expect(t.translate({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'again' })).toEqual(
      [],
    );
    t.translate({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'T', name: 'Bash' });
    expect(t.describe('c2')?.name).toBe('Bash');
    expect(
      t.translate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c2',
        status: 'completed',
        rawOutput: { a: 1 },
      }),
    ).toEqual([
      { type: 'tool.result', data: { callId: 'c2', status: 'ok' } },
      { type: 'status', data: { state: 'thinking' } },
    ]);
  });

  it('keeps status running while other calls are open, and cancels open calls on close', () => {
    const t = new Translator(CWD);
    t.translate({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'A' });
    t.translate({ sessionUpdate: 'tool_call', toolCallId: 'b', title: 'B' });
    expect(
      t.translate({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' }),
    ).toEqual([{ type: 'tool.result', data: { callId: 'a', status: 'ok' } }]);
    t.translate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } });
    expect(t.closeOpen()).toEqual([
      { type: 'message.done', data: { messageId: 'm1' } },
      { type: 'tool.result', data: { callId: 'b', status: 'cancelled' } },
    ]);
    expect(t.describe('b')).toBeUndefined();
  });
});

describe('workspacePath', () => {
  it('keeps workspace files and drops anything outside', () => {
    expect(workspacePath(`${CWD}/src/a.ts`, CWD)).toBe('src/a.ts');
    expect(workspacePath('src/a.ts', CWD)).toBe('src/a.ts');
    expect(workspacePath('/etc/hosts', CWD)).toBeUndefined();
    expect(workspacePath(`${CWD}/../secret`, CWD)).toBeUndefined();
    expect(workspacePath('C:\\work\\proj\\a.ts', 'C:\\work\\proj')).toBe('a.ts');
    expect(workspacePath('D:\\other\\a.ts', 'C:\\work\\proj')).toBeUndefined();
  });
});

describe('Translator diffs', () => {
  const edit = (oldText: string | null, newText: string, path = `${CWD}/src/a.ts`) =>
    ({ type: 'diff', path, oldText, newText }) as const;

  it('emits a diff card for an edit once, before the result', () => {
    const t = new Translator(CWD);
    const announced = t.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'e1',
      title: 'Edit',
      kind: 'edit',
      status: 'pending',
      content: [edit('a\nb\n', 'a\nB\n')],
    });
    expect(announced.map((e) => e.type)).toEqual(['status', 'tool.call', 'diff']);
    expect(announced[2]).toEqual({
      type: 'diff',
      data: {
        path: 'src/a.ts',
        hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', '+B'] }],
      },
    });
    // The same proposal repeated on completion is not shown twice.
    const done = t.translate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'e1',
      status: 'completed',
      content: [edit('a\nb\n', 'a\nB\n')],
    });
    expect(done.map((e) => e.type)).toEqual(['tool.result', 'status']);
  });

  it('shows a changed proposal again, and skips no-ops, outside files and unknown calls', () => {
    const t = new Translator(CWD);
    t.translate({ sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit' });
    expect(t.diffs({ toolCallId: 'e1', content: [edit('x', 'y')] })).toHaveLength(1);
    expect(t.diffs({ toolCallId: 'e1', content: [edit('x', 'z')] })).toHaveLength(1);
    expect(t.diffs({ toolCallId: 'e1', content: [edit('same', 'same')] })).toEqual([]);
    expect(t.diffs({ toolCallId: 'e1', content: [edit('x', 'y', '/etc/hosts')] })).toEqual([]);
    expect(t.diffs({ toolCallId: 'e1', content: null })).toEqual([]);
    expect(t.diffs({ toolCallId: 'e1' })).toEqual([]);
    expect(
      t.translate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'unknown',
        content: [edit('x', 'y')],
      }),
    ).toEqual([]);
    // A new file is all additions.
    expect(t.diffs({ toolCallId: 'e2', content: [edit(null, 'new\n', `${CWD}/n.ts`)] })).toEqual([
      {
        type: 'diff',
        data: {
          path: 'n.ts',
          hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+new'] }],
        },
      },
    ]);
  });
});
