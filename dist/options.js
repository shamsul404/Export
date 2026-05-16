(() => {
  // src/lib/ui-settings.js
  var HTML_ESCAPES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  };
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
  }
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
  function $(selector, root) {
    const r = root || (typeof document !== "undefined" ? document : null);
    return r ? r.querySelector(selector) : null;
  }
  function $$(selector, root) {
    const r = root || (typeof document !== "undefined" ? document : null);
    if (!r) return [];
    return Array.from(r.querySelectorAll(selector));
  }
  function hasRuntimeMessaging() {
    return typeof chrome !== "undefined" && chrome && chrome.runtime && typeof chrome.runtime.sendMessage === "function";
  }
  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      if (!hasRuntimeMessaging()) {
        reject(new Error("chrome.runtime.sendMessage is not available"));
        return;
      }
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      });
    });
  }
  async function readSettings() {
    const response = await sendMessage({ action: "ai_settings_get" });
    if (!response || response.success === false) {
      throw new Error(response && response.error ? response.error : "Failed to read settings");
    }
    return response.settings;
  }
  async function writeSettings(patch) {
    const response = await sendMessage({ action: "ai_settings_set", patch });
    if (!response || response.success === false) {
      throw new Error(response && response.error ? response.error : "Failed to save settings");
    }
    return response.settings;
  }
  async function resetSettings() {
    const response = await sendMessage({ action: "ai_settings_reset" });
    if (!response || response.success === false) {
      throw new Error(response && response.error ? response.error : "Failed to reset settings");
    }
    return response.settings;
  }

  // src/lib/docmodel.js
  var RUN_MARK_KEYS = ["bold", "italic", "underline", "strike", "code", "subscript", "superscript", "math"];
  var MERGEABLE_MARKS = new Set(RUN_MARK_KEYS.concat(["link"]));

  // src/lib/ai-cleanup.js
  var DEFAULT_SYSTEM_PROMPT = [
    "You are a careful copy editor working on a transcript captured from an AI chat assistant.",
    "You will receive a JSON document model and must return a CORRECTED JSON document model with the SAME shape.",
    "",
    "Document model shape:",
    '  { "blocks": [Block, ...] }',
    '  Block.type: "heading" | "paragraph" | "bulletList" | "codeBlock" | "quote" | "table" | "horizontalRule" | "image" | "mathBlock"',
    '  Run shape: { "text": string, "bold"?: boolean, "italic"?: boolean, "underline"?: boolean, "strike"?: boolean, "code"?: boolean, "link"?: string, "subscript"?: boolean, "superscript"?: boolean, "math"?: boolean }',
    "",
    "Rules you MUST follow:",
    "  1. Return ONLY the JSON object. No prose. No markdown fences. No commentary.",
    "  2. Do NOT invent any new factual content. Do not add information that was not in the input.",
    "  3. Do NOT drop content. Every input block must be represented in the output (possibly merged with an adjacent block, but never silently removed).",
    "  4. Allowed edits: fix obvious typos and grammatical errors; merge fragmented paragraphs that were broken by streaming; promote a clearly heading-like short line to a heading when context makes it obvious.",
    "  5. Preserve the original block order.",
    "  6. Preserve all hyperlinks (Run.link), code blocks (Block.codeBlock), tables, lists, math blocks, and images verbatim.",
    '  7. Output must validate as a docmodel: every Block has a string "type", every Run has a string "text".'
  ].join("\n");

  // src/popup/options.js
  var PROVIDERS = ["openrouter", "groq"];
  var PROVIDER_PREFIX = { openrouter: "or", groq: "gq" };
  var PROVIDER_LABEL = { openrouter: "OpenRouter", groq: "Groq" };
  var SAVE_DEBOUNCE_MS = 250;
  var state = {
    settings: null,
    providers: {
      openrouter: { rows: [] },
      groq: { rows: [] }
    }
  };
  function makeKeyRow({ id, label, mask, plaintext }) {
    return {
      id: id || newId(),
      label: label || "main",
      mask: mask || "",
      plaintext: typeof plaintext === "string" ? plaintext : "",
      isNew: !id
    };
  }
  function makeModelRow({ id, name, label }) {
    return {
      id: id || newId(),
      name: name || "",
      label: label || ""
    };
  }
  function newId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  var toastEl = () => $("#toast");
  var toastTimer = null;
  function showToast(message, kind = "ok") {
    const el = toastEl();
    if (!el) return;
    el.textContent = message;
    el.classList.remove("ok", "err", "show");
    el.classList.add(kind === "err" ? "err" : "ok");
    void el.offsetWidth;
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("show");
    }, 2e3);
  }
  function activateTab(tabName) {
    const tabs = $$(".tab");
    for (const tab of tabs) {
      const matches = tab.dataset.tab === tabName;
      tab.setAttribute("aria-selected", matches ? "true" : "false");
    }
    for (const panel of $$("[data-panel]")) {
      const matches = panel.dataset.panel === tabName;
      if (matches) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "");
    }
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("studioActiveTab", tabName);
      }
    } catch (_) {
    }
  }
  function restoreActiveTab() {
    let preferred = "openrouter";
    try {
      if (typeof localStorage !== "undefined") {
        const saved = localStorage.getItem("studioActiveTab");
        if (saved && ["openrouter", "groq", "defaults"].includes(saved)) preferred = saved;
      }
    } catch (_) {
    }
    activateTab(preferred);
  }
  function bindTabs() {
    for (const tab of $$(".tab")) {
      tab.addEventListener("click", () => activateTab(tab.dataset.tab));
    }
  }
  function seedProviderState(settings) {
    for (const name of PROVIDERS) {
      const ps = settings.providers && settings.providers[name] || { models: [], keys: [] };
      state.providers[name].rows = [];
      state.providers[name].models = (ps.models || []).map((m) => makeModelRow(m));
      state.providers[name].keys = (ps.keys || []).map((k) => makeKeyRow({
        id: k.id,
        label: k.label,
        mask: k.value
        // already a masked string from getSettingsForUi
      }));
      state.providers[name].enabled = !!ps.enabled;
      state.providers[name].hasAnyKey = !!(settings.hasAnyKey && settings.hasAnyKey[name]);
    }
  }
  function renderModels(providerName) {
    const container = $(`#${PROVIDER_PREFIX[providerName]}-models`);
    if (!container) return;
    container.innerHTML = "";
    const models = state.providers[providerName].models;
    if (!models.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = 'No models yet. Click "Add model" to add one.';
      container.appendChild(empty);
      return;
    }
    models.forEach((m, idx) => {
      const row = document.createElement("div");
      row.className = "list-row";
      row.dataset.modelId = m.id;
      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.setAttribute("aria-hidden", "true");
      handle.textContent = "\u2630";
      row.appendChild(handle);
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.value = m.name;
      nameInput.placeholder = providerName === "groq" ? "llama-3.3-70b-versatile" : "openai/gpt-4o-mini";
      nameInput.setAttribute("aria-label", `Model name for ${PROVIDER_LABEL[providerName]}`);
      nameInput.addEventListener("input", () => {
        m.name = nameInput.value;
        scheduleSaveModels(providerName);
      });
      row.appendChild(nameInput);
      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.value = m.label || "";
      labelInput.placeholder = "optional label";
      labelInput.setAttribute("aria-label", `Optional label for model ${m.name || ""}`);
      labelInput.addEventListener("input", () => {
        m.label = labelInput.value;
        scheduleSaveModels(providerName);
      });
      row.appendChild(labelInput);
      const controls = document.createElement("div");
      controls.style.display = "flex";
      controls.style.gap = "4px";
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn icon";
      upBtn.textContent = "\u2191";
      upBtn.setAttribute("aria-label", "Move model up");
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", () => {
        moveModel(providerName, idx, idx - 1);
      });
      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn icon";
      downBtn.textContent = "\u2193";
      downBtn.setAttribute("aria-label", "Move model down");
      downBtn.disabled = idx === models.length - 1;
      downBtn.addEventListener("click", () => {
        moveModel(providerName, idx, idx + 1);
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn icon danger";
      delBtn.textContent = "Delete";
      delBtn.setAttribute("aria-label", `Delete model ${m.name || ""}`);
      delBtn.addEventListener("click", () => {
        state.providers[providerName].models.splice(idx, 1);
        renderModels(providerName);
        scheduleSaveModels(providerName);
      });
      controls.appendChild(upBtn);
      controls.appendChild(downBtn);
      controls.appendChild(delBtn);
      row.appendChild(controls);
      container.appendChild(row);
    });
  }
  function moveModel(providerName, from, to) {
    const arr = state.providers[providerName].models;
    if (to < 0 || to >= arr.length) return;
    const [item] = arr.splice(from, 1);
    arr.splice(to, 0, item);
    renderModels(providerName);
    scheduleSaveModels(providerName);
  }
  var debouncedSaveModels = {
    openrouter: debounce(() => saveModels("openrouter"), SAVE_DEBOUNCE_MS),
    groq: debounce(() => saveModels("groq"), SAVE_DEBOUNCE_MS)
  };
  function scheduleSaveModels(providerName) {
    debouncedSaveModels[providerName]();
  }
  async function saveModels(providerName) {
    try {
      const models = state.providers[providerName].models.map((m) => ({ id: m.id, name: m.name.trim(), label: m.label })).filter((m) => m.name);
      await writeSettings({
        providers: { [providerName]: { models } }
      });
    } catch (err) {
      showToast(`Save failed: ${err.message || err}`, "err");
    }
  }
  function renderKeys(providerName) {
    const container = $(`#${PROVIDER_PREFIX[providerName]}-keys`);
    if (!container) return;
    container.innerHTML = "";
    const keys = state.providers[providerName].keys;
    if (!keys.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = 'No API keys yet. Click "Add API key" to add one.';
      container.appendChild(empty);
      return;
    }
    keys.forEach((k, idx) => {
      const row = document.createElement("div");
      row.className = "list-row keys-row";
      row.dataset.keyId = k.id;
      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.setAttribute("aria-hidden", "true");
      handle.textContent = "\u2630";
      row.appendChild(handle);
      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.value = k.label || "";
      labelInput.placeholder = "main";
      labelInput.setAttribute("aria-label", `Key label for ${PROVIDER_LABEL[providerName]}`);
      labelInput.addEventListener("input", () => {
        k.label = labelInput.value;
        scheduleSaveKeys(providerName);
      });
      row.appendChild(labelInput);
      const valueInput = document.createElement("input");
      valueInput.type = "password";
      valueInput.value = k.plaintext || "";
      valueInput.placeholder = k.mask ? `${k.mask} (saved; type to replace)` : providerName === "groq" ? "gsk_..." : "sk-or-...";
      valueInput.setAttribute("aria-label", `API key value for ${PROVIDER_LABEL[providerName]} (${k.label || "main"})`);
      valueInput.autocomplete = "off";
      valueInput.spellcheck = false;
      valueInput.addEventListener("input", () => {
        k.plaintext = valueInput.value;
        scheduleSaveKeys(providerName);
      });
      row.appendChild(valueInput);
      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "btn icon";
      showBtn.textContent = "Show";
      showBtn.setAttribute("aria-label", "Press and hold to show key");
      const reveal = () => {
        if (valueInput.value) valueInput.type = "text";
      };
      const hide = () => {
        valueInput.type = "password";
      };
      showBtn.addEventListener("pointerdown", reveal);
      showBtn.addEventListener("pointerup", hide);
      showBtn.addEventListener("pointerleave", hide);
      showBtn.addEventListener("blur", hide);
      valueInput.addEventListener("blur", hide);
      row.appendChild(showBtn);
      const testBtn = document.createElement("button");
      testBtn.type = "button";
      testBtn.className = "btn icon";
      testBtn.textContent = "Test";
      testBtn.setAttribute("aria-label", `Test ${PROVIDER_LABEL[providerName]} key ${k.label || ""}`);
      testBtn.addEventListener("click", () => testKey(providerName, k.id, testBtn));
      row.appendChild(testBtn);
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn icon danger";
      delBtn.textContent = "Delete";
      delBtn.setAttribute("aria-label", `Delete key ${k.label || ""}`);
      delBtn.addEventListener("click", () => {
        state.providers[providerName].keys.splice(idx, 1);
        renderKeys(providerName);
        scheduleSaveKeys(providerName);
      });
      row.appendChild(delBtn);
      container.appendChild(row);
    });
  }
  var debouncedSaveKeys = {
    openrouter: debounce(() => saveKeys("openrouter"), SAVE_DEBOUNCE_MS),
    groq: debounce(() => saveKeys("groq"), SAVE_DEBOUNCE_MS)
  };
  function scheduleSaveKeys(providerName) {
    debouncedSaveKeys[providerName]();
  }
  function buildKeysPatch(providerName) {
    const out = [];
    for (const k of state.providers[providerName].keys) {
      const label = (k.label || "main").trim() || "main";
      if (k.plaintext) {
        out.push({ id: k.isNew ? void 0 : k.id, label, value: k.plaintext });
      } else if (!k.isNew && k.id) {
        out.push({ id: k.id, label });
      }
    }
    return out;
  }
  async function saveKeys(providerName) {
    try {
      const keys = buildKeysPatch(providerName);
      const updated = await writeSettings({
        providers: { [providerName]: { keys } }
      });
      const ps = updated.providers[providerName] || { keys: [] };
      const next = (ps.keys || []).map((k) => makeKeyRow({
        id: k.id,
        label: k.label,
        mask: k.value,
        plaintext: ""
      }));
      state.providers[providerName].keys = next;
      state.providers[providerName].hasAnyKey = !!(updated.hasAnyKey && updated.hasAnyKey[providerName]);
      renderKeys(providerName);
    } catch (err) {
      showToast(`Save failed: ${err.message || err}`, "err");
    }
  }
  function bindProviderToggles() {
    for (const name of PROVIDERS) {
      const toggle = $(`#${PROVIDER_PREFIX[name]}-enabled`);
      if (!toggle) continue;
      toggle.addEventListener("change", async () => {
        state.providers[name].enabled = toggle.checked;
        try {
          await writeSettings({ providers: { [name]: { enabled: toggle.checked } } });
        } catch (err) {
          showToast(`Save failed: ${err.message || err}`, "err");
        }
      });
    }
  }
  function renderProviderToggles() {
    for (const name of PROVIDERS) {
      const toggle = $(`#${PROVIDER_PREFIX[name]}-enabled`);
      if (!toggle) continue;
      toggle.checked = !!state.providers[name].enabled;
    }
  }
  function bindAddButtons() {
    for (const btn of $$("[data-add-model]")) {
      const provider = btn.dataset.addModel;
      btn.addEventListener("click", () => {
        state.providers[provider].models.push(makeModelRow({ name: "" }));
        renderModels(provider);
      });
    }
    for (const btn of $$("[data-add-key]")) {
      const provider = btn.dataset.addKey;
      btn.addEventListener("click", () => {
        state.providers[provider].keys.push(makeKeyRow({ label: "main" }));
        renderKeys(provider);
      });
    }
  }
  async function testKey(providerName, keyId, btn) {
    const models = state.providers[providerName].models.filter((m) => m.name && m.name.trim());
    const resultEl = $(`#${PROVIDER_PREFIX[providerName]}-test-results`);
    if (!models.length) {
      if (resultEl) {
        resultEl.innerHTML = "";
        const span = document.createElement("span");
        span.className = "err";
        span.textContent = "Add a model first.";
        resultEl.appendChild(span);
      }
      return;
    }
    const model = models[0].name.trim();
    if (resultEl) {
      resultEl.textContent = `Testing ${PROVIDER_LABEL[providerName]} (${model})...`;
    }
    if (btn) {
      btn.disabled = true;
      btn.dataset.previousLabel = btn.textContent;
      btn.textContent = "...";
    }
    try {
      await saveKeys(providerName);
      const response = await sendMessage({
        action: "ai_test_provider",
        provider: providerName,
        model,
        keyId
      });
      if (!response) throw new Error("no response");
      if (response.success) {
        if (resultEl) {
          resultEl.innerHTML = "";
          const ok = document.createElement("span");
          ok.className = "ok";
          ok.textContent = `OK ${PROVIDER_LABEL[providerName]} (${model}) - ${response.latencyMs}ms`;
          resultEl.appendChild(ok);
        }
      } else {
        const detail = response.status ? `HTTP ${response.status}` : "";
        const message = response.error || "failed";
        if (resultEl) {
          resultEl.innerHTML = "";
          const err = document.createElement("span");
          err.className = "err";
          err.textContent = `Failed${detail ? ` (${detail})` : ""}: ${message}`;
          resultEl.appendChild(err);
        }
      }
    } catch (err) {
      if (resultEl) {
        resultEl.innerHTML = "";
        const errEl = document.createElement("span");
        errEl.className = "err";
        errEl.textContent = `Failed: ${err.message || err}`;
        resultEl.appendChild(errEl);
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = btn.dataset.previousLabel || "Test";
        delete btn.dataset.previousLabel;
      }
    }
  }
  function renderDefaultsPanel() {
    const settings = state.settings || {};
    const defaultProvider = settings.defaultProvider || "openrouter";
    for (const radio of $$('input[name="defaultProvider"]')) {
      radio.checked = radio.value === defaultProvider;
    }
    const exportFormat = settings.exportFormat || "docx";
    for (const radio of $$('input[name="exportFormat"]')) {
      radio.checked = radio.value === exportFormat;
    }
    const pp = settings.postProcess || {};
    const ppEnabled = $("#pp-enabled");
    if (ppEnabled) ppEnabled.checked = !!pp.enabled;
    const promptEl = $("#pp-systemPrompt");
    if (promptEl) {
      promptEl.placeholder = DEFAULT_SYSTEM_PROMPT;
      promptEl.value = typeof pp.systemPrompt === "string" ? pp.systemPrompt : "";
    }
    setSlider(
      "pp-temperature",
      Number.isFinite(Number(pp.temperature)) ? Number(pp.temperature) : 0.2,
      (n) => n.toFixed(2)
    );
    setSlider(
      "pp-maxOutputTokens",
      Number.isFinite(Number(pp.maxOutputTokens)) ? Number(pp.maxOutputTokens) : 8e3,
      (n) => `${Math.round(n)}`
    );
    const rot = settings.rotation || {};
    setSlider(
      "rot-cooldownMs",
      Number.isFinite(Number(rot.cooldownMs)) ? Number(rot.cooldownMs) : 6e4,
      (n) => `${Math.round(n / 1e3)}s`
    );
    setSlider(
      "rot-maxRetriesPerCall",
      Number.isFinite(Number(rot.maxRetriesPerCall)) ? Number(rot.maxRetriesPerCall) : 4,
      (n) => `${Math.round(n)}`
    );
    const strategySel = $("#rot-strategy");
    if (strategySel) strategySel.value = rot.strategy === "fail_over" ? "fail_over" : "round_robin";
  }
  function setSlider(id, value, formatter) {
    const slider = $(`#${id}`);
    const readout = $(`#${id}-readout`);
    if (slider) slider.value = String(value);
    if (readout) readout.textContent = formatter(Number(slider ? slider.value : value));
  }
  var debouncedSaveDefaults = debounce(saveDefaults, SAVE_DEBOUNCE_MS);
  function bindDefaultsPanel() {
    for (const radio of $$('input[name="defaultProvider"]')) {
      radio.addEventListener("change", () => {
        if (radio.checked) debouncedSaveDefaults();
      });
    }
    for (const radio of $$('input[name="exportFormat"]')) {
      radio.addEventListener("change", () => {
        if (radio.checked) debouncedSaveDefaults();
      });
    }
    const ppEnabled = $("#pp-enabled");
    if (ppEnabled) ppEnabled.addEventListener("change", () => debouncedSaveDefaults());
    const promptEl = $("#pp-systemPrompt");
    if (promptEl) promptEl.addEventListener("input", () => debouncedSaveDefaults());
    bindSlider("pp-temperature", (n) => n.toFixed(2));
    bindSlider("pp-maxOutputTokens", (n) => `${Math.round(n)}`);
    bindSlider("rot-cooldownMs", (n) => `${Math.round(n / 1e3)}s`);
    bindSlider("rot-maxRetriesPerCall", (n) => `${Math.round(n)}`);
    const strategySel = $("#rot-strategy");
    if (strategySel) strategySel.addEventListener("change", () => debouncedSaveDefaults());
  }
  function bindSlider(id, formatter) {
    const slider = $(`#${id}`);
    const readout = $(`#${id}-readout`);
    if (!slider) return;
    slider.addEventListener("input", () => {
      if (readout) readout.textContent = formatter(Number(slider.value));
      debouncedSaveDefaults();
    });
  }
  async function saveDefaults() {
    try {
      const patch = collectDefaultsPatch();
      await writeSettings(patch);
    } catch (err) {
      showToast(`Save failed: ${err.message || err}`, "err");
    }
  }
  function collectDefaultsPatch() {
    const defaultProviderEl = $$('input[name="defaultProvider"]').find((r) => r.checked);
    const exportFormatEl = $$('input[name="exportFormat"]').find((r) => r.checked);
    const ppEnabled = $("#pp-enabled");
    const promptEl = $("#pp-systemPrompt");
    const tempEl = $("#pp-temperature");
    const maxTokEl = $("#pp-maxOutputTokens");
    const cdEl = $("#rot-cooldownMs");
    const retriesEl = $("#rot-maxRetriesPerCall");
    const strategySel = $("#rot-strategy");
    return {
      defaultProvider: defaultProviderEl ? defaultProviderEl.value : "openrouter",
      exportFormat: exportFormatEl ? exportFormatEl.value : "docx",
      postProcess: {
        enabled: !!(ppEnabled && ppEnabled.checked),
        systemPrompt: promptEl ? promptEl.value : "",
        temperature: tempEl ? Number(tempEl.value) : 0.2,
        maxOutputTokens: maxTokEl ? Number(maxTokEl.value) : 8e3
      },
      rotation: {
        cooldownMs: cdEl ? Number(cdEl.value) : 6e4,
        maxRetriesPerCall: retriesEl ? Number(retriesEl.value) : 4,
        strategy: strategySel ? strategySel.value : "round_robin"
      }
    };
  }
  function bindSaveBar() {
    const saveBtn = $("#saveBtn");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        try {
          const patch = collectDefaultsPatch();
          for (const name of PROVIDERS) {
            patch.providers = patch.providers || {};
            patch.providers[name] = {
              enabled: !!state.providers[name].enabled,
              models: state.providers[name].models.map((m) => ({ id: m.id, name: m.name.trim(), label: m.label })).filter((m) => m.name),
              keys: buildKeysPatch(name)
            };
          }
          const updated = await writeSettings(patch);
          applySettings(updated);
          showToast("Settings saved");
        } catch (err) {
          showToast(`Save failed: ${err.message || err}`, "err");
        }
      });
    }
    const resetBtn = $("#resetBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", async () => {
        const ok = typeof window !== "undefined" && window.confirm ? window.confirm("Reset all AI settings? This clears every saved provider, model, and API key.") : true;
        if (!ok) return;
        try {
          const updated = await resetSettings();
          applySettings(updated);
          showToast("AI settings reset");
        } catch (err) {
          showToast(`Reset failed: ${err.message || err}`, "err");
        }
      });
    }
  }
  async function renderDiagnostics() {
    try {
      const response = await sendMessage({ action: "diagnostics" });
      if (!response) return;
      const setText = (id, val) => {
        const el = $(`#${id}`);
        if (!el) return;
        el.textContent = val || "\u2014";
        if (val) el.title = val;
      };
      setText("diagExtensionId", response.extensionId);
      setText("diagRedirect", response.redirectUrl);
      setText("diagClientId", response.clientId);
      setText("diagScopes", Array.isArray(response.scopes) ? response.scopes.join(" ") : "");
    } catch (_) {
    }
  }
  function bindDiagnosticsCopy() {
    const btn = $("#diagCopyBtn");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      const target = $("#diagRedirect");
      const value = target ? target.textContent : "";
      if (!value || value === "\u2014") {
        showToast("No redirect URI available", "err");
        return;
      }
      try {
        await copyText(value);
        showToast("Redirect URI copied");
      } catch (err) {
        showToast(`Copy failed: ${err.message || err}`, "err");
      }
    });
  }
  async function copyText(value) {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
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
    if (!ok) throw new Error("clipboard not available");
  }
  function applySettings(settings) {
    state.settings = settings;
    seedProviderState(settings);
    renderProviderToggles();
    for (const name of PROVIDERS) {
      renderModels(name);
      renderKeys(name);
    }
    renderDefaultsPanel();
  }
  function setVersion() {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getManifest) {
        const manifest = chrome.runtime.getManifest();
        const el = $("#versionText");
        if (el) el.textContent = `v${manifest.version}`;
      }
    } catch (_) {
    }
  }
  async function boot() {
    setVersion();
    bindTabs();
    bindProviderToggles();
    bindAddButtons();
    bindDefaultsPanel();
    bindSaveBar();
    bindDiagnosticsCopy();
    restoreActiveTab();
    try {
      const settings = await readSettings();
      applySettings(settings);
    } catch (err) {
      showToast(`Could not load settings: ${err.message || err}`, "err");
    }
    renderDiagnostics();
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }
})();
