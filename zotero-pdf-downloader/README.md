# Tsking Research Assistant（科研助手）

Zotero 插件：利用机构 IP/VPN 环境，通过 DOI 在正版数据库中批量异步下载 PDF。

## 支持的出版商

| 出版商 | DOI前缀 | 模式 |
|--------|---------|------|
| Springer | 10.1007 | 直链 |
| Wiley | 10.1002 | 文章页解析 |
| Nature | 10.1038 | 直链 |
| ACS | 10.1021 | 直链 |
| AAAS/Science | 10.1126 | 文章页解析 |
| RSC | 10.1039 | 直链 |
| Elsevier | 10.1016 | 文章页解析 |

## 安装

1. 按[仓库构建说明](../README.md)生成 XPI，或下载发布版安装包
2. Zotero → Tools → Plugins → 齿轮图标 → Install Plugin From File
3. 重启 Zotero

## 使用

右键选中条目或集合，选择 **"📄 机构下载PDF"**。

### 参数设置

Zotero → Edit → Preferences → PDF Downloader：

- **并发数**：同时下载的文献数量（1-5，默认 5）
- **请求间隔**：两次请求之间的延迟（ms，默认 1500）
- **超时**：单条下载超时时间（ms，默认 30000）
- **重试次数**：失败后的重试次数（默认 1）
- **跳过已有PDF**：自动跳过已附 PDF 的条目

## 工作原理

```
DOI → 识别出版商前缀 → 构造/解析 PDF URL
                                    ↓
    ← 成功/失败反馈 ← Zotero.Attachments.importFromURL() ← PDF直链
```

在机构网络下，Zotero 的网络请求走系统代理，只要能通过浏览器直接打开数据库 PDF 页面，插件就能自动下载。

## 文件结构

```
zotero-pdf-downloader/
├── manifest.json              # 插件清单
├── bootstrap.js               # 入口点
├── prefs.js                   # 默认偏好设置
├── chrome/
│   └── content/
│       ├── prefs.xhtml        # 设置界面
│       ├── prefs-ui.js        # 设置界面逻辑
│       └── scripts/
│           └── core/
│               ├── utils.js          # 工具函数
│               ├── prefs-manager.js  # 偏好设置管理
│               ├── institutional-pdf.js # 核心下载逻辑
│               └── menu.js           # 右键菜单注册
```

## 扩展更多出版商

编辑 `chrome/content/scripts/core/institutional-pdf.js` 中的 `DEFAULT_PUBLISHERS`，添加新条目：

```javascript
"10.1109": {
  name: "IEEE",
  mode: "parse",
  articleUrl: (doi) => `https://ieeexplore.ieee.org/document/${doi.split('/').pop()}`,
  parseRules: [
    { type: "regex", pattern: /pdfUrl\s*[:=]\s*["'](https?:\/\/[^"']+)/i }
  ]
}
```

解析规则类型：
- `meta`：从 `<meta>` 标签提取
- `regex`：从 HTML 文本正则匹配

## 注意事项

1. 必须在机构 IP/VPN 环境下使用
2. 并发数过高可能被数据库限流
3. Wiley/Elsevier 等需要 HTML 解析，速度比直链慢 1-3 秒/篇
4. 部分期刊可能不提供直链，解析失败会记录到日志
