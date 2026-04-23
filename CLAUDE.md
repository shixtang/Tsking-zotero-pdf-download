# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a Zotero plugin (XPI format) for batch-downloading PDFs from institutional databases using DOI. It adds right-click menu items to Zotero items/collections and resolves PDF URLs via publisher-specific strategies.

## Build & Package

There is no build system. The plugin is packaged manually:

```bash
# From the zotero-pdf-downloader/ directory, create the XPI
cd zotero-pdf-downloader
zip -r ../tsking-pdf-download.xpi *
```

Install in Zotero via Tools → Plugins → Install Plugin From File, then restart Zotero.

## Architecture

### Entry Point

`bootstrap.js` is the plugin bootstrap. It:
1. Waits for Zotero to initialize (`waitForZotero`).
2. Registers the chrome content package and preferences pane.
3. Loads core scripts into the **global scope of the main Zotero window** via `Services.scriptloader.loadSubScript(..., globalScope)`.
4. Calls `InstPDF_Menu.init()` to register right-click menus.

### Module Communication

All core scripts run in the main Zotero window's global scope and communicate via global variables:

- `InstPDF_Utils` — item selection, progress windows, PDF checks, `fetchWithTimeout`
- `InstPDF_Prefs` — preference read/write wrapper around `Zotero.Prefs` / `Services.prefs`
- `InstPDF_Core` — download orchestration, publisher resolution, rate-limiting, XML download
- `InstPDF_XmlToMd` — Elsevier XML-to-Markdown converter (DOMParser-based)
- `InstPDF_Menu` — XUL menu registration (item + collection context menus)

### Download Pipeline

`institutional-pdf.js` defines `DEFAULT_PUBLISHERS`, a map of DOI prefix → publisher config. Each publisher has a `mode`:

- `direct` — construct PDF URL from DOI, verify with HEAD request
- `parse` — fetch article HTML, extract PDF URL via regex/meta rules, verify
- `api` — use publisher API (currently only Elsevier with `X-ELS-APIKey`)

`downloadSingle(item)` resolves the PDF URL, downloads to a temp file, validates the `%PDF-` header, and imports via `Zotero.Attachments.importFromFile()`. If the direct download fails, it retries with a `Referer` header.

`batchDownload(items)` runs concurrent workers (default 2) with per-publisher delay multipliers and jitter. It tracks consecutive failures; on 429/403 it enters an exponential cooldown.

### Preferences

Preferences are stored under `extensions.zotero.instpdf.*` via `prefs.js` defaults and managed through `InstPDF_Prefs`. The UI lives in `prefs.xhtml` + `prefs-ui.js` and is registered via `Zotero.PreferencePanes.register()`.

Key prefs: `concurrency`, `delayBetweenRequests`, `timeout`, `retry`, `skipExisting`, `elsevierApiKey`, `fetchMetadata`, `debug`.

### Adding a Publisher

Edit `DEFAULT_PUBLISHERS` in `chrome/content/scripts/core/institutional-pdf.js`. Fields:
- `name`, `mode` (`direct`/`parse`/`api`), `rate` (`slow`/`normal`/`fast`)
- For `direct`: `pdfUrl: (doi) => url`
- For `parse`: `articleUrl: (doi) => url` plus HTML parse rules in `parsePdfUrlFromPage()`

Parse rules are hardcoded regex/meta matches in `parsePdfUrlFromPage()` (rules 1–14), not the `parseRules` array mentioned in the README.

### Elsevier XML Download & XML→Markdown

The plugin provides two additional right-click actions for Elsevier (DOI prefix `10.1016`) items:

1. **Download Elsevier XML** — calls `api.elsevier.com` with `?httpAccept=text/xml`, saves the response as a `.xml` attachment via `Zotero.Attachments.importFromFile()`.
2. **Download Elsevier XML → Markdown** — downloads XML, then converts it to Markdown using `InstPDF_XmlToMd.elsevierToMarkdown()` and saves as a `.md` attachment.

Both actions are fully asynchronous with the same concurrency/delay/rate-limiting model as PDF downloads. They filter non-Elsevier items automatically and report them as skipped.

`InstPDF_XmlToMd` is a DOMParser-based reimplementation of the Python `Elsevier_Parser` from `xml_md_parser.py`. It uses `getElementsByTagNameNS` with Elsevier namespaces (`http://www.elsevier.com/xml/common/dtd`, `http://www.elsevier.com/xml/common/cals/dtd`) to extract title, abstract, sections, paragraphs, and tables into GitHub-flavored Markdown.
