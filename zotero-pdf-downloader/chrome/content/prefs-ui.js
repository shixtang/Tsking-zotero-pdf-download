"use strict";
var InstPDF_PrefsUI = {
  BRANCH: "instpdf.",
  FULL_PREFIX: "extensions.zotero.instpdf.",
  DEFAULT_UA: "",
  DEFAULT_TEMPLATE: "{year}-{volume}-{issue}-{pages}-{title}",

  _boundButton: null,
  _saveTimer: null,

  _getZotero: function() {
    if (typeof Zotero !== "undefined" && Zotero) return Zotero;
    try {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      return win?.Zotero || null;
    } catch (e) {
      return null;
    }
  },

  _debug: function(msg) {
    try {
      const z = this._getZotero();
      if (z && typeof z.debug === "function") {
        z.debug("[InstPDF-PrefsUI] " + msg);
      }
    } catch (e) {}
  },

  getPref: function(key, defaultValue) {
    try {
      const z = this._getZotero();
      if (z && z.Prefs && typeof z.Prefs.get === "function") {
        const val = z.Prefs.get(this.BRANCH + key);
        if (val !== undefined && val !== null) return val;
      }
    } catch (e) {}

    // Fallback to Services.prefs (reads both user and default prefs.js branch)
    try {
      const fullKey = this.FULL_PREFIX + key;
      const type = Services.prefs.getPrefType(fullKey);
      if (type === Services.prefs.PREF_BOOL) {
        return Services.prefs.getBoolPref(fullKey);
      }
      if (type === Services.prefs.PREF_INT) {
        return Services.prefs.getIntPref(fullKey);
      }
      if (type === Services.prefs.PREF_STRING) {
        return Services.prefs.getStringPref(fullKey);
      }
    } catch (e) {}

    return defaultValue;
  },

  setPref: function(key, value) {
    try {
      const z = this._getZotero();
      if (z && z.Prefs && typeof z.Prefs.set === "function") {
        z.Prefs.set(this.BRANCH + key, value);
        return;
      }
    } catch (e) {}

    try {
      const fullKey = this.FULL_PREFIX + key;
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(fullKey, value);
      } else if (typeof value === "number" && !Number.isNaN(value)) {
        Services.prefs.setIntPref(fullKey, Math.trunc(value));
      } else {
        Services.prefs.setStringPref(fullKey, String(value ?? ""));
      }
    } catch (e) {
      this._saveFailed = true;
      this._debug("保存失败: " + key);
    }
  },

  _parseClampedInt: function(rawValue, fallback, min, max) {
    const parsed = parseInt(String(rawValue ?? "").trim(), 10);
    if (Number.isNaN(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  },

  syncSupplementaryControls: function() {
    const enabledEl = this.getEl("instpdf-supplementary-enabled");
    const maxEl = this.getEl("instpdf-supplementary-max-mb");
    if (maxEl) {
      const enabled = Boolean(enabledEl && enabledEl.checked);
      maxEl.disabled = !enabled;
    }
  },

  getEl: function(id) {
    return document.getElementById(id);
  },

  init: function() {
    const button = this.getEl("instpdf-ai-test-btn");
    if (!button || this._boundButton === button) return;
    try {
      this.bindEvents();
      this._boundButton = button;
      this.loadValues();
      this._debug("init 完成");
    } catch (e) {
      const status = this.getEl("instpdf-ai-test-status");
      if (status) status.textContent = "设置初始化失败：" + e.message;
      this._debug("init 错误: " + e);
    }
  },

  loadValues: function() {
    let el;
    el = this.getEl("instpdf-concurrency");
    if (el) el.value = this.getPref("concurrency", 5);

    el = this.getEl("instpdf-delay");
    if (el) el.value = this.getPref("delayBetweenRequests", 1500);

    el = this.getEl("instpdf-timeout");
    if (el) el.value = this.getPref("timeout", 30000);

    el = this.getEl("instpdf-retry");
    if (el) el.value = this.getPref("retry", 1);

    el = this.getEl("instpdf-skip-existing");
    if (el) el.checked = Boolean(this.getPref("skipExisting", true));

    el = this.getEl("instpdf-supplementary-enabled");
    if (el) el.checked = Boolean(this.getPref("supplementaryEnabled", false));

    el = this.getEl("instpdf-supplementary-max-mb");
    if (el) {
      const maxMB = this._parseClampedInt(this.getPref("supplementaryMaxMB", 20), 20, 1, 200);
      el.value = maxMB;
    }
    this.syncSupplementaryControls();

    el = this.getEl("instpdf-useragent");
    if (el) el.value = this.getPref("userAgent", this.DEFAULT_UA);

    el = this.getEl("instpdf-debug");
    if (el) el.checked = Boolean(this.getPref("debug", false));

    el = this.getEl("instpdf-elsevier-key");
    if (el) el.value = this.getPref("elsevierApiKey", "");

    el = this.getEl("instpdf-elsevier-insttoken");
    if (el) el.value = this.getPref("elsevierInstToken", "");

    el = this.getEl("instpdf-wiley-tdm-token");
    if (el) el.value = this.getPref("wileyTdmToken", "");

    el = this.getEl("instpdf-interactive-viewer");
    if (el) el.checked = Boolean(this.getPref("interactiveViewer", true));

    el = this.getEl("instpdf-oa-fallback");
    if (el) el.checked = Boolean(this.getPref("oaFallback", true));

    el = this.getEl("instpdf-fetch-metadata");
    if (el) el.checked = Boolean(this.getPref("fetchMetadata", true));

    el = this.getEl("instpdf-rename-pdf");
    if (el) el.checked = Boolean(this.getPref("renamePdf", true));

    el = this.getEl("instpdf-rename-pdf-template");
    if (el) el.value = this.getPref("renamePdfTemplate", this.DEFAULT_TEMPLATE);

    el = this.getEl("instpdf-elsevier-action");
    if (el) {
      const action = this.getPref("elsevierAction", "xml");
      el.value = action === "xml" || action === "xmlmd" || action === "pdf" ? action : "xml";
    }

    el = this.getEl("instpdf-output-dir-enabled");
    if (el) el.checked = Boolean(this.getPref("outputDirEnabled", false));

    el = this.getEl("instpdf-output-dir-path");
    if (el) el.value = this.getPref("outputDirPath", "");

    el = this.getEl("instpdf-generic-resolver");
    if (el) el.checked = Boolean(this.getPref("genericResolver", true));

    el = this.getEl("instpdf-ai-base-url");
    if (el) el.value = this.getPref("aiApiBaseUrl", "https://api.openai.com/v1");

    el = this.getEl("instpdf-ai-api-key");
    if (el) el.value = this.getPref("aiApiKey", "");

    el = this.getEl("instpdf-ai-model");
    if (el) el.value = this.getPref("aiModel", "gpt-4o-mini");

    el = this.getEl("instpdf-ai-confirm-writes");
    if (el) el.checked = Boolean(this.getPref("aiConfirmWrites", true));

    el = this.getEl("instpdf-local-api-enabled");
    if (el) el.checked = Boolean(this.getPref("localApiEnabled", true));

    this.refreshLocalApiToken();
    this.refreshLocalApiStatus();
    this.refreshDiscoveredCount();
  },

  flushSettings: function() {
    if (!this._saveTimer) return;
    window.clearTimeout(this._saveTimer);
    this._saveTimer = null;
    try {
      if (typeof Services !== "undefined" && typeof Services.prefs?.savePrefFile === "function") {
        Services.prefs.savePrefFile(null);
      }
    } catch (e) { this._saveFailed = true; }
    const status = this.getEl("instpdf-save-status");
    if (status) status.textContent = this._saveFailed ? "保存失败，请重新检查设置" : "已保存到本机";
  },

  // Commit edits immediately, even if Zotero removes the pane before blur.
  // Only the disk flush is debounced. Never rewrite unrelated credentials.
  saveValues: function(...ids) {
    const field = id => ids.includes(id) ? this.getEl(id) : null;
    if (!this._saveTimer) this._saveFailed = false;
    else window.clearTimeout(this._saveTimer);
    let el;
    el = field("instpdf-concurrency");
    if (el) this.setPref("concurrency", this._parseClampedInt(el.value, 5, 1, 5));

    el = field("instpdf-delay");
    if (el) this.setPref("delayBetweenRequests", this._parseClampedInt(el.value, 1500, 500, 10000));

    el = field("instpdf-timeout");
    if (el) this.setPref("timeout", this._parseClampedInt(el.value, 30000, 5000, 120000));

    // Properly allow retry = 0
    el = field("instpdf-retry");
    if (el) this.setPref("retry", this._parseClampedInt(el.value, 1, 0, 5));

    el = field("instpdf-skip-existing");
    if (el) this.setPref("skipExisting", Boolean(el.checked));

    el = field("instpdf-supplementary-enabled");
    if (el) this.setPref("supplementaryEnabled", Boolean(el.checked));

    el = field("instpdf-supplementary-max-mb");
    if (el) this.setPref("supplementaryMaxMB", this._parseClampedInt(el.value, 20, 1, 200));
    this.syncSupplementaryControls();

    el = field("instpdf-useragent");
    if (el) this.setPref("userAgent", (el.value || "").trim());

    el = field("instpdf-debug");
    if (el) this.setPref("debug", Boolean(el.checked));

    el = field("instpdf-elsevier-key");
    if (el) this.setPref("elsevierApiKey", (el.value || "").trim());

    el = field("instpdf-elsevier-insttoken");
    if (el) this.setPref("elsevierInstToken", (el.value || "").trim());

    el = field("instpdf-wiley-tdm-token");
    if (el) this.setPref("wileyTdmToken", (el.value || "").trim());

    el = field("instpdf-interactive-viewer");
    if (el) this.setPref("interactiveViewer", Boolean(el.checked));

    el = field("instpdf-oa-fallback");
    if (el) this.setPref("oaFallback", Boolean(el.checked));

    el = field("instpdf-fetch-metadata");
    if (el) this.setPref("fetchMetadata", Boolean(el.checked));

    el = field("instpdf-rename-pdf");
    if (el) this.setPref("renamePdf", Boolean(el.checked));

    el = field("instpdf-rename-pdf-template");
    if (el) this.setPref("renamePdfTemplate", (el.value || "").trim() || this.DEFAULT_TEMPLATE);

    el = field("instpdf-elsevier-action");
    if (el) this.setPref("elsevierAction", el.value || "xml");

    el = field("instpdf-output-dir-enabled");
    if (el) this.setPref("outputDirEnabled", Boolean(el.checked));

    el = field("instpdf-output-dir-path");
    if (el) this.setPref("outputDirPath", (el.value || "").trim());

    el = field("instpdf-generic-resolver");
    if (el) this.setPref("genericResolver", Boolean(el.checked));

    el = field("instpdf-ai-base-url");
    if (el) this.setPref("aiApiBaseUrl", (el.value || "").trim());

    el = field("instpdf-ai-api-key");
    if (el) this.setPref("aiApiKey", (el.value || "").trim());

    el = field("instpdf-ai-model");
    if (el) this.setPref("aiModel", (el.value || "").trim());

    el = field("instpdf-ai-confirm-writes");
    if (el) this.setPref("aiConfirmWrites", Boolean(el.checked));

    el = field("instpdf-local-api-enabled");
    if (el) this.setPref("localApiEnabled", Boolean(el.checked));

    el = field("instpdf-local-api-token");
    if (el && el.value.trim()) this.setPref("localApiToken", el.value.trim());
    const status = this.getEl("instpdf-save-status");
    if (status) status.textContent = "正在保存…";
    this._saveTimer = window.setTimeout(() => this.flushSettings(), 350);
  },

  refreshDiscoveredCount: function() {
    let count = 0;
    try {
      const raw = this.getPref("discoveredPublishers", "{}");
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object") {
        count = Object.keys(parsed).length;
      }
    } catch (e) {}

    const badge = this.getEl("instpdf-discovered-count");
    if (badge) {
      badge.textContent = `当前已缓存 ${count} 条自动学习规则`;
    }
    const clearBtn = this.getEl("instpdf-clear-discovered");
    if (clearBtn) {
      clearBtn.disabled = count === 0;
    }
  },

  clearDiscoveredRules: function() {
    try {
      const z = this._getZotero();
      if (z?.InstPDF?.Core?.clearDiscoveredPublishers) {
        z.InstPDF.Core.clearDiscoveredPublishers();
      } else {
        this.setPref("discoveredPublishers", "{}");
      }
      this.refreshDiscoveredCount();
      const badge = this.getEl("instpdf-discovered-count");
      if (badge) {
        badge.textContent = "已清空自动学习规则（0 条）";
      }
    } catch (e) {
      this._debug("清空已学习规则失败: " + e);
    }
  },

  browseOutputDir: async function() {
    try {
      let picked = null;
      const z = this._getZotero();

      if (z?.InstPDF?.Utils?.pickDirectory) {
        picked = await z.InstPDF.Utils.pickDirectory(window, "选择外部输出目录");
      } else if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.importESModule === "function") {
        const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
        const fp = new FilePicker();
        fp.init(window, "选择外部输出目录", fp.modeGetFolder);
        const rv = await fp.show();
        if (rv === fp.returnOK && fp.file) {
          picked = typeof fp.file === "string" ? fp.file : fp.file.path || null;
        }
      }

      if (picked) {
        const pathEl = this.getEl("instpdf-output-dir-path");
        const enabledEl = this.getEl("instpdf-output-dir-enabled");
        if (pathEl) pathEl.value = picked;
        if (enabledEl) enabledEl.checked = true;
        this.saveValues("instpdf-output-dir-path", "instpdf-output-dir-enabled");
      }
    } catch (e) {
      this._debug("选择输出目录失败: " + e);
    }
  },

  toggleSecretVisibility: function(inputId, btnId) {
    const input = this.getEl(inputId);
    const btn = this.getEl(btnId);
    if (!input || !btn) return;
    if (input.type === "password") {
      input.type = "text";
      btn.textContent = "隐藏";
    } else {
      input.type = "password";
      btn.textContent = "显示";
    }
  },

  toggleApiKeyVisibility: function() {
    this.toggleSecretVisibility("instpdf-elsevier-key", "instpdf-toggle-elsevier-key");
  },

  toggleInstTokenVisibility: function() {
    this.toggleSecretVisibility("instpdf-elsevier-insttoken", "instpdf-toggle-elsevier-insttoken");
  },

  toggleWileyTokenVisibility: function() {
    this.toggleSecretVisibility("instpdf-wiley-tdm-token", "instpdf-toggle-wiley-tdm-token");
  },

  _getLocalApi: function() {
    const z = this._getZotero();
    return z && z.InstPDF && z.InstPDF.LocalAPI ? z.InstPDF.LocalAPI : null;
  },

  _getAIAgent: function() {
    const z = this._getZotero();
    return z && z.InstPDF && z.InstPDF.AIAgent ? z.InstPDF.AIAgent : null;
  },

  refreshLocalApiToken: function() {
    const el = this.getEl("instpdf-local-api-token");
    if (!el) return;
    const api = this._getLocalApi();
    let token = "";
    if (api && typeof api.getToken === "function") {
      try { token = api.getToken() || ""; } catch (e) {}
    }
    if (!token) token = this.getPref("localApiToken", "");
    el.value = token || "";
  },

  refreshLocalApiStatus: function() {
    const statusEl = this.getEl("instpdf-local-api-status");
    if (!statusEl) return;
    const enabled = Boolean(this.getPref("localApiEnabled", true));
    if (!enabled) {
      statusEl.textContent = "已禁用";
      return;
    }
    const api = this._getLocalApi();
    let baseUrl = "http://127.0.0.1:23119/instpdf";
    let registered = null;
    if (api && typeof api.getStatus === "function") {
      try {
        const s = api.getStatus() || {};
        if (s.baseUrl) baseUrl = s.baseUrl;
        registered = s.registered;
      } catch (e) {}
    }
    if (registered === false) {
      statusEl.textContent = baseUrl + " · 未注册";
    } else if (registered === true) {
      statusEl.textContent = baseUrl + " · 已注册";
    } else {
      statusEl.textContent = baseUrl;
    }
  },

  _generateToken: function() {
    try {
      if (typeof crypto !== "undefined" && crypto.getRandomValues) {
        const bytes = new Uint8Array(24);
        crypto.getRandomValues(bytes);
        let s = "";
        for (let i = 0; i < bytes.length; i++) {
          s += bytes[i].toString(16).padStart(2, "0");
        }
        return "instpdf_" + s;
      }
    } catch (e) {}
    return "instpdf_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  },

  regenerateLocalToken: function() {
    const api = this._getLocalApi();
    let token = null;
    if (api && typeof api.regenerateToken === "function") {
      try { token = api.regenerateToken(); } catch (e) {}
    }
    if (!token) {
      token = this._generateToken();
      this.setPref("localApiToken", token);
    }
    const el = this.getEl("instpdf-local-api-token");
    if (el) el.value = token || "";
    try { if (api && typeof api.reload === "function") api.reload(); } catch (e) {}
    this.refreshLocalApiStatus();
    const statusEl = this.getEl("instpdf-local-api-status");
    if (statusEl) statusEl.textContent = "已重新生成访问令牌";
  },

  onLocalTokenChanged: function() {
    const el = this.getEl("instpdf-local-api-token");
    if (!el) return;
    if (!el.value.trim()) { this.refreshLocalApiToken(); return; }
    this.saveValues("instpdf-local-api-token");
    const api = this._getLocalApi();
    try { if (api && typeof api.reload === "function") api.reload(); } catch (e) {}
    this.refreshLocalApiStatus();
  },

  onLocalApiEnabledChanged: function() {
    this.saveValues("instpdf-local-api-enabled");
    const api = this._getLocalApi();
    try { if (api && typeof api.reload === "function") api.reload(); } catch (e) {}
    this.refreshLocalApiStatus();
  },

  _copyToClipboard: function(text) {
    if (!text) return false;
    try {
      if (typeof Components !== "undefined" && Components.classes) {
        const helper = Components.classes["@mozilla.org/widget/clipboardhelper;1"]
          .getService(Components.interfaces.nsIClipboardHelper);
        helper.copyString(text);
        return true;
      }
    } catch (e) {}
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    return false;
  },

  copyLocalToken: function() {
    const el = this.getEl("instpdf-local-api-token");
    const token = (el && el.value) || this.getPref("localApiToken", "");
    const statusEl = this.getEl("instpdf-local-api-status");
    if (this._copyToClipboard(token)) {
      if (statusEl) statusEl.textContent = "已复制访问令牌";
    } else if (statusEl) {
      statusEl.textContent = "复制失败";
    }
  },

  buildMcpConfig: function() {
    const api = this._getLocalApi();
    let baseUrl = "http://127.0.0.1:23119/instpdf";
    let token = "";
    if (api) {
      if (typeof api.getBaseUrl === "function") {
        try { baseUrl = api.getBaseUrl() || baseUrl; } catch (e) {}
      }
      if (typeof api.getToken === "function") {
        try { token = api.getToken() || ""; } catch (e) {}
      }
    }
    if (!token) token = this.getPref("localApiToken", "");
    const mcpUrl = baseUrl.replace(/\/+$/, "") + "/mcp";
    return JSON.stringify({
      mcpServers: {
        instpdf: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: "Bearer " + (token || "YOUR_TOKEN"),
            "Zotero-Allowed-Request": "1"
          }
        }
      }
    }, null, 2);
  },

  copyMcpConfig: function() {
    const cfg = this.buildMcpConfig();
    const statusEl = this.getEl("instpdf-local-api-status");
    if (this._copyToClipboard(cfg)) {
      if (statusEl) statusEl.textContent = "已复制 MCP 配置";
    } else if (statusEl) {
      statusEl.textContent = "复制失败";
    }
  },

  toggleAiKeyVisibility: function() {
    this.toggleSecretVisibility("instpdf-ai-api-key", "instpdf-toggle-ai-key");
  },

  toggleLocalTokenVisibility: function() {
    this.toggleSecretVisibility("instpdf-local-api-token", "instpdf-toggle-local-token");
  },

  testAiConnection: async function() {
    const button = this.getEl("instpdf-ai-test-btn");
    if (button?.disabled) return;
    const statusEl = this.getEl("instpdf-ai-test-status");
    if (button) button.disabled = true;
    if (statusEl) statusEl.textContent = "测试中…";
    try {
      const baseUrl = this.getEl("instpdf-ai-base-url").value.trim();
      const apiKey = this.getEl("instpdf-ai-api-key").value.trim();
      const model = this.getEl("instpdf-ai-model").value.trim();
      if (!baseUrl || !model) throw new Error("请填写 API Base URL 和模型名称");
      this.saveValues("instpdf-ai-base-url", "instpdf-ai-api-key", "instpdf-ai-model");
      this.flushSettings();
      const agent = this._getAIAgent();
      let res;
      if (agent && typeof agent.testConnection === "function") {
        res = await agent.testConnection({ baseUrl, apiKey, model });
      } else {
        res = { ok: false, error: "AI 模块未加载" };
      }
      if (res && res.ok) {
        const latency = res.latencyMs != null ? " · " + res.latencyMs + "ms" : "";
        if (statusEl) statusEl.textContent = "✓ 连接成功 (" + (res.model || model) + latency + ")";
      } else {
        if (statusEl) statusEl.textContent = "✗ " + (res && res.error ? res.error : "连接失败");
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = "✗ " + e;
    } finally {
      if (button) button.disabled = false;
    }
  },

  openAiPanel: function() {
    const z = this._getZotero();
    if (z && z.InstPDF && typeof z.InstPDF.openAIPanel === "function") {
      z.InstPDF.openAIPanel();
    } else if (z && z.InstPDF && z.InstPDF.Menu && typeof z.InstPDF.Menu.openAIPanel === "function") {
      z.InstPDF.Menu.openAIPanel();
    }
  },

  bindEvents: function() {
    const fieldIds = [
      "instpdf-concurrency",
      "instpdf-delay",
      "instpdf-timeout",
      "instpdf-retry",
      "instpdf-skip-existing",
      "instpdf-supplementary-enabled",
      "instpdf-supplementary-max-mb",
      "instpdf-debug",
      "instpdf-fetch-metadata",
      "instpdf-rename-pdf",
      "instpdf-elsevier-action",
      "instpdf-output-dir-enabled",
      "instpdf-generic-resolver",
      "instpdf-interactive-viewer",
      "instpdf-oa-fallback",
      "instpdf-ai-confirm-writes",
      "instpdf-local-api-token",
      "instpdf-useragent",
      "instpdf-elsevier-key",
      "instpdf-elsevier-insttoken",
      "instpdf-wiley-tdm-token",
      "instpdf-rename-pdf-template",
      "instpdf-output-dir-path",
      "instpdf-ai-base-url",
      "instpdf-ai-api-key",
      "instpdf-ai-model"
    ];

    for (const id of fieldIds) {
      const el = this.getEl(id);
      if (el) {
        if (el.type !== "checkbox" && el.localName !== "select") {
          el.addEventListener("input", () => {
            if (el.type === "number" && !el.value) return;
            if (id === "instpdf-local-api-token" && !el.value.trim()) return;
            this.saveValues(id);
          });
        }
        el.addEventListener("change", () => {
          if (el.type === "number") el.value = this._parseClampedInt(el.value, Number(el.defaultValue), Number(el.min), Number(el.max));
          if (id !== "instpdf-local-api-token") this.saveValues(id);
        });
      }
    }

    const browseBtn = this.getEl("instpdf-output-dir-browse");
    if (browseBtn) {
      browseBtn.addEventListener("click", () => {
        this.browseOutputDir();
      });
    }

    const clearBtn = this.getEl("instpdf-clear-discovered");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        this.clearDiscoveredRules();
      });
    }

    const toggleKeyBtn = this.getEl("instpdf-toggle-elsevier-key");
    if (toggleKeyBtn) {
      toggleKeyBtn.addEventListener("click", () => {
        this.toggleApiKeyVisibility();
      });
    }

    const toggleTokenBtn = this.getEl("instpdf-toggle-elsevier-insttoken");
    if (toggleTokenBtn) {
      toggleTokenBtn.addEventListener("click", () => {
        this.toggleInstTokenVisibility();
      });
    }

    const toggleWileyBtn = this.getEl("instpdf-toggle-wiley-tdm-token");
    if (toggleWileyBtn) {
      toggleWileyBtn.addEventListener("click", () => {
        this.toggleWileyTokenVisibility();
      });
    }

    const toggleAiKeyBtn = this.getEl("instpdf-toggle-ai-key");
    if (toggleAiKeyBtn) {
      toggleAiKeyBtn.addEventListener("click", () => {
        this.toggleAiKeyVisibility();
      });
    }

    const toggleLocalTokenBtn = this.getEl("instpdf-toggle-local-token");
    if (toggleLocalTokenBtn) {
      toggleLocalTokenBtn.addEventListener("click", () => {
        this.toggleLocalTokenVisibility();
      });
    }

    const copyLocalTokenBtn = this.getEl("instpdf-copy-local-token");
    if (copyLocalTokenBtn) {
      copyLocalTokenBtn.addEventListener("click", () => {
        this.copyLocalToken();
      });
    }

    const regenLocalTokenBtn = this.getEl("instpdf-regen-local-token");
    if (regenLocalTokenBtn) {
      regenLocalTokenBtn.addEventListener("click", () => {
        this.regenerateLocalToken();
      });
    }

    const copyMcpConfigBtn = this.getEl("instpdf-copy-mcp-config");
    if (copyMcpConfigBtn) {
      copyMcpConfigBtn.addEventListener("click", () => {
        this.copyMcpConfig();
      });
    }

    const aiTestBtn = this.getEl("instpdf-ai-test-btn");
    if (aiTestBtn) {
      aiTestBtn.addEventListener("click", () => {
        this.testAiConnection();
      });
    }

    const openAiPanelBtn = this.getEl("instpdf-open-ai-panel-btn");
    if (openAiPanelBtn) {
      openAiPanelBtn.addEventListener("click", () => {
        this.openAiPanel();
      });
    }

    const localApiEnabledEl = this.getEl("instpdf-local-api-enabled");
    if (localApiEnabledEl) {
      localApiEnabledEl.addEventListener("change", () => {
        this.onLocalApiEnabledChanged();
      });
    }

    const localApiTokenEl = this.getEl("instpdf-local-api-token");
    if (localApiTokenEl) {
      localApiTokenEl.addEventListener("change", () => {
        this.onLocalTokenChanged();
      });
    }

  }
};

if (typeof window !== "undefined") {
  window.InstPDF_PrefsUI = InstPDF_PrefsUI;
}

// Zotero loads pane scripts before inserting the fragment. Its root receives
// non-bubbling load/showing events even when the window is already loaded.
(function() {
  const onPane = event => {
    if (event.target.id === "zotero-prefpane-instpdf") InstPDF_PrefsUI.init();
  };
  document.addEventListener("load", onPane, true);
  document.addEventListener("showing", onPane, true);
  for (const event of ["pagehide", "beforeunload"]) {
    window.addEventListener(event, () => InstPDF_PrefsUI.flushSettings());
  }
  InstPDF_PrefsUI.init();
})();
