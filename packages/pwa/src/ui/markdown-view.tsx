import { useMemo } from 'preact/hooks';
import { renderMarkdown } from './markdown.js';

const RESET_MS = 1500;

/** Sanitized markdown. Code-block copy buttons are handled here by delegation. */
export function Markdown(props: { text: string; copy(text: string): Promise<void> }) {
  const html = useMemo(() => renderMarkdown(props.text), [props.text]);
  const { copy } = props;

  const onClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const button = target?.closest<HTMLButtonElement>('button[data-copy]');
    if (!button) return;
    const code = button.parentElement?.querySelector('code')?.textContent ?? '';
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
    <div class="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
