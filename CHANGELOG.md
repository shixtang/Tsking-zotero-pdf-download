# Changelog

All notable changes to **Tsking Research Assistant（科研助手）** are documented in this file.

## [1.6.0] - 2026-12-24

- Preview and copy a local diagnostic report in Download Center. Only include aggregate counts, queue use and classified errors from the selected task.
- Enable confirmed submission when built with a feedback URL. The separate Cloudflare Worker verifies a private GitHub repository and rate limits submissions.

## [1.5.11] - 2026-12-24

- Adapt the staggered source selection used by [scansci-pdf v1.18.2](https://github.com/Rimagination/scansci-pdf/blob/v1.18.2/src/scansci_pdf/sources/__init__.py). Prefer responsive sources per DOI prefix for this session. A slow lookup can overlap with one other source after 1.5 seconds. Only the first validated PDF is imported.
- Check DOI-matched open copies in OpenAIRE, Europe PMC full-text links and Crossref PDF records. Reuse the existing lookup limits and cooldowns, and show active sources in the download center.

## [1.5.10] - 2026-12-24

- Bound open-access network lookups and native PDF discovery. Skip throttled metadata services during cooldown instead of occupying all queue slots with automatic retries. Late downloads cannot import duplicate attachments.
- Show the current lookup source and queue length in the download center.

## [1.5.9] - 2026-12-24

- Schedule main downloads (configured limit, default 5), supplementary materials (4), open-access fallback (3) and verification (1) independently. Show active slots in the download center and count each paper once after all its stages settle.

## [1.5.8] - 2026-12-24

- Select a download summary count to show the matching papers and reasons. Select the same count again to show all papers.

## [1.5.7] - 2026-12-24

- Rename the plugin to Tsking Research Assistant（科研助手）. Keep the Zotero extension ID, preference branch, update URL and local API identifier unchanged.

## [1.5.6] - 2026-12-24

- Default to five concurrent downloads and retain explicit user settings. Persist each setting independently in the Zotero profile and show save status.
- Restrict XPI contents to plugin resources and reject non-empty credential defaults at build time.

## [1.5.5] - 2026-12-24

- Adapt SI discovery from [scansci-pdf v1.18.2](https://github.com/Rimagination/scansci-pdf/blob/v1.18.2/src/scansci_pdf/supplementary.py). Detect extensionless publisher endpoints, PLOS corpus redirects and additional Office, gzip and text attachments. Filter main article PDFs and combine Elsevier XML with links captured from the article.
- On HTTP 401/403 retry only on the publisher origin already verified in this batch. Keep anonymous redirects, strict size limits, source deduplication and separate SI reporting.

## [1.5.4] - 2026-12-24

- Check DOI-matched, versioned PMC main PDFs before prompting. Continue to other repositories when a candidate is invalid. Closing a verification window or timing out allows a background lookup through remaining sources, including Semantic Scholar and Zotero. Show progress and final source in the download center.

## [1.5.3] - 2026-12-24

- Discover supplementary attachments in Elsevier article XML for new and existing PDFs. Respect size limits and report when archive or publisher information is unavailable.

## [1.5.2] - 2026-12-24

- Prevent duplicate collection, item and Tools menu entries during startup or extension reload. Remove leftover legacy menu elements and register each native menu only once.

## [1.5.1] - 2026-12-24

- New downloads prompt for manual verification as needed. Closing the viewer, a timeout, or verification failure suppresses further prompts for that site in the batch. Explicit relay and headless modes remain available.
- SI discovery reads links from the article already opened in Zotero. When enabled, it can use Europe PMC, public PMC inventories and article XML, and ACS component metadata via Crossref. The configured per-file limit still applies.
- Distinguish blocked article pages from failed SI file downloads, recognize explicitly marked JPEG/PNG supplements, and reject truncated archives.

## [1.3.0] - 2026-12-23

### Added
- **Built-in Zotero AI Research Assistant (`ai-panel.xhtml` / `ai-panel.js` / `ai-agent.js`)**:
  - Open directly from right-click on any collection/item or **Tools → Tsking AI Research Assistant** (`Zotero.MenuManager` on Zotero 8–10 + XUL fallback on Zotero 7).
  - Supports OpenAI-compatible APIs (OpenAI / DeepSeek / Gemini / local Ollama) with Tool Calling, **Confirmation Action Cards** (`dryRun` preview + approve/reject before mutations), **Scholarly Paper Discovery Cards** (OpenAlex / CrossRef search → checkbox import & auto-download), and zero-token `/` slash commands (`/audit`, `/download`, `/status`, `/relay`, `/import`, `/search`, `/undo`).
- **One-Click Relay Verification & Async Job Queue (`job-manager.js` + `institutional-pdf.js`)**:
  - AI batch downloads run in `relay` mode by default: encountering Cloudflare / WAF / institutional SSO silently defers blocked items into per-host verification groups instead of stalling with mid-batch popups.
  - Clicking **「一键接力验证并续传」** (or invoking `relay_verify_host`) opens Zotero's visible viewer once per blocked host, then automatically reuses the authenticated session cookie jar to finish all remaining papers from that host silently.
  - Supports live progress bars, pause/resume/cancel, and automatic post-download failure/verification tagging or subcollection sorting.
- **Zotero Collection & Library Automation Primitives with Undo (`library-ops.js`)**:
  - Read: hierarchical collection tree, missing-attachment & publisher breakdown audit, library search, OpenAlex/CrossRef discovery.
  - Write (with `dryRun` preview & session `undo`): idempotent collection/subcollection creation, batch tagging/moving/copying, DOI batch import (with CrossRef enrichment & deduplication), and RIS text import.
- **Local Control API + Native Streamable HTTP MCP + Thin Stdio MCP (`local-api.js`, `mcp-server/index.js`)**:
  - Registers authenticated loopback endpoints on `http://127.0.0.1:23119/instpdf/*` (with DNS-rebinding Host validation and auto-generated Bearer/`X-InstPDF-Token` token), including native Streamable HTTP MCP at `/instpdf/mcp` and a zero-dependency Node.js stdio MCP bridge (`mcp-server/index.js`) for Antigravity, Claude Code, Codex, and Cursor.
  - Preferences pane adds AI configuration (with Test Connection & Open Panel buttons) and Local API / MCP token management (Show/Hide, Copy, Regenerate, Copy MCP Config).

## [1.2.3] - 2026-12-23

### Fixed
- **Fixed Interactive Viewer Hanging on Loaded Wiley / ACS / RSC Article Pages (`institutional-pdf.js`)**:
  - Removed the overly broad bare `challenge-platform` and `challenge.js` substring checks from `isChallengePageHtml()`. Cloudflare injects invisible `/cdn-cgi/challenge-platform/scripts/jsd/...` beacons into already-passed 200 OK publisher article pages, which previously caused the viewer to treat loaded articles as still challenged for the full 120s timeout and prevented same-domain session reuse.
  - Added article-metadata fast recognition (`citation_pdf_url`, `citation_title`, `citation_doi`, `dc.title`, ScienceDirect `pdfDownload`) alongside strict active-challenge DOM/title checks (`Just a moment...`, `window._cf_chl_opt`, `#challenge-running`, `.cf-browser-verification`, `#captcha-box`, `AwsWafIntegration`).
- **Improved Wiley & Silverchair PDF Link Extraction (`institutional-pdf.js`)**:
  - Normalized Wiley `onlinelibrary.wiley.com/doi/pdf/` and `/doi/epdf/` links to `/doi/pdfdirect/` (matching Zotero's official Wiley Online Library translator) so `citation_pdf_url` downloads raw `application/pdf` instead of Wiley's HTML PDF wrapper.
  - Added Silverchair `a.article-pdfLink` and `a#pdf-link[data-article-url]` extractors for 2026 ACS / RSC article pages, and aligned `downloadViaInteractiveViewer` publisher lookup with `discoveredPublishers`.

---

## [1.2.2] - 2026-12-23

### Fixed
- **Fixed Zotero 10 Interactive Viewer Auto-Closing in ~5ms (`institutional-pdf.js`)**:
  - In Gecko / Zotero 10, a newly opened `Zotero.openInViewer` window starts on transient `about:blank` whose `document.readyState` is already `"complete"`. Previously this caused `downloadViaInteractiveViewer` to skip waiting for `basicViewer.xhtml`'s `"load"` event, fail to locate `<browser>`, attach `"unload"` to `about:blank`, and immediately close the viewer when `basicViewer.xhtml` replaced `about:blank`.
  - Added strict `isBasicViewerReady()` verification (`readyState === "complete"` + `basicViewer.xhtml` URI + `<browser>` element present), paired with Zotero's canonical `Services.wm` close listener (`onOpenWindow`/`onCloseWindow`/`onWindowTitleChange`) before `openInViewer`, and deferred `unload` attachment until `basicViewer.xhtml` has finished loading.
- **Fixed Zotero 10 Cookie Loss in Session-Reused PDF Downloads (`institutional-pdf.js`)**:
  - In Zotero 10, `Zotero.HTTP.download()` is implemented via `fetch()` without `credentials: "include"`, causing cross-origin PDF downloads to strip `cf_clearance` and institutional session cookies. Switched interactive-viewer 2A downloads and same-domain session-reuse downloads to `downloadBinaryWithCookies()` backed by `Zotero.HTTP.request(..., { responseType: "arraybuffer" })` (which preserves the full Firefox/Zotero cookie jar).
- **Fixed `doi.org` Redirector & Auto-Learned Host Resolution (`institutional-pdf.js`)**:
  - Excluded redirector hosts (`doi.org`, `dx.doi.org`, `linkinghub.elsevier.com`) when deriving `hostHint` and looked up auto-learned `discoveredPublishers` entries in `downloadSingle`, so ACS/RSC/Wiley and learned publishers accurately pre-register the true publisher host with `Zotero.VersionHeader.registerPlainUAHost()` and never poison `_batchCancelledViewerHosts` with `"doi.org"`.
  - Deferred `_batchVerifiedViewerHosts` recording until a verified PDF is actually captured, preventing SSO/login landing pages from prematurely marking a host as verified.
- **Hardened Viewer HTML Polling & MIME Interception (`institutional-pdf.js`)**:
  - Added a 2.5s `Promise.race` timeout around `PageData` `documentHTML` IPC queries (with direct same-process `contentDocument` fast path), split `MIMETypeHandler` `nsILoadContext` lookups into independent `try/catch` guards matching Zotero 10's `browserRequest.js`, scanned all `<script type="application/json">` blocks for ScienceDirect `pdfDownload` signed URLs, and returned explicit user-cancel/timeout feedback (`needsManualDownload: true`) instead of silently falling back to the earlier 403 error.

---

## [1.2.1] - 2026-12-23

### Fixed & Hardened
- **Safe Hot-Upgrade & Zero Global Startup Side Effects (`bootstrap.js`)**:
  - Added XPI JAR archive cache invalidation (`flush-cache-entry`) and `Services.scriptloader.loadSubScriptWithOptions(..., { ignoreCache: true })` so in-place plugin upgrades on Zotero 10 never mix stale bytecode/JAR entries with newly installed scripts.
  - Removed global `initPlainUAHosts()` mutation from `startup()` (hosts are now registered strictly on-demand via `Zotero.VersionHeader.registerPlainUAHost()` only when the interactive viewer opens that host, matching Zotero's built-in `browserRequest.js`).
  - Added `abortActiveViewers()` cleanup in `shutdown()` to cleanly close any active viewer windows on disable/uninstall/upgrade.
- **Interactive Viewer Deadlock & Main-Thread Freeze Fixes (`institutional-pdf.js`)**:
  - Fixed a permanent `_viewerLock` deadlock when `Zotero.openInViewer` returns an already-loaded window (`readyState === "complete"`) by resolving immediately and adding a 5s load fallback timeout.
  - Replaced global `Services.wm.addListener` with direct window `unload` listeners, throttled `PageData` `documentHTML` polling (only on URL change or every ≥2s, 1s loop sleep) to prevent multi-MB DOM IPC flooding on the main thread, and isolated `Zotero.MIMETypeHandler` interception per `nsIChannel` via a `WeakSet`.
  - Capped pre-batch OpenAlex OA prefetch to multi-item batches (≥2 DOIs, 1 request, 5s timeout) so single-item and VPN-proxied downloads never stall at startup.
- **Fast Bounded PDF Page Counting (`utils.js`)**: upgraded `estimatePdfPageCount()` to fast-path head 128 KB + tail 256 KB (and cap fallback at 1 MB head + 2 MB tail) instead of decoding up to 25 MB on the main thread.
- **Preferences UI Idempotency (`prefs-ui.js`)**: guarded `init()` with `_initialized` to avoid redundant 4× initialization on Zotero 10.

---

## [1.2.0] - 2026-12-23

### Added & Enhanced
- **Elsevier Official Object EID Two-Step PDF API**: in `pdf` mode, the plugin now fetches `GET /content/article/doi/{doi}?view=FULL` (XML), ranks and extracts the main article PDF `attachment-eid` (preferring `-main.pdf` / `-mainext.pdf` while filtering out `mmc*` supplementary files), and downloads the official full PDF via `GET /content/object/eid/{eid}` before falling back to Article PDF API, Zotero built-in lookup, OA repositories, or the visible viewer.
- **Zotero Interactive Visible Viewer + Same-Domain Cookie Reuse**:
  - Registers major institutional publisher hosts (`pubs.acs.org`, `pubs.rsc.org`, `onlinelibrary.wiley.com`, `www.sciencedirect.com`, `www.preprints.org`, `curate.nd.edu`, etc.) with `Zotero.VersionHeader.registerPlainUAHost()` and defaults to Zotero's authentic plain Firefox UA matching Gecko's TLS fingerprint.
  - When a subscribed site returns HTTP 403/WAF or institutional login, opens the article inside Zotero's official visible viewer (`Zotero.openInViewer`) so the user can complete verification/login once in the visible UI; automatically extracts Silverchair (`article-pdf` / `citation_pdf_url`), Preprints, Figshare/CurateND, or ScienceDirect signed PDF links (or captures downloaded PDFs via `Zotero.MIMETypeHandler`), and reuses the authenticated Zotero cookie session silently for subsequent items from the same publisher in the batch.
- **Wiley Official TDM API (`10.1002`)**: added optional `Wiley TDM Token` (`Wiley-TDM-Client-Token`) setting in Preferences for direct official API PDF downloads.
- **Multi-Source Legal OA Fast Fallback & PLOS Support**: added pre-batch OpenAlex bulk OA prefetch (40 DOIs/request) plus Unpaywall and Europe PMC fallback (preferring third-party repositories when publisher hosts are blocked), and built-in `PLOS (10.1371)` fast lane.
- **Per-Domain Cooldown & `429`/`403` Separation**: replaced global cooldown with per-host cooldowns triggered strictly by HTTP `429` (`Too Many Requests`), so a single `403` challenge on ACS/RSC no longer stalls other publishers for 30s.
- **PDF Tail `%%EOF` Integrity Guard**: upgraded `isPdfFile()` to verify both `%PDF-` header and `%%EOF` trailer within the last 2 KB to reject truncated downloads.

---

## [1.1.6] - 2026-12-21

### Changed
- **Restored original `v1.0.5` download pipeline for all non-Elsevier publishers** (ACS, RSC, Springer, Wiley, Nature, AAAS, Taylor & Francis, PNAS, IOP, BKCS, and generic DOI resolver):
  - Removed custom `User-Agent` / `Accept` header injection in `verifyPdfUrl` and `parsePdfUrlFromPage` so Zotero uses its authentic native Firefox/Gecko headers matching its TLS fingerprint.
  - Restored `HEAD 403/405` pass-through to `GET` (`Zotero.HTTP.download`) without premature WAF abort, and restored original `downloadSingle` / `downloadWithReferer` headers (`Accept: application/pdf`, `Chrome/120` default `userAgent`) without intercepting non-Elsevier items with `addAvailableFile`.
  - Preserved all Elsevier (`10.1016`) enhancements (`view=FULL`, `X-ELS-Insttoken`, `/Root -> /Pages -> /Count` 1-page preview rejection, Zotero built-in ScienceDirect lookup), Zotero 7–10 compatibility, deferred `ProgressWindow` close timer, built-in arXiv (`10.48550`), and `{doi}` cache safety validation.

---

## [1.1.5] - 2026-12-21

### Fixed
- **Fixed multi-MB 1-page Elsevier preview PDFs bypassing the preview filter**:
  - Removed the `sizeKB >= 300` shortcut in `downloadElsevierViaAPI`: Elsevier API generates 1-page previews for non-OA papers by rewriting `/Root -> /Pages` to `/Count 1` while leaving all full-text pages and figures as orphaned PDF objects (so 1-page previews can be 5+ MB). Elsevier API PDFs are now accepted only when visible page count `>= 2` or the article is explicitly Open Access; otherwise the preview is discarded and resolution delegates to Zotero's built-in `addAvailableFile`.
  - Upgraded `InstPDF_Utils.estimatePdfPageCount()` to trace the authoritative PDF page tree (`last /Root -> /Catalog /Pages -> /Count`) across the full file (with head+tail sampling for >25 MB PDFs and `/Linearized /N` fallback), accurately ignoring orphaned `/Type /Pages` objects and handling EOF trailers past 512 KB.

---

## [1.1.4] - 2026-12-21

### Fixed
- **Fixed persistent `ProgressWindow` popup in Zotero 10**: deferred `startCloseTimer()` until after `chrome://zotero/content/progressWindow.xhtml` finishes loading (Zotero 10's `startCloseTimer` is not wrapped in `_deferUntilWindowLoad`, so synchronous calls right after `show()` attached the timer to transient `about:blank` and were discarded on document load).
- **Fixed critical duplicate-PDF bug in auto-learned publisher cache (`discoveredPublishers`)**:
  - `learnPublisherPattern` now strictly requires `{doi}` placeholders and falls back to `https://doi.org/{doi}` instead of saving a hardcoded single-article URL when the redirected article URL does not contain the full DOI (which previously caused all subsequent `10.48550` arXiv papers to download copies of the first paper).
  - `getDiscoveredPublishers` automatically validates and purges legacy corrupted or built-in-overridden cached entries on read.
  - Added built-in direct **arXiv (`10.48550`)** publisher support (`https://arxiv.org/pdf/{id}.pdf`).
- **Improved WAF/anti-bot diagnostics and Zotero native PDF fallback**:
  - Passed `successCodes: false` to `Zotero.HTTP.request` in `verifyPdfUrl`, `parsePdfUrlFromPage`, and DOI resolution so HTTP 403/405/202 responses are inspected instead of silently swallowed.
  - Added `detectWafChallenge()` to explicitly identify Cloudflare (`403` + `cf-mitigated: challenge`), Akamai (`bm-verify` / Akamai interstitial), and AWS WAF (`202` + `x-amzn-waf-action: challenge`) blocks, avoiding useless retries and blocking modal prompts in batch mode.
  - Extended automatic fallback to Zotero's built-in `Zotero.Attachments.addAvailableFile` / `addAvailablePDF` across all publishers when direct/parse resolution fails or encounters WAF challenges.
  - Reused the HTML fetched during `doi.org` resolution in generic parsing to eliminate redundant second GET requests.

---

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
