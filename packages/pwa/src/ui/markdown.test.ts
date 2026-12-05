// @vitest-environment jsdom
// happy-dom's NodeIterator skips nodes, which breaks DOMPurify; jsdom matches browsers here.
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown.js';

function dom(md: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md);
  return el;
}

describe('renderMarkdown', () => {
  it('renders GFM: emphasis, lists, tables, inline code', () => {
    const el = dom('**bold** and `x`\n\n- a\n- b\n\n| h |\n| - |\n| c |');
    expect(el.querySelector('strong')?.textContent).toBe('bold');
    expect(el.querySelectorAll('li')).toHaveLength(2);
    expect(el.querySelector('td')?.textContent).toBe('c');
    expect(el.querySelector('p code')?.textContent).toBe('x');
  });

  it('wraps code blocks with a language label and a copy button', () => {
    const el = dom('```ts\nconst a = 1 < 2;\n```');
    const block = el.querySelector('.code');
    expect(block?.querySelector('.code-lang')?.textContent).toBe('ts');
    expect(block?.querySelector('button[data-copy]')?.textContent).toBe('Copy');
    expect(block?.querySelector('code.language-ts')?.textContent).toBe('const a = 1 < 2;');
    const plain = dom('```\nplain\n```');
    expect(plain.querySelector('.code-lang')?.textContent).toBe('text');
    expect(plain.querySelector('code')?.getAttribute('class')).toBeNull();
    // A hostile info string cannot break out of the attribute.
    const odd = dom('```"><b>x\ny\n```');
    expect(odd.querySelector('b')).toBeNull();
  });

  it('renders an unterminated (still streaming) fence as code', () => {
    expect(dom('```js\nlet x').querySelector('code')?.textContent).toContain('let x');
  });

  it('shows raw HTML as text and never runs script or handlers', () => {
    const el = dom(
      '<script>alert(1)</script>\n\n<b onclick="x()">hi</b> <img src=x onerror=alert(1)>',
    );
    expect(el.querySelector('script, img, b')).toBeNull();
    expect(el.textContent).toContain('<script>alert(1)</script>');
    const handlers = [...el.querySelectorAll('*')].flatMap((n) =>
      [...n.attributes].filter((a) => a.name.startsWith('on')),
    );
    expect(handlers).toEqual([]);
  });

  it('turns images into links (no remote loads) and hardens links', () => {
    const el = dom(
      '![logo](https://example.com/a.png) [site](https://example.com) [x](javascript:alert(1))',
    );
    expect(el.querySelector('img')).toBeNull();
    const links = [...el.querySelectorAll('a')];
    expect(links[0]?.textContent).toBe('logo');
    expect(links[1]?.getAttribute('target')).toBe('_blank');
    expect(links[1]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[2]?.getAttribute('href')).toBeNull();
    expect(dom('![](https://e.com/p.png)').querySelector('a')?.textContent).toBe(
      'https://e.com/p.png',
    );
  });
});
