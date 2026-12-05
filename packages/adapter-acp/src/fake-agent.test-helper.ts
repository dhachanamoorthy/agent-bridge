import {
  type AgentContext,
  agent,
  PROTOCOL_VERSION,
  RequestError,
  type SessionUpdate,
  type StopReason,
  type ToolCallContent,
} from '@agentclientprotocol/sdk';
import type { Connector } from './transport.js';

export interface FakeAgentOptions {
  /** Version the fake answers `initialize` with. */
  protocolVersion?: number;
  /** `session/new` fails with ACP's auth_required. */
  authRequired?: boolean;
  /** Never answer `initialize`. */
  hang?: boolean;
}

/** What the fake saw, for assertions. */
export interface FakeAgentLog {
  initialize: unknown[];
  prompts: string[];
  cancels: number;
  closed: number;
}

const SESSION = 'fake-session';
const CANCELLED_OUTCOME = { outcome: { outcome: 'cancelled' } } as const;
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A scripted in-process ACP agent (the SDK's own `agent()` app), connected without a process.
 * The prompt text picks the script: `permission`, `propose`, `withdraw`, `long`, `tool`, `refuse`, `fail`, `crash`,
 * `chunks` (two agent messages); anything else answers "Hello world".
 */
export function fakeAgent(opts: FakeAgentOptions = {}): { connect: Connector; log: FakeAgentLog } {
  const log: FakeAgentLog = { initialize: [], prompts: [], cancels: 0, closed: 0 };

  const connect: Connector = (cwd) => {
    let cancelled = false;
    let exit: (reason: string | undefined) => void = () => {};
    const exited = new Promise<string | undefined>((resolve) => {
      exit = resolve;
    });

    const update = (client: AgentContext, u: SessionUpdate): Promise<void> =>
      client.notify('session/update', { sessionId: SESSION, update: u });
    const say = (client: AgentContext, text: string, messageId?: string): Promise<void> =>
      update(client, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
        ...(messageId ? { messageId } : {}),
      });

    async function run(client: AgentContext, text: string): Promise<StopReason> {
      switch (text) {
        case 'permission': {
          await update(client, {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-1',
            title: `Run \`ls ${cwd}/src\``,
            kind: 'execute',
            status: 'pending',
            rawInput: { command: 'ls' },
          });
          const res = await client.request('session/request_permission', {
            sessionId: SESSION,
            toolCall: { toolCallId: 'call-1' },
            options: [
              { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
              { optionId: 'no', name: 'Reject', kind: 'reject_once' },
            ],
          });
          if (res.outcome.outcome === 'cancelled') return 'cancelled';
          const allowed = res.outcome.optionId !== 'no';
          await update(client, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-1',
            status: allowed ? 'completed' : 'failed',
            content: [
              {
                type: 'content',
                content: { type: 'text', text: allowed ? 'app.ts' : 'denied by user' },
              },
            ],
          });
          await say(client, allowed ? 'Listed.' : 'Okay, skipped.');
          return 'end_turn';
        }
        case 'propose': {
          const edit: ToolCallContent = {
            type: 'diff',
            path: `${cwd}/src/app.ts`,
            oldText: 'a\n',
            newText: 'b\n',
          };
          await update(client, {
            sessionUpdate: 'tool_call',
            toolCallId: 'edit-p',
            title: `Edit ${cwd}/src/app.ts`,
            kind: 'edit',
            status: 'pending',
          });
          const res = await client.request('session/request_permission', {
            sessionId: SESSION,
            toolCall: { toolCallId: 'edit-p', content: [edit] },
            options: [
              { optionId: 'yes', name: 'Apply', kind: 'allow_once' },
              { optionId: 'no', name: 'Skip', kind: 'reject_once' },
            ],
          });
          const applied = res.outcome.outcome === 'selected' && res.outcome.optionId === 'yes';
          await update(client, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'edit-p',
            status: applied ? 'completed' : 'failed',
            content: [edit],
          });
          return 'end_turn';
        }
        case 'withdraw': {
          // Ask, then cancel the JSON-RPC request ($/cancel_request) and carry on.
          const abort = new AbortController();
          const asked = client.request(
            'session/request_permission',
            {
              sessionId: SESSION,
              toolCall: { toolCallId: 'call-w', title: 'Run make' },
              options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
            },
            { cancellationSignal: abort.signal },
          );
          await tick(20);
          abort.abort();
          const res = await asked.catch(() => CANCELLED_OUTCOME);
          await say(client, `withdrawn: ${res.outcome.outcome}`);
          return 'end_turn';
        }
        case 'long':
          for (let i = 0; !cancelled && i < 2000; i++) {
            await say(client, `${i} `);
            await tick();
          }
          return cancelled ? 'cancelled' : 'end_turn';
        case 'tool':
          await update(client, {
            sessionUpdate: 'tool_call',
            toolCallId: 'edit-1',
            title: `Edit ${cwd}/src/app.ts`,
            kind: 'edit',
            status: 'in_progress',
          });
          await update(client, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'edit-1',
            status: 'completed',
            content: [{ type: 'diff', path: `${cwd}/src/app.ts`, oldText: 'a', newText: 'b' }],
          });
          await say(client, 'Edited.');
          return 'end_turn';
        case 'chunks':
          await say(client, 'First', 'a1');
          await say(client, 'Second', 'a2');
          return 'end_turn';
        case 'refuse':
          return 'refusal';
        case 'fail':
          throw RequestError.internalError(undefined, 'model overloaded');
        case 'crash':
          exit('fake agent crashed');
          return new Promise<StopReason>(() => {});
        default:
          await update(client, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'hmm' },
          });
          await say(client, 'Hello');
          await say(client, ' world');
          return 'end_turn';
      }
    }

    const app = agent({ name: 'fake-acp' })
      .onRequest('initialize', ({ params }) => {
        log.initialize.push(params);
        if (opts.hang) return new Promise(() => {});
        return {
          protocolVersion: opts.protocolVersion ?? PROTOCOL_VERSION,
          agentCapabilities: {},
        };
      })
      .onRequest('session/new', () => {
        if (opts.authRequired) throw RequestError.authRequired();
        return { sessionId: SESSION };
      })
      .onNotification('session/cancel', () => {
        log.cancels += 1;
        cancelled = true;
      })
      .onRequest('session/prompt', async ({ params, client }) => {
        cancelled = false;
        const first = params.prompt[0];
        const text = first?.type === 'text' ? first.text : '';
        log.prompts.push(text);
        // An update kind the adapter does not show.
        await update(client, { sessionUpdate: 'available_commands_update', availableCommands: [] });
        return { stopReason: await run(client, text) };
      });

    return {
      target: app,
      exited,
      close() {
        log.closed += 1;
        exit(undefined);
      },
    };
  };

  return { connect, log };
}
