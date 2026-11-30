<p align="center">
  <img src="assets/icons/icon-128.png" width="128" height="128" alt="NODAYSIDLE nodaysrammar icon">
</p>

<h1 align="center">NODAYSIDLE nodaysrammar</h1>

<p align="center">
  <strong>Multilingual grammar and spell checker for Chromium: DeepSeek with your own API key, local checker as fallback, zero telemetry.</strong><br>
  With your key saved, the text you are checking is sent to DeepSeek. Without a key, or when DeepSeek fails, a small JS classifier, ~35,000-word offline dictionaries, and grammar rules check it in the browser.
</p>

<p align="center">
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-MV3-4285F4?style=flat-square&logo=google-chrome&logoColor=white">
  <img alt="Languages" src="https://img.shields.io/badge/Languages-EN%20%7C%20IT%20%7C%20SL-0B3D91?style=flat-square">
  <img alt="Checking" src="https://img.shields.io/badge/Checking-DeepSeek%20or%20on--device-success?style=flat-square">
  <img alt="Telemetry" src="https://img.shields.io/badge/Telemetry-None-4c8c6b?style=flat-square">
  <img alt="Not on CWS" src="https://img.shields.io/badge/Chrome%20Web%20Store-not%20listed-lightgrey?style=flat-square">
  <img alt="License" src="https://img.shields.io/badge/License-MIT-green?style=flat-square">
</p>

<p align="center">
  <img src="docs/media/nodaysrammar.gif" alt="NODAYSIDLE nodaysrammar demo">
</p>

<p align="center">
  <a href="https://github.com/nodaysidle/nodaysrammar/releases"><strong>Download Releases</strong></a>
  ·
  <a href="USERGUIDE.md"><strong>User Guide</strong></a>
  ·
  <a href="codemap.md"><strong>Architecture Map</strong></a>
</p>

<p align="center">
  <a href="#why">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#development">Development</a> ·
  <a href="#license">License</a>
</p>

---

## Why

Cloud writing assistants send drafts and keystrokes to remote servers. **NODAYSIDLE nodaysrammar** keeps every check inside your browser process: a small JS token classifier over fixed label tables, ~35k-word frequency dictionaries, and deterministic grammar rules for English, Italian, and Slovenian.

It is **not** listed on the Chrome Web Store. Install from [GitHub Releases](https://github.com/nodaysidle/nodaysrammar/releases) (or build from source) via Load unpacked.

---

## Features

- **DeepSeek when you add a key, on-device otherwise**: no analytics; works offline with the local checker.
- **English rules** (exact): a/an (including silent-h vowel sounds such as *honest* / *hour*), linking verb + adverb, their/there, its/it's, could/should/would of, he don't / they doesn't, I has / he has agreement, repeated words — plus dictionary + label-table spelling.
- **Italian**: accents (`perché`, `è`), elision (`un'` / `un`, `qual è`), common orthography.
- **Slovenian**: preposition phonetics (`s`/`z`, `k`/`h`), commas before `ki`/`ko`/`ker`/`da`/`če`.
- **Isolated Shadow DOM** overlays (badge, underlines, auto-flipping suggestion card).
- **Targeted replacement** for text controls and rich text, with selection restoration where supported and synthetic `input`/`change` events.
- **Fix All** and optional auto-fix on Space/Enter.
- **Per-site blocklist** synced via `chrome.storage.sync`, matching an exact host and its subdomains.

---

## Privacy

With a DeepSeek API key saved in Settings, the text of the field you type in is sent to `api.deepseek.com` for checking (password, card and one-time-code fields are never read). Without a key, or if DeepSeek fails, checking runs **on-device** and nothing is sent. The key is stored only in this browser profile (`chrome.storage.local`). Preferences — including the site blocklist, language, and toggles — sync through **Chrome Sync** (`chrome.storage.sync`) when you are signed into Chrome; they are not uploaded to nodaysidle.

Manifest permissions: **`storage`**, plus host access to `https://api.deepseek.com/*` for the DeepSeek checker. Content scripts match `<all_urls>` so checking works on normal websites; blocked domains disable listeners on those hosts and remove the overlay when the setting changes.

---

## Install

### Download from Releases (recommended)

1. Download [`NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip`](https://github.com/nodaysidle/nodaysrammar/releases/download/v1.1.1/NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip) and its [`.sha256`](https://github.com/nodaysidle/nodaysrammar/releases/download/v1.1.1/NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip.sha256) file (SHA-256 `3e96ac16ee25f99e9ff62087418411af1e840d0bb4b9f00f790754049a1ffed2`), or any version from [Releases](https://github.com/nodaysidle/nodaysrammar/releases).
2. Verify the archive: `shasum -a 256 -c NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip.sha256`
3. Unzip the archive.
4. Open `chrome://extensions` (or the equivalent page in Brave / Edge / Arc).
5. Enable **Developer mode**.
6. Click **Load unpacked** and select the unzipped `nodaysrammar` folder.

Checksums and release notes for each version live on the [Releases](https://github.com/nodaysidle/nodaysrammar/releases) page.

### Build from source

```bash
git clone https://github.com/nodaysidle/nodaysrammar.git
cd nodaysrammar
# Load the repo root as an unpacked extension (no build step required)
```

Then Load unpacked as above, pointing at the clone root.

---

## Usage

1. Focus any `input`, `textarea`, or `contenteditable` field.
2. After a short debounce, squiggly hints and a corner badge appear when issues are found.
3. Click the badge (or press **Alt+Shift+G**) for replacements, or **Fix All**.
4. Use the toolbar popup to toggle the engine, pick a language, or open Settings for the blocklist.

---

## Architecture

```mermaid
flowchart TD
    A["Editable field"] -->|debounce 350ms| B["Content script"]
    B -->|chrome.runtime.sendMessage| C["Service worker"]
    subgraph OnDevice ["On-device pipeline"]
      C --> D["Language detector"]
      D --> E["~35k-word dictionaries"]
      D --> F["JS token classifier (vocab-*.json)"]
      D --> G["Grammar regex rules"]
      E --> H["Suggestions"]
      F --> H
      G --> H
    end
    H --> I["Shadow DOM overlay"]
    I --> J["Caret-preserving replace"]
```

Assets: `models/vocab-*.json` (fixed per-token label tables generated with seed 42 — **not trained**), `models/dict-*.json`, and plain JS in `background/`.

The vocab weights are deterministic generated values with forced labels for selected known tokens, not weights learned from a training corpus. Language selection uses lightweight local heuristics. Generalization and language detection accuracy have not been benchmarked; short or mixed-language text can be misclassified.

---

## Development

```bash
npm install
npm run test:regressions   # unit / REEL regressions (no browser)
npm test                   # live Puppeteer suite (finds Chrome, Chromium or Helium)
npm run test:autofix
python3 scripts/generate_real_models.py   # regenerate vocab-*.json label tables
```

Browser binary resolution: `NODAYSRAMMAR_BROWSER`, then `CHROME_PATH` / `CHROMIUM_PATH`, then common Chrome/Chromium paths, then Helium (`/usr/bin/helium-browser`), with Brave only as the last fallback.

See [`USERGUIDE.md`](USERGUIDE.md), [`codemap.md`](codemap.md), [`AGENTS.md`](AGENTS.md), and [`CHANGELOG.md`](CHANGELOG.md).

---

## License

[MIT License](LICENSE) © 2026 [nodaysidle](https://github.com/nodaysidle)
