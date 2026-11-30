# NODAYSIDLE nodaysrammar v1.1.1

Grammar and spell checker for Chromium browsers (Manifest V3): English, Italian and Slovenian.

## What changed

- **The descriptions now tell you what is sent.** If you save a DeepSeek API key in Settings, the text you are checking is sent to DeepSeek (`api.deepseek.com`) for better results. Without a key, checking stays on your device. v1.1.0 already worked this way, but its extension description still said "private, on-device".
- The extension's name drops "On-Device": it is now **NODAYSIDLE nodaysrammar - Multilingual Grammar Checker**.
- The welcome page says that adding a key sends your text to DeepSeek.
- No other changes: same checking, same settings, same permissions (`storage`, plus host access to `https://api.deepseek.com/*`). No telemetry.

## Install

1. Download `NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip` and its `.sha256` file.
2. Verify it: `shasum -a 256 -c NODAYSIDLE-nodaysrammar-1.1.1-chrome.zip.sha256`
3. Unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the unzipped `nodaysrammar` folder. If v1.1.0 is loaded, remove it first or load the new folder over it.
