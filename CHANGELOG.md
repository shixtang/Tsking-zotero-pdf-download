# Changelog

All notable changes to **Tsking PDF Async Download** are documented in this file.

## [1.1.3] - 2026-12-21

### Fixed
- **Fixed ScienceDirect `CPE00001` error on Elsevier PDF downloads**: removed direct calls to unsigned `/pdfft?isDTMRedir=true&download=true` URLs (missing dynamic `md5` & `pid` parameters) and delegated non-API Elsevier PDF resolution directly to Zotero's built-in `Zotero.Attachments.addAvailableFile` (which uses Zotero's official `ScienceDirect.js` translator to extract signed `md5` + `pid` PDF URLs and checks OA copies). Also added signed `pdfDownload.urlMetadata` JSON parsing to `parsePdfUrlFromPage`.

---

## [1.1.2] - 2026-12-21

### Elsevier Enhancements
- **Full-text XML (`view=FULL`) + `X-ELS-Insttoken` support**: added optional `Elsevier InstToken` preference (`extensions.zotero.instpdf.elsevierInstToken`) with masked input and show/hide toggle in Preferences, and appended `view=FULL` to Elsevier XML retrieval requests.
- **Eliminated forced external browser redirect for Elsevier PDFs**:
  - Added PDF page-count estimation (`estimatePdfPageCount`) to accurately detect 1-page Elsevier API previews instead of rejecting short multi-page PDFs solely by file size.
  - When Elsevier API returns only a 1-page preview on an institutionally subscribed network, the plugin no longer calls `Zotero.launchURL()` to jump to an external browser; instead it retrieves the official ScienceDirect PII via Elsevier Meta API and downloads the full PDF in-Zotero via Zotero 10's native `Zotero.BrowserRequest.downloadPDF()` (hidden browser + in-Zotero captcha viewer fallback) and Zotero 7–10's built-in `Zotero.Attachments.addAvailableFile` / `addAvailablePDF`, preserving metadata enrichment, template renaming, and external directory export.

---

## [1.1.1] - 2026-12-21

### Fixed
- **Fixed Zotero startup deadlock (`AppHangB1`)**: removed `await Zotero.initializationPromise` from `bootstrap.js` `startup()` (in Zotero 7–10, `Zotero.init()` awaits `Zotero.Plugins.init()` before resolving `initializationPromise`, so awaiting it inside `startup()` caused a circular deadlock on restart).
- **Fixed Fluent `.ftl` discovery in Zotero 10**: updated `build.js` to include explicit trailing-slash directory entries (`locale/`, `locale/en-US/`, `locale/zh-CN/`) required by `aomStartup.enumerateJARSubtree()`, and removed duplicate `locale` entries from `aomStartup.registerChrome()`.
- Aligned `bootstrap.js` with official Zotero 7–10 guidelines: fast exit on `APP_SHUTDOWN` and zero cross-compartment window borrows.

---

## [1.1.0] - 2026-12-21

### Zotero 7–10 Compatibility
- Updated `manifest.json` compatibility bounds to `strict_min_version: "7.0"` and `strict_max_version: "10.*"`, and pointed `update_url` to the repository `update.json` (required by Zotero 10's manifest validator).
- Rebuilt `bootstrap.js` with full Zotero 7–10 restartless lifecycle (`startup`, `onMainWindowLoad`, `onMainWindowUnload`, `shutdown`), multi-window support, isolated `Zotero.InstPDF` namespace, and clean teardown of `PreferencePanes`, `MenuManager`, and `chromeHandle`.
- Added dual-stack context menu registration: native `Zotero.MenuManager.registerMenu` (`main/library/item`, `main/library/collection`) + Fluent `.ftl` localization (`locale/zh-CN/instpdf.ftl`, `locale/en-US/instpdf.ftl`) on Zotero 8–10, with automatic per-window XUL fallback on Zotero 7.
- Migrated legacy synchronous XPCOM file streams to native async `IOUtils` / `PathUtils`, replaced `att.getFilePath()` with `att.getFilePathAsync()`, and replaced removed Bluebird `Zotero.Promise.delay` with native `sleep()`.
- Fixed `ProgressWindow` icons across Zotero 7–10 by removing the deleted `chrome://zotero/skin/tick.png` asset.
- Extracted Dark Mode–aware stylesheet `prefs.css` using CSS variables and `@media (prefers-color-scheme: dark)`.

### Added & Improved
- Added **PDF** mode to Elsevier (`10.1016`) actions (`xml` / `xmlmd` / `pdf`) and unified all batch downloads into a single `runBatch` engine with consistent retries, per-publisher rate limiting, 429/403 exponential cooldown, and accurate completion progress.
- Improved CrossRef metadata enrichment: single-call fetch (no duplicate requests), fills missing `volume`, `issue`, `pages`, and JATS-cleaned abstracts (preserving chemical formulas like `CO2` / `CH4`) without overwriting existing non-empty fields.
- Added native folder picker button (`filePicker.mjs` with fallback) for external output directory, cached rule count + one-click clear button, and Elsevier API Key visibility toggle in Preferences.
- Upgraded collection prompt to 3-way confirmation (recursive / current-only / cancel) and deduplicated items across nested collections.
- Upgraded `build.js` with manifest, JS syntax, and XHTML validation, automatic exclusion of non-runtime docs, and output archiving to `releases/tsking-pdf-download-v{version}.xpi`.

### Fixed
- Fixed `InstPDF_Prefs.setString` missing method that prevented caching auto-discovered publisher rules.
- Fixed `Zotero.Prefs.get` second-argument misuse and added all missing defaults to `prefs.js`.
- Fixed `retry = 0` being overwritten back to `1` in Preferences UI.
- Fixed unsanitized filenames when saving to external output directory and restricted PDF renaming to only the newly imported attachment (with empty-separator collapsing and Group Library `libraryID` support).
- Fixed modern RSC DOI year/journal decoding (e.g. `10.1039/D4CS...`) with `doi.org` parse fallback.
- Fixed nested `<ce:section>` duplication and unescaped table pipes in Elsevier XML→Markdown conversion.

---

## [1.0.5 / v1.0.4 tag] - 2026-04-26
- Applied CrossRef metadata before PDF filename generation and external directory export.
- Added customizable PDF renaming template using full title and variables (`{year}`, `{volume}`, `{issue}`, `{pages}`, `{title}`, `{doi}`, `{authors}`).
- Updated README with rename template documentation.

## [1.0.2] - 2026-04-23
- Added generic DOI resolver for unknown publishers and BMC (`10.1186`) support.
- Fixed DOI normalization to strip `https://doi.org/` prefix and added missing `User-Agent` header in `downloadSingle`.

## [1.0.0] - 2026-04-23
- Initial release of Tsking PDF Async Download for Zotero 7 (institutional batch PDF download, Elsevier XML / XML→Markdown, CrossRef metadata, bilingual README).
