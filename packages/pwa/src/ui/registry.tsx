import type { Capabilities } from '@agent-bridge/protocol';
import type { ComponentType } from 'preact';
import { useErrorBoundary, useState } from 'preact/hooks';
import type { TimelineItem } from '../state/reducer.js';
import { Markdown } from './markdown-view.js';

export interface RenderContext {
  capabilities: Capabilities | undefined;
  respond(requestId: string, optionId: string): Promise<void> | void;
  /** Write to the clipboard (code-block copy buttons). */
  copy(text: string): Promise<void>;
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

const MAX_FALLBACK_CHARS = 4000;

function preview(data: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(data, null, 2) ?? String(data);
  } catch {
    text = String(data);
  }
  return text.length > MAX_FALLBACK_CHARS ? `${text.slice(0, MAX_FALLBACK_CHARS)}\n…` : text;
}

function FallbackCard({ item }: { item: ItemOf<'event'> }) {
  return (
    <details class="card card-fallback">
      <summary>
        <span class="card-title">{item.type}</span>
        <span class="card-hint">Not supported by this app version</span>
      </summary>
      <pre class="card-body">{preview(item.data)}</pre>
    </details>
  );
}

function MessageView({ item, ctx }: { item: ItemOf<'message'>; ctx: RenderContext }) {
  return (
    <div class={`msg msg-${item.role}${item.done ? '' : ' is-streaming'}`} aria-busy={!item.done}>
      <span class="sr-only">{item.role === 'user' ? 'You:' : 'Agent:'}</span>
      {item.role === 'user' ? (
        <div class="msg-text">{item.text}</div>
      ) : (
        <Markdown text={item.text} copy={ctx.copy} />
      )}
    </div>
  );
}

const TOOL_STATUS = { ok: 'done', error: 'failed', cancelled: 'cancelled' } as const;
const TOOL_ICON = { running: '◌', done: '✓', failed: '✕', cancelled: '–' } as const;

function ToolCard({ item }: { item: ItemOf<'tool'> }) {
  const status = item.result ? TOOL_STATUS[item.result.status] : 'running';
  return (
    <details class={`card card-tool tool-${status}`}>
      <summary>
        <span class="tool-icon" aria-hidden="true">
          {TOOL_ICON[status]}
        </span>
        <span class="card-title">{item.name}</span>
        <span class="card-hint card-summary">{item.summary}</span>
        <span class="card-status">{status}</span>
      </summary>
      {item.input !== undefined && <pre class="card-body">{preview(item.input)}</pre>}
      {item.result?.summary && <p class="card-body">{item.result.summary}</p>}
      {item.result?.output && <pre class="card-body">{item.result.output}</pre>}
    </details>
  );
}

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
  return (
    <section
      class={`card card-permission perm-${item.state}`}
      aria-label={`Permission: ${item.action}`}
    >
      <p class="card-eyebrow">Permission needed</p>
      <p class="card-title">{item.action}</p>
      <pre class="card-body">{item.detail}</pre>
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
        <p class="card-hint">{chosen ? `You chose: ${chosen.label}` : 'No longer waiting'}</p>
      )}
    </section>
  );
}

export const defaultRegistry: RendererRegistry = {
  message: MessageView,
  tool: ToolCard,
  permission: PermissionCard,
  events: {},
  fallback: FallbackCard,
};

/** Render one item; a renderer that throws degrades to the fallback card instead of blanking the list. */
function TimelineEntry(props: {
  item: TimelineItem;
  registry: RendererRegistry;
  ctx: RenderContext;
}) {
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

export function Timeline(props: {
  items: TimelineItem[];
  registry?: RendererRegistry;
  ctx: RenderContext;
}) {
  const registry = props.registry ?? defaultRegistry;
  return (
    <ol class="timeline" aria-label="Conversation">
      {props.items.map((item) => (
        <li key={`${item.kind}:${item.id}`}>
          <TimelineEntry item={item} registry={registry} ctx={props.ctx} />
        </li>
      ))}
    </ol>
  );
}
