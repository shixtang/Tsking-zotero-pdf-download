# Tsking PDF Async Download

A Zotero 7 plugin for batch-downloading PDFs from institutional databases using DOI. Supports direct PDF links, HTML page parsing, and publisher APIs.

## Features

- **Batch download** — right-click on items or collections to download all PDFs at once
- **Publisher auto-detection** — identifies publisher from DOI prefix and uses the appropriate download strategy
- **Rate limiting & cooldown** — automatic delay and cooldown to avoid IP bans
- **Elsevier XML support** — download full-text XML or convert to Markdown via the Elsevier API
- **External output directory** — optionally save files to `{dir}/pdf/`, `{dir}/xml/`, `{dir}/md/` in addition to importing into Zotero
- **Metadata retrieval** — fetches title, authors, year, venue, abstract from CrossRef after download
- **PDF renaming** — renames PDF attachments to `DOI.pdf`

## Supported Publishers

| Publisher | DOI Prefix | Mode |
|-----------|-----------|------|
| Springer | 10.1007 | Direct |
| Wiley | 10.1002 | Direct |
| Nature | 10.1038 | Parse |
| ACS | 10.1021 | Direct |
| AAAS (Science) | 10.1126 | Parse |
| RSC | 10.1039 | Direct |
| Elsevier | 10.1016 | API (XML / XML→MD) |
| Taylor & Francis | 10.1080 | Parse |
| BKCS | 10.5012 | Direct |
| PNAS | 10.1073 | Direct |
| AIP | 10.1063 | Direct |
| IOP | 10.1088 | Direct |

## Installation

1. Download the latest `tsking-pdf-download-v*.xpi` from [Releases](../../releases)
2. In Zotero: **Tools → Plugins → Install Plugin From File**
3. Select the downloaded `.xpi` and restart Zotero

## Usage

1. Select items or a collection in Zotero
2. Right-click → **📄 机构下载** (Institutional Download)
3. The plugin will automatically detect the publisher and download the PDF

For Elsevier items, the action depends on the preference setting:
- **Download XML** — fetches the article XML via Elsevier API
- **XML → Markdown** — converts the XML to Markdown format

## Settings

Open **Edit → Preferences → Tsking PDF Async Download** to configure:

| Setting | Description | Default |
|---------|-------------|---------|
| Concurrency | Simultaneous downloads (1–5) | 2 |
| Request delay | Base delay between requests (ms) | 1500 |
| Timeout | Network request timeout (ms) | 30000 |
| Retry | Retry attempts per item | 1 |
| Skip existing | Skip items that already have PDF/XML/MD | ✓ |
| Fetch metadata | Retrieve metadata from CrossRef after download | ✓ |
| Rename PDF | Rename attachment to `DOI.pdf` | ✓ |
| Elsevier API Key | Your Elsevier `X-ELS-APIKey` for XML access | — |
| Elsevier action | `xml` or `xmlmd` | `xml` |
| Output directory | External save location (optional) | — |
| User-Agent | Custom User-Agent string | Chrome 120 |
| Debug | Enable debug logging | — |

## Building

```bash
node build.js
```

This packages `zotero-pdf-downloader/` into `tsking-pdf-download-v{version}.xpi`.

## API Key

The Elsevier XML feature requires an API key. You can obtain one for free at [Elsevier Developers](https://dev.elsevier.com/). The key is stored locally in Zotero preferences and is **never uploaded anywhere**.

## License

MIT
