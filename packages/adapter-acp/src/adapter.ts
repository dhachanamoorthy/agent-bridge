import { basename } from 'node:path';
import type {
  AgentAdapter,
  AgentSession,
  Capabilities,
  StartOptions,
} from '@agent-bridge/protocol';
import { AcpSession } from './session.js';
import { type Connector, spawnConnector } from './transport.js';

export interface AcpAdapterOptions {
  /** Unique agent id, e.g. `gemini`. Must not clash with another agent's id. */
  id: string;
  /** Shown in the agent picker, e.g. `Gemini CLI`. */
  displayName: string;
  /** Executable that speaks ACP on stdio. */
  command: string;
  args?: readonly string[];
  /** Extra environment variables for the agent process. */
  env?: Readonly<Record<string, string>>;
  /** Replaces spawning (fixture tests). Not JSON: never set through the worker. */
  connect?: Connector;
  handshakeTimeoutMs?: number;
}

const CAPABILITIES: Capabilities = {
  interrupt: true,
  // ACP has session/load, but no resume id reaches the client yet (docs/PROGRESS.md).
  resume: false,
  permissions: true,
  attachments: false,
  // Edits are summarized in tool results; `diff` events need hunks computed from old/new text.
  diffs: false,
  modelSwitch: false,
};

/** Any agent that speaks the Agent Client Protocol over stdio (ADR 0009). */
export function createAcpAdapter(opts: AcpAdapterOptions): AgentAdapter {
  if (!opts.id.trim()) throw new Error('ACP agent needs an id');
  if (!opts.command.trim()) throw new Error(`ACP agent ${opts.id} needs a command`);
  const displayName = opts.displayName.trim() || opts.id;
  const connect =
    opts.connect ??
    spawnConnector({
      command: opts.command,
      args: opts.args ?? [],
      ...(opts.env ? { env: opts.env } : {}),
    });
  return {
    id: opts.id,
    displayName,
    capabilities: () => ({ ...CAPABILITIES }),
    start(start: StartOptions): Promise<AgentSession> {
      return AcpSession.open({
        cwd: start.cwd,
        connect,
        displayName,
        ...(opts.handshakeTimeoutMs ? { handshakeTimeoutMs: opts.handshakeTimeoutMs } : {}),
        started: {
          agent: { id: opts.id, displayName },
          capabilities: { ...CAPABILITIES },
          workspace: { name: basename(start.cwd) || start.cwd },
        },
      });
    },
  };
}
