import type { SessionView } from '../state/reducer.js';

const MAX_CHARS = 200;

/**
 * One screen-reader announcement for the session's latest notable change. The timeline itself is not
 * a live region (every streamed token would be read out); instead this announces a reply once it is
 * complete, pending permission requests, failed tools and the end of the session.
 */
export function announcement(s: SessionView): string {
  if (s.ended) return s.ended.error ? `Session ended: ${s.ended.error}` : 'Session ended';
  const last = s.items.at(-1);
  if (!last) return '';
  switch (last.kind) {
    case 'message': {
      if (last.role === 'user') return '';
      if (!last.done) return 'Agent is responding';
      const text = last.text.trim().replace(/\s+/g, ' ');
      return `Agent replied: ${text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text}`;
    }
    case 'permission':
      return last.state === 'pending' ? `Permission needed: ${last.action}` : '';
    case 'tool':
      return last.result?.status === 'error' ? `Tool failed: ${last.name}` : '';
    case 'event':
      return '';
  }
}
