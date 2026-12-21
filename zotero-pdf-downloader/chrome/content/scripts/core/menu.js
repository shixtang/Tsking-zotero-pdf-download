"use strict";
var InstPDF_Menu = (() => {
  let _usingMenuManager = false;
  let _registeredMenuIDs = [];
  const _windowElements = new WeakMap();

  async function handleItemDownload(event, context) {
    try {
      const items = context && Array.isArray(context.items) && context.items.length > 0
        ? context.items
        : undefined;
      await InstPDF_Core.downloadSelected({ items });
    } catch (e) {
      InstPDF_Utils.log("Item menu command error: " + e);
    }
  }

  async function handleCollectionDownload(event, context) {
    try {
      const collection = (context && context.collection) || InstPDF_Utils.getSelectedCollection();
      if (!collection) {
        InstPDF_Utils.showProgressWindow(3000, "批量下载", "请先选择一个集合！");
        return;
      }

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
        const recursive = choice === 0;
        await InstPDF_Core.downloadCollection(collection, { recursive });
      } else {
        await InstPDF_Core.downloadCollection(collection, { recursive: false });
      }
    } catch (e) {
      InstPDF_Utils.log("Collection menu command error: " + e);
    }
  }

  // Zotero 8–10: register via native Zotero.MenuManager + Fluent l10nID
  function initGlobal(pluginID) {
    if (
      typeof Zotero === "undefined" ||
      !Zotero.MenuManager ||
      typeof Zotero.MenuManager.registerMenu !== "function"
    ) {
      _usingMenuManager = false;
      return false;
    }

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
          }
        ]
      });
      if (collMenuRegID) _registeredMenuIDs.push(collMenuRegID);

      _usingMenuManager = _registeredMenuIDs.length > 0;
      if (_usingMenuManager) {
        InstPDF_Utils.log("Menus registered via Zotero.MenuManager (Zotero 8–10)");
        return true;
      }
    } catch (e) {
      InstPDF_Utils.log("Zotero.MenuManager registration failed, falling back to XUL injection: " + e);
      destroy();
    }

    _usingMenuManager = false;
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
    if (_usingMenuManager || !win) return;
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

    const collEl = addXulMenuItem(
      win,
      "zotero-collectionmenu",
      "instpdf-collmenu-download",
      "instpdf-menu-download-collection",
      "📄 机构下载（当前集合）",
      (ev) => handleCollectionDownload(ev, null)
    );
    if (collEl) created.push(collEl);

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
    if (doc) {
      for (const id of ["instpdf-itemmenu-download", "instpdf-collmenu-download"]) {
        const el = doc.getElementById(id);
        if (el) {
          try { el.remove(); } catch (e) {}
        }
      }
    }
  }

  // Legacy init alias for compatibility
  function init() {
    if (!_usingMenuManager) {
      addToWindow(InstPDF_Utils.getMainWindow());
    }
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
    _usingMenuManager = false;
  }

  return {
    init,
    initGlobal,
    addToWindow,
    removeFromWindow,
    destroy
  };
})();
