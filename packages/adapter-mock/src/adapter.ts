import { basename } from 'node:path';
import type {
  AgentAdapter,
  AgentSession,
  Capabilities,
  ModelInfo,
  Prompt,
  StartOptions,
} from '@agent-bridge/protocol';
import type { Scenario, Step } from './dsl.js';
import { scenarios as builtIn } from './scenarios.js';
import { MockSession } from './session.js';

export interface MockAdapterOptions {
  /** Extra or overriding scenarios, merged over the built-ins. */
  scenarios?: Record<string, Scenario>;
  /** Scenario used when the prompt's first word names none. Default `hello`. */
  defaultScenario?: string;
  /** Multiplies every scripted delay; 0 = no waiting (tests). Default 1. */
  timeScale?: number;
}

const CAPABILITIES: Capabilities = {
  interrupt: true,
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};

const MODELS: ModelInfo[] = [
  { id: 'mock-1', displayName: 'Mock 1' },
  { id: 'mock-fast', displayName: 'Mock Fast' },
];

/** Pick a scenario by the prompt's first word (case-insensitive), else the default. */
export function selectScenario(
  all: Record<string, Scenario>,
  prompt: Prompt,
  fallback: string,
): Scenario {
  const word = prompt.text.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  const scenario = (Object.hasOwn(all, word) ? all[word] : undefined) ?? all[fallback];
  if (!scenario) throw new Error(`unknown default scenario: ${fallback}`);
  return scenario;
}

/** Scripted fake agent. Select a scenario by starting the prompt with its name, e.g. "tool-heavy". */
export function createMockAdapter(opts: MockAdapterOptions = {}): AgentAdapter {
  const all = { ...builtIn, ...opts.scenarios };
  const fallback = opts.defaultScenario ?? 'hello';
  const timeScale = opts.timeScale ?? 1;
  return {
    id: 'mock',
    displayName: 'Mock agent',
    capabilities: () => ({ ...CAPABILITIES }),
    listModels: () => Promise.resolve(MODELS.map((m) => ({ ...m }))),
    start(start: StartOptions): Promise<AgentSession> {
      const script = (prompt: Prompt): Step[] =>
        selectScenario(all, prompt, fallback).steps(prompt);
      const session = new MockSession({
        script,
        timeScale,
        started: {
          agent: { id: 'mock', displayName: 'Mock agent' },
          model: start.model ?? 'mock-1',
          capabilities: { ...CAPABILITIES },
          workspace: { name: basename(start.cwd) || start.cwd },
        },
      });
      return Promise.resolve(session);
    },
  };
}
