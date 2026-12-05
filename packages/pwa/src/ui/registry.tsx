import type { Capabilities } from '@agent-bridge/protocol';
import { Component, type ComponentType } from 'preact';
import { useErrorBoundary, useState } from 'preact/hooks';
import type { TimelineItem } from '../state/reducer.js';
import { refLabel } from './context-picker.js';
import { DiffView, isDiff } from './diff-view.js';
import { clockTime, compactNumber, duration } from './format.js';
import { Icon, type IconName } from './icon.js';
import { Markdown } from './markdown-view.js';
import { Output, preview, ToolInput } from './tool-view.js';

export interface RenderContext {
  capabilities: Capabilities | undefined;
  /** Shown on the agent's turns, e.g. "Claude Code". */
  agentName?: string;
  respond(requestId: string, optionId: string): Promise<void> | void;
  /** Write to the clipboard (code-block and message copy buttons). */
  copy(text: string): Promise<void>;
  /** Send a prompt that failed to send again. */
  retry?(localId: string): void;
  /** Move a failed prompt back into the composer. */
  edit?(localId: string): void;
}

type ItemOf<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>;
type Renderer<K extends TimelineItem['kind']> = ComponentType<{
  item: ItemOf<K>;
  ctx: RenderContext;
}>;

/**
 * Item kind -> component. `event` items (reserved or unknown event types) are looked up by their
 * protocol `type` in `events`, then fall back to `fallback`, so a new agent or event never breaks the UI.
 * There is deliberately no per-agent override: the UI branches on capabilities only (hard rule 2).
 */
export interface RendererRegistry {
  message: Renderer<'message'>;
  tool: Renderer<'tool'>;
  permission: Renderer<'permission'>;
  events: Partial<Record<string, Renderer<'event'>>>;
  fallback: Renderer<'event'>;
}

function FallbackCard({ item }: { item: ItemOf<'event'> }) {
  return (
    <details class="card card-fallback">
      <summary>
        <Icon name="chevron" class="card-chev" />
        <span class="card-title">{item.type}</span>
        <span class="card-hint card-summary">Not supported by this app version</span>
      </summary>
      <pre class="card-body">{preview(item.data)}</pre>
    </details>
  );
}

function DiffCard({ item }: { item: ItemOf<'event'> }) {
  return isDiff(item.data) ? <DiffView diff={item.data} /> : <FallbackCard item={item} />;
}

function MessageView({ item, ctx }: { item: ItemOf<'message'>; ctx: RenderContext }) {
  const user = item.role === 'user';
  return (
    <>
      <div
        class={`msg msg-${item.role}${item.done ? '' : ' is-streaming'}${
          item.delivery ? ` is-${item.delivery}` : ''
        }`}
        aria-busy={!item.done}
      >
        <span class="sr-only">{user ? 'You:' : 'Agent:'}</span>
        {user ? (
          <div class="msg-text">{item.text}</div>
        ) : (
          <Markdown text={item.text} done={item.done} copy={ctx.copy} />
        )}
      </div>
      {item.context && item.context.length > 0 && (
        <ul class="msg-context" aria-label="Context sent">
          {item.context.map((ref) => (
            <li key={refLabel(ref)} class="tag tag-file">
              <Icon name="file" size={12} />
              {refLabel(ref)}
            </li>
          ))}
        </ul>
      )}
      {item.delivery === 'sending' && <p class="msg-meta">sending…</p>}
      {item.delivery === 'failed' && (
        <p class="msg-meta msg-failed">
          <Icon name="error" size={12} />
          Not sent
          {ctx.retry && (
            <button type="button" class="btn btn-link" onClick={() => ctx.retry?.(item.id)}>
              Retry
            </button>
          )}
          {ctx.edit && (
            <button type="button" class="btn btn-link" onClick={() => ctx.edit?.(item.id)}>
              Edit
            </button>
          )}
        </p>
      )}
      {!user && item.done && <MessageFoot item={item} ctx={ctx} />}
    </>
  );
}

function MessageFoot({ item, ctx }: { item: ItemOf<'message'>; ctx: RenderContext }) {
  const [copied, setCopied] = useState<string | undefined>();
  const usage = item.usage;
  const copy = () => {
    ctx.copy(item.text).then(
      () => setCopied('Copied'),
      () => setCopied('Copy failed'),
    );
    setTimeout(() => setCopied(undefined), 1500);
  };
  return (
    <div class="msg-foot">
      {usage && (usage.inputTokens !== undefined || usage.outputTokens !== undefined) && (
        <span class="msg-usage" title="Tokens in / out">
          {usage.inputTokens !== undefined && `↑${compactNumber(usage.inputTokens)}`}
          {usage.inputTokens !== undefined && usage.outputTokens !== undefined && ' '}
          {usage.outputTokens !== undefined && `↓${compactNumber(usage.outputTokens)}`}
        </span>
      )}
      <button
        type="button"
        class="btn btn-ghost btn-icon btn-tiny"
        aria-label="Copy message"
        title="Copy message"
        onClick={copy}
      >
        <Icon name={copied === 'Copied' ? 'check' : 'copy'} size={14} />
      </button>
      {copied && (
        <span class="msg-meta" role="status">
          {copied}
        </span>
      )}
    </div>
  );
}

const TOOL_STATUS = { ok: 'done', error: 'failed', cancelled: 'cancelled' } as const;
const TOOL_ICON: Record<string, IconName> = {
  running: 'spinner',
  done: 'check',
  failed: 'error',
  cancelled: 'dash',
};

function ToolCard({ item }: { item: ItemOf<'tool'> }) {
  const status = item.result ? TOOL_STATUS[item.result.status] : 'running';
  const took =
    item.ts !== undefined && item.endTs !== undefined ? duration(item.endTs - item.ts) : undefined;
  return (
    <details class={`card card-tool tool-${status}`}>
      <summary>
        <Icon name="chevron" class="card-chev" />
        <span class="tool-icon">
          <Icon name={TOOL_ICON[status] ?? 'terminal'} size={14} />
        </span>
        <span class="card-title">{item.name}</span>
        <span class="card-hint card-summary">{item.summary}</span>
        {took && <span class="tool-time">{took}</span>}
        <span class="card-status">{status}</span>
      </summary>
      <div class="tool-body">
        {item.input !== undefined && <ToolInput input={item.input} />}
        {item.result?.summary && <p class="card-body tool-summary">{item.result.summary}</p>}
        {item.result?.output && (
          <Output text={item.result.output} failed={status === 'failed'} label="output" />
        )}
      </div>
    </details>
  );
}

/** Actions that change the machine get a warning accent; the user still decides (never auto-answered). */
const RISKY = /\b(write|edit|delete|remove|run|exec|execute|command|shell|bash|install|push)\b/i;

function PermissionCard({ item, ctx }: { item: ItemOf<'permission'>; ctx: RenderContext }) {
  const chosen = item.options.find((o) => o.id === item.answer);
  // One answer at a time: a double tap must not send two responses.
  const [answering, setAnswering] = useState(false);
  const answer = async (optionId: string) => {
    setAnswering(true);
    try {
      await ctx.respond(item.id, optionId);
    } finally {
      setAnswering(false);
    }
  };
  const risky = RISKY.test(item.action);
  return (
    <section
      class={`card card-permission perm-${item.state}${risky ? ' perm-risky' : ''}`}
      aria-label={`Permission: ${item.action}`}
    >
      <p class="card-eyebrow">
        <Icon name="shield" size={12} />
        Permission needed
      </p>
      <p class="card-title">{item.action}</p>
      {item.detail && <pre class="card-body perm-detail">{item.detail}</pre>}
      {item.state === 'pending' ? (
        <div class="card-actions">
          {item.options.map((o) => (
            <button
              key={o.id}
              type="button"
              class={`btn btn-${o.decision}`}
              disabled={answering}
              onClick={() => void answer(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <p class="card-hint perm-outcome">
          <Icon name={chosen ? 'check' : 'dash'} size={12} />
          {chosen ? `You chose: ${chosen.label}` : 'No longer waiting'}
        </p>
      )}
    </section>
  );
}

export const defaultRegistry: RendererRegistry = {
  message: MessageView,
  tool: ToolCard,
  permission: PermissionCard,
  events: { diff: DiffCard },
  fallback: FallbackCard,
};

interface EntryProps {
  item: TimelineItem;
  registry: RendererRegistry;
  ctx: RenderContext;
}

/** Render one item; a renderer that throws degrades to the fallback card instead of blanking the list. */
function TimelineEntry(props: EntryProps) {
  const [error] = useErrorBoundary();
  const { item, registry, ctx } = props;
  if (error) {
    return <FallbackCard item={{ kind: 'event', id: item.id, type: item.kind, data: item }} />;
  }
  switch (item.kind) {
    case 'message':
      return <registry.message item={item} ctx={ctx} />;
    case 'tool':
      return <registry.tool item={item} ctx={ctx} />;
    case 'permission':
      return <registry.permission item={item} ctx={ctx} />;
    case 'event': {
      const R = registry.events[item.type] ?? registry.fallback;
      return <R item={item} ctx={ctx} />;
    }
  }
}

/**
 * Re-render an entry only when its item (or the context) changed: the reducer keeps untouched items
 * identical, so a streamed delta re-renders one message, not the whole conversation.
 */
class Entry extends Component<EntryProps> {
  override shouldComponentUpdate(next: EntryProps): boolean {
    const p = this.props;
    return next.item !== p.item || next.ctx !== p.ctx || next.registry !== p.registry;
  }
  override render() {
    return <TimelineEntry {...this.props} />;
  }
}

const isUser = (item: TimelineItem | undefined) => item?.kind === 'message' && item.role === 'user';

/** Turn header (who and when), shown on a prompt and on the first item of the reply after it. */
function TurnHead(props: { item: TimelineItem; agentName: string }) {
  const user = isUser(props.item);
  return (
    <div class={`turn-head${user ? ' turn-user' : ' turn-agent'}`} aria-hidden="true">
      <span class="turn-avatar">
        <Icon name={user ? 'user' : 'sparkle'} size={12} />
      </span>
      <span class="turn-name">{user ? 'You' : props.agentName}</span>
      {props.item.ts !== undefined && <span class="turn-time">{clockTime(props.item.ts)}</span>}
    </div>
  );
}

export function Timeline(props: {
  items: TimelineItem[];
  registry?: RendererRegistry;
  ctx: RenderContext;
}) {
  const registry = props.registry ?? defaultRegistry;
  const agentName = props.ctx.agentName ?? 'Agent';
  return (
    <ol class="timeline" aria-label="Conversation">
      {props.items.map((item, i) => {
        const prev = props.items[i - 1];
        const head = i === 0 || isUser(item) || isUser(prev);
        return (
          <li
            key={`${item.kind}:${item.id}`}
            class={
              `${head ? 'turn-start' : ''}${isUser(item) ? ' is-user' : ''}`.trim() || undefined
            }
          >
            {head && <TurnHead item={item} agentName={agentName} />}
            <Entry item={item} registry={registry} ctx={props.ctx} />
          </li>
        );
      })}
    </ol>
  );
}
