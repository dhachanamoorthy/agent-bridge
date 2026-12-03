import { describe, expect, it } from 'vitest';
import { clip, permissionDetail, resultText, toolAction, toolSummary } from './describe.js';
import { assistant, streamEvent, toolResult } from './fake-query.test-helper.js';
import { Translator } from './translate.js';

describe('Translator', () => {
  it('ignores subagent traffic and unknown message types', () => {
    const t = new Translator('/w');
    expect(t.translate(assistant('x', [{ type: 'text', text: 'hi' }], 'tu_parent'))).toEqual([]);
    expect(
      t.translate(
        streamEvent(
          { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
          'p',
        ),
      ),
    ).toEqual([]);
    expect(t.translate({ type: 'system', subtype: 'init' } as never)).toEqual([]);
  });

  it('shows complete text once when nothing was streamed', () => {
    const t = new Translator('/w');
    const events = t.translate(assistant('a1', [{ type: 'text', text: 'Whole' }]));
    expect(events.map((e) => e.type)).toEqual(['message.delta', 'message.done']);
  });

  it('skips thinking blocks and empty deltas', () => {
    const t = new Translator('/w');
    t.translate(streamEvent({ type: 'message_start', message: { id: 'a' } }));
    expect(
      t.translate(
        streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
      ),
    ).toEqual([]);
    expect(
      t.translate(
        streamEvent({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'hmm' },
        }),
      ),
    ).toEqual([]);
    expect(t.translate(streamEvent({ type: 'content_block_stop', index: 0 }))).toEqual([]);
    t.translate(
      streamEvent({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }),
    );
    expect(
      t.translate(
        streamEvent({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: '' },
        }),
      ),
    ).toEqual([]);
  });

  it('dedupes tool calls, ignores unknown results and closes open items', () => {
    const t = new Translator('/w');
    const call = assistant('a', [
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
    ]);
    expect(t.translate(call).map((e) => e.type)).toEqual(['status', 'tool.call']);
    expect(t.translate(call)).toEqual([]);
    expect(t.translate(toolResult('nope', 'x'))).toEqual([]);
    t.translate(streamEvent({ type: 'message_start', message: { id: 'b' } }));
    t.translate(
      streamEvent({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
    );
    expect(t.closeOpen()).toEqual([
      { type: 'tool.result', data: { callId: 't1', status: 'cancelled' } },
      { type: 'message.done', data: { messageId: 'm1' } },
    ]);
    expect(t.closeOpen()).toEqual([]);
  });
});

describe('describe helpers', () => {
  it('summarizes known tools with workspace-relative paths', () => {
    expect(toolSummary('Read', { file_path: '/w/src/a.ts' }, '/w')).toBe('Read: src/a.ts');
    expect(toolSummary('Edit', { file_path: '/elsewhere/a.ts' }, '/w')).toBe(
      'Edit: /elsewhere/a.ts',
    );
    expect(toolSummary('Grep', { pattern: 'foo', path: '/w/src' }, '/w')).toBe('Grep: foo in src');
    expect(toolSummary('Glob', { pattern: '*.ts' }, '/w')).toBe('Glob: *.ts');
    expect(toolSummary('Bash', { command: 'a\nb' }, '/w')).toBe('Bash: a …');
    expect(toolSummary('Bash', { command: 'x'.repeat(200) }, '/w')).toMatch(/^Bash: x{120}…$/);
    expect(toolSummary('WebFetch', { url: 'https://e.x' }, '/w')).toBe('WebFetch: https://e.x');
    expect(toolSummary('WebSearch', { query: 'q' }, '/w')).toBe('WebSearch: q');
    expect(toolSummary('Task', { description: 'explore' }, '/w')).toBe('Task: explore');
    expect(toolSummary('TodoWrite', {}, '/w')).toBe('TodoWrite: Update todo list');
    expect(toolSummary('Read', {}, '/w')).toBe('Read');
    expect(toolSummary('Grep', {}, '/w')).toBe('Grep');
    expect(toolSummary('mcp__x__y', { a: 1 }, '/w')).toBe('mcp__x__y');
  });

  it('builds permission details and actions', () => {
    expect(toolAction('Bash')).toBe('Run shell command');
    expect(toolAction('mcp__x__y')).toBe('Use mcp__x__y');
    expect(permissionDetail('Bash', { command: 'make' }, '/w')).toBe('make');
    expect(permissionDetail('TodoWrite', { todos: [] }, '/w')).toBe('{\n  "todos": []\n}');
    expect(permissionDetail('Other', { a: 1 }, '/w')).toBe('{\n  "a": 1\n}');
  });

  it('clips long text and reads tool_result content', () => {
    expect(clip('abcdef', 3)).toBe('abc\n… (3 more chars)');
    expect(resultText('x')).toBe('x');
    expect(
      resultText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]),
    ).toBe('a\nb');
    expect(resultText([{ type: 'image' }])).toBeUndefined();
    expect(resultText(42)).toBeUndefined();
  });
});
