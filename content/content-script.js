/**
 * Content-script lifecycle, field observation, and local grammar IPC.
 * Field and overlay behavior is defined in the preceding manifest scripts.
 */
(() => {
  const FieldDetector = globalThis.NodaysrammarFieldDetector;
  const OverlayManager = globalThis.NodaysrammarOverlayManager;
  const DomainMatcher = globalThis.NodaysrammarDomainMatcher;
  if (!FieldDetector || !OverlayManager || !DomainMatcher) return;

  const DEBOUNCE_DELAY_MS = 450; // DeepSeek re-checks only changed sentences, so a short pause is cheap
  const DEFAULT_BLOCKED_DOMAINS = ['bank', 'paypal.com'];
  let overlayManager = null;
  let debounceTimer = null;
  let currentTarget = null;
  let listenersAttached = false;
  let settingsReady = false;
  let enabled = true;
  let autoFix = false;
  let blockedDomains = [...DEFAULT_BLOCKED_DOMAINS];
  let pendingStorageChanges = {};
  let requestVersion = 0;
  let openWhenChecked = false;

  function isCurrentDomainBlocked() {
    return DomainMatcher.isHostBlocked(window.location.hostname, blockedDomains);
  }

  function canRun() {
    return settingsReady && enabled && !isCurrentDomainBlocked();
  }

  function clearPendingRequest() {
    requestVersion += 1;
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  function clearActiveOverlays() {
    overlayManager?.clear();
  }

  function detachDocumentListeners() {
    if (!listenersAttached) return;
    document.removeEventListener('input', handleInput, true);
    document.removeEventListener('keydown', handleKeydown, true);
    document.removeEventListener('focusin', handleFocus, true);
    listenersAttached = false;
  }

  function deactivate() {
    openWhenChecked = false;
    clearPendingRequest();
    detachDocumentListeners();
    currentTarget = null;
    overlayManager?.destroy();
    overlayManager = null;
  }

  function createOverlayManager() {
    if (overlayManager) return overlayManager.available;
    const manager = new OverlayManager();
    if (!manager.available) {
      manager.destroy();
      return false;
    }
    manager.setOnAccept(() => {
      if (currentTarget && canRun()) scheduleGrammarCheck(currentTarget, 80);
    });
    manager.setOnRecheck(() => {
      if (currentTarget && canRun()) scheduleGrammarCheck(currentTarget, 0);
    });
    overlayManager = manager;
    return true;
  }

  function attachDocumentListeners() {
    if (listenersAttached || !canRun() || !createOverlayManager()) return;
    document.addEventListener('input', handleInput, true);
    document.addEventListener('keydown', handleKeydown, true);
    document.addEventListener('focusin', handleFocus, true);
    listenersAttached = true;
  }

  function applyLifecycle() {
    if (canRun()) {
      attachDocumentListeners();
    } else {
      deactivate();
    }
  }

  function scheduleGrammarCheck(element, delay = DEBOUNCE_DELAY_MS) {
    if (!listenersAttached || !canRun() || !element || !FieldDetector.isEditable(element)) return;
    currentTarget = element;
    openWhenChecked = false;
    clearTimeout(debounceTimer);
    overlayManager?.markStale(element);
    const version = ++requestVersion;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      triggerGrammarCheck(element, version);
    }, delay);
  }

  async function triggerGrammarCheck(element, version) {
    if (
      !listenersAttached ||
      !canRun() ||
      version !== requestVersion ||
      currentTarget !== element ||
      !element?.isConnected
    ) {
      return;
    }

    const text = FieldDetector.getText(element);
    if (text.trim().length === 0) {
      overlayManager?.render(element, [], {}, text);
      return;
    }

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'CHECK_GRAMMAR',
        payload: { text, url: window.location.href }
      });

      if (
        version !== requestVersion ||
        !listenersAttached ||
        !canRun() ||
        currentTarget !== element ||
        !element.isConnected ||
        FieldDetector.getText(element) !== text
      ) {
        return;
      }

      if (response?.blocked || response?.disabled) {
        deactivate();
        return;
      }

      if (response?.success && Array.isArray(response.suggestions)) {
        // Like Chrome's spellcheck, don't flag the word still being typed; it shows once the caret leaves it.
        const caret = FieldDetector.getCaret(element);
        const typing = (item) => !openWhenChecked && item.start < caret && caret <= item.end;
        overlayManager?.render(element, response.suggestions.filter((item) => !typing(item)), {
          language: response.language,
          detectedLanguage: response.detectedLanguage,
          confidence: response.confidence
        }, text, response.suggestions.filter(typing));
        if (openWhenChecked) {
          openWhenChecked = false;
          overlayManager?.showPopover();
        }
      } else {
        clearActiveOverlays();
      }
    } catch (error) {
      // Extension reloaded/updated under this tab: tear down instead of failing every keystroke.
      if (!chrome.runtime?.id) {
        deactivate();
        return;
      }
      if (version === requestVersion) clearActiveOverlays();
      console.debug('[nodaysrammar] Background connection notice:', error?.message || error);
    }
  }

  function handleInput(event) {
    // Only the user's own typing starts a check; page scripts (autosave, draft restore) fire synthetic input too.
    if (!event.isTrusted) return;
    const target = FieldDetector.getEditableElementFromEvent(event);
    if (!target) return;
    scheduleGrammarCheck(target);
  }

  // Focus alone never checks or shows anything; it only drops the UI of the field you left.
  function handleFocus(event) {
    const target = FieldDetector.getEditableElementFromEvent(event);
    if (!target || target === currentTarget) return;
    clearPendingRequest();
    currentTarget = null;
    clearActiveOverlays();
  }

  function handleKeydown(event) {
    if ((event.key !== ' ' && event.key !== 'Enter') || !canRun()) return;
    // IME confirmation and Ctrl/Cmd+Enter submits are not "end of word".
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = FieldDetector.getEditableElementFromEvent(event);
    if (!target || target !== currentTarget || !overlayManager) return;

    // Synchronous on purpose: the Space's own input event would make any awaited result stale.
    if (!autoFix) return;
    const text = FieldDetector.getText(target);
    const caret = FieldDetector.getCaret(target);
    if (caret < 0) return;
    const suggestion = [...overlayManager.currentSuggestions, ...overlayManager.heldSuggestions].find(
      (item) => Math.abs(item.end - caret) <= 1
    );
    if (suggestion) overlayManager.applyCorrection(suggestion);
  }

  function applyStorageChanges(changes) {
    if (Object.prototype.hasOwnProperty.call(changes, 'enabled')) {
      enabled = changes.enabled ?? true;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'autoFix')) {
      autoFix = changes.autoFix === true;
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'blockedDomains')) {
      blockedDomains = Array.isArray(changes.blockedDomains)
        ? changes.blockedDomains
        : [...DEFAULT_BLOCKED_DOMAINS];
    }
    applyLifecycle();
  }

  // Keyboard shortcut: check the focused field now and open its suggestions; press again to close.
  function openSuggestionsForFocusedField() {
    if (!canRun() || !overlayManager) return;
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    const target = FieldDetector.getEditableElementFromEvent({ target: focused });
    if (!target) return;
    if (target === overlayManager.activeElement && !overlayManager.pending) {
      overlayManager.togglePopover();
      return;
    }
    scheduleGrammarCheck(target, 0);
    openWhenChecked = true;
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'OPEN_SUGGESTIONS') openSuggestionsForFocusedField();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    const relevant = {};
    if (changes.enabled) relevant.enabled = changes.enabled.newValue;
    if (changes.blockedDomains) relevant.blockedDomains = changes.blockedDomains.newValue;
    if (changes.autoFix) relevant.autoFix = changes.autoFix.newValue;
    if (Object.keys(relevant).length === 0) return;

    if (!settingsReady) {
      Object.assign(pendingStorageChanges, relevant);
      return;
    }
    applyStorageChanges(relevant);
  });

  chrome.storage.sync.get(['enabled', 'blockedDomains', 'autoFix'], (result) => {
    const initial = {
      enabled: result?.enabled ?? true,
      autoFix: result?.autoFix === true,
      blockedDomains: Array.isArray(result?.blockedDomains)
        ? result.blockedDomains
        : [...DEFAULT_BLOCKED_DOMAINS]
    };
    Object.assign(initial, pendingStorageChanges);
    pendingStorageChanges = {};
    settingsReady = true;
    applyStorageChanges(initial);
  });

  window.addEventListener('pagehide', deactivate);
  window.addEventListener('pageshow', applyLifecycle);
})();
