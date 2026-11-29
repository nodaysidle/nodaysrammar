/**
 * Regression tests for REEL-reported bugs (logic-level, no browser required).
 * Covers apostrophe and identity corrections, spelling and grammar rules,
 * blocklist lifecycle behavior, and stale background responses.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SpellCorrector, normalizeApostrophes } from '../background/spell-corrector.js';
import { InferenceEngine } from '../background/inference-engine.js';
import { ModelLoader } from '../background/model-loader.js';
import { LanguageDetector } from '../background/language-detector.js';
import { cloudCheck, locateIssues, splitSentences } from '../background/cloud-checker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${msg}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${msg}`);
  }
}

// Mock chrome.runtime.getURL + fetch for model/dict loads from disk
globalThis.chrome = {
  runtime: {
    getURL(p) {
      return `file://${path.join(ROOT, p)}`;
    }
  }
};

const _fetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const filePath = String(url).replace(/^file:\/\//, '');
  const buf = fs.readFileSync(filePath);
  return {
    ok: true,
    status: 200,
    async json() {
      return JSON.parse(buf.toString('utf8'));
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
  };
};

const dictEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/dict-en.json'), 'utf8'));
const vocabEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/vocab-en.json'), 'utf8'));

async function buildEngine(lang = 'en') {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, `models/dict-${lang}.json`), 'utf8'));
  const vocab = JSON.parse(fs.readFileSync(path.join(ROOT, `models/vocab-${lang}.json`), 'utf8'));
  const loader = new ModelLoader();
  const { TokenModelSession } = await import('../background/model-loader.js');
  const session = new TokenModelSession(lang, vocab);
  loader.models.set(lang, session);
  loader.status[lang] = 'ready';

  const engine = new InferenceEngine(loader);
  engine.spellCorrector.loadDictionaryData(lang, dict);
  engine.spellCorrector.registerCorrections(lang, vocab.corrections || {});
  return engine;
}

console.log('\n=== REEL regression tests ===\n');

// --- Apostrophe normalize ---
console.log('normalizeApostrophes');
assert(normalizeApostrophes("don\u2019t") === "don't", 'curly apostrophe normalizes to ASCII');

// --- (1) don't must stay known / not suggest dont ---
console.log('\n(1) Apostrophe / don\'t re-flag');
{
  const sc = new SpellCorrector();
  sc.loadDictionaryData('en', dictEn);
  sc.registerCorrections('en', { dont: "don't", realy: 'really', ...(vocabEn.corrections || {}) });

  assert(sc.isKnown("don't", 'en') === true, '"don\'t" is known (contraction / correction target)');
  assert(sc.suggest("don't", 'en') === null, '"don\'t" must not suggest "dont"');
  assert(sc.suggest('dont', 'en') === "don't", '"dont" still corrects to "don\'t"');
}

{
  const engine = await buildEngine();
  const afterFix = await engine.analyze("The boy don't know.", 'en');
  const bad = afterFix.filter(
    (s) => s.original.toLowerCase().replace(/’/g, "'") === "don't" && s.replacement.toLowerCase() === 'dont'
  );
  assert(bad.length === 0, 'analyze("The boy don\'t know.") does not flag don\'t → dont');
  const dontTypo = await engine.analyze('The boy dont know.', 'en');
  assert(
    dontTypo.some((s) => s.original.toLowerCase() === 'dont' && s.replacement.toLowerCase() === "don't"),
    'analyze still corrects dont → don\'t'
  );
}

// --- (1b) Identity corrections must not flag known words ---
console.log('\n(1b) Identity corrections');
{
  const sc = new SpellCorrector();
  sc.loadDictionaryData('it', JSON.parse(fs.readFileSync(path.join(ROOT, 'models/dict-it.json'), 'utf8')));
  sc.registerCorrections('it', { colluttazione: 'colluttazione' });
  assert(sc.isKnown('colluttazione', 'it'), 'identity correction keeps its source known-good');
  assert(sc.getDirectCorrection('colluttazione', 'it') === null, 'identity correction has no direct replacement');

  for (const [lang, word] of [['it', 'colluttazione'], ['sl', 'narejen']]) {
    const engine = await buildEngine(lang);
    const suggestions = await engine.analyze(word, lang);
    assert(
      !suggestions.some((suggestion) => suggestion.original.toLowerCase() === word),
      `${lang} known word ${word} is not flagged`
    );
  }
}

// --- (2) realy → really ---
console.log('\n(2) realy ranking');
{
  const sc = new SpellCorrector();
  sc.loadDictionaryData('en', dictEn);
  sc.registerCorrections('en', { realy: 'really', ...(vocabEn.corrections || {}) });
  const sug = sc.suggest('realy', 'en');
  assert(sug === 'really', `realy suggests really (got ${JSON.stringify(sug)})`);
  assert(sug !== 'rea' && sug !== 'real', 'realy must not collapse to rea/real');
}

{
  const engine = await buildEngine();
  const hits = await engine.analyze('This is realy important.', 'en');
  const realyHit = hits.find((s) => s.original.toLowerCase() === 'realy');
  assert(!!realyHit, 'realy is flagged');
  assert(realyHit?.replacement === 'really', `realy → really (got ${realyHit?.replacement})`);
}

// --- (3) Grammar rules ---
console.log('\n(3) Grammar rules: I has / their-there / its-it\'s / a honest');
{
  const engine = await buildEngine();

  const iHas = await engine.analyze('I has a problem.', 'en');
  assert(
    iHas.some((s) => /I has/i.test(s.original) && /I have/i.test(s.replacement)),
    'I has → I have'
  );

  const theirIs = await engine.analyze('Their is a cat.', 'en');
  assert(
    theirIs.some((s) => /their is/i.test(s.original) && /there is/i.test(s.replacement)),
    'Their is → There is'
  );

  const itsA = await engine.analyze('Its a nice day.', 'en');
  assert(
    itsA.some((s) => /its a/i.test(s.original) && /it's a/i.test(s.replacement)),
    "Its a → It's a"
  );

  const aHonest = await engine.analyze('She is a honest person.', 'en');
  assert(
    aHonest.some((s) => /a honest/i.test(s.original) && /an honest/i.test(s.replacement)),
    'a honest → an honest (silent h / vowel sound)'
  );

  const aApple = await engine.analyze('This is a apple.', 'en');
  assert(
    aApple.some((s) => /a apple/i.test(s.original) && /an apple/i.test(s.replacement)),
    'a apple → an apple'
  );
}

// --- (4) Domain matching and content-script lifecycle ---
console.log('\n(4) Blocklist boundaries and cleanup');
const matcherContext = { URL };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'shared/domain-matcher.js'), 'utf8'), matcherContext);
const DomainMatcher = matcherContext.NodaysrammarDomainMatcher;
assert(DomainMatcher.isHostBlocked('bank.example', ['example']), 'a blocked parent domain includes subdomains');
assert(DomainMatcher.isHostBlocked('paypal.com', ['paypal.com']), 'an exact blocked host matches');
assert(!DomainMatcher.isHostBlocked('notpaypal.com', ['paypal.com']), 'a blocked suffix does not match a different label');
assert(!DomainMatcher.isHostBlocked('paypal.com.example', ['paypal.com']), 'a blocked domain string inside a hostname does not match');
assert(!DomainMatcher.isHostBlocked('paypal.com', ['paypal.com:443']), 'invalid blocklist entries do not match');

function createContentHarness({ hostname = 'example.com', settings = {}, deferSettings = false } = {}) {
  const timers = new Map();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const messages = [];
  const managers = [];
  let timerId = 0;
  let settingsCallback = null;
  let storageChanged = null;
  let runtimeListener = null;

  const add = (collection, type, listener) => {
    if (!collection.has(type)) collection.set(type, new Set());
    collection.get(type).add(listener);
  };
  const remove = (collection, type, listener) => collection.get(type)?.delete(listener);
  const document = {
    addEventListener: (type, listener) => add(documentListeners, type, listener),
    removeEventListener: (type, listener) => remove(documentListeners, type, listener),
    dispatch(type, event) {
      for (const listener of documentListeners.get(type) || []) listener({ isTrusted: true, ...event });
    },
    listenerCount(type) { return documentListeners.get(type)?.size || 0; }
  };
  const window = {
    location: { hostname, href: `https://${hostname}/` },
    addEventListener: (type, listener) => add(windowListeners, type, listener),
    removeEventListener: (type, listener) => remove(windowListeners, type, listener)
  };
  class OverlayManager {
    constructor() {
      this.available = true;
      this.currentSuggestions = [];
      this.heldSuggestions = [];
      this.rendered = [];
      this.destroyed = false;
      managers.push(this);
    }
    setOnAccept() {}
    setOnRecheck() {}
    clear() {}
    markStale() {}
    applyCorrection(suggestion) { (this.applied ||= []).push(suggestion); }
    showPopover() { this.opened = (this.opened || 0) + 1; }
    togglePopover() { this.toggled = (this.toggled || 0) + 1; }
    render(...args) { this.rendered.push(args); }
    destroy() { this.destroyed = true; }
  }
  const FieldDetector = {
    isEditable: (element) => !!element?.editable,
    getEditableElementFromEvent: (event) => event.target?.editable ? event.target : null,
    getText: (element) => element.text,
    getCaret: (element) => element.caret ?? element.text.length
  };
  const context = {
    window,
    document,
    URL,
    NodaysrammarFieldDetector: FieldDetector,
    NodaysrammarOverlayManager: OverlayManager,
    NodaysrammarDomainMatcher: DomainMatcher,
    setTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    chrome: {
      runtime: {
        sendMessage(message) {
          return new Promise((resolve) => messages.push({ message, resolve }));
        },
        onMessage: { addListener(listener) { runtimeListener = listener; } }
      },
      storage: {
        onChanged: { addListener(listener) { storageChanged = listener; } },
        sync: {
          get(_keys, callback) {
            if (deferSettings) settingsCallback = callback;
            else callback(settings);
            return Promise.resolve(settings);
          }
        }
      }
    },
    console
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'content/content-script.js'), 'utf8'), context);
  return {
    document,
    messages,
    managers,
    timers,
    resolveInitialSettings(value) { settingsCallback(value); },
    changeStorage(changes, area = 'sync') { storageChanged(changes, area); },
    sendRuntimeMessage(message) { runtimeListener(message); },
    runTimers() {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, timer] of pending) timer.callback();
    }
  };
}

{
  const initiallyBlocked = createContentHarness({
    hostname: 'editor.example.com',
    settings: { enabled: true, blockedDomains: ['example.com'] },
    deferSettings: true
  });
  assert(initiallyBlocked.managers.length === 0, 'overlay setup waits for the initial settings read');
  initiallyBlocked.resolveInitialSettings({ enabled: true, blockedDomains: ['example.com'] });
  assert(initiallyBlocked.managers.length === 0, 'initially blocked host does not create an overlay');
  assert(initiallyBlocked.document.listenerCount('input') === 0, 'initially blocked host has no input listener');
}

{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh typo' };
  assert(harness.managers.length === 1, 'enabled, allowed host creates one overlay manager');

  harness.document.dispatch('input', { target: field });
  assert(harness.timers.size === 1, 'editable input schedules a grammar check');
  harness.changeStorage({ blockedDomains: { newValue: ['example.com'] } });
  assert(harness.document.listenerCount('input') === 0, 'blocking a host detaches document input listeners');
  assert(harness.managers[0].destroyed, 'blocking a host destroys its overlay and global listeners');
  assert(harness.timers.size === 0, 'blocking a host clears the pending debounce timer');
  harness.changeStorage({ blockedDomains: { newValue: [] } });
  assert(harness.document.listenerCount('input') === 1, 'removing a block reattaches listeners');
  assert(harness.managers.length === 2, 'removing a block creates a fresh overlay manager');

  harness.changeStorage({ enabled: { newValue: false } });
  assert(harness.document.listenerCount('input') === 0, 'disabling the extension detaches document listeners');
  assert(harness.managers[1].destroyed, 'disabling the extension destroys its overlay');
}

// --- (5) Late background responses cannot render against a changed field ---
console.log('\n(5) Stale response suppression');
{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh typo' };
  harness.document.dispatch('input', { target: field });
  harness.runTimers();
  assert(harness.messages.length === 1, 'input starts a background grammar request');

  field.text = 'the edited text';
  harness.document.dispatch('input', { target: field });
  harness.messages[0].resolve({
    success: true,
    language: 'en',
    suggestions: [{ start: 0, end: 3, original: 'teh', replacement: 'the' }]
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert(harness.managers[0].rendered.length === 0, 'late response for old text does not render suggestions');
}

{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh typo' };
  harness.document.dispatch('input', { target: field });
  harness.runTimers();
  field.text = 'text changed without an input event';
  harness.messages[0].resolve({
    success: true,
    language: 'en',
    suggestions: [{ start: 0, end: 3, original: 'teh', replacement: 'the' }]
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert(harness.managers[0].rendered.length === 0, 'response is discarded when field text changed without a new event');
}

// --- (6) Lookups must not hit Object.prototype ---
console.log('\n(6) Prototype-name words');
{
  const engine = await buildEngine('en');
  let result;
  try {
    result = await engine.analyze('The constructor works. Constructor toString valueOf.', 'en');
  } catch (error) {
    result = error;
  }
  assert(Array.isArray(result), 'words named like Object.prototype members do not crash the check');
  assert(
    Array.isArray(result) && result.every((s) => typeof s.replacement === 'string'),
    'every suggestion replacement is a string'
  );
}

// --- (7) Field filtering: sensitive, read-only and selection-less inputs are skipped ---
console.log('\n(7) Field filtering');
{
  class HTMLElement {
    constructor(tagName, props = {}, attrs = {}) {
      Object.assign(this, { tagName, type: 'text', name: '', id: '', readOnly: false, disabled: false, isContentEditable: false }, props);
      this.attrs = attrs;
    }
    getAttribute(name) { return this.attrs[name] ?? null; }
    // Enough of closest() for the skip list: role=search/searchbox/combobox, aria-readonly/disabled=true.
    closest() {
      for (let node = this; node; node = node.parent) {
        const a = node.attrs || {};
        if (['search', 'searchbox', 'combobox'].includes(a.role) || a['aria-readonly'] === 'true' || a['aria-disabled'] === 'true') return node;
      }
      return null;
    }
  }
  const context = { HTMLElement, Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, globalThis: {} };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'content/field-detector.js'), 'utf8'), context);
  const FD = context.NodaysrammarFieldDetector;
  const input = (props, attrs) => new HTMLElement('INPUT', props, attrs);
  assert(FD.isEditable(input()), 'plain text input is checked');
  assert(FD.isEditable(new HTMLElement('TEXTAREA')), 'textarea is checked');
  assert(!FD.isEditable(input({ type: 'email' })), 'email input is skipped (no caret selection API)');
  assert(!FD.isEditable(input({ type: 'url' })), 'url input is skipped (no caret selection API)');
  assert(!FD.isEditable(input({}, { autocomplete: 'cc-number' })), 'card-number field is skipped');
  assert(!FD.isEditable(input({}, { autocomplete: 'one-time-code' })), 'one-time-code field is skipped');
  assert(!FD.isEditable(input({ name: 'user_password' })), 'revealed password field is skipped');
  assert(!FD.isEditable(input({ id: 'otp' })), 'otp field is skipped');
  assert(!FD.isEditable(new HTMLElement('TEXTAREA', { readOnly: true })), 'read-only textarea is skipped');
  assert(!FD.isEditable(input({ disabled: true })), 'disabled input is skipped');
  assert(FD.isEditable(input({ name: 'compass' })), 'names that only contain "pass" are still checked');
  assert(!FD.isEditable(input({ type: 'search' })), 'search input is skipped (queries, not prose)');
  assert(!FD.isEditable(new HTMLElement('TEXTAREA', {}, { role: 'combobox' })), 'combobox textarea (e.g. Google search) is skipped');
  assert(!FD.isEditable(input({}, { role: 'searchbox' })), 'role=searchbox input is skipped');
  const searchForm = new HTMLElement('FORM', {}, { role: 'search' });
  assert(!FD.isEditable(input({ parent: searchForm })), 'text input inside a role=search form is skipped');
  const comboWrap = new HTMLElement('DIV', {}, { role: 'combobox' });
  assert(!FD.isEditable(input({ parent: comboWrap })), 'input inside an ARIA combobox wrapper is skipped');
  assert(!FD.isEditable(new HTMLElement('DIV', { isContentEditable: true }, { 'aria-readonly': 'true' })), 'aria-readonly editor is skipped');
  assert(FD.isEditable(new HTMLElement('DIV', { isContentEditable: true })), 'plain contenteditable is checked');
}

// --- (8) Auto-fix ignores IME confirmation and modified Enter ---
console.log('\n(8) Auto-fix key guards');
{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [], autoFix: true } });
  const field = { editable: true, isConnected: true, text: 'teh' };
  harness.document.dispatch('input', { target: field });
  const manager = harness.managers[0];
  manager.currentSuggestions = [{ start: 0, end: 3, original: 'teh', replacement: 'the' }];
  harness.document.dispatch('keydown', { key: 'Enter', isComposing: true, target: field });
  harness.document.dispatch('keydown', { key: 'Enter', ctrlKey: true, target: field });
  assert(!manager.applied, 'composing Enter and Ctrl+Enter do not auto-fix');
  harness.document.dispatch('keydown', { key: ' ', target: field });
  assert(manager.applied?.length === 1, 'plain Space auto-fixes the word before the caret');
  manager.applied = null;
  field.caret = -1; // text selected / caret outside the field
  harness.document.dispatch('keydown', { key: ' ', target: field });
  assert(!manager.applied, 'Space with a selection (no collapsed caret) does not auto-fix');
}

// --- (8b) Page-script input never starts a check ---
console.log('\n(8b) Synthetic input');
{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh typo' };
  harness.document.dispatch('input', { target: field, isTrusted: false });
  assert(harness.timers.size === 0, 'synthetic (page-script) input does not schedule a check');
  harness.document.dispatch('input', { target: field });
  assert(harness.timers.size === 1, 'real (trusted) input does schedule a check');
}

// --- (9) Mixed English + Slovenian field: each sentence is checked in its own language ---
console.log('\n(9) Mixed-language fields');
{
  const engine = await buildEngine('en');
  const sl = await buildEngine('sl');
  engine.spellCorrector.loadDictionaryData('sl', JSON.parse(fs.readFileSync(path.join(ROOT, 'models/dict-sl.json'), 'utf8')));
  engine.modelLoader.models.set('sl', sl.modelLoader.models.get('sl'));
  engine.modelLoader.status.sl = 'ready';
  const slSentence = 'Včeraj sem šel z prijateljem k kmetu ker je lepo vreme.';
  const text = 'This is a apple and he dont have no idea. ' + slSentence;
  const result = await engine.analyzeBySentence(text, new LanguageDetector(), 'en');
  const fixes = new Map((result?.suggestions || []).map((s) => [s.original, s.replacement]));
  const slStart = text.indexOf(slSentence);
  assert(result !== null, 'mixed field is split by sentence language');
  assert(fixes.get('a apple') === 'an apple', 'English sentence still gets English fixes');
  assert(fixes.get('k kmetu') === 'h kmetu', 'Slovenian sentence gets the k/h rule');
  for (const word of ['Včeraj', 'sem', 'šel', 'ker', 'lepo', 'vreme', 'kmetu']) {
    assert(!fixes.has(word), `Slovenian word "${word}" is not turned into another word`);
  }
  assert(
    (result?.suggestions || []).every((s) => text.slice(s.start, s.end) === s.original),
    'every suggestion offset points at its original text'
  );
  assert(
    (result?.suggestions || []).filter((s) => s.start >= slStart).every((s) => s.replacement !== 'Vera'),
    'no English replacement lands inside the Slovenian sentence'
  );
  const kh = result?.suggestions.find((s) => s.original === 'k kmetu');
  const comma = result?.suggestions.find((s) => s.ruleId === 'sl_comma_conjunction');
  assert(comma?.replacement === ', ker' && kh && comma.start >= kh.end, 'comma before "ker" does not overlap the k/h fix, so Fix All applies both');
  assert(await engine.analyzeBySentence('The boy dont know. He is here.', new LanguageDetector(), 'en') === null,
    'single-language text keeps the one-pass path');
}

// --- (10) Keyboard shortcut opens suggestions for the focused field ---
console.log('\n(10) Open-suggestions shortcut');
{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh typo' };
  harness.document.activeElement = field;
  harness.sendRuntimeMessage({ type: 'OPEN_SUGGESTIONS' });
  harness.runTimers();
  assert(harness.messages.length === 1, 'shortcut checks the focused field immediately');
  harness.messages[0].resolve({ success: true, language: 'en', suggestions: [] });
  await new Promise((resolve) => setImmediate(resolve));
  const manager = harness.managers[0];
  assert(manager.opened === 1, 'popup opens once the check finishes');

  harness.document.dispatch('input', { target: field });
  harness.runTimers();
  harness.messages[1].resolve({ success: true, language: 'en', suggestions: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert(manager.opened === 1, 'a normal check after that does not pop the popup open again');

  harness.document.activeElement = { editable: false };
  harness.sendRuntimeMessage({ type: 'OPEN_SUGGESTIONS' });
  harness.runTimers();
  assert(harness.messages.length === 2, 'shortcut does nothing outside a text field');
}

// --- (11) Swapped letters beat a more frequent one-letter deletion ---
console.log('\n(11) Transposition preference');
{
  const engine = await buildEngine('en');
  const fix = (word) => engine.spellCorrector.suggest(word, 'en');
  assert(fix('foru') === 'four', '"foru" suggests "four", not "for"');
  assert(fix('hte') === 'the', '"hte" suggests "the"');
  assert(fix('becuase') === 'because', '"becuase" suggests "because"');
  assert(fix('realy') === 'really', '"realy" still suggests "really"');
  const result = await engine.analyze('turn left after foru hundred meters', 'en');
  assert(result.some((s) => s.original === 'foru' && s.replacement === 'four'), '"after foru hundred meters" gets foru → four');
}

// --- (12) Neighbouring words rank spelling candidates (models/context-*.json) ---
console.log('\n(12) Context ranking');
{
  const engine = await buildEngine('en');
  await engine.spellCorrector.loadContext('en');
  const fix = (word, prev, next) => engine.spellCorrector.suggest(word, 'en', { prev, next });
  assert(fix('fom', 'away', 'the') === 'from', '"away fom the" → from (frequency alone says "for")');
  assert(fix('mear', 'the', 'future') === 'near', '"the mear future" → near (frequency alone says "mean")');
  assert(fix('hed', 'he', 'to') === 'had', '"he hed to" → had (frequency alone says "her")');
  assert(engine.spellCorrector.suggest('fom', 'en') === 'for', 'without neighbours the old frequency ranking is unchanged');
  const result = await engine.analyze('He ran away fom the dog.', 'en');
  assert(result.some((s) => s.original === 'fom' && s.replacement === 'from'), 'analyze passes neighbours through');
  const split = await engine.analyze('He ran away. Fom the dog.', 'en');
  assert(split.some((s) => s.original === 'Fom' && s.replacement === 'For'), 'a full stop breaks the context');
}

// --- (13) Nothing happens without typing ---
console.log('\n(13) Explicit-action UI');
{
  const harness = createContentHarness({ settings: { enabled: true, blockedDomains: [] } });
  const field = { editable: true, isConnected: true, text: 'teh prefilled text' };
  harness.document.dispatch('focusin', { target: field });
  harness.runTimers();
  assert(harness.messages.length === 0, 'focusing a field does not start a check');
  harness.document.dispatch('input', { target: field });
  harness.runTimers();
  assert(harness.messages.length === 1, 'typing starts the check');
}

// --- (14) Names, acronyms and terms are not "corrected" ---
console.log('\n(14) Names and acronyms');
{
  const engine = await buildEngine('en');
  const flagged = async (text) => (await engine.analyze(text, 'en')).map((s) => s.original);
  assert(!(await flagged('Claude MCP')).includes('MCP'), 'ALL CAPS acronym "MCP" is left alone');
  assert(!(await flagged('use the OAUTH flow')).includes('OAUTH'), 'ALL CAPS term is left alone');
  assert(!(await flagged('I pushed it to GitHub today')).includes('GitHub'), 'mixed-case product name is left alone');
  assert(!(await flagged('I met Kowalczyk yesterday')).includes('Kowalczyk'), 'mid-sentence capitalized name is left alone');
  assert((await flagged('Becuase it rained.')).includes('Becuase'), 'sentence-initial capitalized typo is still checked');
  assert((await flagged('it was teh end')).includes('teh'), 'lowercase typo is still checked');
}

// --- (12) DeepSeek client: ranges, junk filtering, cache, errors (fake API, no network) ---
console.log('\n(12) DeepSeek client');
{
  const text = 'In four hunder metters turn left, turn left.';
  const located = locateIssues(text, [
    { original: 'hunder', replacement: 'hundred', message: '' },
    { original: 'metters', replacement: 'meters', message: '' },
    { original: 'not in text', replacement: 'x' },
    { original: 'turn', replacement: 'turn' },
    { original: 'hunder metters', replacement: 'overlap' },
    { replacement: 'missing original' }
  ]);
  assert(located.length === 2, 'only issues found verbatim, changed and non-overlapping are kept');
  assert(located[0].start === text.indexOf('hunder') && located[0].end === text.indexOf('hunder') + 6, 'issue maps to its exact range');
  assert(text.slice(located[1].start, located[1].end) === 'metters', 'second issue maps to its own word');
  const twice = locateIssues('teh cat and teh dog', [
    { original: 'teh', replacement: 'the' }, { original: 'teh', replacement: 'the' }
  ]);
  assert(twice.length === 2 && twice[1].start === 12, 'a repeated typo maps to its next occurrence');

  let calls = 0;
  let sentBody = null;
  const okFetch = async (url, init) => {
    calls += 1;
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ language: 'en', issues: [{ original: 'hunder', replacement: 'hundred' }] }) } }] })
    };
  };
  const first = await cloudCheck('four hunder', { apiKey: 'k', model: 'deepseek-flash' }, okFetch);
  assert(first.suggestions[0]?.replacement === 'hundred' && first.language === 'en', 'cloud result is parsed into suggestions');
  assert(sentBody.model === 'deepseek-flash' && sentBody.response_format?.type === 'json_object', 'request asks deepseek-flash for JSON');
  await cloudCheck('four hunder', { apiKey: 'k', model: 'deepseek-flash' }, okFetch);
  assert(calls === 1, 'same text is served from cache (no second paid call)');

  // Only changed sentences are sent; fixes come back at their place in the full text.
  const sent = [];
  const echoFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const userText = body.messages[1].content;
    sent.push(userText);
    const issues = [];
    if (userText.includes('teh')) issues.push({ original: 'teh', replacement: 'the' });
    if (userText.includes('recieve')) issues.push({ original: 'recieve', replacement: 'receive' });
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ language: 'en', issues }) } }] }) };
  };
  const v1 = 'I saw teh dog. It was big.';
  const r1 = await cloudCheck(v1, { apiKey: 'k', model: 'm-split' }, echoFetch);
  assert(sent.length === 1 && v1.slice(r1.suggestions[0].start, r1.suggestions[0].end) === 'teh', 'first check: adjacent sentences go in one request, fix lands on "teh"');
  const v2 = 'I saw teh dog. It was big. I recieve mail.';
  const r2 = await cloudCheck(v2, { apiKey: 'k', model: 'm-split' }, echoFetch);
  assert(sent.length === 2 && sent[1] === ' I recieve mail.', 'after an edit only the new sentence is sent');
  assert(r2.suggestions.length === 2 && v2.slice(r2.suggestions[1].start, r2.suggestions[1].end) === 'recieve', 'cached and new fixes both map into the full text');
  assert(splitSentences('Hi there.\nNew line! Ok?').map((x) => x.text.trim()).join('|') === 'Hi there.|New line!|Ok?', 'sentences split on . ! ? and line breaks');

  let threw = '';
  try {
    await cloudCheck('bad key text', { apiKey: 'k' }, async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'Authentication Fails' } }) }));
  } catch (error) { threw = error.message; }
  assert(threw === 'DeepSeek 401: Authentication Fails', 'API errors surface with status and message');
  threw = '';
  try { await cloudCheck('x', { apiKey: '' }, okFetch); } catch (error) { threw = error.message; }
  assert(threw === 'No DeepSeek API key', 'no request without a key');
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);
