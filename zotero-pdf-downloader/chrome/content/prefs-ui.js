"use strict";
var InstPDF_PrefsUI = {
  BRANCH: "instpdf.",
  FULL_PREFIX: "extensions.zotero.instpdf.",
  DEFAULT_UA:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  DEFAULT_TEMPLATE: "{year}-{volume}-{issue}-{pages}-{title}",

  _eventsBound: false,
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
      this._debug("保存失败: " + key + " - " + e);
    }
  },

  _parseClampedInt: function(rawValue, fallback, min, max) {
    const parsed = parseInt(String(rawValue ?? "").trim(), 10);
    if (Number.isNaN(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  },

  getEl: function(id) {
    return document.getElementById(id);
  },

  init: function() {
    try {
      this.loadValues();
      this.bindEvents();
      this._debug("init 完成");
    } catch (e) {
      this._debug("init 错误: " + e);
    }
  },

  loadValues: function() {
    let el;
    el = this.getEl("instpdf-concurrency");
    if (el) el.value = this.getPref("concurrency", 2);

    el = this.getEl("instpdf-delay");
    if (el) el.value = this.getPref("delayBetweenRequests", 1500);

    el = this.getEl("instpdf-timeout");
    if (el) el.value = this.getPref("timeout", 30000);

    el = this.getEl("instpdf-retry");
    if (el) el.value = this.getPref("retry", 1);

    el = this.getEl("instpdf-skip-existing");
    if (el) el.checked = Boolean(this.getPref("skipExisting", true));

    el = this.getEl("instpdf-useragent");
    if (el) el.value = this.getPref("userAgent", this.DEFAULT_UA);

    el = this.getEl("instpdf-debug");
    if (el) el.checked = Boolean(this.getPref("debug", false));

    el = this.getEl("instpdf-elsevier-key");
    if (el) el.value = this.getPref("elsevierApiKey", "");

    el = this.getEl("instpdf-elsevier-insttoken");
    if (el) el.value = this.getPref("elsevierInstToken", "");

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

    this.refreshDiscoveredCount();
  },

  scheduleSave: function() {
    if (this._saveTimer) {
      window.clearTimeout(this._saveTimer);
    }
    this._saveTimer = window.setTimeout(() => {
      this._saveTimer = null;
      this.saveValues();
    }, 250);
  },

  saveValues: function() {
    if (this._saveTimer) {
      window.clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }

    let el;
    el = this.getEl("instpdf-concurrency");
    if (el) this.setPref("concurrency", this._parseClampedInt(el.value, 2, 1, 5));

    el = this.getEl("instpdf-delay");
    if (el) this.setPref("delayBetweenRequests", this._parseClampedInt(el.value, 1500, 500, 10000));

    el = this.getEl("instpdf-timeout");
    if (el) this.setPref("timeout", this._parseClampedInt(el.value, 30000, 5000, 120000));

    // Properly allow retry = 0
    el = this.getEl("instpdf-retry");
    if (el) this.setPref("retry", this._parseClampedInt(el.value, 1, 0, 5));

    el = this.getEl("instpdf-skip-existing");
    if (el) this.setPref("skipExisting", Boolean(el.checked));

    el = this.getEl("instpdf-useragent");
    if (el) this.setPref("userAgent", (el.value || "").trim() || this.DEFAULT_UA);

    el = this.getEl("instpdf-debug");
    if (el) this.setPref("debug", Boolean(el.checked));

    el = this.getEl("instpdf-elsevier-key");
    if (el) this.setPref("elsevierApiKey", (el.value || "").trim());

    el = this.getEl("instpdf-elsevier-insttoken");
    if (el) this.setPref("elsevierInstToken", (el.value || "").trim());

    el = this.getEl("instpdf-fetch-metadata");
    if (el) this.setPref("fetchMetadata", Boolean(el.checked));

    el = this.getEl("instpdf-rename-pdf");
    if (el) this.setPref("renamePdf", Boolean(el.checked));

    el = this.getEl("instpdf-rename-pdf-template");
    if (el) this.setPref("renamePdfTemplate", (el.value || "").trim() || this.DEFAULT_TEMPLATE);

    el = this.getEl("instpdf-elsevier-action");
    if (el) this.setPref("elsevierAction", el.value || "xml");

    el = this.getEl("instpdf-output-dir-enabled");
    if (el) this.setPref("outputDirEnabled", Boolean(el.checked));

    el = this.getEl("instpdf-output-dir-path");
    if (el) this.setPref("outputDirPath", (el.value || "").trim());

    el = this.getEl("instpdf-generic-resolver");
    if (el) this.setPref("genericResolver", Boolean(el.checked));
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
        this.saveValues();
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

  bindEvents: function() {
    if (this._eventsBound) return;
    this._eventsBound = true;

    const immediateIds = [
      "instpdf-concurrency",
      "instpdf-delay",
      "instpdf-timeout",
      "instpdf-retry",
      "instpdf-skip-existing",
      "instpdf-debug",
      "instpdf-fetch-metadata",
      "instpdf-rename-pdf",
      "instpdf-elsevier-action",
      "instpdf-output-dir-enabled",
      "instpdf-generic-resolver"
    ];

    for (const id of immediateIds) {
      const el = this.getEl(id);
      if (el) {
        el.addEventListener("change", () => this.saveValues());
      }
    }

    const textIds = [
      "instpdf-useragent",
      "instpdf-elsevier-key",
      "instpdf-elsevier-insttoken",
      "instpdf-rename-pdf-template",
      "instpdf-output-dir-path"
    ];

    for (const id of textIds) {
      const el = this.getEl(id);
      if (el) {
        el.addEventListener("input", () => this.scheduleSave());
        el.addEventListener("change", () => this.saveValues());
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

    // Flush pending debounced saves before preferences window closes
    try {
      if (typeof window !== "undefined") {
        window.addEventListener("beforeunload", () => this.saveValues());
      }
    } catch (e) {}
  }
};

if (typeof window !== "undefined") {
  window.InstPDF_PrefsUI = InstPDF_PrefsUI;
}

// Auto-initialize safely across Zotero 7–10
(function() {
  const doInit = () => {
    try {
      if (typeof InstPDF_PrefsUI !== "undefined") {
        InstPDF_PrefsUI.init();
      }
    } catch (e) {}
  };

  try {
    if (document.readyState === "complete" || document.readyState === "interactive") {
      window.setTimeout(doInit, 20);
    } else {
      document.addEventListener("DOMContentLoaded", doInit, { once: true });
      window.addEventListener("load", doInit, { once: true });
    }
  } catch (e) {}
})();
