"use strict";
var InstPDF_Menu = (() => {
  let _menuItems = [];

  function addMenuItem(parentId, id, label, oncommand) {
    const parent = document.getElementById(parentId);
    if (!parent) return false;

    const item = document.createXULElement("menuitem");
    item.id = id;
    item.setAttribute("label", label);
    item.addEventListener("command", oncommand);
    parent.appendChild(item);
    _menuItems.push(item);
    return true;
  }

  function addSeparator(parentId, id) {
    const parent = document.getElementById(parentId);
    if (!parent) return false;
    const sep = document.createXULElement("menuseparator");
    sep.id = id;
    parent.appendChild(sep);
    _menuItems.push(sep);
    return true;
  }

  function init() {
    // 条目右键菜单 - 机构下载（含 Elsevier XML/XML→MD 分支）
    addMenuItem("zotero-itemmenu", "instpdf-itemmenu-download",
      "📄 机构下载", async () => {
        await InstPDF_Core.downloadSelected();
      });

    // 集合右键菜单 - 机构下载（含 Elsevier XML/XML→MD 分支）
    addMenuItem("zotero-collectionmenu", "instpdf-collmenu-download",
      "📄 机构下载 (当前集合)", async () => {
        const collection = InstPDF_Utils.getSelectedCollection();
        if (collection) {
          const hasSub = (collection.getChildCollections(false) || []).length > 0;
          if (hasSub) {
            const includeSub = Services.prompt.confirm(window,
              "批量下载",
              "该集合包含子文件夹。\n确定 = 递归所有子文件夹\n取消 = 仅当前文件夹");
            await InstPDF_Core.downloadCollection(collection, { recursive: includeSub });
          } else {
            await InstPDF_Core.downloadCollection(collection);
          }
        }
      });

    InstPDF_Utils.log("Menus registered");
  }

  function destroy() {
    for (const item of _menuItems) {
      try { item.remove(); } catch (e) {}
    }
    _menuItems = [];
  }

  return { init, destroy };
})();
