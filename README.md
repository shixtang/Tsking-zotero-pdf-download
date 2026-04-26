# Tsking PDF Async Download

[English](#english) | [中文](#中文)

---

<a name="english"></a>
## English

A Zotero 7 plugin for batch-downloading PDFs from institutional databases using DOI. Supports direct PDF links, HTML page parsing, and publisher APIs.

### Features

- **Batch download** — right-click on items or collections to download all PDFs at once
- **Publisher auto-detection** — identifies publisher from DOI prefix and uses the appropriate download strategy
- **Rate limiting & cooldown** — automatic delay and cooldown to avoid IP bans
- **Elsevier XML support** — download full-text XML or convert to Markdown via the Elsevier API
- **Generic DOI resolver** — automatically resolves unknown publishers via `doi.org` → article page → PDF extraction. Discovered rules are cached for future use
- **Manual fallback** — when auto-resolution fails, a prompt allows you to paste the PDF URL directly
- **External output directory** — optionally save files to `{dir}/pdf/`, `{dir}/xml/`, `{dir}/md/` in addition to importing into Zotero
- **Metadata retrieval** — fetches title, authors, year, venue, abstract from CrossRef after download
- **PDF renaming** — renames PDF attachments using a customizable template with variables: `{year}`, `{volume}`, `{issue}`, `{pages}`, `{title}`, `{doi}`, `{authors}`

### Supported Publishers

| Publisher | DOI Prefix | Mode |
|-----------|-----------|------|
| Springer | 10.1007 | Direct |
| BMC | 10.1186 | Direct |
| Wiley | 10.1002 | Direct |
| Nature | 10.1038 | Parse |
| ACS | 10.1021 | Direct |
| AAAS (Science) | 10.1126 | Parse |
| RSC | 10.1039 | Direct |
| Elsevier | 10.1016 | API (XML / XML→MD) |
| Taylor \\u0026 Francis | 10.1080 | Parse |
| BKCS | 10.5012 | Direct |
| PNAS | 10.1073 | Direct |
| IOP | 10.1088 | Direct |
| *Generic resolver* | *any other* | Auto-discover |

### Installation

1. Download the latest `tsking-pdf-download-v*.xpi` from [Releases](../../releases)
2. In Zotero: **Tools → Plugins → Install Plugin From File**
3. Select the downloaded `.xpi` and restart Zotero

### Usage

1. Select items or a collection in Zotero
2. Right-click → **📄 机构下载** (Institutional Download)
3. The plugin will automatically detect the publisher and download the PDF

For Elsevier items, the action depends on the preference setting:
- **Download XML** — fetches the article XML via Elsevier API
- **XML → Markdown** — converts the XML to Markdown format

### Settings

Open **Edit → Preferences → Tsking PDF Async Download** to configure:

| Setting | Description | Default |
|---------|-------------|---------|
| Concurrency | Simultaneous downloads (1–5) | 2 |
| Request delay | Base delay between requests (ms) | 1500 |
| Timeout | Network request timeout (ms) | 30000 |
| Retry | Retry attempts per item | 1 |
| Skip existing | Skip items that already have PDF/XML/MD | ✓ |
| Fetch metadata | Retrieve metadata from CrossRef after download | ✓ |
| Rename PDF | Enable PDF renaming with customizable template | ✓ |
| Rename template | Template for renaming, e.g. `{year}-{volume}-{issue}-{pages}-{title}` | `{year}-{volume}-{issue}-{pages}-{title}` |
| Generic resolver | Auto-resolve unknown publishers via doi.org | ✓ |
| Elsevier API Key | Your Elsevier `X-ELS-APIKey` for XML access | — |
| Elsevier action | `xml` or `xmlmd` | `xml` |
| Output directory | External save location (optional) | — |
| User-Agent | Custom User-Agent string | Chrome 120 |
| Debug | Enable debug logging | — |

### Building

```bash
node build.js
```

This packages `zotero-pdf-downloader/` into `tsking-pdf-download-v{version}.xpi`.

### API Key

The Elsevier XML feature requires an API key. You can obtain one for free at [Elsevier Developers](https://dev.elsevier.com/). The key is stored locally in Zotero preferences and is **never uploaded anywhere**.

---

<a name="中文"></a>
## 中文

Zotero 插件，用于在机构网络环境下批量下载学术论文 PDF，并支持 Elsevier XML / Markdown 导出。

### 功能特性

- **批量下载**：支持对选中的条目或整个集合进行批量下载
- **多出版商支持**：自动识别 DOI 前缀，匹配对应的下载策略
- **未知 DOI 通用解析**：对未收录的出版商，自动通过 doi.org → 文章页面 → 提取 PDF 链接下载，成功后自动记录规则
- **手动回退**：通用解析失败时，可弹窗手动粘贴 PDF 链接下载
- **Elsevier 专属**：支持下载 Elsevier 文献的 XML 原文，或转换为 Markdown
- **外部输出目录**：可设置外部目录，自动分类保存到 `pdf/`、`xml/`、`md/` 子文件夹
- **元数据补全**：下载后自动从 CrossRef API 获取标题、作者、年份、摘要等元数据
- **智能重命名**：PDF 附件自动重命名，支持自定义模板，可选变量：{year} {volume} {issue} {pages} {title} {doi} {authors}
- **并发控制**：可配置并发数和请求间隔，避免被限流
- **防封禁机制**：自动延迟、冷却期和重试机制

### 安装

1. 下载最新版本的 XPI 文件：[Releases](https://github.com/shixtang/Tsking-zotero-pdf-download/releases)
2. 打开 Zotero → 工具 → 插件 → 从文件安装插件
3. 选择下载的 XPI 文件，重启 Zotero

### 使用

#### 单条下载

在 Zotero 文献条目上右键 → **📄 机构下载**

#### 批量下载

在 Zotero 集合（文件夹）上右键 → **📄 机构下载（批量）**

#### Elsevier 文献处理

对于 DOI 前缀为 `10.1016` 的 Elsevier 文献，可在设置面板中选择处理方式：
- **下载 XML**：下载原始 XML 文件
- **下载 XML → Markdown**：下载 XML 并自动转换为 Markdown

### 支持的出版商

| 出版商 | DOI 前缀 | 模式 |
|--------|----------|------|
| Springer | 10.1007 | 直链下载 |
| BMC | 10.1186 | 直链下载 |
| Wiley | 10.1002 | 直链下载 |
| Nature | 10.1038 | 页面解析 |
| ACS | 10.1021 | 直链下载 |
| AAAS (Science) | 10.1126 | 页面解析 |
| RSC | 10.1039 | 直链下载 |
| Elsevier | 10.1016 | API 下载 |
| Taylor \\u0026 Francis | 10.1080 | 页面解析 |
| BKCS | 10.5012 | 直链下载 |
| PNAS | 10.1073 | 直链下载 |
| IOP | 10.1088 | 直链下载 |
| *通用解析* | *其他* | 自动发现 |

### 设置

打开 Zotero 首选项 → **Tsking PDF Async Download**

#### 下载参数

- **并发数**：同时下载的文献数量（推荐 1-2）
- **请求间隔**：两次请求之间的延迟（建议 ≥1500ms）
- **超时**：网络请求超时时间
- **重试次数**：失败后的重试次数
- **跳过已有 PDF 的条目**：避免重复下载

#### 出版商 API

- **Elsevier API Key**：填写 [Elsevier Developer Portal](https://dev.elsevier.com/) 申请的 API Key
- **Elsevier 处理方式**：选择 XML 或 XML→Markdown

#### 元数据与重命名

- **下载后获取元数据**：自动从 CrossRef 补全标题、作者、摘要等信息
- **启用 PDF 重命名**：自动重命名下载的 PDF 文件
- **重命名模板**：自定义文件名模板，示例：`{year}-{volume}-{issue}-{pages}-{title}`，可用变量：{year} {volume} {issue} {pages} {title} {doi} {authors}(第一作者姓)
- **启用未知 DOI 通用解析**：对未收录的出版商自动尝试通用解析（默认开启）

#### 外部输出目录（可选）

- **启用外部输出目录**：将下载的文件额外保存到指定目录
- **输出目录路径**：PDF 保存到 `{目录}/pdf/`，XML 到 `{目录}/xml/`，MD 到 `{目录}/md/`

### 注意事项

1. **必须在机构网络环境下使用**，插件本身不提供绕过付费墙的功能
2. **并发过高会导致 IP 被暂时封禁**，建议保持默认设置
3. Wiley/ACS/Nature/AAAS 等出版商会自动增加 2.5 倍延迟
4. 触发限流后会自动进入冷却期

### 隐私声明

- 插件不会上传任何个人数据
- Elsevier API Key 仅保存在本地 Zotero 配置中

---

## License

MIT
