/* global Zotero, Services, Components, ChromeUtils, IOUtils, PathUtils, DOMParser, TextEncoder, TextDecoder, URL, setTimeout, clearTimeout, APP_SHUTDOWN */
"use strict";

var chromeHandle = null;
var prefPaneID = null;
var pluginID = "institutional-pdf-downloader@zotero.org";
var pluginRootURI = "";
var pluginScope = null;
var initializedWindows = new WeakSet();

function log(msg) {
  try {
    if (typeof Zotero !== "undefined" && Zotero && typeof Zotero.debug === "function") {
      Zotero.debug("[InstPDF] " + msg);
    }
  } catch (e) {}
}

function getAllMainWindows() {
  try {
    if (typeof Zotero !== "undefined" && Zotero && typeof Zotero.getMainWindows === "function") {
      return Zotero.getMainWindows() || [];
    }
  } catch (e) {}
  try {
    const win =
      typeof Zotero !== "undefined" && Zotero && typeof Zotero.getMainWindow === "function"
        ? Zotero.getMainWindow()
        : Services.wm.getMostRecentWindow("navigator:browser");
    return win ? [win] : [];
  } catch (e) {
    return [];
  }
}

function install() {
  log("Installed");
}

function uninstall() {
  log("Uninstalled");
}

async function startup({ id, version, resourceURI, rootURI = resourceURI?.spec }) {
  // IMPORTANT: Never await Zotero.initializationPromise inside startup()!
  // In Zotero 7–10, Zotero.init() awaits Zotero.Plugins.init() which awaits startup(),
  // so awaiting Zotero.initializationPromise here causes a startup deadlock (AppHangB1).
  if (typeof Zotero === "undefined") {
    try {
      Zotero = Components.classes["@zotero.org/Zotero;1"]
        .getService(Components.interfaces.nsISupports).wrappedJSObject;
    } catch (e) {}
  }

  pluginID = id || pluginID;
  pluginRootURI = rootURI || "";
  initializedWindows = new WeakSet();

  // Flush cached JAR reader on in-place upgrades (same XPI path) so Gecko never mixes old/new resources
  try {
    if (pluginRootURI.startsWith("jar:")) {
      const xpiFile = Services.io
        .newURI(pluginRootURI)
        .QueryInterface(Components.interfaces.nsIJARURI)
        .JARFile.QueryInterface(Components.interfaces.nsIFileURL).file;
      Services.obs.notifyObservers(xpiFile, "flush-cache-entry");
    }
  } catch (e) {}

  // Register chrome content package (Zotero 7–10 auto-registers root locale/*.ftl via registerLocales)
  try {
    const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"]
      .getService(Components.interfaces.amIAddonManagerStartup);
    const manifestURI = Services.io.newURI(pluginRootURI + "manifest.json");
    chromeHandle = aomStartup.registerChrome(manifestURI, [
      ["content", "instpdf", pluginRootURI + "chrome/content/"]
    ]);
  } catch (e) {
    log("registerChrome error: " + e);
  }

  // Build clean shared scope from bootstrap's own system-principal sandbox (no cross-compartment window borrows)
  pluginScope = {
    Zotero,
    Services,
    Components,
    Cc: Components.classes,
    Ci: Components.interfaces,
    Cu: Components.utils,
    ChromeUtils: typeof ChromeUtils !== "undefined" ? ChromeUtils : undefined,
    IOUtils: typeof IOUtils !== "undefined" ? IOUtils : undefined,
    PathUtils: typeof PathUtils !== "undefined" ? PathUtils : undefined,
    DOMParser: typeof DOMParser !== "undefined" ? DOMParser : undefined,
    TextEncoder: typeof TextEncoder !== "undefined" ? TextEncoder : undefined,
    TextDecoder: typeof TextDecoder !== "undefined" ? TextDecoder : undefined,
    URL: typeof URL !== "undefined" ? URL : undefined,
    setTimeout: typeof setTimeout !== "undefined" ? setTimeout : undefined,
    clearTimeout: typeof clearTimeout !== "undefined" ? clearTimeout : undefined,
    fetch: typeof fetch !== "undefined" ? fetch : undefined,
    crypto: typeof crypto !== "undefined" ? crypto : undefined,
    AbortController: typeof AbortController !== "undefined" ? AbortController : undefined,
    INSTPDF_ROOT_URI: pluginRootURI,
    INSTPDF_PLUGIN_ID: pluginID,
    INSTPDF_VERSION: version
  };
  pluginScope._globalThis = pluginScope;

  const scripts = [
    "scripts/core/utils",
    "scripts/core/prefs-manager",
    "scripts/core/xml-to-md",
    "scripts/core/supplementary",
    "scripts/core/institutional-pdf",
    "scripts/core/library-ops",
    "scripts/core/job-manager",
    "scripts/core/ai-agent",
    "scripts/core/local-api",
    "scripts/core/menu"
  ];

  for (const name of scripts) {
    try {
      const scriptURI = pluginRootURI + "chrome/content/" + name + ".js";
      if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
        Services.scriptloader.loadSubScriptWithOptions(scriptURI, {
          target: pluginScope,
          ignoreCache: true
        });
      } else {
        Services.scriptloader.loadSubScript(scriptURI, pluginScope);
      }
    } catch (e) {
      log("Load error: " + name + " - " + e);
    }
  }

  // Expose unified namespace on Zotero
  Zotero.InstPDF = {
    id: pluginID,
    version,
    rootURI: pluginRootURI,
    Utils: pluginScope.InstPDF_Utils,
    Prefs: pluginScope.InstPDF_Prefs,
    XmlToMd: pluginScope.InstPDF_XmlToMd,
    Supplementary: pluginScope.InstPDF_Supplementary,
    Core: pluginScope.InstPDF_Core,
    LibraryOps: pluginScope.InstPDF_LibraryOps,
    JobManager: pluginScope.InstPDF_JobManager,
    AIAgent: pluginScope.InstPDF_AIAgent,
    LocalAPI: pluginScope.InstPDF_LocalAPI,
    Menu: pluginScope.InstPDF_Menu,
    openAIPanel: function(context) {
      if (pluginScope.InstPDF_Menu && typeof pluginScope.InstPDF_Menu.openAIPanel === "function") {
        return pluginScope.InstPDF_Menu.openAIPanel(context);
      }
      return null;
    },
    openDownloadCenter: function(context) {
      if (pluginScope.InstPDF_Menu && typeof pluginScope.InstPDF_Menu.openDownloadCenter === "function") {
        return pluginScope.InstPDF_Menu.openDownloadCenter(context);
      }
      return null;
    }
  };

  // Select the menu backend before the first asynchronous startup step.
  // Register global MenuManager menus on Zotero 8–10 (no-op on Zotero 7)
  try {
    if (pluginScope.InstPDF_Menu) {
      pluginScope.InstPDF_Menu.initGlobal(pluginID, pluginRootURI);
    }
  } catch (e) {
    log("Menu initGlobal error: " + e);
  }

  // Load persisted download tasks (manual resume only; never auto-run or await initializationPromise)
  try {
    if (pluginScope.InstPDF_JobManager && typeof pluginScope.InstPDF_JobManager.init === "function") {
      await pluginScope.InstPDF_JobManager.init();
    }
  } catch (e) {
    log("JobManager init error: " + e);
  }

  // Initialize Local Control API / MCP bridge (synchronous registration; never await Zotero.initializationPromise!)
  try {
    if (pluginScope.InstPDF_LocalAPI && typeof pluginScope.InstPDF_LocalAPI.init === "function") {
      pluginScope.InstPDF_LocalAPI.init();
    }
  } catch (e) {
    log("LocalAPI init error: " + e);
  }

  // Register preferences pane (Zotero 7–10)
  try {
    prefPaneID = await Zotero.PreferencePanes.register({
      id: "zotero-prefpane-instpdf",
      pluginID,
      label: "Tsking Research Assistant（科研助手）",
      image: pluginRootURI + "chrome/content/icons/icon.png",
      src: pluginRootURI + "chrome/content/prefs.xhtml",
      scripts: [pluginRootURI + "chrome/content/prefs-ui.js"],
      stylesheets: [pluginRootURI + "chrome/content/prefs.css"]
    });
  } catch (e) {
    log("Prefs pane registration error: " + e);
  }

  // Attach to any already-open main windows (e.g., runtime install/enable; idempotent with onMainWindowLoad)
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
}

async function shutdown(data, reason) {
  log("Shutting down");

  // Persist active jobs as paused for manual resume, and block in-flight completions
  // from overwriting the shutdown snapshot. (Never marks running jobs completed/cancelled.)
  try {
    if (pluginScope && pluginScope.InstPDF_JobManager) {
      if (typeof pluginScope.InstPDF_JobManager.shutdown === "function") {
        await pluginScope.InstPDF_JobManager.shutdown();
      } else if (typeof pluginScope.InstPDF_JobManager.abortAll === "function") {
        pluginScope.InstPDF_JobManager.abortAll();
      }
    }
  } catch (e) { log("JobManager shutdown error: " + e); }
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) return;

  // Close any active interactive viewer windows opened by this plugin
  try {
    if (pluginScope && pluginScope.InstPDF_Core && typeof pluginScope.InstPDF_Core.abortActiveViewers === "function") {
      pluginScope.InstPDF_Core.abortActiveViewers();
    }
  } catch (e) {}

  // Tear down Local Control API / MCP bridge
  try {
    if (pluginScope && pluginScope.InstPDF_LocalAPI && typeof pluginScope.InstPDF_LocalAPI.destroy === "function") {
      pluginScope.InstPDF_LocalAPI.destroy();
    }
  } catch (e) {}

  // Close the AI assistant panel window if open
  try {
    if (pluginScope && pluginScope.InstPDF_Menu && typeof pluginScope.InstPDF_Menu.closeAIPanel === "function") {
      pluginScope.InstPDF_Menu.closeAIPanel();
    }
  } catch (e) {}

  // Close the download task center window if open (downloads continue independently)
  try {
    if (pluginScope && pluginScope.InstPDF_Menu && typeof pluginScope.InstPDF_Menu.closeDownloadCenter === "function") {
      pluginScope.InstPDF_Menu.closeDownloadCenter();
    }
  } catch (e) {}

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
