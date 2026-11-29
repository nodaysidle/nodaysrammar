/**
 * popup/popup.js
 * Controller for nodaysrammar extension popup.
 * Interacts with chrome.storage and queries background worker status.
 */

document.addEventListener('DOMContentLoaded', async () => {
  const toggleEnable = document.getElementById('toggle-enable');
  const toggleAutofix = document.getElementById('toggle-autofix');
  const langSelect = document.getElementById('language-select');
  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const statusSubtext = document.getElementById('status-subtext');
  const btnOptions = document.getElementById('btn-options');

  // 1. Load initial user preferences
  const settings = await chrome.storage.sync.get(['enabled', 'language', 'autoFix']);
  toggleEnable.checked = settings.enabled ?? true;
  if (toggleAutofix) toggleAutofix.checked = settings.autoFix ?? false;
  langSelect.value = settings.language || 'auto';

  // 2. Fetch live model runtime status from background worker
  async function refreshStatus() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (!res || !res.success) {
        setStatusUI('error', 'Not running', 'Reload the extension');
        return;
      }

      if (!res.enabled) {
        setStatusUI('', 'Paused', 'Turn on the switch above to check text');
        return;
      }

      if (res.cloud) {
        if (res.cloud.error) setStatusUI('error', 'DeepSeek failed, using local', res.cloud.error);
        else setStatusUI('ready', 'Ready', 'DeepSeek · ' + res.cloud.model);
        return;
      }

      const auto = res.selectedLanguage === 'auto';
      const langs = auto ? ['en', 'it', 'sl'] : [res.selectedLanguage];
      const states = langs.map((lang) => res.modelStatus?.[lang]);
      // Auto-detect uses all three models, so report the worst of them.
      const failed = langs.find((lang, i) => states[i] === 'error');
      const activeLang = failed || langs[0];
      const langStatus = failed ? 'error' : states.includes('loading') ? 'loading' : states[0] || 'ready';

      if (langStatus === 'ready') {
        setStatusUI('ready', 'Ready', res.selectedLanguage === 'auto' ? 'Auto-detecting EN, IT, SL' : `Checking ${activeLang.toUpperCase()}`);
      } else if (langStatus === 'loading') {
        setStatusUI('loading', 'Loading', '');
      } else if (langStatus === 'error') {
        setStatusUI('error', `Couldn't load ${activeLang.toUpperCase()}`, 'Try again from Settings');
      } else {
        setStatusUI('ready', 'Ready', '');
      }
    } catch (err) {
      setStatusUI('error', 'Not running', 'Reload the extension');
    }
  }

  function setStatusUI(type, text, subtext) {
    statusDot.className = type ? `dot ${type}` : 'dot';
    statusText.textContent = text;
    statusSubtext.textContent = subtext;
  }

  await refreshStatus();

  // 3. Toggle enabled state
  toggleEnable.addEventListener('change', async () => {
    const isEnabled = toggleEnable.checked;
    await chrome.storage.sync.set({ enabled: isEnabled });
    await refreshStatus();
  });

  // Toggle auto-fix state
  if (toggleAutofix) {
    toggleAutofix.addEventListener('change', async () => {
      await chrome.storage.sync.set({ autoFix: toggleAutofix.checked });
    });
  }

  // 4. Change language
  langSelect.addEventListener('change', async () => {
    const lang = langSelect.value;
    await chrome.storage.sync.set({ language: lang });
    setStatusUI('loading', 'Loading', '');
    if (lang !== 'auto') {
      await chrome.runtime.sendMessage({
        type: 'WARM_MODEL',
        payload: { language: lang }
      });
    } else {
      await chrome.runtime.sendMessage({ type: 'WARM_ALL_MODELS' });
    }
    await refreshStatus();
  });

  // 6. Options page
  btnOptions.addEventListener('click', () => {
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL('options/options.html'));
    }
  });
});
