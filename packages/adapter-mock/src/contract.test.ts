import { runAdapterContract } from '@agent-bridge/adapter-testkit';
import { createMockAdapter } from './adapter.js';

runAdapterContract('mock', {
  createAdapter: () => createMockAdapter({ timeScale: 0 }),
  startOptions: { cwd: '/work/demo' },
  prompts: { simple: 'hello there', permission: 'permission-storm', long: 'hang' },
});

// Same contract with real (scaled-down) timings, so ordering holds when delays interleave.
runAdapterContract('mock (timed)', {
  createAdapter: () => createMockAdapter({ timeScale: 0.05 }),
  startOptions: { cwd: '/work/demo' },
  prompts: { simple: 'hello there', permission: 'permission-storm', long: 'hang' },
});
