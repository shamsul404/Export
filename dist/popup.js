(() => {
  // src/lib/ui-settings.js
  function debounce(fn, ms) {
    let timer = null;
    let lastArgs = null;
    let lastThis = null;
    function wrapped(...args) {
      lastArgs = args;
      lastThis = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const a = lastArgs;
        const t = lastThis;
        lastArgs = null;
        lastThis = null;
        fn.apply(t, a);
      }, ms);
    }
    wrapped.cancel = function cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      lastArgs = null;
      lastThis = null;
    };
    return wrapped;
  }
  var HAS_DOM = typeof document !== "undefined" && typeof document.createDocumentFragment === "function";

  // src/popup/index.js
  var els = {
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    accountText: document.getElementById("accountText"),
    providerText: document.getElementById("providerText"),
    tokenText: document.getElementById("tokenText"),
    refreshText: document.getElementById("refreshText"),
    extensionIdText: document.getElementById("extensionIdText"),
    redirectText: document.getElementById("redirectText"),
    signInBtn: document.getElementById("signInBtn"),
    reconnectBtn: document.getElementById("reconnectBtn"),
    signOutBtn: document.getElementById("signOutBtn"),
    refreshBtn: document.getElementById("refreshBtn"),
    copyRedirectBtn: document.getElementById("copyRedirectBtn"),
    error: document.getElementById("error"),
    versionText: document.getElementById("versionText")
  };
  var aiEls = {
    openSettingsBtn: document.getElementById("openSettingsBtn"),
    dotOpenrouter: document.getElementById("aiDotOpenrouter"),
    labelOpenrouter: document.getElementById("aiLabelOpenrouter"),
    dotGroq: document.getElementById("aiDotGroq"),
    labelGroq: document.getElementById("aiLabelGroq"),
    fmtButtons: Array.from(document.querySelectorAll(".seg button[data-format]")),
    cleanupToggle: document.getElementById("aiCleanupToggle")
  };
  (function setManifestVersionLabel() {
    try {
      const manifest = chrome.runtime.getManifest();
      if (els.versionText) {
        els.versionText.textContent = `v${manifest.version} \xB7 stable Android Web OAuth build`;
      }
    } catch (_) {
    }
  })();
  var defaultLabels = {
    signInBtn: "Sign in with Google",
    reconnectBtn: "Reconnect / repair session",
    signOutBtn: "Sign out",
    refreshBtn: "Refresh",
    copyRedirectBtn: "Copy OAuth redirect URI"
  };
  document.addEventListener("DOMContentLoaded", () => checkAuthStatus());
  checkAuthStatus();
  els.refreshBtn.addEventListener("click", () => checkAuthStatus());
  els.signInBtn.addEventListener("click", () => runAuthAction("sign_in", els.signInBtn, "Signing in\u2026"));
  els.reconnectBtn.addEventListener("click", () => runAuthAction("reconnect", els.reconnectBtn, "Reconnecting\u2026"));
  els.signOutBtn.addEventListener("click", () => runAuthAction("sign_out", els.signOutBtn, "Signing out\u2026"));
  els.copyRedirectBtn.addEventListener("click", copyRedirectUri);
  async function checkAuthStatus() {
    clearError();
    setBusy(els.refreshBtn, true, "Checking\u2026");
    try {
      const response = await sendMessage({ action: "get_auth_status" });
      updateUI(response || { authenticated: false });
      if (response?.error) showError(response.error);
    } catch (error) {
      updateUI({ authenticated: false, provider: "none" });
      showError(error.message || "Could not read auth status.");
    } finally {
      setBusy(els.refreshBtn, false);
    }
  }
  async function runAuthAction(action, button, loadingLabel) {
    clearError();
    setAllButtonsDisabled(true);
    setBusy(button, true, loadingLabel);
    try {
      const response = await sendMessage({ action, forceConsent: action === "reconnect" });
      if (response?.success === false) throw new Error(response.error || "Operation failed.");
      if (action === "sign_out") {
        updateUI({ authenticated: false, provider: "none" });
      } else {
        updateUI(response || { authenticated: true });
      }
    } catch (error) {
      showError(error.message || "Operation failed.");
      await checkAuthStatus();
    } finally {
      setBusy(button, false);
      setAllButtonsDisabled(false);
    }
  }
  function updateUI(status) {
    const authenticated = Boolean(status.authenticated);
    els.statusDot.className = authenticated ? "dot connected" : "dot";
    els.statusText.textContent = authenticated ? "Connected" : "Not connected";
    const provider = normalizeProvider(status.provider);
    els.accountText.textContent = status.email || "No account detected";
    els.accountText.className = `value ${status.email ? "" : "muted"}`;
    els.providerText.textContent = provider;
    els.providerText.className = `value ${provider === "None" ? "muted" : ""}`;
    const expiresAt = status.accessTokenExpiresAt ? Number(status.accessTokenExpiresAt) : null;
    els.tokenText.textContent = expiresAt ? formatExpiry(expiresAt) : authenticated ? "Managed by browser" : "\u2014";
    els.tokenText.className = `value ${authenticated ? "" : "muted"}`;
    els.refreshText.textContent = status.refreshAvailable ? "Available" : provider === "Native Chrome" && authenticated ? "Chrome-managed" : status.silentRenewAvailable ? "Silent renew" : "Not available";
    els.refreshText.className = `value ${status.refreshAvailable || provider === "Native Chrome" || status.silentRenewAvailable ? "" : "muted"}`;
    els.extensionIdText.textContent = status.extensionId || "\u2014";
    els.extensionIdText.title = status.extensionId || "";
    els.extensionIdText.className = `value code ${status.extensionId ? "" : "muted"}`;
    els.redirectText.textContent = status.redirectUrl || "\u2014";
    els.redirectText.title = status.redirectUrl || "";
    els.redirectText.className = `value code ${status.redirectUrl ? "" : "muted"}`;
    els.signInBtn.style.display = authenticated ? "none" : "inline-flex";
    els.signOutBtn.style.display = authenticated ? "inline-flex" : "none";
    els.reconnectBtn.style.display = "inline-flex";
    if (authenticated && provider !== "Native Chrome" && !status.refreshAvailable && !status.silentRenewAvailable) {
      els.statusDot.className = "dot warning";
      els.statusText.textContent = "Needs reconnect";
    }
  }
  function normalizeProvider(provider) {
    if (provider === "native") return "Native Chrome";
    if (provider === "pkce") return "PKCE refresh";
    if (provider === "implicit") return "Web OAuth";
    if (provider === "legacy") return "Web OAuth";
    return "None";
  }
  function formatExpiry(timestamp) {
    const deltaMs = timestamp - Date.now();
    if (deltaMs <= 0) return "Expired; refresh on next export";
    const minutes = Math.round(deltaMs / 6e4);
    if (minutes < 90) return `Expires in ${minutes} min`;
    const date = new Date(timestamp);
    return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      button.dataset.previousHtml = button.innerHTML;
      button.innerHTML = `<span class="spinner"></span>${escapeHtml(label || "Working\u2026")}`;
      button.disabled = true;
    } else {
      button.disabled = false;
      button.innerHTML = button.dataset.previousHtml || defaultLabels[button.id] || button.textContent;
      delete button.dataset.previousHtml;
    }
  }
  function setAllButtonsDisabled(disabled) {
    [els.signInBtn, els.reconnectBtn, els.signOutBtn, els.refreshBtn, els.copyRedirectBtn].forEach((btn) => {
      if (!btn) return;
      btn.disabled = disabled;
    });
  }
  async function copyRedirectUri() {
    clearError();
    els.copyRedirectBtn.disabled = true;
    els.copyRedirectBtn.textContent = "Copying\u2026";
    try {
      const response = await sendMessage({ action: "diagnostics" });
      const value = response?.redirectUrl;
      if (!value) throw new Error("No redirect URI available.");
      await copyText(value);
      els.copyRedirectBtn.textContent = "Copied redirect URI";
      setTimeout(() => {
        els.copyRedirectBtn.textContent = defaultLabels.copyRedirectBtn;
        els.copyRedirectBtn.disabled = false;
      }, 1400);
    } catch (error) {
      els.copyRedirectBtn.textContent = defaultLabels.copyRedirectBtn;
      els.copyRedirectBtn.disabled = false;
      showError(error.message || "Could not copy redirect URI.");
    }
  }
  async function copyText(value) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    if (!ok) throw new Error(value);
  }
  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      });
    });
  }
  function showError(message) {
    els.error.textContent = message;
    els.error.style.display = "block";
  }
  function clearError() {
    els.error.textContent = "";
    els.error.style.display = "none";
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    })[char]);
  }
  var aiSettingsCache = null;
  var saveAiSettingsDebounced = debounce(saveAiSettingsNow, 250);
  var pendingAiPatch = {};
  function mergePendingPatch(patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        pendingAiPatch[k] = { ...pendingAiPatch[k] || {}, ...v };
      } else {
        pendingAiPatch[k] = v;
      }
    }
  }
  async function saveAiSettingsNow() {
    if (!Object.keys(pendingAiPatch).length) return;
    const patch = pendingAiPatch;
    pendingAiPatch = {};
    try {
      const response = await sendMessage({ action: "ai_settings_set", patch });
      if (response && response.success && response.settings) {
        aiSettingsCache = response.settings;
        renderAiSection();
      }
    } catch (err) {
      showError(`AI settings save failed: ${err.message || err}`);
    }
  }
  async function loadAiSettings() {
    try {
      const response = await sendMessage({ action: "ai_settings_get" });
      if (response && response.success && response.settings) {
        aiSettingsCache = response.settings;
        renderAiSection();
      }
    } catch (err) {
      aiSettingsCache = null;
      renderAiSection();
    }
  }
  function providerStatus(name) {
    const settings = aiSettingsCache;
    if (!settings) return { kind: "gray", label: "Unknown" };
    const provider = settings.providers && settings.providers[name] || {};
    const enabled = !!provider.enabled;
    const hasModel = Array.isArray(provider.models) && provider.models.some((m) => m && m.name);
    const hasKey = !!(settings.hasAnyKey && settings.hasAnyKey[name]);
    if (!enabled) return { kind: "gray", label: "Disabled" };
    if (enabled && hasModel && hasKey) return { kind: "green", label: "Ready" };
    if (enabled && hasKey && !hasModel) return { kind: "yellow", label: "Needs model" };
    if (enabled && hasModel && !hasKey) return { kind: "yellow", label: "Needs key" };
    return { kind: "red", label: "Not configured" };
  }
  function setDot(dotEl, kind) {
    if (!dotEl) return;
    dotEl.className = `dot ${kind}`;
  }
  function renderAiSection() {
    const orStatus = providerStatus("openrouter");
    setDot(aiEls.dotOpenrouter, orStatus.kind);
    if (aiEls.labelOpenrouter) aiEls.labelOpenrouter.textContent = orStatus.label;
    const gqStatus = providerStatus("groq");
    setDot(aiEls.dotGroq, gqStatus.kind);
    if (aiEls.labelGroq) aiEls.labelGroq.textContent = gqStatus.label;
    const exportFormat = aiSettingsCache && aiSettingsCache.exportFormat || "docx";
    for (const btn of aiEls.fmtButtons) {
      const matches = btn.dataset.format === exportFormat;
      btn.setAttribute("aria-pressed", matches ? "true" : "false");
    }
    if (aiEls.cleanupToggle) {
      const enabled = !!(aiSettingsCache && aiSettingsCache.postProcess && aiSettingsCache.postProcess.enabled);
      aiEls.cleanupToggle.checked = enabled;
      aiEls.cleanupToggle.setAttribute("aria-checked", enabled ? "true" : "false");
    }
  }
  function bindAiSection() {
    if (aiEls.openSettingsBtn) {
      aiEls.openSettingsBtn.addEventListener("click", () => {
        try {
          if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.openOptionsPage) {
            chrome.runtime.openOptionsPage();
            return;
          }
        } catch (_) {
        }
        window.open("options.html", "_blank");
      });
    }
    for (const btn of aiEls.fmtButtons) {
      btn.addEventListener("click", () => {
        const value = btn.dataset.format;
        for (const other of aiEls.fmtButtons) {
          other.setAttribute("aria-pressed", other === btn ? "true" : "false");
        }
        if (aiSettingsCache) aiSettingsCache.exportFormat = value;
        mergePendingPatch({ exportFormat: value });
        saveAiSettingsDebounced();
      });
    }
    if (aiEls.cleanupToggle) {
      aiEls.cleanupToggle.addEventListener("change", () => {
        const enabled = !!aiEls.cleanupToggle.checked;
        aiEls.cleanupToggle.setAttribute("aria-checked", enabled ? "true" : "false");
        if (aiSettingsCache) {
          aiSettingsCache.postProcess = { ...aiSettingsCache.postProcess || {}, enabled };
        }
        mergePendingPatch({ postProcess: { enabled } });
        saveAiSettingsDebounced();
      });
    }
  }
  bindAiSection();
  loadAiSettings();
})();
