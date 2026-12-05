import { describe, expect, it } from 'vitest';
import { shortcutFor } from './shortcuts.js';

const key = (over: Partial<Parameters<typeof shortcutFor>[0]>) =>
  shortcutFor({
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...over,
  });

describe('shortcutFor', () => {
  it('maps app shortcuts', () => {
    expect(key({ key: 'k', metaKey: true })).toBe('chats');
    expect(key({ key: 'K', ctrlKey: true })).toBe('chats');
    expect(key({ key: ',', metaKey: true })).toBe('settings');
    expect(key({ key: '˜', code: 'KeyN', altKey: true })).toBe('newChat');
    expect(key({ key: '/' })).toBe('focusComposer');
    expect(key({ key: '?', shiftKey: true })).toBe('settings');
  });

  it('leaves typing and other keys alone', () => {
    const input = document.createElement('textarea');
    expect(key({ key: '/', target: input })).toBeUndefined();
    expect(key({ key: '?', target: input })).toBeUndefined();
    // Mod shortcuts still work while typing.
    expect(key({ key: 'k', metaKey: true, target: input })).toBe('chats');
    expect(key({ key: 'k', metaKey: true, shiftKey: true })).toBeUndefined();
    expect(key({ key: 'n', code: 'KeyN', altKey: true, ctrlKey: true })).toBeUndefined();
    expect(key({ key: 'a' })).toBeUndefined();
    expect(key({ key: '/', altKey: true })).toBeUndefined();
  });
});
