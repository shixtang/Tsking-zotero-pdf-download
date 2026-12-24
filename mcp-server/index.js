#!/usr/bin/env node
"use strict";

/**
 * Tsking Zotero PDF Download — Thin Stdio MCP Server (Zero Dependencies, Node 18+)
 * Bridges stdio MCP clients (Antigravity, Claude Code, Codex, Cursor, Claude Desktop)
 * to Zotero's local control API at http://127.0.0.1:23119/instpdf.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const API_BASE = (process.env.INSTPDF_API_URL || "http://127.0.0.1:23119/instpdf").replace(/\/+$/, "");
const MCP_PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "tsking-zotero-pdf-download", version: "1.3.0" };

const FALLBACK_TOOLS = [
  {
    name: "zotero_list_collections",
    description: "列出 Zotero 资料库的全部集合树与条目统计（只读）。",
    inputSchema: {
      type: "object",
      properties: { includeCounts: { type: "boolean" } }
    }
  },
  {
    name: "zotero_audit_collection",
    description: "体检指定集合（可选包含子集合）的缺 PDF/XML/MD 数量、缺 DOI 列表和出版商分布（只读）。",
    inputSchema: {
      type: "object",
      properties: {
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        recursive: { type: "boolean" },
        targetMode: { type: "string", enum: ["auto", "pdf", "xml", "xmlmd"] }
      }
    }
  },
  {
    name: "zotero_search_library",
    description: "检索本地 Zotero 资料库或集合中的文献条目（按关键词、标签、出版商、年份或附件状态）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        recursive: { type: "boolean" },
        tag: { type: "string" },
        hasAttachment: { type: "string", enum: ["", "pdf", "xml", "md", "none", "any"] },
        publisher: { type: "string" },
        yearFrom: { type: "integer" },
        yearTo: { type: "integer" },
        limit: { type: "integer" }
      }
    }
  },
  {
    name: "zotero_search_scholarly_papers",
    description: "通过 OpenAlex / CrossRef 检索高引学术论文候选，并标记是否已在本地 Zotero 库中。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer" },
        yearFrom: { type: "integer" },
        yearTo: { type: "integer" },
        openAccessOnly: { type: "boolean" },
        sort: { type: "string" }
      },
      required: ["query"]
    }
  },
  {
    name: "zotero_create_collection",
    description: "在 Zotero 中新建集合或子集合（同名幂等，支持 dryRun 与撤销）。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        parentKey: { type: "string" },
        parentName: { type: "string" },
        dryRun: { type: "boolean" }
      },
      required: ["name"]
    }
  },
  {
    name: "zotero_import_dois",
    description: "批量导入 DOI 列表或候选文献到 Zotero 集合（自动去重并补全 CrossRef 元数据，支持 dryRun 与撤销）。",
    inputSchema: {
      type: "object",
      properties: {
        dois: { type: "array", items: { type: "string" } },
        rawText: { type: "string" },
        itemsMetadata: { type: "array", items: { type: "object" } },
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        createCollectionName: { type: "string" },
        skipDuplicates: { type: "boolean" },
        dryRun: { type: "boolean" }
      }
    }
  },
  {
    name: "zotero_import_ris",
    description: "解析 RIS 文本并批量导入到 Zotero 集合（自动去重，支持 dryRun 与撤销）。",
    inputSchema: {
      type: "object",
      properties: {
        risText: { type: "string" },
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        createCollectionName: { type: "string" },
        skipDuplicates: { type: "boolean" },
        dryRun: { type: "boolean" }
      },
      required: ["risText"]
    }
  },
  {
    name: "zotero_organize_items",
    description: "批量整理 Zotero 文献：打标签、删标签、复制/移动到集合或新建子集合（支持 dryRun 与撤销）。",
    inputSchema: {
      type: "object",
      properties: {
        itemKeys: { type: "array", items: { type: "string" } },
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        targetCollectionKey: { type: "string" },
        targetCollectionName: { type: "string" },
        createSubcollectionName: { type: "string" },
        action: { type: "string", enum: ["add_tags", "remove_tags", "copy", "move", "remove_from_collection"] },
        tags: { type: "array", items: { type: "string" } },
        dryRun: { type: "boolean" }
      },
      required: ["action"]
    }
  },
  {
    name: "zotero_start_download_job",
    description: "对 Zotero 集合或文献条目启动异步机构批量下载（默认 full，遇到验证立即提示，同批失败站点不再弹窗。）。",
    inputSchema: {
      type: "object",
      properties: {
        collectionKey: { type: "string" },
        collectionName: { type: "string" },
        itemKeys: { type: "array", items: { type: "string" } },
        recursive: { type: "boolean" },
        mode: { type: "string", enum: ["auto", "pdf", "xml", "xmlmd"] },
        elsevierAction: { type: "string", enum: ["xml", "xmlmd", "pdf"] },
        concurrency: { type: "integer" },
        skipExisting: { type: "boolean" },
        interactiveMode: { type: "string", enum: ["relay", "headless", "full"] },
        publisherFilter: { type: "array", items: { type: "string" } },
        tagOnFailure: { type: "string" },
        tagOnVerification: { type: "string" },
        moveFailedToSubcollection: { type: "string" },
        waitSeconds: { type: "integer", description: "可选：等待最多 N 秒后再返回进度（0=立即返回 jobId，最大 120）" }
      }
    }
  },
  {
    name: "zotero_get_download_job_status",
    description: "查询下载任务状态、进度及待人工一键接力验证的站点分组。",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "string" } }
    }
  },
  {
    name: "zotero_control_download_job",
    description: "暂停、继续或取消进行中的下载任务。",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        action: { type: "string", enum: ["pause", "resume", "cancel"] }
      },
      required: ["jobId", "action"]
    }
  },
  {
    name: "zotero_relay_verify_host",
    description: "触发“点一次接力弹窗”：在 Zotero 为被拦截站点打开一次可视验证窗口，用户通过后自动复用会话续传同站点剩余文献。",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        host: { type: "string" }
      }
    }
  },
  {
    name: "zotero_undo_last_action",
    description: "撤销最近一次 Zotero 集合/标签/导入写操作。",
    inputSchema: {
      type: "object",
      properties: {
        undoId: { type: "string" },
        count: { type: "integer" }
      }
    }
  }
];

function discoverTokenFromZoteroProfiles() {
  const candidates = [];
  const home = os.homedir();
  if (process.platform === "win32" && process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "Zotero", "Zotero", "Profiles"));
  } else if (process.platform === "darwin") {
    candidates.push(path.join(home, "Library", "Application Support", "Zotero", "Profiles"));
  } else {
    candidates.push(path.join(home, ".zotero", "zotero"));
  }

  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const prefsFile = path.join(dir, entry.name, "prefs.js");
        if (!fs.existsSync(prefsFile)) continue;
        const content = fs.readFileSync(prefsFile, "utf8");
        const m = content.match(/user_pref\(\s*"extensions\.zotero\.instpdf\.localApiToken"\s*,\s*"([^"]+)"\s*\)/);
        if (m && m[1]) return m[1];
      }
    } catch (e) {}
  }
  return "";
}

function getAuthToken() {
  return (process.env.INSTPDF_TOKEN || "").trim() || discoverTokenFromZoteroProfiles();
}

async function callZoteroApi(endpointPath, method = "GET", body = null) {
  const token = getAuthToken();
  const headers = {
    Accept: "application/json",
    "User-Agent": "Tsking-Zotero-MCP/1.3.0",
    "Zotero-Allowed-Request": "1"
  };
  if (token) {
    headers["X-InstPDF-Token"] = token;
    headers["Authorization"] = "Bearer " + token;
  }
  const init = { method, headers };
  if (body !== null && method !== "GET") {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  let resp;
  try {
    resp = await fetch(API_BASE + endpointPath, init);
  } catch (e) {
    throw new Error(`无法连接 Zotero 本地控制 API (${API_BASE})：请确认 Zotero 已启动且已启用 Tsking PDF Download 插件的本地 API。原始错误: ${e.message}`);
  }

  const text = await resp.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    json = { ok: false, raw: text };
  }

  if (resp.status === 401) {
    throw new Error("Zotero 本地 API 鉴权失败 (401)：请在 Zotero 插件设置中复制访问令牌并配置 INSTPDF_TOKEN 环境变量。");
  }
  if (!resp.ok) {
    throw new Error(json?.error || `Zotero 本地 API 返回 HTTP ${resp.status}`);
  }
  return json;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function handleRequest(msg) {
  const { id, method, params } = msg || {};

  if (method === "notifications/initialized") {
    return null;
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO
      }
    };
  }
  if (method === "tools/list") {
    let tools = FALLBACK_TOOLS;
    try {
      const remote = await callZoteroApi("/tools", "GET");
      if (remote && Array.isArray(remote.mcpTools) && remote.mcpTools.length > 0) {
        tools = remote.mcpTools;
      }
    } catch (e) {
      // Fall back to static schemas when Zotero isn't running yet
    }
    return { jsonrpc: "2.0", id, result: { tools } };
  }
  if (method === "tools/call") {
    const rawName = String(params?.name || "");
    const args = params?.arguments && typeof params.arguments === "object" ? { ...params.arguments } : {};
    const waitSeconds = Math.max(0, Math.min(120, Number(args.waitSeconds || 0)));
    delete args.waitSeconds;

    try {
      let res = await callZoteroApi("/tool", "POST", { name: rawName, arguments: args });
      if ((rawName === "zotero_start_download_job" || rawName === "start_download_job") && res && res.ok && res.jobId && waitSeconds > 0) {
        const deadline = Date.now() + waitSeconds * 1000;
        while (Date.now() < deadline) {
          await sleep(1000);
          const poll = await callZoteroApi(`/jobs?id=${encodeURIComponent(res.jobId)}`, "GET");
          if (poll && poll.job) {
            res = { ...res, status: poll.job.status, job: poll.job };
            if (!["queued", "running", "paused"].includes(poll.job.status)) break;
          }
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          isError: Boolean(res && res.ok === false)
        }
      };
    } catch (e) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: e.message || String(e) }, null, 2) }],
          isError: true
        }
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

let useContentLengthFraming = false;

function writeMessage(obj) {
  if (!obj) return;
  const json = JSON.stringify(obj);
  if (useContentLengthFraming) {
    const byteLen = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + "\n");
  }
}

let buffer = Buffer.alloc(0);

async function processBuffer() {
  while (buffer.length > 0) {
    const headStr = buffer.slice(0, Math.min(buffer.length, 64)).toString("utf8");
    if (/^Content-Length:/i.test(headStr)) {
      useContentLengthFraming = true;
      const sepIdx = buffer.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;
      const headerPart = buffer.slice(0, sepIdx).toString("utf8");
      const m = headerPart.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        buffer = buffer.slice(sepIdx + 4);
        continue;
      }
      const len = parseInt(m[1], 10);
      const total = sepIdx + 4 + len;
      if (buffer.length < total) return;
      const payloadStr = buffer.slice(sepIdx + 4, total).toString("utf8");
      buffer = buffer.slice(total);
      await dispatchRawJson(payloadStr);
    } else {
      const nlIdx = buffer.indexOf("\n");
      if (nlIdx === -1) return;
      const line = buffer.slice(0, nlIdx).toString("utf8").trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line) continue;
      await dispatchRawJson(line);
    }
  }
}

async function dispatchRawJson(str) {
  let msg;
  try {
    msg = JSON.parse(str);
  } catch (e) {
    writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const reply = await handleRequest(msg);
  if (reply && msg.id !== undefined) {
    writeMessage(reply);
  }
}

let queue = Promise.resolve();
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  queue = queue.then(() => processBuffer(), () => processBuffer());
});

process.stdin.on("end", () => {
  queue.finally(() => process.exit(0));
});
