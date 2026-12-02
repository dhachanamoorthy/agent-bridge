import type {
  AgentEvent,
  Capabilities,
  ModelInfo,
  Prompt,
  StartOptions,
} from '@agent-bridge/protocol';

/** Which adapter a worker hosts: `import(module)[exportName](options)` must return an `AgentAdapter`. */
export interface AdapterModuleSpec {
  /** Absolute path or file URL of the adapter module. */
  module: string;
  /** Factory export. Default `createAdapter`. */
  exportName?: string;
  /** JSON-serializable options passed to the factory. */
  options?: unknown;
}

export interface AdapterDescription {
  id: string;
  displayName: string;
  capabilities: Capabilities;
  models?: ModelInfo[];
}

export type SessionMethod =
  | { method: 'send'; prompt: Prompt }
  | { method: 'interrupt' }
  | { method: 'respond'; requestId: string; optionId: string }
  | { method: 'dispose' };

/** Parent -> worker. */
export type ToWorker =
  | { t: 'describe'; spec: AdapterModuleSpec }
  | { t: 'start'; spec: AdapterModuleSpec; opts: StartOptions }
  | ({ t: 'call'; id: number } & SessionMethod);

/** Worker -> parent. */
export type FromWorker =
  | { t: 'described'; description: AdapterDescription }
  | { t: 'started' }
  | { t: 'event'; event: AgentEvent }
  | { t: 'end' }
  | { t: 'result'; id: number; ok: true }
  | { t: 'result'; id: number; ok: false; error: string }
  | { t: 'fatal'; error: string };
