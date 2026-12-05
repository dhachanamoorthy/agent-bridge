import { runAdapterContract } from '@agent-bridge/adapter-testkit';
import { createAcpAdapter } from './adapter.js';
import { fakeAgent } from './fake-agent.test-helper.js';

// Fixture-based: a scripted ACP agent built with the SDK's own agent() app, connected in-process.
runAdapterContract('acp (fixtures)', {
  createAdapter: () =>
    createAcpAdapter({
      id: 'fake-acp',
      displayName: 'Fake ACP',
      command: 'unused',
      connect: fakeAgent().connect,
    }),
  startOptions: { cwd: '/work/demo' },
  prompts: { simple: 'hello there', permission: 'permission', long: 'long' },
});
