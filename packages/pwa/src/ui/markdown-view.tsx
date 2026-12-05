import { useEffect, useMemo, useRef } from 'preact/hooks';
import { highlightCode } from './highlight.js';
import { useThrottled } from './hooks.js';
import { renderMarkdown } from './markdown.js';

const RESET_MS = 1500;
/** Streaming text longer than this is re-parsed at most every THROTTLE_MS instead of per delta. */
const LONG_TEXT = 1500;
const THROTTLE_MS = 80;

/**
 * Sanitized markdown. Code-block copy buttons are handled here by delegation; code blocks are
 * syntax-highlighted once the text is final (`done`), never per streamed delta.
 */
export function Markdown(props: {
  text: string;
  done?: boolean;
  copy(text: string): Promise<void>;
}) {
  const done = props.done ?? true;
  const text = useThrottled(props.text, !done && props.text.length > LONG_TEXT ? THROTTLE_MS : 0);
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);
  const { copy } = props;

  useEffect(() => {
    if (done && ref.current) void highlightCode(ref.current);
  }, [done, html]);

  const onClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const button = target?.closest<HTMLButtonElement>('button[data-copy]');
    if (!button) return;
    const code = button.closest('.code')?.querySelector('code')?.textContent ?? '';
    copy(code).then(
      () => {
        button.textContent = 'Copied';
      },
      () => {
        button.textContent = 'Copy failed';
      },
    );
    setTimeout(() => {
      button.textContent = 'Copy';
    }, RESET_MS);
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: delegates clicks of the real <button>s inside, which are keyboard-operable.
    <div ref={ref} class="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
