type Highlighter = (code: string, language: string) => string | undefined;

let loading: Promise<Highlighter | undefined> | undefined;

function load(): Promise<Highlighter | undefined> {
  loading ??= import('./highlight-langs.js').then(
    (m) => m.highlight,
    () => {
      loading = undefined; // e.g. offline before the chunk was cached: try again next time
      return undefined;
    },
  );
  return loading;
}

const LANG = /(?:^|\s)language-([\w+#.-]+)/;

/**
 * Syntax-highlight the finished code blocks under `root` (markup from `renderMarkdown`). The
 * highlighter loads on first use. Blocks without a known language stay plain; failures are ignored.
 */
export async function highlightCode(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre code[class*="language-"]')].filter(
    (el) => !el.classList.contains('hljs'),
  );
  if (blocks.length === 0) return;
  const highlight = await load();
  if (!highlight) return;
  for (const el of blocks) {
    const language = LANG.exec(el.className)?.[1];
    if (!language || !el.isConnected) continue;
    try {
      const html = highlight(el.textContent ?? '', language.toLowerCase());
      if (html === undefined) continue;
      // highlight.js escapes the code it is given; the result holds only its own <span> markup.
      el.innerHTML = html;
      el.classList.add('hljs');
    } catch {
      // Leave the block plain.
    }
  }
}
