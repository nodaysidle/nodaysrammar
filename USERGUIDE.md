# NODAYSIDLE nodaysrammar — User & Technical Guide

Welcome to **NODAYSIDLE nodaysrammar**, a multilingual grammar and spelling assistant for Chromium browsers (Chrome Manifest V3). It checks your text with DeepSeek using your own API key, saved in Settings; the text you are checking is then sent to DeepSeek. When no key is saved, or DeepSeek fails, the built-in local checker takes over: a small JS classifier, ~35,000-word offline dictionaries, and grammar rules (no ONNX/WASM runtime). Zero telemetry.

---

## Table of Contents
1. [Core Philosophy & Privacy](#1-core-philosophy--privacy)
2. [Step-by-Step Installation](#2-step-by-step-installation)
3. [How the Extension Works](#3-how-the-extension-works)
4. [Supported Languages & Grammar Rules](#4-supported-languages--grammar-rules)
5. [User Interface Walkthrough](#5-user-interface-walkthrough)
6. [On-Device Classifier & Dictionaries](#6-on-device-classifier--dictionaries)
7. [Troubleshooting & FAQ](#7-troubleshooting--faq)

---

## 1. Core Philosophy & Privacy

Many writing assistants send everything you type to their own servers and keep an account for you. **NODAYSIDLE nodaysrammar** has no server and no account; this is what it does with your text:

- **DeepSeek with your key**: when you save a DeepSeek API key in Settings, the sentences you are checking are sent to `api.deepseek.com` (only new or changed sentences after the first check). Password, card and one-time-code fields are never read, so they are never sent.
- **Local fallback**: when no key is saved, or DeepSeek fails or times out, language detection, dictionary lookup, JS classification, and grammar rules run inside your browser; disconnecting the network does not stop checking.
- **No telemetry**: nothing is sent to nodaysidle, and there are no analytics.
- **Settings sync**: preferences — including the site blocklist, language, enable toggle, and auto-fix — are stored in `chrome.storage.sync` and sync through **Chrome Sync** when you are signed into Chrome. That sync is browser infrastructure, not an nodaysidle backend.
- **Minimal permissions**: `storage`, plus host access to `https://api.deepseek.com/*` for the DeepSeek checker. Content scripts are registered for `<all_urls>` so normal websites can be checked; the blocklist disables listeners on matching hosts.

```
┌────────────────────────────────────────────────────────┐
│                      YOUR BROWSER                      │
│  [ Web Page Input ] ──(Debounce 350ms)──┐              │
│                                         ▼              │
│  [ Shadow DOM Overlay ] ◄── [ Content Script ]         │
│          ▲                              │              │
│          │                              ▼ (IPC)        │
│          │                   [ Background Worker ]     │
│          │                              │              │
│          │                              ▼              │
│  [ Visual Corrections ] ◄── [ JS classifier + dicts ]  │
│                              (models/vocab-*.json)     │
└────────────────────────────────────────────────────────┘
          ❌ NO TEXT IS SENT TO REMOTE SERVERS
```

---

## 2. Step-by-Step Installation

### Prerequisites
- Any Chromium-based browser: **Google Chrome**, **Microsoft Edge**, **Brave**, **Arc**, or **Vivaldi**.
- This extension is **not** on the Chrome Web Store.

### From a Release zip
1. Download `NODAYSIDLE-nodaysrammar-<version>-chrome.zip` (and `.sha256`) from [Releases](https://github.com/nodaysidle/nodaysrammar/releases).
2. Verify: `shasum -a 256 -c NODAYSIDLE-nodaysrammar-<version>-chrome.zip.sha256`
3. Unzip the archive.
4. Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**, click **Load unpacked**, and select **the unzipped nodaysrammar folder (or your clone)**.

### From source
1. Clone the repository.
2. Load unpacked and choose **the unzipped nodaysrammar folder (or your clone)**.
3. The welcome / onboarding page opens on first install.

---

## 3. How the Extension Works

### 3.1 Editable Field Detection
The content script monitors:
- `<input type="text|search">`
- `<textarea>`
- `[contenteditable]`

Password, hidden, and other non-text inputs are ignored, including `email` and `url` (Chromium gives them no caret selection, so a fix can't be applied safely). Read-only and disabled fields are skipped, and so are sensitive ones: `autocomplete` card (`cc-*`), password, `one-time-code` or `webauthn` fields, and fields whose name or id looks like a password, PIN, OTP, CVV/CVC, card number, SSN or IBAN. If the current hostname matches a blocklist entry exactly or is its subdomain, **no field listeners are attached**. Adding the current host to the blocklist removes the overlay and detaches listeners; removing it or re-enabling the extension attaches them again.

### 3.2 Shadow DOM Overlays
UI lives in a **closed** Shadow DOM under `#nodaysrammar-root`, so page scripts cannot query its contents and page styles cannot restyle badges or popovers. Closing the suggestion card restores focus and caret to the active field.

### 3.3 State-Preserving Text Replacement
Inputs and textareas use `execCommand('insertText')` for replacement and restore the prior selection around the changed range. Contenteditable replacements target a DOM Range and preserve surrounding nodes. The extension dispatches `input` and `change` after a successful replacement. Undo behavior depends on browser support for `execCommand('insertText')`; the targeted Range fallback does not promise native undo history.

### 3.4 On-Device Pipeline
After ~350 ms idle:
1. Language detection (or your forced language).
2. Tokenize with apostrophe-aware spans.
3. JS forward pass over `vocab-*.json` label tables + correction maps (identity mappings are treated as known-good words, not suggestions).
4. Dictionary / Levenshtein suggestions for unknown tokens.
5. Language-specific regex grammar rules.
6. Structured suggestions returned to the overlay.

---

## 4. Supported Languages & Grammar Rules

### English (`en`)
Implemented rules (exact):

| Rule | Example |
| --- | --- |
| Indefinite article by **vowel sound** (`a`/`an`), including silent-h (*honest*, *hour*, *honor*, *heir*, *herb*) | `a apple` → `an apple`; `a honest` → `an honest` |
| Linking verb + adverb → predicate adjective | `is beautifully` → `is beautiful` |
| their / there (before copulas / clear possessives) | `their is` → `there is`; `there own` → `their own` |
| its / it's | `its a` → `it's a`; `it's own` → `its own` |
| could / should / would of | `should of` → `should have` |
| he don't / they doesn't | `he don't` → `he doesn't` |
| I/you/we/they has | `I has` → `I have` |
| Repeated words | `will will` → `will` |

Plus spelling via label-table corrections and the ~35k dictionary (`teh` → `the`, `realy` → `really`, `dont` → `don't`, …). Contractions forms like `don't` are not re-flagged back to `dont`.

### Italian (`it`)
Accents (`perche` → `perché`, `e stato` → `è stato`), `qual'è` → `qual è`, feminine/masculine elision, `d'accordo`.

### Slovenian (`sl`)
Prepositions `s`/`z` and `k`/`h`, commas before `ki`/`ko`/`ker`/`da`/`če`, dictionary orthography.

---

## 5. User Interface Walkthrough

### Toolbar Popup
Master toggle, engine status, language selector, auto-fix on Spacebar, Settings, Reload Engine.

### Onboarding & Live Playground
Explains local privacy, language picker, and an interactive textarea sandbox.

### Settings & Site Management
- Default language
- **Blocklist**: on listed domains, listeners and overlays are fully disabled; changes apply immediately via `chrome.storage.onChanged`
- Classifier load status per language
- Purge/reload and reset defaults

### Inline Badge & Suggestion Cards
Badge shows error count; popover lists diffs with Accept / Ignore / Fix All. After the card closes, focus returns to the field so typing continues normally.

---

### Keyboard
| Key | What it does |
|---|---|
| **Alt+Shift+G** | Check the focused text field now and open its suggestions; press again to close. Change it at `chrome://extensions/shortcuts`. |
| **Space / Enter** | With "Auto-fix on space" on, fixes the word you just typed (after the check has run). |
| **Esc** | Close the suggestion popup and return to your text. |
| **Tab / Shift+Tab, Enter** | Move between Fix All, Close, Ignore and Accept, and press one. |

## 6. On-Device Classifier & Dictionaries

There is **no training pipeline** in the shipped product.

- `models/vocab-*.json`: fixed per-token label tables and weights produced by `scripts/generate_real_models.py` with **numpy seed 42** and forced labels — **not trained**.
- `models/dict-*.json`: frequency dictionaries for ranking spelling candidates.
- Runtime math (JS): `Gather → Linear(32→64)+ReLU → Linear(64→5) → argmax` over classes `OK | SPELL | GRAMMAR | PREP | PUNCT`.
- Language selection uses lightweight local heuristics rather than a trained language model. Accuracy and generalization have not been benchmarked; short or mixed-language text can be misclassified.

Regenerate label tables:

```bash
python3 scripts/generate_real_models.py
```

Then reload the extension on `chrome://extensions`.

---

## 7. Troubleshooting & FAQ

### Q: Models show UNINITIALIZED?
Click **Purge Cache & Reload Models** in Settings, or Reload the extension card.

### Q: Google Docs?
Docs uses canvas rendering; standard inputs, textareas, Gmail, Notion, GitHub, Slack web, and contenteditable fields are supported.

### Q: chrome:// pages or the Web Store?
Chrome blocks content scripts on those origins.

### Q: Disable on one site?
Add the domain under **Per-Site Permissions & Blocklist** and save. Listeners detach on that host.

---

*NODAYSIDLE nodaysrammar — Manifest V3: DeepSeek with your own API key, local checker as fallback, zero telemetry.*
