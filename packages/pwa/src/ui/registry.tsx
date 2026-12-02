import type { Capabilities } from '@agent-bridge/protocol';
import type { ComponentType } from 'preact';
import { useErrorBoundary } from 'preact/hooks';
import type { TimelineItem } from '../state/reducer.js';

export interface RenderContext {
  capabilities: Capabilities | undefined;
  respond(requestId: string, optionId: string): void;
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

function MessageView({ item }: { item: ItemOf<'message'> }) {
  return (
    <div class={`msg msg-${item.role}`} aria-busy={!item.done}>
      <div class="msg-text">{item.text}</div>
    </div>
  );
}

const TOOL_STATUS = { ok: 'done', error: 'failed', cancelled: 'cancelled' } as const;

function ToolCard({ item }: { item: ItemOf<'tool'> }) {
  const status = item.result ? TOOL_STATUS[item.result.status] : 'running';
  return (
    <details class={`card card-tool tool-${status}`}>
      <summary>
        <span class="card-title">{item.name}</span>
        <span class="card-hint">{item.summary}</span>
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
  return (
    <section class="card card-permission" aria-label={`Permission: ${item.action}`}>
      <p class="card-title">{item.action}</p>
      <pre class="card-body">{item.detail}</pre>
      {item.state === 'pending' ? (
        <div class="card-actions">
          {item.options.map((o) => (
            <button
              key={o.id}
              type="button"
              class={`btn btn-${o.decision}`}
              onClick={() => ctx.respond(item.id, o.id)}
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
    <ol class="timeline" aria-live="polite">
      {props.items.map((item) => (
        <li key={`${item.kind}:${item.id}`}>
          <TimelineEntry item={item} registry={registry} ctx={props.ctx} />
        </li>
      ))}
    </ol>
  );
}
