# Tsking Research Assistant — MCP Server 接入指南

支持外部 AI 客户端（Antigravity、Claude Code、Codex、Cursor、Claude Desktop 等）直接控制 Zotero 集合、检索并导入文献、启动异步机构批量下载，并在遭遇 Cloudflare / 机构登录拦截时触发 **“点一次接力弹窗”** 验证续传。

---

## 方式一：直连 Zotero 内置 HTTP MCP（推荐，零额外进程）

安装并启用 `tsking-research-assistant-v1.6.0.xpi` 后，插件会在 Zotero 本地服务上自动挂载受鉴权的 Streamable HTTP MCP 端点：

- 地址：`http://127.0.0.1:23119/instpdf/mcp`
- 令牌：在 Zotero 打开 **编辑 → 设置 → Tsking Research Assistant（科研助手） → 本地 API & MCP 桥接**，点击 **「复制 MCP 配置」** 即可一键获得：

```json
{
  "mcpServers": {
    "instpdf": {
      "type": "http",
      "url": "http://127.0.0.1:23119/instpdf/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN",
        "Zotero-Allowed-Request": "1"
      }
    }
  }
}
```

---

## 方式二：本地 Stdio MCP 桥接（零 npm 依赖，Node.js 18+）

适用于仅支持 `stdio` 传输的 MCP 客户端：

```json
{
  "mcpServers": {
    "tsking-zotero-pdf": {
      "command": "node",
      "args": ["e:/Tsking-zotero-pdf-download/mcp-server/index.js"],
      "env": {
        "INSTPDF_API_URL": "http://127.0.0.1:23119/instpdf",
        "INSTPDF_TOKEN": "YOUR_TOKEN"
      }
    }
  }
}
```

> 提示：若省略 `INSTPDF_TOKEN`，`mcp-server/index.js` 会尝试从本地 Zotero 配置目录的 `prefs.js` 自动读取令牌。

---

## 暴露的工具（13 个）

| 工具名 | 用途 | 权限 |
| :--- | :--- | :--- |
| `zotero_list_collections` | 列出集合树与条目统计 | 只读 |
| `zotero_audit_collection` | 体检集合缺 PDF/XML/MD 数量与出版商分布 | 只读 |
| `zotero_search_library` | 检索本地 Zotero 文献条目 | 只读 |
| `zotero_search_scholarly_papers` | OpenAlex / CrossRef 发现高引论文并标出是否已在库 | 只读 |
| `zotero_create_collection` | 创建集合或子集合（支持 `dryRun`） | 写（可撤销） |
| `zotero_import_dois` | 批量通过 DOI / 候选元数据导入并去重 | 写（可撤销） |
| `zotero_import_ris` | 解析 RIS 文本并批量导入 | 写（可撤销） |
| `zotero_organize_items` | 批量打标、移除标签、复制/移动或建子集合归档 | 写（可撤销） |
| `zotero_start_download_job` | 启动异步批量下载（默认 `relay` 静默汇总待验证站点） | 异步任务 |
| `zotero_get_download_job_status` | 查询下载进度与待一键接力验证的站点分组 | 只读 |
| `zotero_control_download_job` | 暂停 / 继续 / 取消下载任务 | 控制 |
| `zotero_relay_verify_host` | 针对被拦截站点在 Zotero 打开一次可视窗口验证并自动续传同域文献 | 人工接力 |
| `zotero_undo_last_action` | 撤销最近一次写入操作 | 回滚 |
