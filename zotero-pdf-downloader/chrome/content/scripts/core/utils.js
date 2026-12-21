"use strict";
var InstPDF_Utils = (() => {
  const LOG_PREFIX = "[InstPDF] ";

  function getMainWindow() {
    try {
      if (typeof Zotero !== "undefined" && typeof Zotero.getMainWindow === "function") {
        const win = Zotero.getMainWindow();
        if (win) return win;
      }
    } catch (e) {}
    try {
      return Services.wm.getMostRecentWindow("navigator:browser");
    } catch (e) {
      return null;
    }
  }

  function getZoteroMajorVersion() {
    try {
      const ver = String((typeof Zotero !== "undefined" && Zotero.version) || "7");
      const m = ver.match(/^(\d+)/);
      return m ? parseInt(m[1], 10) : 7;
    } catch (e) {
      return 7;
    }
  }

  function getIOUtils() {
    if (typeof IOUtils !== "undefined" && IOUtils) return IOUtils;
    return getMainWindow()?.IOUtils || null;
  }

  function getPathUtils() {
    if (typeof PathUtils !== "undefined" && PathUtils) return PathUtils;
    return getMainWindow()?.PathUtils || null;
  }

  function getChromeUtils() {
    if (typeof ChromeUtils !== "undefined" && ChromeUtils) return ChromeUtils;
    return getMainWindow()?.ChromeUtils || null;
  }

  function debug(msg) {
    try {
      let debugMode = false;
      if (typeof InstPDF_Prefs !== "undefined") {
        debugMode = InstPDF_Prefs.getBool("debug", false);
      } else {
        debugMode = Services.prefs.getBoolPref("extensions.zotero.instpdf.debug", false);
      }
      if (debugMode) {
        Zotero.debug(LOG_PREFIX + msg);
      }
    } catch (e) {}
  }

  function log(msg) {
    try {
      Zotero.debug(LOG_PREFIX + msg);
    } catch (e) {}
    try {
      const win = getMainWindow();
      if (win && win.console) win.console.log(LOG_PREFIX + msg);
    } catch (e) {}
  }

  // Native async sleep — replaces removed Bluebird Zotero.Promise.delay in Zotero 8–10
  function sleep(ms) {
    const delay = Math.max(0, Number(ms) || 0);
    if (delay === 0) return Promise.resolve();
    const win = getMainWindow();
    if (win && typeof win.setTimeout === "function") {
      return new Promise((resolve) => win.setTimeout(resolve, delay));
    }
    if (typeof setTimeout === "function") {
      return new Promise((resolve) => setTimeout(resolve, delay));
    }
    return new Promise((resolve) => {
      try {
        const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
        timer.initWithCallback({ notify: resolve }, delay, Ci.nsITimer.TYPE_ONE_SHOT);
      } catch (e) {
        resolve();
      }
    });
  }

  // Get selected regular items (resolving child attachments/notes to parent items)
  function getSelectedItems() {
    try {
      const pane = Zotero.getActiveZoteroPane();
      return pane ? pane.getSelectedItems() : [];
    } catch (e) {
      return [];
    }
  }

  function getRegularItems(inputItems) {
    const items = Array.isArray(inputItems) && inputItems.length > 0
      ? inputItems
      : getSelectedItems();
    const result = [];
    const seen = new Set();
    for (const item of items) {
      if (!item) continue;
      let target = item;
      if (typeof target.isRegularItem === "function" && !target.isRegularItem() && target.parentItemID) {
        target = Zotero.Items.get(target.parentItemID);
      }
      if (target && typeof target.isRegularItem === "function" && target.isRegularItem() && !seen.has(target.id)) {
        seen.add(target.id);
        result.push(target);
      }
    }
    return result;
  }

  function getSelectedCollection() {
    try {
      const pane = Zotero.getActiveZoteroPane?.() || getMainWindow()?.ZoteroPane;
      return pane?.getSelectedCollection?.() || null;
    } catch (e) {
      return null;
    }
  }

  function getCollectionItems(collection, recursive) {
    const items = [];
    const seen = new Set();

    function collect(col) {
      if (!col) return;
      const children = col.getChildItems(false) || [];
      for (const child of children) {
        if (child && typeof child.isRegularItem === "function" && child.isRegularItem() && !seen.has(child.id)) {
          seen.add(child.id);
          items.push(child);
        }
      }
      if (recursive) {
        const subCollections = col.getChildCollections(false) || [];
        for (const sub of subCollections) {
          collect(sub);
        }
      }
    }

    collect(collection);
    return items;
  }

  // Progress window icon compatible across Zotero 7–10 (no deleted chrome://zotero/skin/tick.png)
  function getProgressIcon(kind = "pdf") {
    if (getZoteroMajorVersion() >= 8) {
      if (kind === "article") return "journalArticle";
      return "attachmentPDF";
    }
    return "chrome://instpdf/content/icons/icon.png";
  }

  function createItemProgress(pw, text, kind = "pdf") {
    try {
      return new pw.ItemProgress(getProgressIcon(kind), text);
    } catch (e) {
      try {
        return new pw.ItemProgress(null, text);
      } catch (e2) {
        return null;
      }
    }
  }

  function addDescriptionLines(pw, text) {
    if (!pw || !text) return;
    const lines = String(text).split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines) {
      try {
        pw.addDescription(line);
      } catch (e) {}
    }
  }

  function showProgressWindow(timeoutMs, headline, description) {
    try {
      const pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline(headline);
      addDescriptionLines(pw, description);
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
      progressItem = createItemProgress(pw, "准备中...", "pdf");
      pw.show();
    } catch (e) {
      log("createProgressTracker error: " + e);
    }

    return {
      update(text, percent) {
        try {
          if (progressItem) {
            progressItem.setText(text);
            if (percent != null) {
              progressItem.setProgress(Math.min(100, Math.max(0, Math.round(percent))));
            }
          }
        } catch (e) {}
      },
      done(text, timeoutMs = 5000) {
        try {
          if (pw) pw.close();
        } catch (e) {}
        pw = null;
        progressItem = null;

        try {
          const lines = String(text || "完成").split(/\r?\n/).filter((l) => l.trim().length > 0);
          const firstLine = lines[0] || "完成";
          const extraLines = lines.slice(1);

          const donePw = new Zotero.ProgressWindow({ closeOnClick: true });
          donePw.changeHeadline(headline);
          const doneItem = createItemProgress(donePw, firstLine, "pdf");
          if (doneItem && typeof doneItem.setProgress === "function") {
            doneItem.setProgress(100);
          }
          for (const line of extraLines) {
            try {
              donePw.addDescription(line);
            } catch (e) {}
          }
          donePw.show();
          if (timeoutMs > 0) donePw.startCloseTimer(timeoutMs);
        } catch (e) {
          log("ProgressWindow done error: " + e);
        }
      },
      close() {
        try {
          if (pw) pw.close();
        } catch (e) {}
        pw = null;
        progressItem = null;
      }
    };
  }

  // Async attachment path resolution (Zotero 7–10 standard)
  async function getAttachmentFilePath(att) {
    if (!att) return null;
    try {
      if (typeof att.getFilePathAsync === "function") {
        return await att.getFilePathAsync();
      }
      if (typeof att.getFilePath === "function") {
        return att.getFilePath();
      }
    } catch (e) {}
    return null;
  }

  // Check if item already has PDF attachment
  async function hasPDF(item) {
    try {
      const attachments = item.getAttachments ? item.getAttachments() : [];
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted && att.attachmentContentType === "application/pdf") {
          return true;
        }
      }
      if (typeof item.getBestAttachment === "function") {
        const best = await item.getBestAttachment();
        return Boolean(best && !best.deleted && best.attachmentContentType === "application/pdf");
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  // Check if item already has XML attachment
  async function hasXML(item) {
    try {
      const attachments = item.getAttachments ? item.getAttachments() : [];
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted) {
          const ct = att.attachmentContentType || "";
          if (ct === "application/xml" || ct === "text/xml") {
            return true;
          }
          const path = (await getAttachmentFilePath(att)) || "";
          if (path.toLowerCase().endsWith(".xml")) {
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
      const attachments = item.getAttachments ? item.getAttachments() : [];
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted) {
          const ct = att.attachmentContentType || "";
          if (ct === "text/markdown" || ct === "text/x-markdown") {
            return true;
          }
          const path = (await getAttachmentFilePath(att)) || "";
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
      const attachments = item.getAttachments ? item.getAttachments() : [];
      const io = getIOUtils();
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted) {
          const ct = att.attachmentContentType || "";
          const path = await getAttachmentFilePath(att);
          if (!path) continue;
          if (ct === "application/xml" || ct === "text/xml" || path.toLowerCase().endsWith(".xml")) {
            let content = null;
            if (io && typeof io.readUTF8 === "function") {
              try {
                content = await io.readUTF8(path);
              } catch (e) {}
            }
            if (!content && Zotero.File && typeof Zotero.File.getContentsAsync === "function") {
              content = await Zotero.File.getContentsAsync(path);
            }
            if (content && content.length > 100) {
              return content;
            }
          }
        }
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // ===== Modern Async File I/O Helpers (IOUtils + PathUtils, Zotero 7–10) =====

  function makeTempFilePath(filename) {
    const tempDir = Zotero.getTempDirectory();
    const pu = getPathUtils();
    if (pu && typeof pu.join === "function") {
      return pu.join(tempDir.path, filename);
    }
    const clone = tempDir.clone();
    clone.append(filename);
    return clone.path;
  }

  async function writeBinaryFile(filePath, data) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const io = getIOUtils();
    if (io && typeof io.write === "function") {
      await io.write(filePath, bytes);
      return;
    }
    // Fallback for environments without IOUtils
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(filePath);
    const os = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(Ci.nsIFileOutputStream);
    os.init(file, 0x02 | 0x08 | 0x20, 0o644, 0);
    const binStream = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(Ci.nsIBinaryOutputStream);
    binStream.setOutputStream(os);
    binStream.writeByteArray(bytes, bytes.byteLength);
    binStream.close();
    os.close();
  }

  async function writeTextFile(filePath, text) {
    const io = getIOUtils();
    if (io && typeof io.writeUTF8 === "function") {
      await io.writeUTF8(filePath, String(text ?? ""));
      return;
    }
    if (Zotero.File && typeof Zotero.File.putContentsAsync === "function") {
      await Zotero.File.putContentsAsync(filePath, String(text ?? ""));
      return;
    }
    const enc = new TextEncoder();
    await writeBinaryFile(filePath, enc.encode(String(text ?? "")));
  }

  async function getFileSize(filePath) {
    try {
      const io = getIOUtils();
      if (io && typeof io.stat === "function") {
        const info = await io.stat(filePath);
        return info ? Number(info.size) || 0 : 0;
      }
      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(filePath);
      return file.exists() ? file.fileSize : 0;
    } catch (e) {
      return 0;
    }
  }

  async function isPdfFile(filePath) {
    try {
      const size = await getFileSize(filePath);
      if (size < 5) return false;

      const io = getIOUtils();
      if (io && typeof io.read === "function") {
        const bytes = await io.read(filePath, { maxBytes: 5 });
        return (
          bytes &&
          bytes.length >= 5 &&
          bytes[0] === 0x25 && // %
          bytes[1] === 0x50 && // P
          bytes[2] === 0x44 && // D
          bytes[3] === 0x46 && // F
          bytes[4] === 0x2d    // -
        );
      }

      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(filePath);
      const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
      stream.init(file, 0x01, 0, 0);
      const binStream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      binStream.setInputStream(stream);
      const header = binStream.readBytes(5);
      binStream.close();
      stream.close();
      return header === "%PDF-";
    } catch (e) {
      return false;
    }
  }

  // Estimate PDF page count from raw bytes (distinguishes 1-page publisher previews from real PDFs)
  async function estimatePdfPageCount(filePath) {
    try {
      const io = getIOUtils();
      let bytes = null;
      if (io && typeof io.read === "function") {
        bytes = await io.read(filePath, { maxBytes: 512 * 1024 });
      }
      if (!bytes || bytes.length < 16) return 0;

      let text = "";
      if (typeof TextDecoder === "function") {
        text = new TextDecoder("latin1").decode(bytes);
      } else {
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192) {
          chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
        }
        text = chunks.join("");
      }

      // Check /Count N inside /Type /Pages dictionary first (works even for compressed streams)
      let maxCount = 0;
      const pagesDictRegex = /\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/g;
      let m;
      while ((m = pagesDictRegex.exec(text)) !== null) {
        const n = parseInt(m[1], 10);
        if (!Number.isNaN(n) && n > maxCount) maxCount = n;
      }
      if (maxCount > 0) return maxCount;

      // Fallback: count individual /Type /Page objects (excluding /Pages)
      const pageMatches = text.match(/\/Type\s*\/Page(?!s)\b/g);
      return pageMatches ? pageMatches.length : 0;
    } catch (e) {
      return 0;
    }
  }

  async function removeFileQuietly(filePath) {
    if (!filePath) return;
    try {
      const io = getIOUtils();
      if (io && typeof io.remove === "function") {
        await io.remove(filePath, { ignoreAbsent: true });
        return;
      }
      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(filePath);
      if (file.exists()) file.remove(false);
    } catch (e) {}
  }

  async function copyFileToDir(srcPath, baseDir, subDir, filename) {
    const io = getIOUtils();
    const pu = getPathUtils();

    if (io && pu && typeof io.makeDirectory === "function" && typeof io.copy === "function") {
      const targetDir = pu.join(baseDir, subDir);
      await io.makeDirectory(targetDir, { createAncestors: true, ignoreExisting: true });
      const destPath = pu.join(targetDir, filename);
      await io.remove(destPath, { ignoreAbsent: true });
      await io.copy(srcPath, destPath);
      return destPath;
    }

    // Fallback via nsIFile
    const srcFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    srcFile.initWithPath(srcPath);
    const targetDir = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    targetDir.initWithPath(baseDir);
    targetDir.append(subDir);
    if (!targetDir.exists()) {
      targetDir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
    }
    const destFile = targetDir.clone();
    destFile.append(filename);
    if (destFile.exists()) destFile.remove(false);
    srcFile.copyTo(targetDir, filename);
    return destFile.path;
  }

  // Native folder picker (Zotero 7–10 filePicker.mjs with nsIFilePicker fallback)
  async function pickDirectory(win, title = "选择输出目录") {
    const targetWin = win || getMainWindow();
    const cu = getChromeUtils();
    if (cu && typeof cu.importESModule === "function") {
      try {
        const { FilePicker } = cu.importESModule("chrome://zotero/content/modules/filePicker.mjs");
        const fp = new FilePicker();
        fp.init(targetWin, title, fp.modeGetFolder);
        const rv = await fp.show();
        if (rv === fp.returnOK && fp.file) {
          return typeof fp.file === "string" ? fp.file : fp.file.path || null;
        }
        return null;
      } catch (e) {
        debug("filePicker.mjs failed, falling back to nsIFilePicker: " + e);
      }
    }

    try {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(targetWin, title, Ci.nsIFilePicker.modeGetFolder);
      return await new Promise((resolve) => {
        fp.open((rv) => {
          if (rv === Ci.nsIFilePicker.returnOK && fp.file) {
            resolve(fp.file.path);
          } else {
            resolve(null);
          }
        });
      });
    } catch (e) {
      log("pickDirectory error: " + e);
      return null;
    }
  }

  // HTTP JSON request using Zotero.HTTP.request (respects Zotero proxy/SSL across Zotero 7–10)
  async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = 15000) {
    const resp = await Zotero.HTTP.request("GET", url, {
      headers: {
        Accept: "application/json",
        ...headers
      },
      timeout: timeoutMs,
      responseType: "text"
    });
    if (resp.status < 200 || resp.status >= 300) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return JSON.parse(resp.responseText || "{}");
  }

  // Legacy fetch wrapper preserved for backward compatibility
  async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
    const win = getMainWindow();
    const fetchFn = typeof fetch === "function" ? fetch : win?.fetch?.bind(win);
    const AbortCtrl = typeof AbortController === "function" ? AbortController : win?.AbortController;
    const setTimer = typeof setTimeout === "function" ? setTimeout : win?.setTimeout?.bind(win);
    const clearTimer = typeof clearTimeout === "function" ? clearTimeout : win?.clearTimeout?.bind(win);

    if (!fetchFn || !AbortCtrl || !setTimer) {
      // Fallback to Zotero.HTTP.request
      const resp = await Zotero.HTTP.request(options.method || "GET", url, {
        headers: options.headers,
        timeout: timeoutMs,
        responseType: "text"
      });
      return {
        ok: resp.status >= 200 && resp.status < 300,
        status: resp.status,
        json: async () => JSON.parse(resp.responseText || "{}"),
        text: async () => resp.responseText || ""
      };
    }

    const controller = new AbortCtrl();
    const timeoutId = setTimer(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(url, {
        ...options,
        signal: controller.signal
      });
    } finally {
      if (clearTimer) clearTimer(timeoutId);
    }
  }

  return {
    debug,
    log,
    sleep,
    getMainWindow,
    getZoteroMajorVersion,
    getIOUtils,
    getPathUtils,
    getSelectedItems,
    getRegularItems,
    getSelectedCollection,
    getCollectionItems,
    showProgressWindow,
    createProgressTracker,
    getAttachmentFilePath,
    hasPDF,
    hasXML,
    hasMarkdown,
    getExistingXmlContent,
    makeTempFilePath,
    writeBinaryFile,
    writeTextFile,
    getFileSize,
    isPdfFile,
    estimatePdfPageCount,
    removeFileQuietly,
    copyFileToDir,
    pickDirectory,
    fetchJsonWithTimeout,
    fetchWithTimeout
  };
})();
