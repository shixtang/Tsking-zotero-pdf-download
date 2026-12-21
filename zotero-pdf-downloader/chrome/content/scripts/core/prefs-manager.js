"use strict";
var InstPDF_Prefs = (() => {
  // Zotero.Prefs automatically prepends "extensions.zotero." when global is false/omitted
  const BRANCH = "instpdf.";
  const FULL_PREFIX = "extensions.zotero." + BRANCH;

  function get(key, defaultValue) {
    try {
      const val = Zotero.Prefs.get(BRANCH + key);
      if (val !== undefined && val !== null) {
        return val;
      }
    } catch (e) {}

    // Fallback to Services.prefs (reads both user and default branches)
    try {
      const fullKey = FULL_PREFIX + key;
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
  }

  function getBool(key, defaultValue = false) {
    const val = get(key);
    if (val === true || val === "true") return true;
    if (val === false || val === "false") return false;
    return defaultValue;
  }

  function getInt(key, defaultValue = 0) {
    const val = get(key);
    if (val === undefined || val === null || val === "") return defaultValue;
    const n = parseInt(String(val), 10);
    return Number.isNaN(n) ? defaultValue : n;
  }

  function getString(key, defaultValue = "") {
    const val = get(key);
    return val !== undefined && val !== null ? String(val) : defaultValue;
  }

  function set(key, value) {
    try {
      Zotero.Prefs.set(BRANCH + key, value);
      return true;
    } catch (e) {}

    try {
      const fullKey = FULL_PREFIX + key;
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(fullKey, value);
      } else if (typeof value === "number" && !Number.isNaN(value)) {
        Services.prefs.setIntPref(fullKey, Math.trunc(value));
      } else {
        Services.prefs.setStringPref(fullKey, String(value ?? ""));
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function setString(key, value) {
    return set(key, String(value ?? ""));
  }

  function setBool(key, value) {
    return set(key, Boolean(value));
  }

  function setInt(key, value) {
    const n = parseInt(String(value), 10);
    if (Number.isNaN(n)) return false;
    return set(key, n);
  }

  function clear(key) {
    try {
      if (typeof Zotero.Prefs.clear === "function") {
        Zotero.Prefs.clear(BRANCH + key);
        return true;
      }
    } catch (e) {}
    try {
      Services.prefs.clearUserPref(FULL_PREFIX + key);
      return true;
    } catch (e) {
      return false;
    }
  }

  return {
    get,
    getBool,
    getInt,
    getString,
    set,
    setString,
    setBool,
    setInt,
    clear,
    BRANCH,
    FULL_PREFIX
  };
})();
