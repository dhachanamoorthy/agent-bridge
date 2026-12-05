import { useEffect, useRef } from 'preact/hooks';
import type { Notice } from '../state/reducer.js';
import { Icon, type IconName } from './icon.js';

/** Info and warnings clear themselves after this long; errors stay until dismissed. */
export const AUTO_DISMISS_MS = 6000;

const ICON: Record<Notice['level'], IconName> = { info: 'info', warn: 'alert', error: 'error' };

/** The current notice, as a notification bar under the header. */
export function Toast(props: { notice: Notice | undefined; onDismiss(): void }) {
  const { notice } = props;
  const dismiss = useRef(props.onDismiss);
  dismiss.current = props.onDismiss;

  const id = notice?.id;
  const sticky = notice?.level === 'error';
  useEffect(() => {
    if (id === undefined || sticky) return;
    const timer = setTimeout(() => dismiss.current(), AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [id, sticky]);

  if (!notice) return null;
  return (
    <div
      key={notice.id}
      class={`notice notice-${notice.level}`}
      role={notice.level === 'error' ? 'alert' : 'status'}
    >
      <Icon name={ICON[notice.level]} size={14} />
      <span class="notice-text">{notice.text}</span>
      <button type="button" class="btn btn-ghost btn-small" onClick={props.onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
