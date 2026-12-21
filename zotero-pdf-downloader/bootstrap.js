/* global Zotero, Services, Components, ChromeUtils */
"use strict";

if (typeof Zotero === "undefined") {
  var Zotero;
}

var chromeHandle = null;
var prefPaneID = null;
var pluginID = "institutional-pdf-downloader@zotero.org";
var pluginRootURI = "";
var pluginScope = null;
var initializedWindows = new WeakSet();

const PLUGIN_GLOBALS = [
  "InstPDF_Utils",
  "InstPDF_Prefs",
  "InstPDF_XmlToMd",
  "InstPDF_Core",
  "InstPDF_Menu"
];

function log(msg) {
  try {
    if (typeof Zotero !== "undefined" && Zotero && typeof Zotero.debug === "function") {
      Zotero.debug("[InstPDF] " + msg);
    }
  } catch (e) {}
}

async function waitForZotero() {
  if (typeof Zotero !== "undefined" && Zotero) {
    if (Zotero.initializationPromise) {
      await Zotero.initializationPromise;
    }
    return;
  }

  const enumerator = Services.wm.getEnumerator("navigator:browser");
  let found = false;
  while (enumerator.hasMoreElements()) {
    const win = enumerator.getNext();
    if (win && win.Zotero) {
      Zotero = win.Zotero;
      found = true;
      break;
    }
  }

  if (!found) {
    await new Promise((resolve) => {
      const listener = {
        onOpenWindow(xulWindow) {
          const domWin = xulWindow.docShell
            ? xulWindow.docShell.domWindow
            : xulWindow
                .QueryInterface(Components.interfaces.nsIInterfaceRequestor)
                .getInterface(Components.interfaces.nsIDOMWindow);
          const onLoad = () => {
            domWin.removeEventListener("load", onLoad, false);
            if (domWin.Zotero) {
              Services.wm.removeListener(listener);
              Zotero = domWin.Zotero;
              resolve();
            }
          };
          domWin.addEventListener("load", onLoad, false);
        },
        onCloseWindow() {}
      };
      Services.wm.addListener(listener);
    });
  }

  if (Zotero && Zotero.initializationPromise) {
    await Zotero.initializationPromise;
  }
}

function getAllMainWindows() {
  try {
    if (Zotero && typeof Zotero.getMainWindows === "function") {
      return Zotero.getMainWindows() || [];
    }
  } catch (e) {}
  try {
    const win = Zotero && typeof Zotero.getMainWindow === "function"
      ? Zotero.getMainWindow()
      : Services.wm.getMostRecentWindow("navigator:browser");
    return win ? [win] : [];
  } catch (e) {
    return [];
  }
}

function exposeGlobalsOnWindow(win) {
  if (!win || !pluginScope) return;
  for (const key of PLUGIN_GLOBALS) {
    if (pluginScope[key] !== undefined) {
      try {
        win[key] = pluginScope[key];
      } catch (e) {}
    }
  }
}

function cleanupGlobalsOnWindow(win) {
  if (!win) return;
  for (const key of PLUGIN_GLOBALS) {
    try {
      delete win[key];
    } catch (e) {}
  }
}

function install() {
  log("Installed");
}

function uninstall() {
  log("Uninstalled");
}

async function startup({ id, version, resourceURI, rootURI = resourceURI.spec }) {
  await waitForZotero();

  pluginID = id || pluginID;
  pluginRootURI = rootURI;
  initializedWindows = new WeakSet();

  // Register chrome content & Fluent locale paths (Zotero 7–10)
  try {
    const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"]
      .getService(Components.interfaces.amIAddonManagerStartup);
    const manifestURI = Services.io.newURI(rootURI + "manifest.json");
    chromeHandle = aomStartup.registerChrome(manifestURI, [
      ["content", "instpdf", "chrome/content/"],
      ["locale", "instpdf", "en-US", "locale/en-US/"],
      ["locale", "instpdf", "zh-CN", "locale/zh-CN/"]
    ]);
  } catch (e) {
    log("registerChrome error: " + e);
  }

  // Create isolated shared scope for core modules
  const mainWin = getAllMainWindows()[0] || null;
  pluginScope = {
    Zotero,
    Services,
    Components,
    Cc: Components.classes,
    Ci: Components.interfaces,
    Cu: Components.utils,
    ChromeUtils: typeof ChromeUtils !== "undefined" ? ChromeUtils : mainWin?.ChromeUtils,
    IOUtils: typeof IOUtils !== "undefined" ? IOUtils : mainWin?.IOUtils,
    PathUtils: typeof PathUtils !== "undefined" ? PathUtils : mainWin?.PathUtils,
    TextEncoder: typeof TextEncoder !== "undefined" ? TextEncoder : mainWin?.TextEncoder,
    TextDecoder: typeof TextDecoder !== "undefined" ? TextDecoder : mainWin?.TextDecoder,
    URL: typeof URL !== "undefined" ? URL : mainWin?.URL,
    INSTPDF_ROOT_URI: rootURI,
    INSTPDF_PLUGIN_ID: pluginID,
    INSTPDF_VERSION: version
  };

  // Load core scripts into shared scope
  const scripts = [
    "scripts/core/utils",
    "scripts/core/prefs-manager",
    "scripts/core/xml-to-md",
    "scripts/core/institutional-pdf",
    "scripts/core/menu"
  ];

  for (const name of scripts) {
    try {
      Services.scriptloader.loadSubScript(
        rootURI + "chrome/content/" + name + ".js",
        pluginScope
      );
    } catch (e) {
      log("Load error: " + name + " - " + e);
    }
  }

  // Expose unified namespace on Zotero
  Zotero.InstPDF = {
    id: pluginID,
    version,
    rootURI,
    Utils: pluginScope.InstPDF_Utils,
    Prefs: pluginScope.InstPDF_Prefs,
    XmlToMd: pluginScope.InstPDF_XmlToMd,
    Core: pluginScope.InstPDF_Core,
    Menu: pluginScope.InstPDF_Menu
  };

  // Register preferences pane (Zotero 7–10)
  try {
    prefPaneID = await Zotero.PreferencePanes.register({
      id: "zotero-prefpane-instpdf",
      pluginID,
      label: "Tsking PDF Async Download",
      image: rootURI + "chrome/content/icons/icon.png",
      src: rootURI + "chrome/content/prefs.xhtml",
      scripts: [rootURI + "chrome/content/prefs-ui.js"],
      stylesheets: [rootURI + "chrome/content/prefs.css"]
    });
  } catch (e) {
    log("Prefs pane registration error: " + e);
  }

  // Initialize global MenuManager menus on Zotero 8–10 (no-op on Zotero 7)
  try {
    if (pluginScope.InstPDF_Menu) {
      pluginScope.InstPDF_Menu.initGlobal(pluginID, rootURI);
    }
  } catch (e) {
    log("Menu initGlobal error: " + e);
  }

  // Attach to any already-open main windows (idempotent with onMainWindowLoad)
  for (const win of getAllMainWindows()) {
    onMainWindowLoad({ window: win });
  }

  log("Started v" + version + " on Zotero " + (Zotero.version || "unknown"));
}

function onMainWindowLoad({ window }) {
  if (!window || initializedWindows.has(window)) return;
  initializedWindows.add(window);

  // Inject Fluent localization bundle for MenuManager & UI strings
  try {
    if (window.MozXULElement && typeof window.MozXULElement.insertFTLIfNeeded === "function") {
      window.MozXULElement.insertFTLIfNeeded("instpdf.ftl");
    }
  } catch (e) {
    log("insertFTLIfNeeded error: " + e);
  }

  // Refresh IOUtils / PathUtils references if startup ran before first window
  if (pluginScope) {
    if (!pluginScope.IOUtils && window.IOUtils) pluginScope.IOUtils = window.IOUtils;
    if (!pluginScope.PathUtils && window.PathUtils) pluginScope.PathUtils = window.PathUtils;
    if (!pluginScope.ChromeUtils && window.ChromeUtils) pluginScope.ChromeUtils = window.ChromeUtils;
    if (!pluginScope.TextEncoder && window.TextEncoder) pluginScope.TextEncoder = window.TextEncoder;
    if (!pluginScope.TextDecoder && window.TextDecoder) pluginScope.TextDecoder = window.TextDecoder;
  }

  exposeGlobalsOnWindow(window);

  // Zotero 7 fallback menu injection (Zotero 8–10 uses global MenuManager)
  try {
    if (pluginScope && pluginScope.InstPDF_Menu) {
      pluginScope.InstPDF_Menu.addToWindow(window);
    }
  } catch (e) {
    log("Menu addToWindow error: " + e);
  }
}

function onMainWindowUnload({ window }) {
  if (!window) return;
  initializedWindows.delete(window);

  try {
    if (pluginScope && pluginScope.InstPDF_Menu) {
      pluginScope.InstPDF_Menu.removeFromWindow(window);
    }
  } catch (e) {
    log("Menu removeFromWindow error: " + e);
  }

  cleanupGlobalsOnWindow(window);
}

function shutdown() {
  log("Shutting down");

  // Unregister global MenuManager items & clean fallback menus in all windows
  try {
    if (pluginScope && pluginScope.InstPDF_Menu) {
      pluginScope.InstPDF_Menu.destroy();
    }
  } catch (e) {
    log("Menu destroy error: " + e);
  }

  for (const win of getAllMainWindows()) {
    try {
      if (pluginScope && pluginScope.InstPDF_Menu) {
        pluginScope.InstPDF_Menu.removeFromWindow(win);
      }
      cleanupGlobalsOnWindow(win);
    } catch (e) {}
  }

  // Unregister preferences pane
  if (prefPaneID && typeof Zotero !== "undefined" && Zotero?.PreferencePanes?.unregister) {
    try {
      Zotero.PreferencePanes.unregister(prefPaneID);
    } catch (e) {
      log("Prefs pane unregister error: " + e);
    }
  }
  prefPaneID = null;

  // Clean up Zotero namespace
  try {
    if (typeof Zotero !== "undefined" && Zotero && Zotero.InstPDF) {
      delete Zotero.InstPDF;
    }
  } catch (e) {}

  pluginScope = null;
  initializedWindows = new WeakSet();

  // Destruct chrome registration last (after MenuManager teardown)
  if (chromeHandle) {
    try {
      chromeHandle.destruct();
    } catch (e) {}
    chromeHandle = null;
  }
}
