import { type ComponentChild, render } from 'preact';
import { act } from 'preact/test-utils';

/** Render into a fresh container attached to the document. */
export async function mount(vnode: ComponentChild): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.append(el);
  await act(() => {
    render(vnode, el);
  });
  return el;
}

export async function unmount(el: HTMLElement): Promise<void> {
  await act(() => {
    render(null, el);
  });
  el.remove();
}

export function byText<T extends HTMLElement = HTMLElement>(
  root: HTMLElement,
  selector: string,
  text: string | RegExp,
): T {
  const found = [...root.querySelectorAll<T>(selector)].find((e) =>
    typeof text === 'string' ? e.textContent?.trim() === text : text.test(e.textContent ?? ''),
  );
  if (!found) throw new Error(`no ${selector} with text ${String(text)}`);
  return found;
}

export async function click(el: HTMLElement): Promise<void> {
  await act(() => {
    el.click();
  });
}

export async function type(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  await act(() => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export async function submit(form: HTMLFormElement): Promise<void> {
  await act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}
