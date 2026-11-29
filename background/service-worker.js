/**
 * background/service-worker.js
 * Manifest V3 Background Service Worker for nodaysrammar.
 * Coordinates on-device model loading, language detection, and message routing.
 */

import { LanguageDetector } from './language-detector.js';
import { ModelLoader, ModelStatus } from './model-loader.js';
import { InferenceEngine } from './inference-engine.js';
import '../shared/domain-matcher.js';
import { cloudCheck, DEFAULT_MODEL } from './cloud-checker.js';

// Initialize services
const languageDetector = new LanguageDetector();
const modelLoader = new ModelLoader();
const inferenceEngine = new InferenceEngine(modelLoader);
let lastCloudError = null; // shown in the popup and Settings; cleared by the next successful call

// The API key lives in storage.local (this browser profile only), never in synced storage.
async function getCloudConfig() {
  const { deepseekKey, deepseekModel } = await chrome.storage.local.get(['deepseekKey', 'deepseekModel']);
  return deepseekKey ? { apiKey: deepseekKey, model: deepseekModel || DEFAULT_MODEL } : null;
}

// Default configuration settings
const DEFAULT_SETTINGS = {
  enabled: true,
  autoFix: false, // Spacebar auto-correction mode
  language: 'auto', // 'auto' | 'en' | 'it' | 'sl'
  blockedDomains: ['bank', 'paypal.com'],
  underlineColor: '#ff4d4f'
};

/**
 * Handle Extension Installation and Lifecycle
 */
chrome.runtime.onInstalled.addListener(async (details) => {
  console.info(`[nodaysrammar] Extension installed/updated. Reason: ${details.reason}`);

  // Initialize persistent default settings if unset
  const stored = await chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
  const toSet = {};
  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    if (stored[key] === undefined) {
      toSet[key] = val;
    }
  }
  if (Object.keys(toSet).length > 0) {
    await chrome.storage.sync.set(toSet);
  }

  // Pre-warm all local language models in parallel on install/update
  modelLoader.loadAllModels().catch((err) => {
    console.warn('[nodaysrammar] Initial background prewarm caught:', err);
  });

  // Open Onboarding page on fresh install
  if (details.reason === 'install') {
    chrome.tabs.create({
      url: chrome.runtime.getURL('onboarding/onboarding.html')
    });
  }
});

// Pre-warm active model on browser/service worker startup
chrome.runtime.onStartup.addListener(async () => {
  const { language } = await chrome.storage.sync.get(['language']);
  if (language && language !== 'auto') {
    modelLoader.loadModel(language);
  } else {
    modelLoader.loadAllModels();
  }
});

// Watch for setting changes to proactively warm newly selected languages
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.language) {
    const newLang = changes.language.newValue;
    if (newLang && newLang !== 'auto' && ['en', 'it', 'sl'].includes(newLang)) {
      modelLoader.loadModel(newLang);
    }
  }
});

/**
 * Check if the given URL host is blocked by user preferences
 * @param {string} url
 * @param {Array<string>} blockedDomains
 * @returns {boolean}
 */
function isDomainBlocked(url, blockedDomains = []) {
  if (!url) return false;
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return globalThis.NodaysrammarDomainMatcher.isHostBlocked(hostname, blockedDomains);
  } catch {
    return false;
  }
}

/**
 * Message Passing Router
 */
// Keyboard shortcut (default Alt+Shift+G, changeable at chrome://extensions/shortcuts).
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'open-suggestions' || !tab?.id) return;
  // Pages without the content script (browser pages, the Web Store) just have no receiver.
  chrome.tabs.sendMessage(tab.id, { type: 'OPEN_SUGGESTIONS' }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
    sendResponse({ success: false, error: 'Invalid message' });
    return false;
  }

  const { type, payload } = message;

  switch (type) {
    case 'CHECK_GRAMMAR': {
      if (
        !payload ||
        typeof payload !== 'object' ||
        typeof payload.text !== 'string' ||
        (payload.url !== undefined && typeof payload.url !== 'string')
      ) {
        sendResponse({ success: false, error: 'Invalid grammar-check payload', suggestions: [] });
        return false;
      }
      handleCheckGrammar(payload, sender)
        .then(sendResponse)
        .catch((error) => {
          console.error('[nodaysrammar] Grammar check error:', error);
          sendResponse({
            success: false,
            error: error.message || 'Grammar inference failed',
            suggestions: []
          });
        });
      return true; // Keep message channel open for async response
    }

    case 'GET_STATUS': {
      handleGetStatus()
        .then(sendResponse)
        .catch((error) => {
          sendResponse({ success: false, error: error.message });
        });
      return true;
    }

    case 'RELOAD_MODELS': {
      modelLoader.reset().then(async () => {
        await modelLoader.loadAllModels();
        sendResponse({ success: true, status: modelLoader.getStatus() });
      }).catch((error) => {
        sendResponse({ success: false, error: error.message || 'Model reload failed' });
      });
      return true;
    }

    case 'CLOUD_TEST': {
      // Settings "Test" button: one uncached call with the saved key.
      getCloudConfig()
        .then((cloud) => {
          if (!cloud) throw new Error('No API key saved');
          return cloudCheck('This is a apple and he dont know.', { ...cloud, noCache: true });
        })
        .then((result) => {
          lastCloudError = null;
          sendResponse({ success: true, suggestions: result.suggestions });
        })
        .catch((error) => {
          lastCloudError = error.message || String(error);
          sendResponse({ success: false, error: lastCloudError });
        });
      return true;
    }

    case 'WARM_ALL_MODELS': {
      modelLoader.loadAllModels().then((status) => {
        sendResponse({ success: true, status });
      }).catch((err) => {
        sendResponse({ success: false, error: err.message });
      });
      return true;
    }

    case 'WARM_MODEL': {
      const targetLang = payload?.language;
      if (targetLang !== undefined && !['en', 'it', 'sl'].includes(targetLang)) {
        sendResponse({ success: false, error: 'Unsupported language' });
        return false;
      }
      if (targetLang) {
        modelLoader.loadModel(targetLang).then(() => {
          sendResponse({ success: true, status: modelLoader.getStatus() });
        }).catch((error) => {
          sendResponse({ success: false, error: error.message || 'Model warm-up failed' });
        });
        return true;
      }
      modelLoader.loadAllModels().then((status) => {
        sendResponse({ success: true, status });
      });
      return true;
    }

    case 'DETECT_LANGUAGE': {
      if (!payload || typeof payload !== 'object' || typeof payload.text !== 'string') {
        sendResponse({ success: false, error: 'Invalid language-detection payload' });
        return false;
      }
      const fallback = ['en', 'it', 'sl'].includes(payload.fallback) ? payload.fallback : 'en';
      const result = languageDetector.detect(payload.text, fallback);
      sendResponse({ success: true, ...result });
      return false;
    }

    default:
      sendResponse({ success: false, error: `Unknown message type: ${type}` });
      return false;
  }
});

/**
 * Handles text check request from content scripts
 */
async function handleCheckGrammar(payload, sender) {
  const { text, url } = payload;
  const settings = await chrome.storage.sync.get([
    'enabled',
    'language',
    'blockedDomains'
  ]);

  // 1. Check if disabled globally
  if (settings.enabled === false) {
    return { success: true, disabled: true, suggestions: [] };
  }

  // 2. Check if current domain is blocked
  const pageUrl = sender.tab?.url || url || '';
  const blockedDomains = Array.isArray(settings.blockedDomains)
    ? settings.blockedDomains
    : DEFAULT_SETTINGS.blockedDomains;
  if (isDomainBlocked(pageUrl, blockedDomains)) {
    return { success: true, blocked: true, suggestions: [] };
  }

  // 3. DeepSeek first when a key is set; any failure falls through to the local checker.
  const cloud = await getCloudConfig();
  if (cloud) {
    try {
      const fixedLanguage = settings.language && settings.language !== 'auto' ? settings.language : undefined;
      const result = await cloudCheck(text, { ...cloud, language: fixedLanguage });
      lastCloudError = null;
      return {
        success: true,
        source: 'cloud',
        language: result.language,
        detectedLanguage: result.language,
        confidence: 1,
        suggestions: result.suggestions
      };
    } catch (error) {
      lastCloudError = error.message || String(error);
      console.warn('[nodaysrammar] DeepSeek failed, using local checker:', lastCloudError);
    }
  }

  // 4. Determine target language and run detection
  const detection = languageDetector.detect(text, 'en');
  let activeLang = settings.language;
  let usedFallback = false;

  if (!activeLang || activeLang === 'auto') {
    activeLang = detection.language;
  }

  // Validate supported language
  if (!['en', 'it', 'sl'].includes(activeLang)) {
    activeLang = 'en';
  }

  // 5. Run local on-device inference
  const autoDetect = !settings.language || settings.language === 'auto';
  const mixed = autoDetect ? await inferenceEngine.analyzeBySentence(text, languageDetector, activeLang) : null;
  if (mixed) activeLang = mixed.language;
  let suggestions = mixed ? mixed.suggestions : await inferenceEngine.analyze(text, activeLang);

  // Cross-lingual fallback:
  // If the user's selected language returned 0 suggestions, but text is detected as another language
  // with >= 0.55 confidence (e.g., user selected Slovenian, but wrote English text with errors),
  // automatically check with the detected language so obvious typos are caught!
  if (!mixed && suggestions.length === 0 && detection.language !== activeLang && detection.confidence >= 0.55) {
    const detectedSuggestions = await inferenceEngine.analyze(text, detection.language);
    if (detectedSuggestions.length > 0) {
      suggestions = detectedSuggestions;
      activeLang = detection.language;
      usedFallback = true;
    }
  }

  console.info(`[nodaysrammar] Checked text (${text.length} chars) using ${activeLang.toUpperCase()}. Found ${suggestions.length} issues.`);

  return {
    success: true,
    source: 'local',
    language: activeLang,
    detectedLanguage: detection.language,
    confidence: detection.confidence,
    usedFallback,
    modelStatus: modelLoader.getStatus(activeLang).status,
    suggestions
  };
}

/**
 * Retrieves aggregate system status
 */
async function handleGetStatus() {
  const settings = await chrome.storage.sync.get(['enabled', 'language']);
  const modelStatus = modelLoader.getStatus();
  const cloud = await getCloudConfig();

  return {
    success: true,
    cloud: cloud ? { model: cloud.model, error: lastCloudError } : null,
    enabled: settings.enabled ?? true,
    selectedLanguage: settings.language || 'auto',
    modelStatus: modelStatus.status,
    errors: modelStatus.errors
  };
}
