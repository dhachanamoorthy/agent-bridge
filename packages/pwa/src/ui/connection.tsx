import { useRef } from 'preact/hooks';
import type { ConnectionState } from '../transport/transport.js';
import { useNow } from './hooks.js';
import { Icon } from './icon.js';

export const CONNECTION_LABEL: Record<ConnectionState['phase'], string> = {
  connecting: 'Connecting…',
  open: 'Connected',
  waiting: 'Reconnecting…',
  failed: 'Disconnected',
  stopped: 'Offline',
};

/** Status-bar style pill: a coloured dot and a word. An `<output>`, so changes are announced politely. */
export function ConnectionPill({ connection }: { connection: ConnectionState }) {
  const { phase } = connection;
  return (
    <output class={`conn conn-${phase}`}>
      <span class="conn-dot" aria-hidden="true" />
      {CONNECTION_LABEL[phase]}
    </output>
  );
}

/** Seconds until the next automatic attempt, counted from when `connection` was first seen. */
function useRetryIn(connection: ConnectionState): number | undefined {
  const seen = useRef({ connection, at: Date.now() });
  if (seen.current.connection !== connection) seen.current = { connection, at: Date.now() };
  const waiting = connection.phase === 'waiting';
  const now = useNow(250, waiting);
  if (!waiting) return undefined;
  return Math.max(0, Math.ceil((connection.retryInMs - (now - seen.current.at)) / 1000));
}

/**
 * Slim bar under the header while the computer cannot be reached: what is happening, a live
 * countdown to the next attempt, and Retry to try at once. Hidden when connected or first connecting.
 */
export function ConnectionBanner(props: { connection: ConnectionState; onRetry(): void }) {
  const { connection } = props;
  const retryIn = useRetryIn(connection);
  let text: string;
  if (connection.phase === 'waiting') {
    text =
      retryIn && retryIn > 0
        ? `Can't reach your computer. Retrying in ${retryIn}s`
        : "Can't reach your computer. Retrying…";
  } else if (connection.phase === 'connecting' && connection.attempt > 0) {
    text = 'Reconnecting to your computer…';
  } else if (connection.phase === 'failed') {
    text = connection.message;
  } else {
    return null;
  }
  return (
    <div class={`conn-banner conn-banner-${connection.phase}`}>
      <Icon name="plug" size={14} />
      <span class="conn-banner-text">{text}</span>
      {(connection.phase === 'waiting' || connection.phase === 'failed') && (
        <button type="button" class="btn btn-small" onClick={props.onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
