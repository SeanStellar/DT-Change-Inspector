(function exposeShortcutUtils(root) {
  'use strict';

  const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const ALIASES = new Map([
    ['CONTROL', 'Ctrl'], ['CTRL', 'Ctrl'], ['ALT', 'Alt'], ['SHIFT', 'Shift'],
    ['META', 'Meta'], ['COMMAND', 'Meta'], ['CMD', 'Meta'], ['SPACE', 'Space'],
    ['SPACEBAR', 'Space'], ['ESC', 'Escape'], ['DEL', 'Delete'], ['RETURN', 'Enter'],
    ['ARROWLEFT', 'ArrowLeft'], ['ARROWRIGHT', 'ArrowRight'],
    ['ARROWUP', 'ArrowUp'], ['ARROWDOWN', 'ArrowDown'],
  ]);

  function normalizeShortcut(value) {
    if (typeof value !== 'string') return '';
    const modifiers = [];
    let key = '';
    for (const raw of value.split('+').map((part) => part.trim()).filter(Boolean)) {
      const normalized = ALIASES.get(raw.toUpperCase())
        || (raw.length === 1 || /^f\d{1,2}$/i.test(raw) ? raw.toUpperCase() : raw);
      if (MODIFIER_ORDER.includes(normalized)) {
        if (!modifiers.includes(normalized)) modifiers.push(normalized);
      } else {
        key = normalized;
      }
    }
    if (!key) return '';
    modifiers.sort((left, right) => MODIFIER_ORDER.indexOf(left) - MODIFIER_ORDER.indexOf(right));
    return [...modifiers, key].join('+');
  }

  const RESERVED_SHORTCUTS = new Set([
    'A', 'D', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'B', 'V', 'W', 'X', 'S', 'C',
    'Q', 'E', 'F', 'N', 'M', 'Delete', 'Shift+Delete', 'U', 'Ctrl+Z', 'R', '0', '+', '=',
    '-', 'Enter', 'Escape', 'Backspace', 'Shift+E',
  ].map(normalizeShortcut));

  function isReservedShortcut(value) {
    return RESERVED_SHORTCUTS.has(normalizeShortcut(value));
  }

  function eventToShortcut(event) {
    if (!event || !event.key) return '';
    let key = event.key;
    if (key === ' ') key = 'Space';
    if (key.length === 1) key = key.toUpperCase();
    const parts = [];
    if (event.ctrlKey) parts.push('Ctrl');
    if (event.altKey) parts.push('Alt');
    if (event.shiftKey && key !== 'Shift') parts.push('Shift');
    if (event.metaKey) parts.push('Meta');
    if (!['Control', 'Alt', 'Shift', 'Meta'].includes(key)) parts.push(key);
    return normalizeShortcut(parts.join('+'));
  }

  const api = { eventToShortcut, isReservedShortcut, normalizeShortcut, RESERVED_SHORTCUTS };
  if (root) root.shortcutUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : null));
