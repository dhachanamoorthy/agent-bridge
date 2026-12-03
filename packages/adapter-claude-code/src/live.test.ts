import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAdapterContract } from '@agent-bridge/adapter-testkit';
import { describe, it } from 'vitest';
import { createClaudeCodeAdapter } from './adapter.js';

/**
 * Opt-in: `AB_LIVE=1 pnpm vitest run --project @agent-bridge/adapter-claude-code live` runs the
 * contract against real Claude Code with your own login (it spends tokens). `AB_CLAUDE_PATH`
 * picks a `claude` executable; otherwise the SDK's bundled one runs. Runs in an empty temp dir.
 */
const live = process.env.AB_LIVE === '1';
const executable = process.env.AB_CLAUDE_PATH;

if (live) {
  runAdapterContract('claude-code (live)', {
    createAdapter: () => createClaudeCodeAdapter(executable ? { executable } : {}),
    startOptions: { cwd: mkdtempSync(join(tmpdir(), 'ab-live-')), model: 'haiku' },
    prompts: {
      simple: 'Reply with the single word: ok. Do not use any tools.',
      permission:
        'Use the Bash tool to run exactly this command: touch agent-bridge-live.txt. Then say done.',
      long: 'Write the numbers from 1 to 2000, one per line, with no other text. Do not use tools.',
    },
    eventTimeoutMs: 120_000,
    testTimeoutMs: 300_000,
  });
} else {
  describe('claude-code (live)', () => {
    it.skip('set AB_LIVE=1 to run against real Claude Code', () => {});
  });
}
