# Tsking Research Assistant（科研助手）

[English](#english) | [中文](#中文) | [中文操作手册](操作手册.md) | [项目协作规范](AGENTS.md)

> **v1.6.0 正式版** · 源码包含任务中心、补充材料、AI、[MCP](mcp-server/README.md) 和可选反馈。已发布的安装包功能以 [Releases](https://github.com/shixtang/Tsking-zotero-pdf-download/releases) 为准。
>
> The development branch may include features absent from the latest release.

---

<a name="english"></a>
## English

A **Zotero 7 – 10** plugin for batch-downloading PDFs from institutional databases using DOI. Supports direct PDF links, HTML page parsing, and Elsevier API (PDF / XML / XML→Markdown).

### Features

- **Zotero 7–10 native support** — adapts automatically to Zotero 8–10 `Zotero.MenuManager` + Fluent `.ftl` localization (with seamless Zotero 7 XUL fallback), multi-window lifecycle, native async `IOUtils`/`PathUtils`, `filePicker.mjs`, modern `ProgressWindow`, and Dark Mode preferences
- **Batch download** — right-click on items or collections (with explicit recursive / current-only / cancel prompt when subcollections exist) to download in parallel
- **Publisher auto-detection** — identifies publisher from DOI prefix and uses the appropriate strategy (including modern RSC DOI decoding and fallback page parsing)
- **Rate limiting & cooldown** — automatic per-publisher delay multipliers, jitter, configurable retry (`0–5`), and exponential 429/403 cooldown across all download modes
- **Elsevier flexible modes** — choose `XML`, `XML → Markdown`, or `PDF` for Elsevier (`10.1016`) items while non-Elsevier items in the same batch download PDFs seamlessly
- **Generic DOI resolver** — automatically resolves unknown publishers via `doi.org` → article page → PDF extraction and caches discovered rules (clearable in Preferences)
- **Manual fallback** — prompts to paste a PDF URL when generic resolution fails
- **External output directory** — optionally save sanitized copies to `{dir}/pdf/`, `{dir}/xml/`, `{dir}/md/` with a native folder browser button
- **Non-destructive CrossRef metadata enrichment** — fills missing title, authors, date, journal, **volume, issue, pages**, and JATS-cleaned abstract without overwriting existing fields
- **Smart PDF renaming** — renames only the newly imported PDF attachment using customizable templates (`{year}`, `{volume}`, `{issue}`, `{pages}`, `{title}`, `{doi}`, `{authors}`) with Windows-safe sanitization and empty-separator cleanup

### Supported Publishers

| Publisher | DOI Prefix | Mode |
|-----------|-----------|------|
| Springer | 10.1007 | Direct |
| BMC | 10.1186 | Direct |
| Wiley | 10.1002 | Direct |
| Nature | 10.1038 | Parse |
| ACS | 10.1021 | Direct |
| AAAS (Science) | 10.1126 | Parse |
| RSC | 10.1039 | Direct + Parse fallback |
| Elsevier | 10.1016 | API (`XML` / `XML→MD` / `PDF`) |
| Taylor & Francis | 10.1080 | Parse |
| BKCS | 10.5012 | Direct |
| PNAS | 10.1073 | Direct |
| IOP | 10.1088 | Direct |
| *Generic resolver* | *any other* | Auto-discover |

### Installation

1. Download the XPI attached to the latest [release](https://github.com/shixtang/Tsking-zotero-pdf-download/releases)
2. In Zotero 7–10: **Tools → Plugins → Install Plugin From File**
3. Select the downloaded `.xpi` (supports restartless activation)

### Usage

1. Select items or a collection in Zotero
2. Right-click → **📄 Institutional Download** / **📄 机构下载**
3. The plugin detects each item's publisher and downloads accordingly

### Settings

Open **Edit → Settings / Preferences → Tsking Research Assistant（科研助手）** to configure:

| Setting | Description | Default |
|---------|-------------|---------|
| Concurrency | Simultaneous downloads (1–5) | 5 |
| Request delay | Base delay between requests (ms) | 1500 |
| Timeout | Network request timeout (ms) | 30000 |
| Retry | Retry attempts per item (0–5) | 1 |
| Skip existing | Skip items that already have target attachment (PDF/XML/MD) | ✓ |
| Fetch metadata | Fill missing CrossRef metadata (non-destructive) | ✓ |
| Rename PDF | Enable PDF renaming with customizable template | ✓ |
| Rename template | Template, e.g. `{year}-{volume}-{issue}-{pages}-{title}` | `{year}-{volume}-{issue}-{pages}-{title}` |
| Generic resolver | Auto-resolve unknown publishers via doi.org + clear cache button | ✓ |
| Elsevier API Key | Your Elsevier `X-ELS-APIKey` (masked input with show/hide toggle) | — |
| Elsevier InstToken | Optional `X-ELS-Insttoken` for off-campus entitled full-text XML access | — |
| Elsevier action | `xml` (`view=FULL`), `xmlmd`, or `pdf` (in-Zotero full PDF via ScienceDirect, no external browser hijack) | `xml` |
| Output directory | External save location with native Browse button (optional) | — |
| User-Agent | Custom User-Agent string | Automatic |
| Debug | Enable debug logging | — |

### Building

From the repository root with Node.js 18+ and npm, run the following commands. The build regenerates `update.json`. Keep the published manifest unchanged until the corresponding XPI is available.

```bash
npm ci
npm test
npm run build
```

This validates `manifest.json`, checks all JS/XHTML files, and packages `zotero-pdf-downloader/` into `releases/tsking-research-assistant-v{version}.xpi`. See [CHANGELOG.md](CHANGELOG.md) for release history.

### API Key

The Elsevier XML / API PDF feature requires an API key from [Elsevier Developers](https://dev.elsevier.com/). The key is stored in Zotero preferences and sent to Elsevier for API requests. Searches and downloads contact external providers. AI conversations may send relevant metadata to your configured model. Feedback is optional and requires confirmation. Local builds default to copy-only feedback.

---

<a name="中文"></a>
## 中文

适配 **Zotero 7 – 10** 的插件，用于在机构网络环境下通过 DOI 批量异步下载学术论文 PDF，并支持 Elsevier XML / Markdown / PDF 导出。

### 功能特性

- **Zotero 7–10 全版本适配**：自动适配 Zotero 8–10 的 `Zotero.MenuManager` + Fluent `.ftl` 双语菜单（Zotero 7 自动平滑回退）、多窗口生命周期、异步 `IOUtils`/`PathUtils` 文件操作、原生 `FilePicker`、新版进度弹窗图标与深色模式设置面板
- **批量下载**：支持选中条目或整个集合批量下载（含子集合时支持「包含子文件夹 / 仅当前文件夹 / 取消」三选确认）
- **多出版商支持**：自动识别 DOI 前缀并采用直链、页面解析或 API 策略（已优化现代 RSC DOI 解析与页面回退）
- **未知 DOI 通用解析**：对未内置出版商自动通过 `doi.org` → 文章页面提取 PDF 链接并缓存规则，支持在设置页查看数量并一键清空
- **手动回退**：通用解析失败时弹窗允许粘贴 PDF 链接下载
- **Elsevier 三模式分流**：支持对 Elsevier (`10.1016`) 选择「下载 XML」「下载 XML → Markdown」或「下载 PDF」，同批次中的非 Elsevier 文献自动下载 PDF，且统一享有重试与限流冷却保护
- **外部输出目录**：支持通过原生目录选择按钮指定外部路径，自动净化文件名并分类保存到 `pdf/`、`xml/`、`md/`
- **CrossRef 无损元数据补全**：自动补全缺失的标题、作者、日期、期刊、**卷/期/页码**以及清洗 JATS 标签后的摘要，不覆盖已有非空字段
- **智能重命名**：仅重命名本次新导入的 PDF 附件，支持自定义模板 `{year} {volume} {issue} {pages} {title} {doi} {authors}`，自动清理空字段分隔符与 Windows 非法字符

### 安装

1. 下载最新版本的 XPI 文件：[Releases](https://github.com/shixtang/Tsking-zotero-pdf-download/releases)
2. 打开 Zotero → 工具 → 插件 → 从文件安装插件
3. 选择下载的 XPI 文件即可启用（支持无重启加载/停用）

### 构建打包

在仓库根目录使用 Node.js 18+ 和 npm。构建会重写 `update.json`，对应 XPI 上线前请保留原更新清单。默认构建仅支持复制报告，在线提交见[反馈服务说明](feedback-worker/README.md)。

```bash
npm ci
npm test
npm run build
```

脚本会自动校验 `manifest.json`、检查全部 JS 语法与 `prefs.xhtml` 格式，并生成归档安装包 `releases/tsking-research-assistant-v{version}.xpi`。完整版本更新记录见 [CHANGELOG.md](CHANGELOG.md)。

### 注意事项

1. 公开全文可直接获取。订阅内容需要有效机构权限，插件不提供绕过付费墙的功能
2. 默认并发 5，间隔 1500 ms。频繁受限时可将并发降至 1–2
3. Wiley / ACS / Nature / AAAS / Taylor & Francis 会自动施加 2.5 倍基础延迟；触发 429/403 后自动进入指数冷却期

### 隐私声明

- 检索和下载会向相应服务发送 DOI 等请求信息。密钥保存在本地 Zotero 配置中，调用对应服务时用于鉴权。
- 使用外部模型时，对话和相关文献信息可能发给所选服务。反馈经用户确认后通过 Cloudflare 提交到私有 GitHub 仓库。请先检查预览。

### 参与贡献 / Contributing

提交 PR 时附上复现步骤、预期行为和 `npm test` 结果。使用模拟数据，勿附带文库、个人配置或令牌。

Include reproduction steps, expected behavior and test results in pull requests. See [SECURITY.md](SECURITY.md) for private reports.

---

## License

[MIT](LICENSE)
