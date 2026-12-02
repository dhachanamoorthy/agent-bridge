import type { Capabilities } from '@agent-bridge/protocol';
import type { ConnectionState } from '../transport/transport.js';

export interface ControlSet {
  /** Composer accepts a new prompt. */
  send: boolean;
  /** Stop button (agent supports interrupt and a turn is running). */
  stop: boolean;
  modelPicker: boolean;
  /** Context references (workspace paths) can be attached: the session is live. */
  context: boolean;
  /** Image/file attachments (context references are always available). */
  attach: boolean;
  resume: boolean;
}

export interface ControlInput {
  connection: ConnectionState;
  capabilities: Capabilities | undefined;
  busy: boolean;
  /** Ended or lost: read-only. */
  closed: boolean;
}

/** Which controls to show. Derived only from capability flags and state, never from the agent's id. */
export function controlsFor({ connection, capabilities, busy, closed }: ControlInput): ControlSet {
  const online = connection.phase === 'open';
  const live = online && !closed;
  return {
    send: live && !busy,
    stop: live && busy && capabilities?.interrupt === true,
    context: live,
    modelPicker: capabilities?.modelSwitch === true,
    attach: capabilities?.attachments === true,
    resume: capabilities?.resume === true,
  };
}
