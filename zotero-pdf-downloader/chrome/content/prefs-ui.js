"use strict";
var InstPDF_PrefsUI = {
  // 注意: Zotero.Prefs 会自动加上 extensions.zotero. 前缀
  // 所以 BRANCH 只需用 "instpdf." 而非 "extensions.zotero.instpdf."
  BRANCH: "instpdf.",

  _mainWin: function() {
    try { return Services.wm.getMostRecentWindow("navigator:browser"); } catch (e) { return null; }
  },

  _debug: function(msg) {
    try {
      var win = this._mainWin();
      if (win && win.Zotero) win.Zotero.debug("[InstPDF-PrefsUI] " + msg);
    } catch (e) {}
  },

  getPref: function(key, defaultValue) {
    var fullKey = "extensions.zotero." + this.BRANCH + key;
    try {
      var hasUser = Services.prefs.prefHasUserValue(fullKey);
      this._debug("getPref " + key + ": hasUserValue=" + hasUser);
      if (!hasUser) {
        return defaultValue;
      }
      var type = Services.prefs.getPrefType(fullKey);
      var val;
      if (type === Services.prefs.PREF_BOOL) {
        val = Services.prefs.getBoolPref(fullKey);
      } else if (type === Services.prefs.PREF_INT) {
        val = Services.prefs.getIntPref(fullKey);
      } else {
        val = Services.prefs.getStringPref(fullKey);
      }
      this._debug("getPref " + key + ": 返回值=" + String(val).substring(0, 30));
      return val;
    } catch (e) {
      this._debug("getPref " + key + " 异常: " + e);
      return defaultValue;
    }
  },

  setPref: function(key, value) {
    var fullKey = "extensions.zotero." + this.BRANCH + key;
    try {
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(fullKey, value);
      } else if (typeof value === "number" && !isNaN(value)) {
        Services.prefs.setIntPref(fullKey, value);
      } else {
        Services.prefs.setStringPref(fullKey, String(value));
      }
      Services.prefs.savePrefFile(null);
      this._debug("已保存 " + key + " = " + String(value).substring(0, 20));
    } catch (e) {
      this._debug("保存失败: " + key + " - " + e);
    }
  },

  getEl: function(id) { return document.getElementById(id); },

  init: function() {
    try {
      this._debug("init 开始");
      this.loadValues();
      this.bindEvents();
      this._debug("init 完成");
    } catch (e) {
      this._debug("init 错误: " + e);
    }
  },

  loadValues: function() {
    this._debug("loadValues 开始");
    var el;
    el = this.getEl("instpdf-concurrency");
    this._debug("concurrency 元素=" + (el ? "找到" : "未找到"));
    if (el) el.value = this.getPref("concurrency", 2);
    el = this.getEl("instpdf-delay");
    if (el) el.value = this.getPref("delayBetweenRequests", 1500);
    el = this.getEl("instpdf-timeout");
    if (el) el.value = this.getPref("timeout", 30000);
    el = this.getEl("instpdf-retry");
    if (el) el.value = this.getPref("retry", 1);
    el = this.getEl("instpdf-skip-existing");
    if (el) el.checked = this.getPref("skipExisting", true);
    el = this.getEl("instpdf-useragent");
    if (el) el.value = this.getPref("userAgent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
    el = this.getEl("instpdf-debug");
    if (el) el.checked = this.getPref("debug", false);
    el = this.getEl("instpdf-elsevier-key");
    this._debug("elsevier-key 元素=" + (el ? "找到" : "未找到"));
    if (el) {
      var apiKey = this.getPref("elsevierApiKey", "");
      el.value = apiKey;
      this._debug("加载 elsevierApiKey 结果: " + (apiKey ? "已配置(长度" + apiKey.length + ")" : "未配置"));
    }

    el = this.getEl("instpdf-fetch-metadata");
    if (el) el.checked = this.getPref("fetchMetadata", true);
    el = this.getEl("instpdf-rename-pdf");
    if (el) el.checked = this.getPref("renamePdf", true);
    el = this.getEl("instpdf-rename-pdf-template");
    if (el) el.value = this.getPref("renamePdfTemplate", "{year}-{volume}-{issue}-{pages}-{title}");
    el = this.getEl("instpdf-elsevier-action");
    if (el) el.value = this.getPref("elsevierAction", "xml");
    el = this.getEl("instpdf-output-dir-enabled");
    if (el) el.checked = this.getPref("outputDirEnabled", false);
    el = this.getEl("instpdf-output-dir-path");
    if (el) el.value = this.getPref("outputDirPath", "");
    el = this.getEl("instpdf-generic-resolver");
    if (el) el.checked = this.getPref("genericResolver", true);
    this._debug("loadValues 完成");
  },

  saveValues: function() {
    this._debug("saveValues 被调用");
    var el;
    el = this.getEl("instpdf-concurrency");
    if (el) this.setPref("concurrency", parseInt(el.value) || 2);
    el = this.getEl("instpdf-delay");
    if (el) this.setPref("delayBetweenRequests", parseInt(el.value) || 1500);
    el = this.getEl("instpdf-timeout");
    if (el) this.setPref("timeout", parseInt(el.value) || 30000);
    el = this.getEl("instpdf-retry");
    if (el) this.setPref("retry", parseInt(el.value) || 1);
    el = this.getEl("instpdf-skip-existing");
    if (el) this.setPref("skipExisting", !!el.checked);
    el = this.getEl("instpdf-useragent");
    if (el) this.setPref("userAgent", el.value);
    el = this.getEl("instpdf-debug");
    if (el) this.setPref("debug", !!el.checked);
    el = this.getEl("instpdf-elsevier-key");
    if (el) {
      var val = (el.value || "").trim();
      this._debug("elsevier-key 元素值: 长度=" + val.length);
      this.setPref("elsevierApiKey", val);
      this._debug("保存 elsevierApiKey: " + (val ? "长度" + val.length : "空"));
    } else {
      this._debug("elsevier-key 元素未找到!");
    }

    el = this.getEl("instpdf-fetch-metadata");
    if (el) this.setPref("fetchMetadata", !!el.checked);
    el = this.getEl("instpdf-rename-pdf");
    if (el) this.setPref("renamePdf", !!el.checked);
    el = this.getEl("instpdf-rename-pdf-template");
    if (el) this.setPref("renamePdfTemplate", el.value || "{year}-{volume}-{issue}-{pages}-{title}");
    el = this.getEl("instpdf-elsevier-action");
    if (el) this.setPref("elsevierAction", el.value || "xml");
    el = this.getEl("instpdf-output-dir-enabled");
    if (el) this.setPref("outputDirEnabled", !!el.checked);
    el = this.getEl("instpdf-output-dir-path");
    if (el) this.setPref("outputDirPath", (el.value || "").trim());
    el = this.getEl("instpdf-generic-resolver");
    if (el) this.setPref("genericResolver", !!el.checked);
  },

  bindEvents: function() {
    var self = this;
    var ids = ["instpdf-concurrency","instpdf-delay","instpdf-timeout","instpdf-retry","instpdf-useragent","instpdf-elsevier-key"];
    for (var i = 0; i < ids.length; i++) {
      var el = this.getEl(ids[i]);
      if (el) {
        el.addEventListener("change", function() { self.saveValues(); });
        this._debug("已绑定 change: " + ids[i]);
      } else {
        this._debug("未找到元素: " + ids[i]);
      }
    }
    // API Key 用多种事件确保实时保存
    var apiEl = this.getEl("instpdf-elsevier-key");
    if (apiEl) {
      apiEl.addEventListener("input", function() { self.saveValues(); });
      apiEl.addEventListener("keyup", function() { self.saveValues(); });
      this._debug("已绑定 API key input/keyup");
    }
    var cb1 = this.getEl("instpdf-skip-existing");
    if (cb1) cb1.addEventListener("change", function() { self.saveValues(); });
    var cb2 = this.getEl("instpdf-debug");
    if (cb2) cb2.addEventListener("change", function() { self.saveValues(); });
    var cb3 = this.getEl("instpdf-fetch-metadata");
    if (cb3) cb3.addEventListener("change", function() { self.saveValues(); });
    var cb4 = this.getEl("instpdf-rename-pdf");
    if (cb4) cb4.addEventListener("change", function() { self.saveValues(); });
    var renameTemplate = this.getEl("instpdf-rename-pdf-template");
    if (renameTemplate) {
      renameTemplate.addEventListener("change", function() { self.saveValues(); });
      renameTemplate.addEventListener("input", function() { self.saveValues(); });
    }
    var sel = this.getEl("instpdf-elsevier-action");
    if (sel) sel.addEventListener("change", function() { self.saveValues(); });
    var outEnabled = this.getEl("instpdf-output-dir-enabled");
    if (outEnabled) outEnabled.addEventListener("change", function() { self.saveValues(); });
    var outPath = this.getEl("instpdf-output-dir-path");
    if (outPath) {
      outPath.addEventListener("change", function() { self.saveValues(); });
      outPath.addEventListener("input", function() { self.saveValues(); });
    }
    var cbGeneric = this.getEl("instpdf-generic-resolver");
    if (cbGeneric) cbGeneric.addEventListener("change", function() { self.saveValues(); });

    // 面板卸载时保存一次（兜底）
    try {
      if (typeof window !== "undefined") {
        window.addEventListener("beforeunload", function() { self.saveValues(); });
        this._debug("已绑定 beforeunload");
      }
    } catch (e) {}
  }
};

// 暴露到当前窗口和主窗口
if (typeof window !== "undefined") {
  window.InstPDF_PrefsUI = InstPDF_PrefsUI;
}
try {
  var __mainWin = Services.wm.getMostRecentWindow("navigator:browser");
  if (__mainWin) __mainWin.InstPDF_PrefsUI = InstPDF_PrefsUI;
} catch (e) {}

// 立即初始化（脚本加载完就执行，不等 onpaneload）
(function() {
  var doInit = function() {
    try {
      if (typeof InstPDF_PrefsUI !== "undefined") {
        InstPDF_PrefsUI._debug("doInit 执行, readyState=" + document.readyState);
        InstPDF_PrefsUI.init();
      }
    } catch (e) {
      try {
        var win = Services.wm.getMostRecentWindow("navigator:browser");
        if (win && win.Zotero) win.Zotero.debug("[InstPDF-PrefsUI] doInit 异常: " + e);
      } catch(ee) {}
    }
  };
  try {
    InstPDF_PrefsUI._debug("自动初始化检查, readyState=" + document.readyState);
    if (document.readyState === "complete" || document.readyState === "interactive") {
      window.setTimeout(doInit, 50);
    } else {
      document.addEventListener("DOMContentLoaded", doInit, { once: true });
      window.addEventListener("load", doInit, { once: true });
      InstPDF_PrefsUI._debug("已绑定 DOMContentLoaded/load");
    }
  } catch (e) {
    try {
      var win = Services.wm.getMostRecentWindow("navigator:browser");
      if (win && win.Zotero) win.Zotero.debug("[InstPDF-PrefsUI] 初始化异常: " + e);
    } catch(ee) {}
  }
})();
