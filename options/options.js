/**
 * options/options.js
 * Options page controller for nodaysrammar.
 */

document.addEventListener('DOMContentLoaded', async () => {
  const DomainMatcher = globalThis.NodaysrammarDomainMatcher;
  const optEnabled = document.getElementById('opt-enabled');
  const optAutofix = document.getElementById('opt-autofix');
  const optLanguage = document.getElementById('opt-language');
  const domainInput = document.getElementById('domain-input');
  const domainForm = document.getElementById('domain-form');
  const domainList = document.getElementById('domain-list');
  const btnReset = document.getElementById('btn-reset-defaults');
  const btnReloadModels = document.getElementById('btn-reload-all-models');
  const toast = document.getElementById('toast');

  const statusBadges = {
    en: document.getElementById('model-status-en'),
    it: document.getElementById('model-status-it'),
    sl: document.getElementById('model-status-sl')
  };

  const STATUS_LABELS = { ready: 'Ready', loading: 'Loading', error: 'Failed to load', uninitialized: 'Not loaded' };
  let blockedDomains = [];

  // 1. Load preferences
  const settings = await chrome.storage.sync.get(['enabled', 'language', 'blockedDomains', 'autoFix']);
  optEnabled.checked = settings.enabled ?? true;
  if (optAutofix) optAutofix.checked = settings.autoFix ?? false;
  optLanguage.value = settings.language || 'auto';
  blockedDomains = Array.isArray(settings.blockedDomains)
    ? settings.blockedDomains.filter((domain) => typeof domain === 'string')
    : ['bank', 'paypal.com'];
  renderDomainList();

  // 2. Query model status and proactively warm uninitialized models
  async function updateModelStatuses() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
      if (res && res.success && res.modelStatus) {
        let hasUninitialized = false;
        ['en', 'it', 'sl'].forEach((lang) => {
          const status = res.modelStatus[lang] || 'uninitialized';
          if (status === 'uninitialized') hasUninitialized = true;
          const badge = statusBadges[lang];
          if (!badge) return;

          badge.className = `badge ${status}`;
          badge.textContent = STATUS_LABELS[status] || status;
        });

        // If any model is not yet warmed, request background warming
        if (hasUninitialized) {
          chrome.runtime.sendMessage({ type: 'WARM_ALL_MODELS' }).then((warmRes) => {
            if (warmRes && warmRes.success && warmRes.status) {
              ['en', 'it', 'sl'].forEach((lang) => {
                const s = warmRes.status.status?.[lang] || 'uninitialized';
                const badge = statusBadges[lang];
                if (badge) {
                  badge.className = `badge ${s}`;
                  badge.textContent = STATUS_LABELS[s] || s;
                }
              });
            }
          });
        }
      }
    } catch {
      ['en', 'it', 'sl'].forEach((lang) => {
        const badge = statusBadges[lang];
        if (badge) {
          badge.className = 'badge error';
          badge.textContent = 'Unavailable';
        }
      });
    }
  }

  await updateModelStatuses();

  // Proactively warm newly selected language on dropdown change
  optLanguage.addEventListener('change', async () => {
    const selected = optLanguage.value;
    if (selected && selected !== 'auto') {
      const badge = statusBadges[selected];
      if (badge) {
        badge.className = 'badge loading';
        badge.textContent = 'Loading';
      }
      await chrome.runtime.sendMessage({
        type: 'WARM_MODEL',
        payload: { language: selected }
      });
      await updateModelStatuses();
    }
  });

  // 3. Render Domain Blocklist
  function renderDomainList() {
    domainList.replaceChildren();
    blockedDomains.forEach((domain, idx) => {
      const li = document.createElement('li');
      li.className = 'domain-item';
      const label = document.createElement('span');
      label.textContent = domain;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'domain-remove';
      remove.setAttribute('aria-label', 'Remove ' + domain + ' from blocklist');
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        blockedDomains.splice(idx, 1);
        renderDomainList();
        save();
      });
      li.append(label, remove);
      domainList.appendChild(li);
    });
  }

  // Add Domain
  domainForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const domain = DomainMatcher?.normalizeDomain(domainInput.value);
    if (!domain) {
      showToast('Enter a valid domain, such as example.com.');
      return;
    }
    const duplicate = blockedDomains.some((entry) =>
      DomainMatcher.normalizeDomain(entry) === domain
    );
    if (duplicate) {
      domainInput.value = '';
      return;
    }
    blockedDomains.push(domain);
    domainInput.value = '';
    renderDomainList();
    save();
  });

  // DeepSeek: key and model live in storage.local (this profile only), saved on change.
  const keyInput = document.getElementById('opt-deepseek-key');
  const modelInput = document.getElementById('opt-deepseek-model');
  const cloudStatus = document.getElementById('cloud-status');
  const btnCloudTest = document.getElementById('btn-cloud-test');
  const cloudSettings = await chrome.storage.local.get(['deepseekKey', 'deepseekModel']);
  keyInput.value = cloudSettings.deepseekKey || '';
  modelInput.value = cloudSettings.deepseekModel || 'deepseek-flash';
  const showCloudState = () => { cloudStatus.textContent = keyInput.value ? 'Key saved' : 'Not set'; };
  showCloudState();
  keyInput.addEventListener('change', async () => {
    await chrome.storage.local.set({ deepseekKey: keyInput.value.trim() });
    if (!btnCloudTest.disabled) showCloudState(); // don't overwrite a running test's result
  });
  modelInput.addEventListener('change', () =>
    chrome.storage.local.set({ deepseekModel: modelInput.value.trim() || 'deepseek-flash' }));
  btnCloudTest.addEventListener('click', async () => {
    btnCloudTest.disabled = true;
    await chrome.storage.local.set({ deepseekKey: keyInput.value.trim() }); // test what is typed, saved or not
    cloudStatus.textContent = 'Testing…';
    try {
      const res = await chrome.runtime.sendMessage({ type: 'CLOUD_TEST' });
      cloudStatus.textContent = res?.success
        ? 'Works: ' + (res.suggestions.map((s) => `${s.original} → ${s.replacement}`).join(', ') || 'no issues found')
        : (res?.error || 'No response');
    } finally {
      btnCloudTest.disabled = false;
    }
  });

  // Settings save on change, like Chrome's own settings pages.
  function save() {
    return chrome.storage.sync.set({
      enabled: optEnabled.checked,
      autoFix: optAutofix ? optAutofix.checked : false,
      language: optLanguage.value,
      blockedDomains
    });
  }
  optEnabled.addEventListener('change', save);
  optAutofix?.addEventListener('change', save);
  optLanguage.addEventListener('change', save);

  // Reset to Defaults
  btnReset.addEventListener('click', async () => {
    if (confirm('Reset all settings?')) {
      const defaults = {
        enabled: true,
        autoFix: false,
        language: 'auto',
        blockedDomains: ['bank', 'paypal.com']
      };
      await chrome.storage.sync.set(defaults);
      optEnabled.checked = defaults.enabled;
      if (optAutofix) optAutofix.checked = false;
      optLanguage.value = defaults.language;
      blockedDomains = [...defaults.blockedDomains];
      renderDomainList();
      showToast('Settings reset');
    }
  });

  // Reload Models
  btnReloadModels.addEventListener('click', async () => {
    btnReloadModels.disabled = true;
    showToast('Reloading');
    try {
      await chrome.runtime.sendMessage({ type: 'RELOAD_MODELS' });
      await updateModelStatuses();
    } finally {
      btnReloadModels.disabled = false;
    }
  });

  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
    }, 2500);
  }
});
