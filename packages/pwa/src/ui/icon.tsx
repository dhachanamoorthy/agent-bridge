/**
 * Inline SVG icons (16px grid, 1.5px strokes, `currentColor`), codicon-like. Decorative only: every
 * icon is `aria-hidden`; the control that holds it carries the accessible name.
 */
const PATHS = {
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  plus: 'M8 3v10M3 8h10',
  send: 'M14 2 7 9M14 2l-4.5 12L7 9 2 6.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  close: 'm4 4 8 8m0-8-8 8',
  check: 'm3 8.5 3 3 7-7',
  chevron: 'M6 3.5 10.5 8 6 12.5',
  copy: 'M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2',
  terminal: 'M2.5 3.5h11v9h-11zM5 6.5 7 8l-2 1.5M8.5 10H11',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3',
  diff: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3M8 6.5v3M6.5 8h3M6.5 11h3',
  edit: 'M10.5 3 13 5.5 6 12.5l-3 .5.5-3z',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zm3.5-1.5 3 3',
  alert: 'M8 2.5 14 13.5H2zM8 6.5v3M8 11.5v.01',
  error: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM6 6l4 4m0-4-4 4',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5V11M8 5v.01',
  settings: 'M2.5 4.5h7m3 0h1m-11 7h1m3 0h7M11 3v3M5 10v3',
  'arrow-down': 'M8 3v10m-4-4 4 4 4-4',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3',
  spinner: 'M8 2a6 6 0 1 0 6 6',
  shield: 'M8 2l5 2v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4z',
  sparkle:
    'M8 2c.4 2.9 1.1 3.6 4 4-2.9.4-3.6 1.1-4 4-.4-2.9-1.1-3.6-4-4 2.9-.4 3.6-1.1 4-4zm4 7.5c.2 1.2.5 1.6 1.5 1.8-1 .2-1.3.6-1.5 1.7-.2-1.1-.5-1.5-1.5-1.7 1-.2 1.3-.6 1.5-1.8z',
  user: 'M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm-5 5.5c.5-2.5 2.5-3.5 5-3.5s4.5 1 5 3.5',
  trash: 'M3 4.5h10m-6.5 0v-2h3v2m-5 0 .5 9h6l.5-9',
  plug: 'm3 3 10 10M5.5 8.5A3.5 3.5 0 0 1 8 7.5M2.5 6a7.5 7.5 0 0 1 3-1.7M13.5 6a7.5 7.5 0 0 0-4-2M8 12.5v.01',
  dash: 'M4 8h8',
  history: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zm0-9.5V8l2.5 1.5',
  link: 'M7 9a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.7.7M9 7a3 3 0 0 0-4.2 0l-2 2A3 3 0 0 0 7 13.2l.7-.7',
} as const;

/** Icons drawn filled rather than stroked. */
const FILLED: ReadonlySet<IconName> = new Set(['stop', 'sparkle']);

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; class?: string; size?: number }) {
  const size = props.size ?? 16;
  const filled = FILLED.has(props.name);
  return (
    <svg
      class={`icon icon-${props.name}${props.class ? ` ${props.class}` : ''}`}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width={filled ? 1 : 1.5}
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}
