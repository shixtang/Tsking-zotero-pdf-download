if (typeof Zotero == "undefined") var Zotero;
var chromeHandle;

function log(msg) {
  Zotero.debug("InstPDF: " + msg);
  try {
    var win = Zotero.getMainWindow();
    if (win && win.console) win.console.warn("InstPDF: " + msg);
  } catch(e) {}
}

async function waitForZotero() {
  if (typeof Zotero != "undefined") {
    await Zotero.initializationPromise;
  }
  var enumerator = Services.wm.getEnumerator("navigator:browser");
  var found = false;
  while (enumerator.hasMoreElements()) {
    let win = enumerator.getNext();
    if (win.Zotero) {
      Zotero = win.Zotero;
      found = true;
      break;
    }
  }
  if (!found) {
    await new Promise(function (resolve) {
      var listener = {
        onOpenWindow: function (xulWindow) {
          let win = xulWindow
            .QueryInterface(Ci.nsIInterfaceRequestor)
            .getInterface(Ci.nsIDOMWindowInternal || Ci.nsIDOMWindow);
          win.addEventListener("load", function () {
            win.removeEventListener("load", arguments.callee, false);
            if (win.Zotero) {
              Services.wm.removeListener(listener);
              Zotero = win.Zotero;
              resolve();
            }
          }, false);
        }
      };
      Services.wm.addListener(listener);
    });
  }
  await Zotero.initializationPromise;
}

async function install() {
  log("Installed");
}

function uninstall() {
  log("Uninstalled");
}

async function startup({ id, version, resourceURI, rootURI = resourceURI.spec }) {
  await waitForZotero();

  if (Zotero.platformMajorVersion >= 102) {
    var aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"]
      .getService(Components.interfaces.amIAddonManagerStartup);
    var manifestURI = Services.io.newURI(rootURI + "manifest.json");
    chromeHandle = aomStartup.registerChrome(manifestURI, [
      ["content", "instpdf", rootURI + "chrome/content/"]
    ]);
  }

  // Register preferences pane
  try {
    Zotero.PreferencePanes.register({
      id: "zotero-prefpane-instpdf",
      pluginID: "institutional-pdf-downloader@zotero.org",
      label: "Tsking PDF Async Download",
      src: rootURI + "chrome/content/prefs.xhtml",
      scripts: [rootURI + "chrome/content/prefs-ui.js"]
    });
  } catch (e) {
    log("Prefs pane error: " + e);
  }

  var window = Zotero.getMainWindow();
  var globalScope = window;

  // Load core scripts
  var scripts = [
    "scripts/core/utils",
    "scripts/core/prefs-manager",
    "scripts/core/xml-to-md",
    "scripts/core/institutional-pdf",
    "scripts/core/menu"
  ];

  for (var name of scripts) {
    try {
      Services.scriptloader.loadSubScript(rootURI + "chrome/content/" + name + ".js", globalScope);
    } catch (e) {
      log("Load error: " + name + " - " + e);
    }
  }

  // Initialize menu
  try {
    if (globalScope.InstPDF_Menu) {
      globalScope.InstPDF_Menu.init();
    }
  } catch (e) {
    log("Menu init error: " + e);
  }

  log("Started v" + version);
}

function shutdown() {
  log("Shutting down");
  try {
    if (Zotero.getMainWindow() && Zotero.getMainWindow().InstPDF_Menu) {
      Zotero.getMainWindow().InstPDF_Menu.destroy();
    }
  } catch (e) {}
  if (chromeHandle) {
    chromeHandle.destruct();
    chromeHandle = null;
  }
}
