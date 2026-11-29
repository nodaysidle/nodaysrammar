/**
 * Shared editable-field and text-range helpers for the content script.
 */
globalThis.NodaysrammarFieldDetector = class FieldDetector {
  static getEditableElement(element) {
    if (!(element instanceof HTMLElement)) return null;
    // Search and autocomplete boxes hold queries, names and terms, not prose; read-only widgets are not typed in.
    if (element.closest('[role=search],[role=searchbox],[role=combobox],[aria-readonly=true],[aria-disabled=true]')) return null;

    if (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT') {
      if (element.readOnly || element.disabled || FieldDetector.isSensitive(element)) return null;
      if (element.tagName === 'TEXTAREA') return element;
      // email/url inputs reject setSelectionRange in Chromium, so replacements would throw.
      const type = (element.type || element.getAttribute('type') || 'text').toLowerCase();
      return ['text', ''].includes(type) ? element : null;
    }

    if (!element.isContentEditable) return null;

    let root = element;
    while (root.parentElement?.isContentEditable) {
      root = root.parentElement;
    }
    return root;
  }

  // Card numbers, one-time codes and revealed passwords must never be read or rewritten.
  static isSensitive(element) {
    const autocomplete = (element.getAttribute('autocomplete') || '').toLowerCase();
    if (/\b(cc-|current-password|new-password|one-time-code|webauthn)/.test(autocomplete)) return true;
    const name = (element.name || '') + ' ' + (element.id || '');
    return /password|passwd|\bpin\b|\botp\b|cvv|cvc|card.?num|\bssn\b|\biban\b/i.test(name);
  }

  static getEditableElementFromEvent(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (const node of path) {
      const editable = FieldDetector.getEditableElement(node);
      if (editable) return editable;
    }
    return FieldDetector.getEditableElement(event.target);
  }

  static isEditable(element) {
    return !!FieldDetector.getEditableElement(element);
  }

  // Collapsed caret offset in getText() coordinates, or -1 (selection, or caret not inside the field).
  static getCaret(element) {
    const target = FieldDetector.getEditableElement(element);
    if (!target) return -1;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
      return target.selectionStart === target.selectionEnd ? target.selectionStart : -1;
    }
    const selection = window.getSelection();
    if (!selection?.isCollapsed || !target.contains(selection.focusNode)) return -1;
    const { characters } = FieldDetector.getContentEditableModel(target);
    const { focusNode: node, focusOffset: offset } = selection;
    const after = characters.findIndex((c) => c.end.node === node && c.end.offset === offset);
    if (after >= 0) return after + 1;
    return characters.findIndex((c) => c.start.node === node && c.start.offset === offset);
  }

  static getText(element) {
    const target = FieldDetector.getEditableElement(element);
    if (!target) return '';
    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
      return target.value || '';
    }
    return FieldDetector.getContentEditableModel(target).text;
  }

  static getContentEditableModel(root) {
    const characters = [];
    const blockTags = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
      'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
      'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P',
      'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL'
    ]);
    const ignoredTags = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

    const appendText = (node) => {
      const value = node.nodeValue || '';
      for (let offset = 0; offset < value.length; offset += 1) {
        characters.push({
          value: value[offset],
          start: { node, offset },
          end: { node, offset: offset + 1 },
          replaceable: true
        });
      }
    };

    const appendBreak = (node, startOffset, endOffset, replaceable) => {
      characters.push({
        value: '\n',
        start: { node, offset: startOffset },
        end: { node, offset: endOffset },
        replaceable
      });
    };

    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        appendText(node);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (ignoredTags.has(node.tagName) || node.hidden || node.getAttribute('aria-hidden') === 'true') return;
      if (node !== root && node.getAttribute('contenteditable') === 'false') return;

      if (node.tagName === 'BR') {
        const parent = node.parentNode;
        if (!parent) return;
        const index = Array.prototype.indexOf.call(parent.childNodes, node);
        appendBreak(parent, index, index + 1, true);
        return;
      }

      const children = Array.from(node.childNodes);
      let previous = null;
      for (let index = 0; index < children.length; index += 1) {
        const child = children[index];
        const previousIsBlock = previous?.nodeType === Node.ELEMENT_NODE && blockTags.has(previous.tagName);
        const childIsBlock = child.nodeType === Node.ELEMENT_NODE && blockTags.has(child.tagName);
        if (
          previous &&
          (previousIsBlock || childIsBlock) &&
          characters.length > 0 &&
          characters[characters.length - 1].value !== '\n'
        ) {
          appendBreak(node, index, index, false);
        }
        walk(child);
        previous = child;
      }
    };

    walk(root);
    return {
      text: characters.map((character) => character.value).join(''),
      characters
    };
  }

  static createRangeForTextOffsets(root, startOffset, endOffset) {
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || startOffset < 0 || endOffset <= startOffset) {
      return null;
    }

    const model = FieldDetector.getContentEditableModel(root);
    if (endOffset > model.characters.length) return null;
    const selected = model.characters.slice(startOffset, endOffset);
    if (!selected[0]?.replaceable || !selected[selected.length - 1]?.replaceable) return null;

    const start = selected[0].start;
    const end = selected[selected.length - 1].end;
    const range = document.createRange();
    try {
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
    } catch {
      return null;
    }
    return range;
  }

  static captureSelection(element) {
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      return {
        kind: 'control',
        start: element.selectionStart,
        end: element.selectionEnd,
        direction: element.selectionDirection
      };
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) return null;
    return { kind: 'contenteditable', range: range.cloneRange() };
  }

  static restoreSelection(element, savedSelection) {
    if (!savedSelection || !element?.isConnected) return;
    try {
      if (savedSelection.kind === 'control') {
        if (savedSelection.start == null || savedSelection.end == null) return;
        element.setSelectionRange(savedSelection.start, savedSelection.end, savedSelection.direction || 'none');
        return;
      }

      const range = savedSelection.range;
      if (!range || !element.contains(range.commonAncestorContainer)) return;
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      // Some host controls do not expose a restorable selection.
    }
  }

  static replaceText(element, start, end, replacement, expectedOriginal) {
    const target = FieldDetector.getEditableElement(element);
    if (
      !target ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      typeof replacement !== 'string' ||
      typeof expectedOriginal !== 'string'
    ) {
      return false;
    }

    const text = FieldDetector.getText(target);
    if (end > text.length || text.slice(start, end) !== expectedOriginal) return false;
    const expectedText = text.slice(0, start) + replacement + text.slice(end);

    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      const selection = {
        start: target.selectionStart,
        end: target.selectionEnd,
        direction: target.selectionDirection
      };
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
      target.setSelectionRange(start, end);
      if (typeof document.execCommand !== 'function') return false;
      document.execCommand('insertText', false, replacement);
      if (target.value !== expectedText) return false;

      const delta = replacement.length - (end - start);
      const mapPosition = (position) => {
        if (position == null) return start + replacement.length;
        if (position < start) return position;
        if (position > end) return position + delta;
        return start + replacement.length;
      };
      const selectionStart = mapPosition(selection.start);
      const selectionEnd = mapPosition(selection.end);
      target.setSelectionRange(selectionStart, selectionEnd, selection.direction || 'none');
      FieldDetector.dispatchReplacementEvents(target, replacement);
      return true;
    }

    const range = FieldDetector.createRangeForTextOffsets(target, start, end);
    if (!range) return false;

    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    const usedCommand = typeof document.execCommand === 'function' &&
      document.execCommand('insertText', false, replacement);
    if (!usedCommand && FieldDetector.getText(target) !== expectedText) {
      range.deleteContents();
      const inserted = document.createTextNode(replacement);
      range.insertNode(inserted);
      const caret = document.createRange();
      caret.setStartAfter(inserted);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
    }

    if (FieldDetector.getText(target) !== expectedText) return false;
    FieldDetector.dispatchReplacementEvents(target, replacement);
    return true;
  }

  static dispatchReplacementEvents(target, replacement) {
    let inputEvent;
    try {
      inputEvent = new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        inputType: 'insertText',
        data: replacement
      });
    } catch {
      inputEvent = new Event('input', { bubbles: true });
    }
    target.dispatchEvent(inputEvent);
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }
};
