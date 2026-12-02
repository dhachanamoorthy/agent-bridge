import type { Capabilities, ContextRef, ModelInfo } from './common.js';
import type { AgentEvent } from './events.js';

/** A context reference after the host resolved it (hard rule 5: only the host reads files). */
export interface ResolvedContext {
  ref: ContextRef;
  content: string;
}

export interface Prompt {
  text: string;
  context: readonly ResolvedContext[];
}

export interface StartOptions {
  /** Absolute path of the workspace root the agent runs in. */
  cwd: string;
  model?: string;
  /** Agent-native session id to resume; only when `capabilities().resume`. */
  resumeId?: string;
}

/** One agent integration. The only place agent-specific code lives (hard rule 2). */
export interface AgentAdapter {
  /** Stable id, e.g. 'claude-code', 'mock'. */
  readonly id: string;
  readonly displayName: string;
  capabilities(): Capabilities;
  listModels?(): Promise<ModelInfo[]>;
  start(opts: StartOptions): Promise<AgentSession>;
}

/** A running agent session. Emits normalized events; the server stamps the envelope. */
export interface AgentSession {
  readonly events: AsyncIterable<AgentEvent>;
  send(prompt: Prompt): Promise<void>;
  /** Present iff `capabilities().interrupt`. */
  interrupt?(): Promise<void>;
  /** Answer a `permission.request` with one of its option ids. Present iff `capabilities().permissions`. */
  respond?(requestId: string, optionId: string): Promise<void>;
  dispose(): Promise<void>;
}
