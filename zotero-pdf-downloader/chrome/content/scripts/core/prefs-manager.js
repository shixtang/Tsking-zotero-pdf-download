"use strict";
var InstPDF_Prefs = (() => {
  // 注意: Zotero.Prefs 会自动加上 extensions.zotero. 前缀
  const BRANCH = "instpdf.";

  function get(key, defaultValue) {
    var fullKey = BRANCH + key;
    try {
      return Zotero.Prefs.get(fullKey, defaultValue);
    } catch (e) {
      return defaultValue;
    }
  }

  function getBool(key, defaultValue = false) {
    const val = get(key);
    if (val === true || val === "true") return true;
    if (val === false || val === "false") return false;
    return defaultValue;
  }

  function getInt(key, defaultValue = 0) {
    const val = get(key);
    if (val == null) return defaultValue;
    const n = parseInt(String(val), 10);
    return isNaN(n) ? defaultValue : n;
  }

  function getString(key, defaultValue = "") {
    const val = get(key);
    return val != null ? String(val) : defaultValue;
  }

  function set(key, value) {
    var fullKey = "extensions.zotero." + BRANCH + key;
    try {
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(fullKey, value);
      } else if (typeof value === "number" && !isNaN(value)) {
        Services.prefs.setIntPref(fullKey, value);
      } else {
        Services.prefs.setStringPref(fullKey, String(value));
      }
      Services.prefs.savePrefFile(null);
    } catch (e) {}
  }

  return {
    getBool,
    getInt,
    getString,
    set,
    BRANCH
  };
})();
