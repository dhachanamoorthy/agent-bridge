import { basename } from 'node:path';
import type {
  AgentAdapter,
  AgentSession,
  Capabilities,
  ModelInfo,
  StartOptions,
} from '@agent-bridge/protocol';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { projectInstructions } from './instructions.js';
import { ClaudeCodeSession, type QueryFn } from './session.js';

export interface ClaudeCodeAdapterOptions {
  /**
   * Absolute path of the `claude` executable. Required when this adapter is bundled (the SDK's
   * per-platform binary is not shipped); omitted, the SDK uses its own built-in binary.
   */
  executable?: string;
  /** Replaces the SDK's `query` (fixture tests). Not JSON: never set through the worker. */
  query?: QueryFn;
}

export const CLAUDE_CODE_ID = 'claude-code';
const DISPLAY_NAME = 'Claude Code';

const CAPABILITIES: Capabilities = {
  interrupt: true,
  // The SDK can resume by session id, but no resume id reaches the client yet (docs/PROGRESS.md).
  resume: false,
  permissions: true,
  attachments: false,
  diffs: false,
  modelSwitch: false,
};

/**
 * Claude Code's model aliases (`claude --model <alias>`); each resolves to the current model of
 * that family. Listing exact ids would need a running CLI (`supportedModels()`), which the
 * extension's agent check avoids.
 */
const MODELS: ModelInfo[] = [
  { id: 'default', displayName: 'Default (Claude Code setting)' },
  { id: 'opus', displayName: 'Opus' },
  { id: 'sonnet', displayName: 'Sonnet' },
  { id: 'haiku', displayName: 'Haiku' },
];

/** Claude Code over the Claude Agent SDK, running in the workspace with the user's own login. */
export function createClaudeCodeAdapter(opts: ClaudeCodeAdapterOptions = {}): AgentAdapter {
  const query: QueryFn = opts.query ?? sdkQuery;
  return {
    id: CLAUDE_CODE_ID,
    displayName: DISPLAY_NAME,
    capabilities: () => ({ ...CAPABILITIES }),
    listModels: () => Promise.resolve(MODELS.map((m) => ({ ...m }))),
    async start(start: StartOptions): Promise<AgentSession> {
      const model = start.model && start.model !== 'default' ? start.model : undefined;
      const append = await projectInstructions(start.cwd);
      return new ClaudeCodeSession({
        cwd: start.cwd,
        query,
        started: {
          agent: { id: CLAUDE_CODE_ID, displayName: DISPLAY_NAME },
          ...(model ? { model } : {}),
          capabilities: { ...CAPABILITIES },
          workspace: { name: basename(start.cwd) || start.cwd },
        },
        options: {
          ...(model ? { model } : {}),
          ...(opts.executable ? { pathToClaudeCodeExecutable: opts.executable } : {}),
          // Manual approvals through canUseTool; never the auto classifier or bypass (hard rule 7).
          permissionMode: 'default',
          includePartialMessages: true,
          systemPrompt: {
            type: 'preset',
            preset: 'claude_code',
            ...(append ? { append } : {}),
          },
          // Only the user's own settings (ADR 0010): a repository's .claude/settings*.json could
          // pre-approve shell commands, add hooks or MCP servers. Its CLAUDE.md is appended above.
          settingSources: ['user'],
        },
      });
    },
  };
}
