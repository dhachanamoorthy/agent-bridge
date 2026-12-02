import { delay, error, permission, type Scenario, text, tool } from './dsl.js';

const SLOW_TEXT = `Here is a longer answer, streamed slowly so you can watch it arrive.

## Plan

1. Read the relevant files.
2. Make a **small** change.
3. Run the tests.

\`\`\`ts
export function add(a: number, b: number): number {
  return a + b;
}
\`\`\`

That's all — the stream is complete.`;

const COMMANDS = ['pnpm install', 'pnpm test', 'git status', 'rm -rf dist', 'pnpm build'];

/**
 * Built-in scenarios. The mock picks one by the first word of the prompt
 * (e.g. "tool-heavy please"), falling back to `hello`.
 */
export const scenarios: Record<string, Scenario> = {
  hello: {
    description: 'Short greeting that echoes the prompt and attached context.',
    steps: (prompt) => {
      const ctx = prompt.context.map((c) => c.ref.path);
      return [
        delay(150),
        text(
          `Hello from the mock agent! You said: "${prompt.text}".` +
            (ctx.length > 0 ? ` Context: ${ctx.join(', ')}.` : ''),
        ),
      ];
    },
  },
  'slow-stream': {
    description: 'Long markdown answer in tiny, slow chunks.',
    steps: () => [delay(300), text(SLOW_TEXT, { chunkSize: 3, chunkDelayMs: 60 })],
  },
  'tool-heavy': {
    description: 'Several tool calls, one of which fails.',
    steps: () => [
      text('Let me look around first.'),
      tool('read', 'Read src/app.ts', { input: { path: 'src/app.ts' }, output: '// app' }),
      tool('search', 'Search "TODO"', { input: { query: 'TODO' }, output: '3 matches' }),
      tool('edit', 'Edit src/app.ts', {
        input: { path: 'src/app.ts' },
        status: 'error',
        output: 'Patch did not apply',
        durationMs: 600,
      }),
      tool('edit', 'Edit src/app.ts (retry)', { input: { path: 'src/app.ts' }, output: 'ok' }),
      text('Done: read, searched, and edited one file (after one retry).'),
    ],
  },
  'permission-storm': {
    description: 'Five shell commands in a row, each needing approval.',
    steps: () => [
      text('I need to run a few commands.'),
      ...COMMANDS.map((cmd) =>
        permission('Run shell command', cmd, {
          onAllow: [tool('shell', `Run ${cmd}`, { input: { command: cmd }, output: 'exit 0' })],
          onDeny: [text(`Skipped \`${cmd}\`.`)],
        }),
      ),
      text('All commands handled.'),
    ],
  },
  hang: {
    description: 'Starts a tool that never finishes; use it to test interrupt.',
    steps: () => [
      text('Starting a long-running task…'),
      tool('shell', 'Run pnpm dev', { durationMs: Number.POSITIVE_INFINITY }),
    ],
  },
  error: {
    description: 'Streams a little, then fails the turn (session survives).',
    steps: () => [text('Working on it…'), delay(200), error('Rate limited (mock)')],
  },
  crash: {
    description: 'Streams a little, then the agent dies (session ends with error).',
    steps: () => [text('About to crash…'), error('Agent process exited (mock)', { fatal: true })],
  },
};
