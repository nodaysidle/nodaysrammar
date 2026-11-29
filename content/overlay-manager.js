/**
 * Closed-shadow UI for status, error markers, and suggestion corrections.
 */
const FieldDetector = globalThis.NodaysrammarFieldDetector;
const issueCount = (n) => n + (n === 1 ? ' issue' : ' issues');

globalThis.NodaysrammarOverlayManager = class OverlayManager {
  constructor() {
    this.hostElement = null;
    this.shadowRoot = null;
    this.available = false;
    this.activeElement = null;
    this.sourceText = '';
    this.currentSuggestions = [];
    this.heldSuggestions = [];
    this.heldSuggestions = []; // the word still being typed: not shown, but auto-fix may apply it
    this.currentMeta = {};
    this.badgeElement = null;
    this.popoverElement = null;
    this.mirrorElement = null;
    this.markerElements = [];
    this.savedSelection = null;
    this.onAcceptCallback = null;
    this.onRecheckCallback = null;
    this.pending = false;

    if (!this.initShadowHost()) return;
    this.handleReposition = () => this.reposition();
    this.handleOutsidePointer = (event) => this.onOutsidePointer(event);
    this.handleKeydown = (event) => this.onDocumentKeydown(event);
    window.addEventListener('scroll', this.handleReposition, { passive: true });
    window.addEventListener('resize', this.handleReposition, { passive: true });
    document.addEventListener('scroll', this.handleReposition, true);
    document.addEventListener('pointerdown', this.handleOutsidePointer, true);
    document.addEventListener('keydown', this.handleKeydown, true);
    this.available = true;
  }

  initShadowHost() {
    if (document.getElementById('nodaysrammar-root')) return false;

    const host = document.createElement('div');
    host.id = 'nodaysrammar-root';
    host.dataset.nodaysrammarOwner = 'nodaysidle';
    for (const [property, value] of Object.entries({
      all: 'initial',
      display: 'block',
      position: 'fixed',
      inset: '0',
      width: '100%',
      height: '100%',
      overflow: 'visible',
      'z-index': '2147483647',
      'pointer-events': 'none'
    })) {
      host.style.setProperty(property, value, 'important');
    }
    (document.body || document.documentElement).appendChild(host);

    this.hostElement = host;
    this.shadowRoot = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    // Chromium menu look; light-dark() follows the browser theme, independent of the host page.
    style.textContent = [
      ':host{all:initial!important;position:fixed!important;inset:0!important;width:100%!important;height:100%!important;overflow:visible!important;z-index:2147483647!important;pointer-events:none!important}',
      // No font on '*': the textarea mirror spans must keep the field's own font or underlines drift.
      '*,*::before,*::after{box-sizing:border-box;margin:0}',
      '.badge,.popover{font-family:system-ui,sans-serif;-webkit-font-smoothing:antialiased}',
      '.badge,.popover,.marker{position:fixed;pointer-events:auto;color-scheme:light dark}',
      '.marker{pointer-events:none!important}',
      '.badge,.popover{--bg:light-dark(#fff,#2a2a2a);--text:light-dark(#1f1f1f,#e3e3e3);--muted:light-dark(#5f6368,#9aa0a6);--border:light-dark(#dadce0,#444746);--hover:light-dark(#0000000f,#ffffff14);--accent:light-dark(#0b57d0,#a8c7fa);--on-accent:light-dark(#fff,#062e6f);--err:light-dark(#d93025,#f28b82);--ok:light-dark(#1e8e3e,#81c995)}',
      '.badge{display:flex;align-items:center;justify-content:center;gap:4px;min-width:24px;height:22px;padding:0 8px;border:1px solid var(--border);border-radius:11px;background:var(--bg);color:var(--muted);font-size:11px;font-weight:600;line-height:1;box-shadow:0 1px 3px #0000002e;cursor:pointer;user-select:none;white-space:nowrap;transition:opacity .15s}',
      '.badge:hover{background:color-mix(in srgb,var(--bg) 92%,var(--text))}',
      '.badge.has-errors{border-color:transparent;background:var(--err);color:light-dark(#fff,#1f1f1f)}',
      '.badge.has-errors:hover{background:color-mix(in srgb,var(--err) 88%,#000)}',
      '.badge.pending{opacity:.55}',
      '.badge:focus-visible,.btn:focus-visible,.popover-close:focus-visible,.popover-lang-select:focus-visible{outline:2px solid var(--accent,#0b57d0);outline-offset:2px}',
      '.marker{height:4px;min-width:4px}',
      '.marker::after{content:"";position:absolute;inset:auto 0 0 0;height:3px;background:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%276%27 height=%273%27%3E%3Cpath d=%27M0 2Q1.5 0 3 2T6 2%27 fill=%27none%27 stroke=%27%23d93025%27 stroke-width=%271.2%27/%3E%3C/svg%3E") repeat-x 0 100%/6px 3px}',
      '@media (prefers-color-scheme:dark){.marker::after{background:url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%276%27 height=%273%27%3E%3Cpath d=%27M0 2Q1.5 0 3 2T6 2%27 fill=%27none%27 stroke=%27%23f28b82%27 stroke-width=%271.2%27/%3E%3C/svg%3E") repeat-x 0 100%/6px 3px}}',
      '.popover{display:flex;flex-direction:column;width:320px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);padding:0;border:0;border-radius:8px;background:var(--bg);color:var(--text);box-shadow:0 0 0 1px var(--border),0 4px 16px #00000033;z-index:2147483647;overflow:auto;font-size:13px;line-height:1.4}',
      '.popover-header{display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:44px;padding:6px 8px 6px 16px;border-bottom:1px solid var(--border)}',
      '.popover-title{font-size:13px;font-weight:600;color:var(--text)}',
      '.header-left,.header-actions{display:flex;align-items:center;gap:6px}',
      '.popover-close{display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--muted);font-size:18px;line-height:1;cursor:pointer}',
      '.popover-close:hover{background:var(--hover);color:var(--text)}',
      '.suggestion-list{display:flex;flex-direction:column}',
      '.suggestion-item{padding:10px 16px}',
      '.suggestion-item+.suggestion-item{border-top:1px solid var(--border)}',
      '.suggestion-item[data-selected=true]{background:var(--hover)}',
      '.suggestion-msg{margin-bottom:6px;color:var(--muted);font-size:12px}',
      '.suggestion-diff{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;overflow-wrap:anywhere}',
      '.diff-original{color:var(--err);text-decoration:line-through}',
      '.diff-arrow{color:var(--muted)}',
      '.diff-replacement{padding:0;border:0;background:none;color:var(--ok);font:inherit;font-weight:600;cursor:pointer;border-radius:3px}',
      '.diff-replacement:hover{text-decoration:underline}',
      '.diff-replacement:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
      '.btn-dismiss{margin-left:auto;padding:0 4px;border:0;background:none;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}',
      '.btn-dismiss:hover{color:var(--text);text-decoration:underline}',
      '.btn-dismiss:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
      
      '.btn{display:inline-flex;align-items:center;height:28px;padding:0 12px;border:1px solid var(--border);border-radius:14px;background:transparent;color:var(--accent);font-size:12px;font-weight:500;cursor:pointer}',
      '.btn:hover{background:var(--hover)}',
      '.btn-fix-all{border-color:transparent;background:var(--accent);color:var(--on-accent)}',
      '.btn-fix-all:hover{background:color-mix(in srgb,var(--accent) 88%,var(--text))}',
      
      '.status-box{display:flex;flex-direction:column;gap:8px;padding:12px 16px 14px}',
      '.status-row{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:var(--muted)}',
      '.status-row strong{color:var(--text);font-weight:600}',
      '.popover-lang-select{height:28px;padding:0 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text);font-size:12px}'
    ].join('');
    this.shadowRoot.appendChild(style);
    return true;
  }

  setOnAccept(callback) {
    this.onAcceptCallback = callback;
  }

  setOnRecheck(callback) {
    this.onRecheckCallback = callback;
  }

  normalizeSuggestions(element, text, suggestions) {
    const ordered = (Array.isArray(suggestions) ? suggestions : [])
      .filter((suggestion) =>
        suggestion &&
        Number.isInteger(suggestion.start) &&
        Number.isInteger(suggestion.end) &&
        suggestion.start >= 0 &&
        suggestion.end > suggestion.start &&
        suggestion.end <= text.length &&
        typeof suggestion.original === 'string' &&
        typeof suggestion.replacement === 'string' &&
        suggestion.replacement.length > 0 &&
        suggestion.replacement !== suggestion.original &&
        text.slice(suggestion.start, suggestion.end) === suggestion.original
      )
      .sort((left, right) => left.start - right.start || left.end - right.end);

    const accepted = [];
    let lastEnd = -1;
    for (const suggestion of ordered) {
      if (suggestion.start < lastEnd) continue;
      if (
        element.isContentEditable &&
        !FieldDetector.createRangeForTextOffsets(element, suggestion.start, suggestion.end)
      ) {
        continue;
      }
      accepted.push(suggestion);
      lastEnd = suggestion.end;
    }
    return accepted;
  }

  render(element, suggestions = [], meta = {}, sourceText = FieldDetector.getText(element), held = []) {
    if (!this.available || !element?.isConnected || typeof sourceText !== 'string') return;
    if (FieldDetector.getText(element) !== sourceText) return;
    this.activeElement = element;
    this.sourceText = sourceText;
    this.pending = false;
    this.currentSuggestions = this.normalizeSuggestions(element, sourceText, suggestions);
    this.heldSuggestions = this.normalizeSuggestions(element, sourceText, held);
    this.currentMeta = meta || {};
    // Pages change fields without scroll/resize (chat send, SPA swap, layout shift): keep checking.
    this.watchTimer ??= setInterval(() => this.watchField(), 300);
    this.reposition();
  }

  watchField() {
    const element = this.activeElement;
    if (!element) return;
    if (!element.isConnected || !FieldDetector.isEditable(element) ||
      (!this.pending && FieldDetector.getText(element) !== this.sourceText)) {
      this.clear();
      return;
    }
    const rect = element.getBoundingClientRect();
    const key = [rect.left, rect.top, rect.width, rect.height, this.isOwnPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)].join();
    if (key !== this.lastWatchKey) {
      this.lastWatchKey = key;
      this.reposition();
    }
  }

  // True when the field (not page UI over it, not off-screen) is what the user sees at this point.
  isOwnPoint(x, y) {
    const top = document.elementsFromPoint(x, y).find((node) => node !== this.hostElement);
    return !!top && (top === this.activeElement || this.activeElement.contains(top));
  }

  // Text changed: drop offsets that no longer match, but keep the badge in place (no flicker while typing).
  markStale(element) {
    if (!this.available || !this.activeElement || element !== this.activeElement) {
      this.clear();
      return;
    }
    // If focus is inside the popover, hand it back to the field instead of dropping it on <body>.
    this.closePopover({ restoreFocus: this.shadowRoot?.activeElement != null });
    this.currentSuggestions = [];
    this.heldSuggestions = [];
    this.pending = true;
    this.reposition();
  }

  clear() {
    clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.lastWatchKey = null;
    this.pending = false;
    this.removeBadge();
    this.closePopover({ restoreFocus: false });
    this.clearMarkers();
    this.activeElement = null;
    this.sourceText = '';
    this.currentSuggestions = [];
    this.currentMeta = {};
    this.savedSelection = null;
  }

  destroy() {
    this.clear();
    if (this.handleReposition) {
      window.removeEventListener('scroll', this.handleReposition);
      window.removeEventListener('resize', this.handleReposition);
      document.removeEventListener('scroll', this.handleReposition, true);
      document.removeEventListener('pointerdown', this.handleOutsidePointer, true);
      document.removeEventListener('keydown', this.handleKeydown, true);
    }
    this.hostElement?.remove();
    this.hostElement = null;
    this.shadowRoot = null;
    this.available = false;
  }

  removeBadge() {
    this.badgeElement?.remove();
    this.badgeElement = null;
  }

  clearMarkers() {
    for (const marker of this.markerElements) marker.remove();
    this.markerElements = [];
    this.mirrorElement?.remove();
    this.mirrorElement = null;
  }

  createElement(tagName, className, text) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  createButton(className, label, text) {
    const button = this.createElement('button', className, text);
    button.type = 'button';
    button.setAttribute('aria-label', label);
    return button;
  }

  ensureBadge() {
    if (this.badgeElement) return;
    const badge = this.createButton('badge', 'Grammar checker status', '');
    badge.addEventListener('click', (event) => {
      event.stopPropagation();
      this.togglePopover();
    });
    this.shadowRoot.appendChild(badge);
    this.badgeElement = badge;
  }

  reposition() {
    if (!this.activeElement || !this.activeElement.isConnected) {
      this.clear();
      return;
    }

    const rect = this.activeElement.getBoundingClientRect();
    // Hidden proxy textareas of code editors (CodeMirror, Monaco) are not prose fields.
    if (rect.width < 20 || rect.height < 10) {
      this.clear();
      return;
    }

    const count = this.currentSuggestions.length;
    // Nothing to fix → no badge. A badge already on screen stays (dimmed) while a re-check runs.
    if (count === 0 && !this.popoverElement && !(this.pending && this.badgeElement)) {
      this.removeBadge();
      this.clearMarkers();
      return;
    }
    // Field scrolled away, clipped by a panel, hidden or covered: show nothing until it is back.
    if (!this.popoverElement &&
      !this.isOwnPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) &&
      !this.isOwnPoint(rect.right - 8, rect.bottom - 8)) {
      this.removeBadge();
      this.clearMarkers();
      return;
    }
    this.ensureBadge();
    const language = String(this.currentMeta.language || 'en').toUpperCase();
    const badge = this.badgeElement;
    badge.replaceChildren();
    badge.classList.toggle('has-errors', count > 0);
    badge.setAttribute('aria-expanded', String(!!this.popoverElement));
    badge.setAttribute('aria-controls', 'nodaysrammar-popover');
    badge.setAttribute(
      'aria-label',
      count > 0
        ? count + ' suggestion' + (count === 1 ? '' : 's') + ' in ' + language + '. Open review.'
        : 'No suggestions in ' + language + '. Open language settings.'
    );
    badge.title = badge.getAttribute('aria-label');
    badge.classList.toggle('pending', !!this.pending);
    badge.append(this.createElement('span', '', count > 0 ? String(count) : language));

    // Textareas/editors: inside the bottom-right corner, clear of borders and scrollbars.
    // Single-line inputs: just outside the right edge, so clicks near the text end place the caret.
    const element = this.activeElement;
    const innerRight = rect.left + element.clientLeft + (element.clientWidth || rect.width);
    const innerBottom = rect.top + element.clientTop + (element.clientHeight || rect.height);
    const badgeWidth = badge.offsetWidth || 40;
    const badgeHeight = badge.offsetHeight || 22;
    const outside = element.tagName === 'INPUT' && rect.right + 4 + badgeWidth <= window.innerWidth - 4;
    const left = Math.round(Math.max(4, Math.min(window.innerWidth - badgeWidth - 4,
      outside ? rect.right + 4 : innerRight - badgeWidth - 6)));
    // Short fields: centred vertically. Tall fields: bottom-right corner, or top-right when the page
    // has its own control there (a Send button).
    const tops = rect.height < badgeHeight + 16
      ? [rect.top + (rect.height - badgeHeight) / 2]
      : [innerBottom - badgeHeight - 6, rect.top + element.clientTop + 6];
    // Never sit on the page's own controls.
    const isFree = (top) => {
      const cx = left + badgeWidth / 2;
      const cy = top + badgeHeight / 2;
      if (!outside) return this.isOwnPoint(cx, cy);
      const under = document.elementsFromPoint(cx, cy).find((node) => node !== this.hostElement);
      return !under?.closest('a,button,input,select,textarea,label,[role=button],[contenteditable=""],[contenteditable=true]');
    };
    const top = tops.map((t) => Math.round(Math.max(4, Math.min(window.innerHeight - badgeHeight - 4, t)))).find(isFree);
    if (top === undefined && !this.popoverElement) {
      this.removeBadge();
    } else {
      badge.style.top = (top ?? Math.round(tops[0])) + 'px';
      badge.style.left = left + 'px';
    }

    this.positionPopover(rect);
    this.updateMarkers();
  }

  positionPopover(fieldRect) {
    if (!this.popoverElement) return;
    const popover = this.popoverElement;
    const height = popover.offsetHeight || 280;
    const width = popover.offsetWidth || 310;
    const spaceBelow = window.innerHeight - fieldRect.bottom;
    const top = spaceBelow < height + 16 && fieldRect.top > spaceBelow
      ? fieldRect.top - height - 8
      : fieldRect.bottom + 8;
    const left = fieldRect.width > 450
      ? fieldRect.right - width - 8
      : fieldRect.left;
    popover.style.top = Math.round(Math.max(8, Math.min(window.innerHeight - height - 8, top))) + 'px';
    popover.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - width - 8, left))) + 'px';
  }

  updateMarkers() {
    this.clearMarkers();
    if (!this.activeElement || this.currentSuggestions.length === 0) return;
    if (this.activeElement.tagName === 'INPUT' || this.activeElement.tagName === 'TEXTAREA') {
      this.updateControlMarkers();
      return;
    }

    this.currentSuggestions.forEach((suggestion, index) => {
      const range = FieldDetector.createRangeForTextOffsets(
        this.activeElement,
        suggestion.start,
        suggestion.end
      );
      if (!range) return;
      for (const rect of range.getClientRects()) {
        this.addMarker(suggestion, index, rect);
      }
    });
  }

  updateControlMarkers() {
    const element = this.activeElement;
    const rect = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    const mirror = document.createElement('div');
    const borderWidth =
      parseFloat(computed.borderLeftWidth || '0') +
      parseFloat(computed.borderRightWidth || '0');
    const scrollbarWidth = Math.max(0, element.offsetWidth - element.clientWidth - borderWidth);
    mirror.setAttribute('aria-hidden', 'true');
    mirror.style.position = 'fixed';
    mirror.style.left = rect.left + 'px';
    mirror.style.top = rect.top + 'px';
    mirror.style.width = Math.max(0, rect.width - scrollbarWidth) + 'px';
    mirror.style.height = rect.height + 'px';
    mirror.style.margin = '0';
    mirror.style.overflow = 'hidden';
    mirror.style.visibility = 'hidden';
    mirror.style.pointerEvents = 'none';
    mirror.style.boxSizing = computed.boxSizing;
    mirror.style.padding = computed.padding;
    mirror.style.border = computed.border;
    mirror.style.borderColor = 'transparent';
    mirror.style.font = computed.font;
    mirror.style.letterSpacing = computed.letterSpacing;
    mirror.style.wordSpacing = computed.wordSpacing;
    mirror.style.lineHeight = computed.lineHeight;
    mirror.style.textAlign = computed.textAlign;
    mirror.style.textIndent = computed.textIndent;
    mirror.style.textTransform = computed.textTransform;
    mirror.style.direction = computed.direction;
    mirror.style.tabSize = computed.tabSize;
    mirror.style.whiteSpace = element.tagName === 'TEXTAREA' && element.wrap !== 'off'
      ? 'pre-wrap'
      : 'pre';
    mirror.style.overflowWrap = element.tagName === 'TEXTAREA' && element.wrap !== 'off'
      ? 'break-word'
      : 'normal';
    mirror.style.wordBreak = computed.wordBreak;

    const spans = new Map();
    let offset = 0;
    for (let index = 0; index < this.currentSuggestions.length; index += 1) {
      const suggestion = this.currentSuggestions[index];
      if (suggestion.start > offset) {
        mirror.appendChild(document.createTextNode(this.sourceText.slice(offset, suggestion.start)));
      }
      const span = document.createElement('span');
      span.textContent = this.sourceText.slice(suggestion.start, suggestion.end);
      mirror.appendChild(span);
      spans.set(index, span);
      offset = suggestion.end;
    }
    if (offset < this.sourceText.length) {
      mirror.appendChild(document.createTextNode(this.sourceText.slice(offset)));
    }

    this.shadowRoot.appendChild(mirror);
    this.mirrorElement = mirror;
    mirror.scrollTop = element.scrollTop || 0;
    mirror.scrollLeft = element.scrollLeft || 0;
    for (const [index, span] of spans) {
      const range = document.createRange();
      range.selectNodeContents(span);
      for (const markerRect of range.getClientRects()) {
        this.addMarker(this.currentSuggestions[index], index, markerRect);
      }
    }
  }

  addMarker(suggestion, index, rect) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    // Display-only: underlines sit on the user's text, so they must never catch clicks meant for
    // placing the caret (that opened the popup mid-typing). Review via the badge or Alt+Shift+G.
    const marker = this.createElement('span', 'marker');
    marker.setAttribute('aria-hidden', 'true');
    marker.style.left = rect.left + 'px';
    marker.style.top = Math.max(0, rect.bottom - 3) + 'px';
    marker.style.width = Math.max(5, rect.width) + 'px';
    this.shadowRoot.appendChild(marker);
    this.markerElements.push(marker);
  }

  togglePopover() {
    if (this.popoverElement) {
      this.closePopover({ restoreFocus: true });
      return;
    }
    this.showPopover();
  }

  showPopover(selectedSuggestion = null) {
    if (!this.activeElement || this.popoverElement) return;
    this.savedSelection = FieldDetector.captureSelection(this.activeElement);

    const popover = this.createElement('section', 'popover');
    popover.id = 'nodaysrammar-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Grammar suggestions');

    const detectedLanguage = String(this.currentMeta.detectedLanguage || 'en').toUpperCase();
    const closeButton = this.createButton('popover-close', 'Close suggestions', '×');
    closeButton.addEventListener('click', () => this.closePopover({ restoreFocus: true }));

    if (this.currentSuggestions.length === 0) {
      const header = this.createElement('div', 'popover-header');
      const title = this.createElement('div', 'popover-title', 'No issues');
      header.append(title, closeButton);
      popover.appendChild(header);

      const status = this.createElement('div', 'status-box');
      const detectedRow = this.createElement('div', 'status-row');
      detectedRow.append(
        this.createElement('span', '', 'Detected'),
        this.createElement('strong', '', detectedLanguage)
      );
      const activeRow = this.createElement('label', 'status-row');
      activeRow.appendChild(this.createElement('span', '', 'Check as'));
      const select = this.createElement('select', 'popover-lang-select');
      select.setAttribute('aria-label', 'Check as language');
      for (const [value, label] of [
        ['auto', 'Auto-detect'],
        ['en', 'English'],
        ['it', 'Italiano'],
        ['sl', 'Slovenščina']
      ]) {
        const option = this.createElement('option', '', label);
        option.value = value;
        select.appendChild(option);
      }
      activeRow.appendChild(select);
      status.append(detectedRow, activeRow);
      popover.appendChild(status);
      chrome.storage.sync.get(['language']).then(({ language: savedLanguage }) => {
        if (this.popoverElement === popover && ['auto', 'en', 'it', 'sl'].includes(savedLanguage)) {
          select.value = savedLanguage;
        }
      }).catch(() => {});
      select.addEventListener('change', async () => {
        await chrome.storage.sync.set({ language: select.value });
        if (typeof this.onRecheckCallback === 'function') this.onRecheckCallback();
      });
    } else {
      const header = this.createElement('div', 'popover-header');
      const left = this.createElement('div', 'header-left');
      left.append(this.createElement('span', 'popover-title', issueCount(this.currentSuggestions.length)));
      const actions = this.createElement('div', 'header-actions');
      const fixAll = this.createButton('btn btn-fix-all', 'Apply all suggestions', 'Fix all');
      fixAll.addEventListener('click', () => this.applyAllCorrections());
      actions.append(fixAll, closeButton);
      header.append(left, actions);
      popover.appendChild(header);

      const list = this.createElement('div', 'suggestion-list');
      list.setAttribute('role', 'list');
      for (const suggestion of this.currentSuggestions) {
        const card = this.createElement('article', 'suggestion-item');
        card.setAttribute('role', 'listitem');
        if (suggestion === selectedSuggestion) card.dataset.selected = 'true';

        // The green replacement is the accept action; Ignore is a quiet text button.
        const accept = this.createButton('diff-replacement', 'Replace with ' + suggestion.replacement, suggestion.replacement);
        const ignore = this.createButton('btn-dismiss', 'Ignore ' + suggestion.original, 'Ignore');
        accept.addEventListener('click', () => this.applyCorrection(suggestion));
        ignore.addEventListener('click', () => this.dismissSuggestion(suggestion, card));
        const diff = this.createElement('div', 'suggestion-diff');
        diff.append(
          this.createElement('span', 'diff-original', suggestion.original),
          this.createElement('span', 'diff-arrow', '→'),
          accept,
          ignore
        );
        if (suggestion.message) card.append(this.createElement('div', 'suggestion-msg', suggestion.message));
        card.append(diff);
        list.appendChild(card);
      }
      popover.appendChild(list);
    }

    this.shadowRoot.appendChild(popover);
    this.popoverElement = popover;
    if (this.badgeElement) this.badgeElement.setAttribute('aria-expanded', 'true');
    this.reposition();

    const selectedCard = selectedSuggestion
      ? Array.from(popover.querySelectorAll('.suggestion-item')).find((card) => card.dataset.selected === 'true')
      : null;
    const focusTarget = selectedCard?.querySelector('.diff-replacement') ||
      popover.querySelector('.diff-replacement') ||
      popover.querySelector('.popover-lang-select') ||
      closeButton;
    focusTarget?.focus();
  }

  dismissSuggestion(suggestion, card) {
    this.currentSuggestions = this.currentSuggestions.filter((item) => item !== suggestion);
    card.remove();
    const title = this.popoverElement?.querySelector('.popover-title');
    if (title) title.textContent = issueCount(this.currentSuggestions.length);
    if (this.currentSuggestions.length === 0) {
      this.closePopover({ restoreFocus: true });
    } else {
      const nextCard = card.nextElementSibling ||
        this.popoverElement?.querySelector('.suggestion-item');
      nextCard?.querySelector('.btn-dismiss')?.focus();
    }
    this.reposition();
  }

  closePopover({ restoreFocus = false } = {}) {
    if (!this.popoverElement) return;
    const element = this.activeElement;
    const savedSelection = this.savedSelection;
    this.popoverElement.remove();
    this.popoverElement = null;
    this.savedSelection = null;
    if (this.badgeElement) this.badgeElement.setAttribute('aria-expanded', 'false');

    if (restoreFocus && element?.isConnected) {
      setTimeout(() => {
        if (!element.isConnected) return;
        try {
          element.focus({ preventScroll: true });
        } catch {
          element.focus();
        }
        FieldDetector.restoreSelection(element, savedSelection);
      }, 0);
    }
  }

  onOutsidePointer(event) {
    if (!this.popoverElement) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(this.hostElement)) return;
    this.closePopover({ restoreFocus: false });
  }

  onDocumentKeydown(event) {
    if (event.key === 'Escape' && this.popoverElement) {
      event.preventDefault();
      event.stopPropagation();
      this.closePopover({ restoreFocus: true });
    }
  }

  applyCorrection(suggestion) {
    if (
      !this.activeElement ||
      !(this.currentSuggestions.includes(suggestion) || this.heldSuggestions.includes(suggestion)) ||
      FieldDetector.getText(this.activeElement) !== this.sourceText
    ) {
      this.clear();
      return false;
    }

    const element = this.activeElement;
    const applied = FieldDetector.replaceText(
      element,
      suggestion.start,
      suggestion.end,
      suggestion.replacement,
      suggestion.original
    );
    if (!applied) {
      this.clear();
      return false;
    }

    this.clear();
    if (typeof this.onAcceptCallback === 'function') this.onAcceptCallback();
    return true;
  }

  applyAllCorrections() {
    if (
      !this.activeElement ||
      this.currentSuggestions.length === 0 ||
      FieldDetector.getText(this.activeElement) !== this.sourceText
    ) {
      this.clear();
      return false;
    }

    const element = this.activeElement;
    let expectedText = this.sourceText;
    let appliedCount = 0;
    const ordered = [...this.currentSuggestions].sort((left, right) => right.start - left.start);
    for (const suggestion of ordered) {
      if (
        FieldDetector.getText(element) !== expectedText ||
        expectedText.slice(suggestion.start, suggestion.end) !== suggestion.original
      ) {
        break;
      }

      const nextText = expectedText.slice(0, suggestion.start) +
        suggestion.replacement +
        expectedText.slice(suggestion.end);
      if (!FieldDetector.replaceText(
        element,
        suggestion.start,
        suggestion.end,
        suggestion.replacement,
        suggestion.original
      )) {
        break;
      }
      if (FieldDetector.getText(element) !== nextText) break;
      expectedText = nextText;
      appliedCount += 1;
    }

    this.clear();
    if (appliedCount > 0 && typeof this.onAcceptCallback === 'function') {
      this.onAcceptCallback();
    }
    return appliedCount > 0;
  }
};
