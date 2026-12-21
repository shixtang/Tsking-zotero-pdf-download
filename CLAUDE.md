# CLAUDE.md

This file provides guidance to coding agents when working with code in this repository.

## Project Overview

This is a **Zotero 7–10** bootstrapped plugin (XPI format, pure JS without TypeScript build overhead) for batch-downloading PDFs from institutional databases using DOI, plus Elsevier XML / XML→Markdown / PDF export.

## Build & Package

```bash
npm run build
# or
node build.js
```

`build.js` validates `manifest.json` compatibility fields, runs JS syntax checks (`vm.Script`) and XHTML well-formedness checks (`@xmldom/xmldom`), excludes non-runtime docs (`README.md`), and packs `zotero-pdf-downloader/` into `releases/tsking-pdf-download-v{version}.xpi`.

Install in Zotero 7–10 via **Tools → Plugins → Install Plugin From File** (restartless lifecycle supported).

## Architecture

### Entry Point (`zotero-pdf-downloader/bootstrap.js`)

Follows the Zotero 7–10 restartless bootstrapped lifecycle:
1. `startup({ id, version, resourceURI, rootURI })`: runs immediately (NEVER `await Zotero.initializationPromise` inside `startup()` because `Zotero.init()` awaits `Zotero.Plugins.init()` before resolving it — awaiting it causes a startup deadlock!), registers chrome `content` via `aomStartup.registerChrome()` (Zotero 7–10 auto-registers root `locale/<lang>/*.ftl`), loads core scripts into `pluginScope` (exposed at `Zotero.InstPDF`), registers the preferences pane (`prefs.xhtml`, `prefs-ui.js`, `prefs.css`), registers `Zotero.MenuManager` menus on Zotero 8–10, and attaches to any already-open main windows.
2. `onMainWindowLoad({ window })` / `onMainWindowUnload({ window })`: idempotent per-window hooks (`WeakSet`) that inject `instpdf.ftl` via `window.MozXULElement.insertFTLIfNeeded("instpdf.ftl")`, expose compatibility globals, and attach/remove Zotero 7 XUL context menu fallbacks when `Zotero.MenuManager` is unavailable.
3. `shutdown()`: unregisters `MenuManager` items, cleans up per-window fallbacks and globals, unregisters the preference pane (`Zotero.PreferencePanes.unregister`), deletes `Zotero.InstPDF`, and calls `chromeHandle.destruct()`.

### Localization (`zotero-pdf-downloader/locale/`)

Fluent `.ftl` bundles live at `locale/en-US/instpdf.ftl` and `locale/zh-CN/instpdf.ftl`.

### Core Modules (`zotero-pdf-downloader/chrome/content/scripts/core/`)

- `utils.js` (`InstPDF_Utils`) — native async `sleep()` (no Bluebird), `IOUtils`/`PathUtils` file helpers (`writeBinaryFile`, `writeTextFile`, `isPdfFile`, `copyFileToDir`, `removeFileQuietly`), `filePicker.mjs` directory picker, Zotero 7–10 compatible `ProgressWindow` tracker (no removed `tick.png`), async `getFilePathAsync()` attachment helpers, deduplicated selection/collection traversal, `Zotero.HTTP.request` JSON helper.
- `prefs-manager.js` (`InstPDF_Prefs`) — wrapper around `Zotero.Prefs` (`instpdf.` branch, reading default `prefs.js` values properly) with `get`, `getBool`, `getInt`, `getString`, `set`, `setString`, `setBool`, `setInt`, `clear`.
- `xml-to-md.js` (`InstPDF_XmlToMd`) — Elsevier XML-to-Markdown converter using safe `DOMParser` lookup, numeric DOM node types, recursive direct-child `<ce:section>` traversal (preventing nested section duplication), and escaped GFM tables.
- `institutional-pdf.js` (`InstPDF_Core`) — unified batch download engine (`runBatch`) supporting per-item routing (`elsevierAction`: `xml` / `xmlmd` / `pdf`), publisher resolution (`DEFAULT_PUBLISHERS` + modern RSC decoding + cached `discoveredPublishers`), non-destructive CrossRef metadata enrichment (including `volume`, `issue`, `pages`, and JATS-cleaned abstract), single-attachment sanitized PDF renaming, and async external directory export.
- `menu.js` (`InstPDF_Menu`) — dual-stack menu registration: `Zotero.MenuManager.registerMenu` (`main/library/item`, `main/library/collection`) on Zotero 8–10, with per-window XUL fallback (`#zotero-itemmenu`, `#zotero-collectionmenu`) on Zotero 7.

### Preferences (`prefs.xhtml`, `prefs.css`, `prefs-ui.js`, `prefs.js`)

All default preferences are declared in `zotero-pdf-downloader/prefs.js` under `extensions.zotero.instpdf.*`. `prefs.css` supports Zotero Light & Dark Mode via CSS variables + `prefers-color-scheme: dark`. `prefs-ui.js` handles debounced saving, `retry = 0` support, native directory browsing, API key visibility toggle, and discovered-rule cache clearing.
