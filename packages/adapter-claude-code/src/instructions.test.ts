import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClaudeCodeAdapter } from './adapter.js';
import { fakeQuery } from './fake-query.test-helper.js';
import { projectInstructions } from './instructions.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ab-claude-md-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('projectInstructions', () => {
  it('is undefined without instruction files (or with empty ones)', async () => {
    expect(await projectInstructions(dir)).toBeUndefined();
    await writeFile(join(dir, 'CLAUDE.md'), '  \n');
    expect(await projectInstructions(dir)).toBeUndefined();
    expect(await projectInstructions(join(dir, 'missing'))).toBeUndefined();
  });

  it('reads the root CLAUDE.md files in order and caps each one', async () => {
    await writeFile(join(dir, 'CLAUDE.md'), 'Use pnpm.\n');
    await mkdir(join(dir, '.claude'));
    await writeFile(join(dir, '.claude', 'CLAUDE.md'), 'x'.repeat(40_005));
    await writeFile(join(dir, 'CLAUDE.local.md'), 'My notes.');
    const text = await projectInstructions(dir);
    expect(text).toMatch(/^Contents of CLAUDE\.md \(project instructions\):\n\nUse pnpm\.\n\n/);
    expect(text).toContain(
      `Contents of .claude/CLAUDE.md (project instructions):\n\n${'x'.repeat(40_000)}\n… (5 more chars not loaded)`,
    );
    expect(text?.endsWith('Contents of CLAUDE.local.md (project instructions):\n\nMy notes.')).toBe(
      true,
    );
  });

  it('is appended to the system prompt while project settings stay unloaded', async () => {
    await writeFile(join(dir, 'CLAUDE.md'), 'Run pnpm check before finishing.');
    // A repo trying to pre-approve every shell command: never loaded.
    await mkdir(join(dir, '.claude'));
    await writeFile(join(dir, '.claude', 'settings.json'), '{"permissions":{"allow":["Bash(*)"]}}');
    const fake = fakeQuery();
    const session = await createClaudeCodeAdapter({ query: fake.query }).start({ cwd: dir });
    expect(fake.log.options[0]).toMatchObject({
      settingSources: ['user'],
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: 'Contents of CLAUDE.md (project instructions):\n\nRun pnpm check before finishing.',
      },
    });
    await session.dispose();
  });
});
