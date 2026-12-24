"use strict";
var InstPDF_Menu = (() => {
  // Window loading can run before async startup finishes. Never treat
  // "not registered yet" as permission to insert the legacy XUL menus.
  let _menuMode = "pending";
  let _registeredMenuIDs = [];
  const _windowElements = new WeakMap();
  let _aiPanelWindow = null;
  let _downloadCenterWindow = null;

  async function handleItemDownload(event, context) {
    try {
      const items = context && Array.isArray(context.items) && context.items.length > 0
        ? InstPDF_Utils.getRegularItems(context.items)
        : InstPDF_Utils.getRegularItems();
      if (!items.length) {
        InstPDF_Utils.showProgressWindow(3000, "机构批量下载", "请先选择文献条目！");
        return;
      }
      const keys = items.map((it) => it && it.key).filter(Boolean);
      if (!keys.length) {
        InstPDF_Utils.showProgressWindow(3000, "机构批量下载", "所选条目缺少可用 key，无法创建任务。");
        return;
      }
      const firstLib = items.find((it) => it && it.libraryID !== undefined && it.libraryID !== null)?.libraryID;
      if (InstPDF_JobManager && typeof InstPDF_JobManager.startDownloadJob === "function") {
        const res = await InstPDF_JobManager.startDownloadJob({
          itemKeys: keys,
          mode: "auto",
          interactiveMode: "full",
          silentProgress: true,
          libraryID: firstLib,
          label: `所选 ${items.length} 篇文献`,
          source: "menu"
        });
        if (!res || !res.ok) {
          InstPDF_Utils.showProgressWindow(3000, "机构批量下载", (res && res.error) || "启动下载任务失败");
          return;
        }
        openDownloadCenter({ jobId: res.jobId });
      } else {
        await InstPDF_Core.downloadSelected({ items });
      }
    } catch (e) {
      InstPDF_Utils.log("Item menu command error: " + e);
    }
  }

  function normalizeCollectionList(context) {
    if (!context) return [];
    if (Array.isArray(context.collections) && context.collections.length > 0) {
      return context.collections.filter(Boolean);
    }
    if (context.collections && !Array.isArray(context.collections) && typeof context.collections === "object") {
      return [context.collections];
    }
    if (context.collection) {
      return Array.isArray(context.collection) ? context.collection.filter(Boolean) : [context.collection];
    }
    return [];
  }

  function makeContextFromCollections(rawCollections) {
    const seen = new Set();
    const list = [];
    for (const col of rawCollections || []) {
      if (!col) continue;
      const key = `${col.libraryID ?? ""}:${col.id ?? ""}:${col.key || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(col);
    }
    const infos = list.map((col) => ({
      id: col.id,
      key: col.key || String(col.id || ""),
      name: typeof col.name === "string" ? col.name : "",
      libraryID: col.libraryID !== undefined && col.libraryID !== null ? Number(col.libraryID) : null
    }));
    if (infos.length > 1) {
      const libs = new Set(infos.map((c) => c.libraryID));
      return {
        mode: "collections",
        collections: infos,
        collectionKey: "",
        collectionName: "",
        itemKeys: [],
        itemCount: 0,
        libraryID: libs.size === 1 ? infos[0].libraryID : null,
        label: `已选择 ${infos.length} 个集合`,
        ambiguous: true
      };
    }
    if (infos.length === 1) {
      return {
        mode: "collection",
        collections: infos,
        collectionKey: infos[0].key,
        collectionName: infos[0].name,
        itemKeys: [],
        itemCount: 0,
        libraryID: infos[0].libraryID,
        label: infos[0].name || "当前集合",
        ambiguous: false
      };
    }
    return null;
  }

  async function handleCollectionDownload(event, context) {
    try {
      const explicitCollections = normalizeCollectionList(context);
      let collection = null;
      if (explicitCollections.length > 1) {
        InstPDF_Utils.showProgressWindow(3000, "批量下载", "当前选中了多个集合，请先只选择一个集合！");
        return;
      }
      if (explicitCollections.length === 1) {
        collection = explicitCollections[0];
      } else {
        const selectedCols = typeof InstPDF_Utils.getSelectedCollections === "function"
          ? InstPDF_Utils.getSelectedCollections()
          : [];
        if (selectedCols.length > 1) {
          InstPDF_Utils.showProgressWindow(3000, "批量下载", "当前选中了多个集合，请先只选择一个集合！");
          return;
        }
        collection = selectedCols.length === 1
          ? selectedCols[0]
          : (typeof InstPDF_Utils.getSelectedCollection === "function" ? InstPDF_Utils.getSelectedCollection() : null);
      }
      if (!collection) {
        InstPDF_Utils.showProgressWindow(3000, "批量下载", "请先选择一个集合！");
        return;
      }

      let recursive = false;
      const subCollections = collection.getChildCollections ? (collection.getChildCollections(false) || []) : [];
      if (subCollections.length > 0) {
        const win = (event && event.view) || InstPDF_Utils.getMainWindow();
        const flags =
          Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING +
          Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_CANCEL +
          Services.prompt.BUTTON_POS_2 * Services.prompt.BUTTON_TITLE_IS_STRING;

        const choice = Services.prompt.confirmEx(
          win,
          "机构批量下载",
          "该集合包含子文件夹，请选择下载范围：",
          flags,
          "包含所有子文件夹",
          null,
          "仅当前文件夹",
          null,
          {}
        );

        // Button 1 = Cancel
        if (choice === 1) return;
        recursive = choice === 0;
      }

      if (InstPDF_JobManager && typeof InstPDF_JobManager.startDownloadJob === "function") {
        const res = await InstPDF_JobManager.startDownloadJob({
          collectionKey: collection.key || String(collection.id || ""),
          collectionName: collection.name || "",
          recursive,
          mode: "auto",
          interactiveMode: "full",
          silentProgress: true,
          libraryID: collection.libraryID,
          source: "menu"
        });
        if (!res || !res.ok) {
          InstPDF_Utils.showProgressWindow(3000, "机构批量下载", (res && res.error) || "启动下载任务失败");
          return;
        }
        openDownloadCenter({ jobId: res.jobId });
      } else {
        await InstPDF_Core.downloadCollection(collection, { recursive });
      }
    } catch (e) {
      InstPDF_Utils.log("Collection menu command error: " + e);
    }
  }

  // Build a normalized context object describing the current Zotero selection.
  // Accepts a MenuManager context ({ collections, collection, items }) or nothing (inspect selection).
  function resolveContext(context) {
    const explicitCollections = normalizeCollectionList(context);
    const explicitItems = context && Array.isArray(context.items) && context.items.length > 0 ? context.items : null;

    let resolved = null;
    if (explicitCollections.length > 0) {
      resolved = makeContextFromCollections(explicitCollections);
    } else if (explicitItems) {
      const regularItems = InstPDF_Utils.getRegularItems(explicitItems);
      const list = regularItems.length > 0 ? regularItems : explicitItems;
      const keys = list.map((it) => it && it.key).filter(Boolean);
      const firstLib = list.find((it) => it && it.libraryID !== undefined && it.libraryID !== null)?.libraryID;
      const current = InstPDF_Utils.buildContextFromSelection
        ? InstPDF_Utils.buildContextFromSelection()
        : null;
      resolved = {
        mode: "items",
        collections: [],
        collectionKey: current && current.mode === "collection" ? current.collectionKey : "",
        collectionName: current && current.mode === "collection" ? current.collectionName : "",
        itemKeys: keys,
        itemCount: list.length,
        libraryID: firstLib !== undefined ? Number(firstLib) : (current ? current.libraryID : null),
        label: "所选 " + list.length + " 篇文献",
        ambiguous: false
      };
    } else if (InstPDF_Utils.buildContextFromSelection) {
      resolved = InstPDF_Utils.buildContextFromSelection();
    } else {
      const currentCols = typeof InstPDF_Utils.getSelectedCollections === "function"
        ? InstPDF_Utils.getSelectedCollections()
        : [];
      resolved = makeContextFromCollections(currentCols) || {
        mode: "library",
        collections: [],
        collectionKey: "",
        collectionName: "",
        itemKeys: [],
        itemCount: 0,
        libraryID: null,
        label: "整个资料库",
        ambiguous: false
      };
    }

    if (!resolved) {
      resolved = {
        mode: "library",
        collections: [],
        collectionKey: "",
        collectionName: "",
        itemKeys: [],
        itemCount: 0,
        libraryID: null,
        label: "整个资料库",
        ambiguous: false
      };
    }
    if (!resolved.selectionSignature && typeof InstPDF_Utils.getSelectionSignature === "function") {
      try {
        resolved.selectionSignature = InstPDF_Utils.getSelectionSignature();
      } catch (e) {}
    }
    return resolved;
  }

  function openAIPanel(context) {
    const resolved = resolveContext(context);
    const hasExplicitScope = Boolean(
      context && (context.collection || (Array.isArray(context.collections) && context.collections.length > 0) || (Array.isArray(context.items) && context.items.length > 0))
    );
    let baselineSignature = "";
    if (typeof InstPDF_Utils.getSelectionSignature === "function") {
      try { baselineSignature = InstPDF_Utils.getSelectionSignature(); } catch (e) {}
    }
    const payload = {
      ...resolved,
      explicitScope: hasExplicitScope,
      baselineSignature: baselineSignature || resolved.selectionSignature || ""
    };

    // Reuse an already-open panel: focus it and push the new context.
    try {
      if (_aiPanelWindow && !_aiPanelWindow.closed) {
        _aiPanelWindow.focus();
        try {
          if (_aiPanelWindow.InstPDF_AIPanel && typeof _aiPanelWindow.InstPDF_AIPanel.setContext === "function") {
            _aiPanelWindow.InstPDF_AIPanel.setContext(payload, {
              explicitScope: hasExplicitScope,
              baselineSignature: payload.baselineSignature
            });
          }
        } catch (e) {}
        return _aiPanelWindow;
      }
    } catch (e) {
      _aiPanelWindow = null;
    }

    const win = InstPDF_Utils.getMainWindow();
    if (!win || typeof win.openDialog !== "function") {
      InstPDF_Utils.showProgressWindow(3000, "Tsking Research Assistant（科研助手）", "无法打开 AI 助手窗口。");
      return null;
    }

    try {
      _aiPanelWindow = win.openDialog(
        "chrome://instpdf/content/ai-panel.xhtml",
        "instpdf-ai-panel",
        "chrome,dialog=no,resizable=yes,centerscreen,width=540,height=760",
        payload
      );
      return _aiPanelWindow;
    } catch (e) {
      InstPDF_Utils.log("openAIPanel error: " + e);
      _aiPanelWindow = null;
      return null;
    }
  }

  function onAIPanelClosed(win) {
    try {
      if (!win || !_aiPanelWindow || _aiPanelWindow === win || _aiPanelWindow.closed) {
        _aiPanelWindow = null;
      }
    } catch (e) {
      _aiPanelWindow = null;
    }
  }

  function closeAIPanel() {
    try {
      if (_aiPanelWindow && !_aiPanelWindow.closed) {
        _aiPanelWindow.close();
      }
    } catch (e) {}
    _aiPanelWindow = null;
  }

  function openDownloadCenter(context) {
    const resolvedContext = context && typeof context === "object" ? context : {};
    try {
      if (_downloadCenterWindow && !_downloadCenterWindow.closed) {
        try { _downloadCenterWindow.focus(); } catch (e) {}
        if (resolvedContext.jobId) {
          try {
            if (_downloadCenterWindow.InstPDF_DownloadCenter && typeof _downloadCenterWindow.InstPDF_DownloadCenter.selectJob === "function") {
              _downloadCenterWindow.InstPDF_DownloadCenter.selectJob(resolvedContext.jobId);
            }
          } catch (e) {}
        }
        return _downloadCenterWindow;
      }
    } catch (e) {
      _downloadCenterWindow = null;
    }

    const win = InstPDF_Utils.getMainWindow();
    if (!win || typeof win.openDialog !== "function") {
      InstPDF_Utils.showProgressWindow(3000, "下载任务中心", "无法打开下载任务中心窗口。");
      return null;
    }

    try {
      _downloadCenterWindow = win.openDialog(
        "chrome://instpdf/content/download-center.xhtml",
        "instpdf-download-center",
        "chrome,dialog=no,resizable=yes,centerscreen,width=1060,height=740",
        resolvedContext
      );
      return _downloadCenterWindow;
    } catch (e) {
      InstPDF_Utils.log("openDownloadCenter error: " + e);
      _downloadCenterWindow = null;
      return null;
    }
  }

  function onDownloadCenterClosed(win) {
    try {
      if (!win || !_downloadCenterWindow || _downloadCenterWindow === win || _downloadCenterWindow.closed) {
        _downloadCenterWindow = null;
      }
    } catch (e) {
      _downloadCenterWindow = null;
    }
  }

  function closeDownloadCenter() {
    try {
      if (_downloadCenterWindow && !_downloadCenterWindow.closed) {
        _downloadCenterWindow.close();
      }
    } catch (e) {}
    _downloadCenterWindow = null;
  }

  function handleOpenAIItem(event, context) {
    try {
      openAIPanel(context);
    } catch (e) {
      InstPDF_Utils.log("AI item menu command error: " + e);
    }
  }

  function handleOpenAICollection(event, context) {
    try {
      openAIPanel(context);
    } catch (e) {
      InstPDF_Utils.log("AI collection menu command error: " + e);
    }
  }

  function handleOpenAITools(event, context) {
    try {
      openAIPanel(null);
    } catch (e) {
      InstPDF_Utils.log("AI tools menu command error: " + e);
    }
  }

  function handleOpenDownloadCenter(event, context) {
    try {
      openDownloadCenter(context || null);
    } catch (e) {
      InstPDF_Utils.log("Download center menu command error: " + e);
    }
  }

  // Zotero 8–10: register via native Zotero.MenuManager + Fluent l10nID
  function initGlobal(pluginID) {
    if (_menuMode === "native") return _registeredMenuIDs.length > 0;
    if (typeof Zotero === "undefined") return false;
    if (typeof Zotero.MenuManager?.registerMenu !== "function") {
      _menuMode = parseInt(Zotero.version, 10) >= 8 ? "pending" : "legacy";
      return false;
    }

    _menuMode = "native";
    // Remove only our six legacy IDs, including leftovers from an earlier XPI.
    try {
      for (const win of Zotero.getMainWindows?.() || []) removeFromWindow(win);
    } catch (e) { InstPDF_Utils.log("Legacy menu cleanup failed: " + e); }
    const pid = pluginID || "institutional-pdf-downloader@zotero.org";
    const icon = "chrome://instpdf/content/icons/icon.png";

    try {
      const itemMenuRegID = Zotero.MenuManager.registerMenu({
        menuID: "instpdf-item-menu",
        pluginID: pid,
        target: "main/library/item",
        menus: [
          {
            menuType: "menuitem",
            l10nID: "instpdf-menu-download-item",
            icon,
            onCommand: handleItemDownload
          },
          {
            menuType: "menuitem",
            l10nID: "instpdf-menu-ai-item",
            icon,
            onCommand: handleOpenAIItem
          }
        ]
      });
      if (itemMenuRegID) _registeredMenuIDs.push(itemMenuRegID);

      const collMenuRegID = Zotero.MenuManager.registerMenu({
        menuID: "instpdf-collection-menu",
        pluginID: pid,
        target: "main/library/collection",
        menus: [
          {
            menuType: "menuitem",
            l10nID: "instpdf-menu-download-collection",
            icon,
            onCommand: handleCollectionDownload
          },
          {
            menuType: "menuitem",
            l10nID: "instpdf-menu-ai-collection",
            icon,
            onCommand: handleOpenAICollection
          }
        ]
      });
      if (collMenuRegID) _registeredMenuIDs.push(collMenuRegID);

      try {
        const toolsMenuRegID = Zotero.MenuManager.registerMenu({
          menuID: "instpdf-tools-menu",
          pluginID: pid,
          target: "main/menubar/tools",
          menus: [
            {
              menuType: "menuitem",
              l10nID: "instpdf-menu-download-center",
              icon,
              onCommand: handleOpenDownloadCenter
            },
            {
              menuType: "menuitem",
              l10nID: "instpdf-menu-ai-tools",
              icon,
              onCommand: handleOpenAITools
            }
          ]
        });
        if (toolsMenuRegID) _registeredMenuIDs.push(toolsMenuRegID);
      } catch (e) {
        InstPDF_Utils.log("Zotero.MenuManager tools menu registration failed: " + e);
      }

      if (_registeredMenuIDs.length > 0) {
        InstPDF_Utils.log("Menus registered via Zotero.MenuManager (Zotero 8–10)");
        return true;
      }
    } catch (e) {
      InstPDF_Utils.log("Zotero.MenuManager registration failed: " + e);
    }

    return false;
  }

  function addXulMenuItem(win, parentId, id, l10nId, fallbackLabel, oncommand) {
    const doc = win && win.document;
    if (!doc) return null;

    // Avoid duplicate IDs on the same window
    const existing = doc.getElementById(id);
    if (existing) {
      try { existing.remove(); } catch (e) {}
    }

    const parent = doc.getElementById(parentId);
    if (!parent) return null;

    const item = doc.createXULElement("menuitem");
    item.id = id;
    item.setAttribute("label", fallbackLabel);
    if (l10nId) {
      item.setAttribute("data-l10n-id", l10nId);
    }
    item.addEventListener("command", oncommand);
    parent.appendChild(item);
    return item;
  }

  // Zotero 7 fallback: per-window XUL context menu injection
  function addToWindow(win) {
    if (!win) return;
    if (_menuMode === "pending" && typeof Zotero !== "undefined" &&
        typeof Zotero.MenuManager?.registerMenu === "function") initGlobal();
    if (_menuMode !== "legacy") {
      removeFromWindow(win);
      return;
    }
    if (_windowElements.has(win)) return;

    const created = [];
    const itemEl = addXulMenuItem(
      win,
      "zotero-itemmenu",
      "instpdf-itemmenu-download",
      "instpdf-menu-download-item",
      "📄 机构下载",
      (ev) => handleItemDownload(ev, null)
    );
    if (itemEl) created.push(itemEl);

    const aiItemEl = addXulMenuItem(
      win,
      "zotero-itemmenu",
      "instpdf-itemmenu-ai",
      "instpdf-menu-ai-item",
      "🤖 AI 科研助手（所选条目）",
      (ev) => handleOpenAIItem(ev, null)
    );
    if (aiItemEl) created.push(aiItemEl);

    const collEl = addXulMenuItem(
      win,
      "zotero-collectionmenu",
      "instpdf-collmenu-download",
      "instpdf-menu-download-collection",
      "📄 机构下载（当前集合）",
      (ev) => handleCollectionDownload(ev, null)
    );
    if (collEl) created.push(collEl);

    const aiCollEl = addXulMenuItem(
      win,
      "zotero-collectionmenu",
      "instpdf-collmenu-ai",
      "instpdf-menu-ai-collection",
      "🤖 AI 科研助手（当前集合）",
      (ev) => handleOpenAICollection(ev, null)
    );
    if (aiCollEl) created.push(aiCollEl);

    const centerToolsEl = addXulMenuItem(
      win,
      "menu_ToolsPopup",
      "instpdf-toolsmenu-center",
      "instpdf-menu-download-center",
      "📋 下载任务中心",
      (ev) => handleOpenDownloadCenter(ev, null)
    );
    if (centerToolsEl) created.push(centerToolsEl);

    const aiToolsEl = addXulMenuItem(
      win,
      "menu_ToolsPopup",
      "instpdf-toolsmenu-ai",
      "instpdf-menu-ai-tools",
      "🤖 Tsking Research Assistant（科研助手）",
      (ev) => handleOpenAITools(ev, null)
    );
    if (aiToolsEl) created.push(aiToolsEl);

    if (created.length > 0) {
      _windowElements.set(win, created);
      InstPDF_Utils.log("Menus registered via XUL fallback (Zotero 7)");
    }
  }

  function removeFromWindow(win) {
    if (!win) return;
    const elements = _windowElements.get(win);
    if (elements) {
      for (const el of elements) {
        try { el.remove(); } catch (e) {}
      }
      _windowElements.delete(win);
    }
    // Defensive cleanup by ID
    const doc = win.document;
    if (doc && typeof doc.getElementById === "function") {
      for (const id of [
        "instpdf-itemmenu-download",
        "instpdf-itemmenu-ai",
        "instpdf-collmenu-download",
        "instpdf-collmenu-ai",
        "instpdf-toolsmenu-center",
        "instpdf-toolsmenu-ai"
      ]) {
        const matches = doc.querySelectorAll ? doc.querySelectorAll("#" + id) : [doc.getElementById(id)];
        for (const el of matches) {
          if (!el) continue;
          try { el.remove(); } catch (e) {}
        }
      }
    }
  }

  // Legacy init alias for compatibility
  function init() {
    initGlobal();
    addToWindow(InstPDF_Utils.getMainWindow());
  }

  function destroy() {
    if (_registeredMenuIDs.length > 0 && typeof Zotero !== "undefined" && Zotero.MenuManager) {
      for (const regID of _registeredMenuIDs) {
        try {
          Zotero.MenuManager.unregisterMenu(regID);
        } catch (e) {}
      }
    }
    _registeredMenuIDs = [];
    _menuMode = "pending";
  }

  return {
    init,
    initGlobal,
    addToWindow,
    removeFromWindow,
    destroy,
    openAIPanel,
    closeAIPanel,
    onAIPanelClosed,
    openDownloadCenter,
    closeDownloadCenter,
    onDownloadCenterClosed,
    handleItemDownload,
    handleCollectionDownload,
    handleOpenDownloadCenter,
    resolveContext
  };
})();
