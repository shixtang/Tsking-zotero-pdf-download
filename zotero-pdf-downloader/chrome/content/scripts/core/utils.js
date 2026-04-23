"use strict";
var InstPDF_Utils = (() => {
  const LOG_PREFIX = "[InstPDF] ";

  function debug(msg) {
    try {
      const debugMode = Services.prefs.getBoolPref("extensions.zotero.instpdf.debug", false);
      if (debugMode) {
        Zotero.debug(LOG_PREFIX + msg);
      }
    } catch (e) {}
  }

  function log(msg) {
    Zotero.debug(LOG_PREFIX + msg);
    try {
      const win = Zotero.getMainWindow();
      if (win && win.console) win.console.warn(LOG_PREFIX + msg);
    } catch (e) {}
  }

  // Get selected regular items (no child attachments)
  function getSelectedItems() {
    try {
      return Zotero.getActiveZoteroPane().getSelectedItems();
    } catch (e) {
      return [];
    }
  }

  function getRegularItems() {
    const items = getSelectedItems();
    const result = [];
    const seen = new Set();
    for (const item of items) {
      let target = item;
      if (!target.isRegularItem() && target.parentItemID) {
        target = Zotero.Items.get(target.parentItemID);
      }
      if (target && target.isRegularItem() && !seen.has(target.id)) {
        seen.add(target.id);
        result.push(target);
      }
    }
    return result;
  }

  function getSelectedCollection() {
    try {
      const pane = Zotero.getMainWindow()?.ZoteroPane;
      return pane?.getSelectedCollection();
    } catch (e) {
      return null;
    }
  }

  function getCollectionItems(collection, recursive) {
    const items = [];
    if (!collection) return items;

    const children = collection.getChildItems(false) || [];
    for (const child of children) {
      if (child.isRegularItem()) {
        items.push(child);
      }
    }

    if (recursive) {
      const subCollections = collection.getChildCollections(false) || [];
      for (const sub of subCollections) {
        items.push(...getCollectionItems(sub, true));
      }
    }

    return items;
  }

  // Progress window helpers
  function showProgressWindow(timeoutMs, headline, description) {
    try {
      const pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline(headline);
      pw.addDescription(description);
      pw.show();
      if (timeoutMs > 0) pw.startCloseTimer(timeoutMs);
      return pw;
    } catch (e) {
      log("ProgressWindow error: " + e);
      return null;
    }
  }

  function createProgressTracker(headline) {
    let pw = null;
    let progressItem = null;
    try {
      pw = new Zotero.ProgressWindow({ closeOnClick: false });
      pw.changeHeadline(headline);
      progressItem = new pw.ItemProgress("chrome://zotero/skin/tick.png", "准备中...");
      pw.show();
    } catch (e) {
      log("createProgressTracker error: " + e);
    }

    return {
      update(text, percent) {
        try {
          if (progressItem) {
            progressItem.setText(text);
            if (percent != null) progressItem.setProgress(Math.min(100, Math.max(0, percent)));
          }
        } catch (e) {}
      },
      done(text, timeoutMs = 5000) {
        try {
          if (pw) pw.close();
        } catch (e) {}
        try {
          const donePw = new Zotero.ProgressWindow({ closeOnClick: true });
          donePw.changeHeadline(headline);
          new donePw.ItemProgress("chrome://zotero/skin/tick.png", text).setProgress(100);
          donePw.show();
          if (timeoutMs > 0) donePw.startCloseTimer(timeoutMs);
        } catch (e) {}
      },
      close() {
        try { if (pw) pw.close(); } catch (e) {}
      }
    };
  }

  // Check if item already has PDF attachment
  async function hasPDF(item) {
    try {
      const best = await item.getBestAttachment();
      return best && best.attachmentContentType === "application/pdf";
    } catch (e) {
      return false;
    }
  }

  // Check if item already has XML attachment
  async function hasXML(item) {
    try {
      const attachments = item.getAttachments();
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att) {
          const ct = att.attachmentContentType || "";
          if (ct === "application/xml" || ct === "text/xml") {
            return true;
          }
        }
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  // Check if item already has Markdown attachment
  async function hasMarkdown(item) {
    try {
      const attachments = item.getAttachments();
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att) {
          const ct = att.attachmentContentType || "";
          if (ct === "text/markdown" || ct === "text/x-markdown") {
            return true;
          }
          const path = att.getFilePath() || "";
          if (path.toLowerCase().endsWith(".md")) {
            return true;
          }
        }
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  // Get existing XML attachment content for reuse in XML->MD conversion
  async function getExistingXmlContent(item) {
    try {
      const attachments = item.getAttachments();
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att) {
          const ct = att.attachmentContentType || "";
          if (ct === "application/xml" || ct === "text/xml") {
            const path = att.getFilePath();
            if (path) {
              const content = await Zotero.File.getContentsAsync(path);
              if (content && content.length > 100) {
                return content;
              }
            }
          }
        }
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // HTTP fetch with timeout
  async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    debug,
    log,
    getSelectedItems,
    getRegularItems,
    getSelectedCollection,
    getCollectionItems,
    showProgressWindow,
    createProgressTracker,
    hasPDF,
    hasXML,
    hasMarkdown,
    getExistingXmlContent,
    fetchWithTimeout
  };
})();
