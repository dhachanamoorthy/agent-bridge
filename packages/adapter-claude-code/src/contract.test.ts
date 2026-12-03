import { runAdapterContract } from '@agent-bridge/adapter-testkit';
import { createClaudeCodeAdapter } from './adapter.js';
import { fakeQuery } from './fake-query.test-helper.js';

// Fixture-based: the SDK's query() is replaced by a scripted fake that emits real message shapes.
runAdapterContract('claude-code (fixtures)', {
  createAdapter: () => createClaudeCodeAdapter({ query: fakeQuery().query }),
  startOptions: { cwd: '/work/demo' },
  prompts: { simple: 'hello there', permission: 'permission', long: 'long' },
});
