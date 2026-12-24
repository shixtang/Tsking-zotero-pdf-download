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

  function getActiveZoteroPane() {
    try {
      if (typeof Zotero !== "undefined" && typeof Zotero.getActiveZoteroPane === "function") {
        const pane = Zotero.getActiveZoteroPane();
        if (pane) return pane;
      }
    } catch (e) {}
    try {
      return getMainWindow()?.ZoteroPane || null;
    } catch (e) {
      return null;
    }
  }

  // Get selected regular items (resolving child attachments/notes to parent items)
  function getSelectedItems() {
    try {
      const pane = getActiveZoteroPane();
      return pane && typeof pane.getSelectedItems === "function" ? (pane.getSelectedItems() || []) : [];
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
        try {
          target = Zotero.Items.get(target.parentItemID);
        } catch (e) {}
      }
      if (target && typeof target.isRegularItem === "function" && target.isRegularItem()) {
        const key = target.id !== undefined && target.id !== null ? `id:${target.id}` : `key:${target.libraryID || ""}:${target.key || ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          result.push(target);
        }
      }
    }
    return result;
  }

  function getItemLibraryID(item) {
    if (!item) return null;
    const candidates = [
      item.libraryID,
      item.library && item.library.libraryID
    ];
    for (const c of candidates) {
      if (c === undefined || c === null || c === "") continue;
      const n = Number(c);
      if (!Number.isNaN(n)) return n;
    }
    return null;
  }

  function getCollectionLibraryID(collection) {
    return getItemLibraryID(collection);
  }

  function getCollectionsView(pane) {
    const candidates = [];
    try {
      if (pane && pane.collectionsView) candidates.push(pane.collectionsView);
    } catch (e) {}
    try {
      const win = getMainWindow();
      if (win && win.ZoteroPane && win.ZoteroPane.collectionsView) candidates.push(win.ZoteroPane.collectionsView);
    } catch (e) {}
    try {
      if (typeof Zotero !== "undefined" && Zotero.getCollectionsView) {
        const cv = Zotero.getCollectionsView();
        if (cv) candidates.push(cv);
      }
    } catch (e) {}
    for (const cv of candidates) {
      if (!cv) continue;
      try {
        if (cv.wrappedJSObject) return cv.wrappedJSObject;
      } catch (e) {}
      return cv;
    }
    return null;
  }

  function normalizeCollectionResult(res) {
    if (!res) return [];
    if (Array.isArray(res)) return res.filter(Boolean);
    if (typeof res === "object" && typeof res[Symbol.iterator] === "function") {
      try {
        return Array.from(res).filter(Boolean);
      } catch (e) {}
    }
    if (typeof res === "object") return [res];
    return [];
  }

  function dedupeCollections(list) {
    const out = [];
    const seen = new Set();
    for (const col of list || []) {
      if (!col) continue;
      const key = `${getCollectionLibraryID(col) ?? ""}:${col.id ?? ""}:${col.key || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(col);
    }
    return out;
  }

  // Zotero 10: plural getSelectedCollections() is authoritative.
  // Check pane first, then collectionsView; only use legacy singular fallback
  // when no plural API exists at all. Never pick an arbitrary collection.
  function getSelectedCollections() {
    const pane = getActiveZoteroPane();
    const collectionsView = getCollectionsView(pane);
    const targets = [pane, collectionsView].filter(Boolean);
    let pluralAvailable = false;

    for (const target of targets) {
      if (typeof target.getSelectedCollections !== "function") continue;
      pluralAvailable = true;
      try {
        const list = dedupeCollections(normalizeCollectionResult(target.getSelectedCollections()));
        if (list.length > 0) return list;
      } catch (e) {}
    }

    if (pluralAvailable) return [];

    // Legacy Zotero 7-9 singular fallback (may be removed/throwing on Zotero 10)
    for (const target of targets) {
      if (typeof target.getSelectedCollection !== "function") continue;
      try {
        const list = dedupeCollections(normalizeCollectionResult(target.getSelectedCollection()));
        if (list.length > 0) return list;
      } catch (e) {}
    }
    return [];
  }

  // Backward-compatible singular accessor: returns the collection only when
  // exactly one collection is selected (never an arbitrary first item).
  function getSelectedCollection() {
    const list = getSelectedCollections();
    return list.length === 1 ? list[0] : null;
  }

  function getCollectionIdsInScope(collection) {
    const ids = new Set();
    const seen = new Set();
    function walk(col) {
      if (!col || seen.has(col.id)) return;
      seen.add(col.id);
      ids.add(col.id);
      try {
        const children = typeof col.getChildCollections === "function" ? (col.getChildCollections(false) || []) : [];
        for (const child of children) walk(child);
      } catch (e) {}
    }
    walk(collection);
    return ids;
  }

  function isItemInCollection(item, collection) {
    if (!item || !collection) return false;
    try {
      if (typeof item.getCollections !== "function") return true;
      const itemCols = item.getCollections() || [];
      if (itemCols.includes(collection.id)) return true;
      const scopeIds = getCollectionIdsInScope(collection);
      for (const id of itemCols) {
        if (scopeIds.has(id)) return true;
      }
      return false;
    } catch (e) {
      return true;
    }
  }

  function buildSelectionState() {
    const collectionsRaw = getSelectedCollections();
    const allRegularItems = getRegularItems();
    const collections = collectionsRaw.map((col) => ({
      id: col.id,
      key: col.key || String(col.id || ""),
      name: col.name || "",
      libraryID: getCollectionLibraryID(col),
      raw: col
    }));

    let mode = "library";
    let collection = null;
    let items = [];
    let libraryID = null;

    if (collections.length > 1) {
      mode = "collections";
      const libs = new Set(collections.map((c) => c.libraryID));
      libraryID = libs.size === 1 ? collections[0].libraryID : null;
    } else if (collections.length === 1) {
      collection = collectionsRaw[0];
      const scopedItems = allRegularItems.filter((it) => isItemInCollection(it, collection));
      if (scopedItems.length > 0) {
        // Explicit regular item selection inside the active collection wins
        // over collection scope; stale rows from another collection are ignored.
        mode = "items";
        items = scopedItems;
        libraryID = getCollectionLibraryID(collection) ?? getItemLibraryID(scopedItems[0]);
      } else {
        // Switching collection takes precedence over stale selected rows.
        mode = "collection";
        libraryID = getCollectionLibraryID(collection);
      }
    } else if (allRegularItems.length > 0) {
      mode = "items";
      items = allRegularItems;
      libraryID = getItemLibraryID(allRegularItems[0]);
    }

    return {
      mode,
      collections,
      collectionsRaw,
      collection,
      selectedCollection: collection,
      items,
      regularItems: allRegularItems,
      itemKeys: items.map((it) => it && it.key).filter(Boolean),
      libraryID,
      ambiguous: collections.length > 1
    };
  }

  function getSelectionSignature(state) {
    const st = state || buildSelectionState();
    const colPart = (st.collections || [])
      .map((c) => `${c.libraryID ?? ""}:${c.key || c.id || ""}`)
      .join(",");
    const itemPart = st.mode === "items" ? (st.itemKeys || []).join(",") : "";
    return `${st.mode}|${st.libraryID ?? ""}|${colPart}|${itemPart}`;
  }

  function buildContextFromSelection() {
    const st = buildSelectionState();
    const signature = getSelectionSignature(st);
    if (st.mode === "collections") {
      const collections = st.collections.map((c) => ({
        id: c.id,
        key: c.key,
        name: c.name,
        libraryID: c.libraryID
      }));
      return {
        mode: "collections",
        collections,
        collectionKey: "",
        collectionName: "",
        itemKeys: [],
        itemCount: 0,
        libraryID: st.libraryID,
        label: `已选择 ${collections.length} 个集合`,
        ambiguous: true,
        selectionSignature: signature
      };
    }
    if (st.mode === "collection" && st.collection) {
      const name = typeof st.collection.name === "string" ? st.collection.name : "";
      const key = st.collection.key || String(st.collection.id || "");
      return {
        mode: "collection",
        collections: [{ id: st.collection.id, key, name, libraryID: st.libraryID }],
        collectionKey: key,
        collectionName: name,
        itemKeys: [],
        itemCount: 0,
        libraryID: st.libraryID,
        label: name || "当前集合",
        ambiguous: false,
        selectionSignature: signature
      };
    }
    if (st.mode === "items" && st.items.length > 0) {
      const parentCol = st.collection;
      return {
        mode: "items",
        collections: [],
        collectionKey: parentCol ? (parentCol.key || String(parentCol.id || "")) : "",
        collectionName: parentCol ? (parentCol.name || "") : "",
        itemKeys: st.itemKeys,
        itemCount: st.items.length,
        libraryID: st.libraryID,
        label: `选中 ${st.items.length} 篇文献`,
        ambiguous: false,
        selectionSignature: signature
      };
    }
    return {
      mode: "library",
      collections: [],
      collectionKey: "",
      collectionName: "",
      itemKeys: [],
      itemCount: 0,
      libraryID: null,
      label: "整个资料库",
      ambiguous: false,
      selectionSignature: signature
    };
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

  function scheduleProgressClose(pw, timeoutMs) {
    if (!pw || !(timeoutMs > 0) || typeof pw.startCloseTimer !== "function") return;
    const win = getMainWindow();
    // Zotero 10's ProgressWindow.startCloseTimer() is not wrapped in _deferUntilWindowLoad.
    // Calling it synchronously right after show() attaches setTimeout to transient about:blank,
    // which Gecko clears when progressWindow.xhtml loads. Deferring slightly lets the popup
    // finish loading first so auto-close works reliably while preserving hover-pause & click-close.
    if (win && typeof win.setTimeout === "function") {
      const loadWait = Math.min(500, Math.max(150, Math.floor(timeoutMs / 4)));
      win.setTimeout(() => {
        try {
          pw.startCloseTimer(timeoutMs);
        } catch (e) {}
      }, loadWait);
    } else {
      try {
        pw.startCloseTimer(timeoutMs);
      } catch (e) {}
    }
  }

  function showProgressWindow(timeoutMs, headline, description) {
    try {
      const pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline(headline);
      addDescriptionLines(pw, description);
      pw.show();
      if (timeoutMs > 0) scheduleProgressClose(pw, timeoutMs);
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
          if (timeoutMs > 0) scheduleProgressClose(donePw, timeoutMs);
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

  // Check if item already has a main PDF attachment (supplementary PDFs do not count)
  async function hasPDF(item) {
    try {
      const isSiAttachment = (att) => {
        if (!att) return false;
        try {
          if (typeof InstPDF_Supplementary !== "undefined" && InstPDF_Supplementary && typeof InstPDF_Supplementary.isSupplementaryAttachment === "function") {
            return Boolean(InstPDF_Supplementary.isSupplementaryAttachment(att));
          }
        } catch (e) {}
        try {
          const tags = typeof att.getTags === "function" ? att.getTags() : [];
          for (const t of tags || []) {
            const tag = String(typeof t === "string" ? t : (t && t.tag) || "").toLowerCase();
            if (tag === "instpdf-si" || tag === "instpdf-supplementary") return true;
          }
          if (typeof att.getField === "function") {
            const extra = String(att.getField("extra") || "");
            const title = String(att.getField("title") || "");
            if (extra.includes("InstPDF-SI: 1") || extra.toLowerCase().includes("instpdf-si")) return true;
            if (title.toLowerCase().startsWith("[si]")) return true;
          }
        } catch (e) {}
        return false;
      };

      const attachments = item.getAttachments ? item.getAttachments() : [];
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && !att.deleted && att.attachmentContentType === "application/pdf" && !isSiAttachment(att)) {
          return true;
        }
      }
      if (typeof item.getBestAttachment === "function") {
        const best = await item.getBestAttachment();
        return Boolean(
          best &&
          !best.deleted &&
          best.attachmentContentType === "application/pdf" &&
          !isSiAttachment(best)
        );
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

  async function writeBlobToFile(blob, filePath) {
    if (!blob) throw new Error("Empty blob");
    if (typeof blob.arrayBuffer === "function") {
      const buf = await blob.arrayBuffer();
      await writeBinaryFile(filePath, buf);
      return;
    }
    if (typeof Zotero !== "undefined" && Zotero.File && typeof Zotero.File.putContentsAsync === "function") {
      await Zotero.File.putContentsAsync(filePath, blob);
      return;
    }
    throw new Error("Unsupported blob payload");
  }

  function getPlainFirefoxUserAgent() {
    try {
      if (
        typeof Zotero !== "undefined" &&
        Zotero.VersionHeader &&
        typeof Zotero.VersionHeader.getPlainFirefoxUA === "function"
      ) {
        const ua = Zotero.VersionHeader.getPlainFirefoxUA();
        if (ua) return ua;
      }
    } catch (e) {}
    try {
      const ua = Cc["@mozilla.org/network/protocol;1?name=http"]
        .getService(Ci.nsIHttpProtocolHandler).userAgent;
      if (ua) {
        let plain = String(ua).replace(/\s*Zotero\/\S+/gi, "").trim();
        if (!/\bFirefox\//.test(plain)) {
          const rv = plain.match(/rv:(\d+)/)?.[1] || "128";
          plain += ` Firefox/${rv}.0`;
        }
        return plain;
      }
    } catch (e) {}
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
  }

  function registerPlainUAHost(host) {
    if (!host) return;
    try {
      const clean = String(host).trim().toLowerCase();
      if (!clean) return;
      if (
        typeof Zotero !== "undefined" &&
        Zotero.VersionHeader &&
        typeof Zotero.VersionHeader.registerPlainUAHost === "function"
      ) {
        Zotero.VersionHeader.registerPlainUAHost(clean);
      }
    } catch (e) {}
  }

  async function isPdfFile(filePath) {
    try {
      const size = await getFileSize(filePath);
      if (size < 16) return false;

      const io = getIOUtils();
      if (io && typeof io.read === "function") {
        const bytes = await io.read(filePath, { maxBytes: 5 });
        const hasHeader =
          bytes &&
          bytes.length >= 5 &&
          bytes[0] === 0x25 && // %
          bytes[1] === 0x50 && // P
          bytes[2] === 0x44 && // D
          bytes[3] === 0x46 && // F
          bytes[4] === 0x2d;   // -
        if (!hasHeader) return false;

        // Verify %%EOF trailer in last 2 KB to reject truncated/corrupted downloads
        const tailLen = Math.min(size, 2048);
        const tailOffset = Math.max(0, size - tailLen);
        const tailBytes = await io.read(filePath, { offset: tailOffset, maxBytes: tailLen });
        const tailText = decodeLatin1(tailBytes);
        return tailText.includes("%%EOF");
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

  // Decode bytes safely as latin1 for PDF structural dictionary parsing
  function decodeLatin1(bytes) {
    if (!bytes || !bytes.length) return "";
    if (typeof TextDecoder === "function") {
      return new TextDecoder("latin1").decode(bytes);
    }
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 8192) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
    }
    return chunks.join("");
  }

  // Parse authoritative visible PDF page count from a latin1-decoded PDF buffer slice
  function parsePdfPageCountFromText(text, allowLooseFallback = false) {
    if (!text) return 0;

    const findObjBody = (objNum, genNum) => {
      const re = new RegExp(`(?:^|[\\r\\n\\s])${objNum}\\s+${genNum}\\s+obj\\b([\\s\\S]{0,16384}?)endobj`, "g");
      let lastBody = null;
      let m;
      while ((m = re.exec(text)) !== null) {
        lastBody = m[1];
      }
      return lastBody;
    };

    // Priority 1: Authoritative PDF page tree via LAST /Root reference (handles incremental updates & ignores orphaned /Pages)
    const rootRegex = /\/Root\s+(\d+)\s+(\d+)\s+R\b/g;
    const rootRefs = [];
    let rm;
    while ((rm = rootRegex.exec(text)) !== null) {
      rootRefs.push([rm[1], rm[2]]);
    }
    for (let i = rootRefs.length - 1; i >= 0; i--) {
      const [rootNum, rootGen] = rootRefs[i];
      const catalog = findObjBody(rootNum, rootGen);
      if (!catalog) continue;
      const pagesRef = catalog.match(/\/Pages\s+(\d+)\s+(\d+)\s+R\b/);
      if (!pagesRef) continue;
      const pagesObj = findObjBody(pagesRef[1], pagesRef[2]);
      if (!pagesObj) continue;
      const countMatch = pagesObj.match(/\/Count\s+(\d+)\b/);
      if (countMatch) {
        const n = parseInt(countMatch[1], 10);
        if (!Number.isNaN(n) && n > 0) return n;
      }
    }

    // Priority 2: Linearized PDF header /N <totalPages>
    const linMatch = text.slice(0, 4096).match(/\/Linearized\b[\s\S]{0,300}?\/N\s+(\d+)\b/);
    if (linMatch) {
      const n = parseInt(linMatch[1], 10);
      if (!Number.isNaN(n) && n > 0) return n;
    }

    if (!allowLooseFallback) return 0;

    // Priority 3: Fallback scan when no /Root trailer exists (minimal/synthetic PDFs)
    let maxCount = 0;
    const pagesAfterRegex = /\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/g;
    let m;
    while ((m = pagesAfterRegex.exec(text)) !== null) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n) && n > maxCount) maxCount = n;
    }
    const pagesBeforeRegex = /\/Count\s+(\d+)[\s\S]{0,200}?\/Type\s*\/Pages\b/g;
    while ((m = pagesBeforeRegex.exec(text)) !== null) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n) && n > maxCount) maxCount = n;
    }
    if (maxCount > 0) return maxCount;

    const pageMatches = text.match(/\/Type\s*\/Page(?!s)\b/g);
    return pageMatches ? pageMatches.length : 0;
  }

  // Determine authoritative visible PDF page count by tracing /Root -> /Pages -> /Count.
  // Uses fast bounded head+tail reads (never decodes 25 MB on the main thread) so UI stays responsive.
  async function estimatePdfPageCount(filePath) {
    try {
      const io = getIOUtils();
      if (!io || typeof io.read !== "function") return 0;

      const size = await getFileSize(filePath);
      if (size < 16) return 0;

      // Small PDFs (<= 512 KB): single fast read
      if (size <= 512 * 1024) {
        const bytes = await io.read(filePath);
        return parsePdfPageCountFromText(decodeLatin1(bytes), true);
      }

      // Fast path for multi-MB PDFs: head 128 KB + tail 256 KB (covers trailer, /Root, /Catalog, /Pages in <2ms)
      const fastHead = await io.read(filePath, { maxBytes: 128 * 1024 });
      const fastTailLen = Math.min(size, 256 * 1024);
      const fastTail = await io.read(filePath, {
        offset: Math.max(0, size - fastTailLen),
        maxBytes: fastTailLen
      });
      const fastCount = parsePdfPageCountFromText(
        decodeLatin1(fastHead) + "\n" + decodeLatin1(fastTail),
        false
      );
      if (fastCount > 0) return fastCount;

      // Bounded fallback (max 1 MB head + 2 MB tail, never monolithic 25 MB main-thread regex scan)
      const headLen = Math.min(size, 1024 * 1024);
      const tailLen = Math.min(size, 2 * 1024 * 1024);
      const headBytes = await io.read(filePath, { maxBytes: headLen });
      const tailBytes = await io.read(filePath, {
        offset: Math.max(0, size - tailLen),
        maxBytes: tailLen
      });
      return parsePdfPageCountFromText(
        decodeLatin1(headBytes) + "\n" + decodeLatin1(tailBytes),
        true
      );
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
      // Zotero otherwise retries HTTP 429 and 5xx beyond the request timeout.
      errorDelayMax: 0, noRetryOnThrottle: true,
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
    getActiveZoteroPane,
    getSelectedItems,
    getRegularItems,
    getSelectedCollections,
    getSelectedCollection,
    getItemLibraryID,
    getCollectionLibraryID,
    isItemInCollection,
    buildSelectionState,
    buildContextFromSelection,
    getSelectionSignature,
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
    writeBlobToFile,
    getPlainFirefoxUserAgent,
    registerPlainUAHost,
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
