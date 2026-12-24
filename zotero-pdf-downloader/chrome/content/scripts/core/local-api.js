"use strict";
var InstPDF_LocalAPI = (() => {
  const MCP_PROTOCOL_VERSION = "2024-11-05";
  let _registeredRoutes = [];

  function getBaseUrl() {
    let port = 23119;
    try {
      if (typeof Zotero !== "undefined" && Zotero.Prefs && typeof Zotero.Prefs.get === "function") {
        const p = Number(Zotero.Prefs.get("httpServer.port"));
        if (Number.isInteger(p) && p > 0 && p < 65536) port = p;
      }
    } catch (e) {}
    return `http://127.0.0.1:${port}/instpdf`;
  }

  function log(msg) {
    try {
      InstPDF_Utils.log("[LocalAPI] " + msg);
    } catch (e) {}
  }

  function generateRandomHex(bytesLen = 16) {
    try {
      if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
        const buf = new Uint8Array(bytesLen);
        crypto.getRandomValues(buf);
        return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch (e) {}
    let out = "";
    for (let i = 0; i < bytesLen * 2; i++) {
      out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  }

  function getToken() {
    let token = InstPDF_Prefs.getString("localApiToken", "").trim();
    if (!token) {
      token = generateRandomHex(16);
      InstPDF_Prefs.setString("localApiToken", token);
    }
    return token;
  }

  function regenerateToken() {
    const token = generateRandomHex(16);
    InstPDF_Prefs.setString("localApiToken", token);
    return token;
  }

  function timingSafeEqual(a, b) {
    const sa = String(a || "");
    const sb = String(b || "");
    if (sa.length !== sb.length || sa.length === 0) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) {
      diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    }
    return diff === 0;
  }

  function getHeader(headers, name) {
    if (!headers || typeof headers !== "object") return "";
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target) return String(v || "");
    }
    return "";
  }

  function isLocalHostHeader(headers) {
    const host = getHeader(headers, "host").trim();
    if (!host) return true; // internal call without Host header
    return /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
  }

  function isAuthorized(headers) {
    const expected = getToken();
    const direct = getHeader(headers, "x-instpdf-token").trim();
    if (direct && timingSafeEqual(direct, expected)) return true;

    const auth = getHeader(headers, "authorization").trim();
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && timingSafeEqual(m[1].trim(), expected)) return true;

    return false;
  }

  function parseJsonBody(rawData) {
    if (rawData === undefined || rawData === null || rawData === "") return {};
    if (typeof rawData === "object") return rawData;
    try {
      return JSON.parse(String(rawData));
    } catch (e) {
      throw new Error("请求体不是合法 JSON");
    }
  }

  function buildMcpToolList() {
    const schemas = (typeof InstPDF_AIAgent !== "undefined" && InstPDF_AIAgent && InstPDF_AIAgent.TOOL_SCHEMAS) || [];
    return schemas.map((t) => {
      const baseName = t.function.name;
      const inputSchema = JSON.parse(JSON.stringify(t.function.parameters || { type: "object", properties: {} }));
      if (baseName === "start_download_job") {
        inputSchema.properties = inputSchema.properties || {};
        inputSchema.properties.waitSeconds = {
          type: "integer",
          description: "可选：最多等待多少秒后再返回当前任务进度（0 表示立即异步返回 jobId，最大 120）"
        };
      }
      return {
        name: "zotero_" + baseName,
        description: t.function.description,
        inputSchema
      };
    });
  }

  async function handleMcpJsonRpc(payload) {
    if (!payload || typeof payload !== "object") {
      return {
        status: 400,
        body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request" } }
      };
    }

    const { id, method, params } = payload;

    if (method === "notifications/initialized") {
      return { status: 202, body: { ok: true } };
    }

    if (method === "ping") {
      return { status: 200, body: { jsonrpc: "2.0", id: id ?? null, result: {} } };
    }

    if (method === "initialize") {
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: {
              name: "tsking-zotero-pdf-download",
              version: (typeof INSTPDF_VERSION !== "undefined" && INSTPDF_VERSION) || "1.3.0"
            }
          }
        }
      };
    }

    if (method === "tools/list") {
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: id ?? null,
          result: { tools: buildMcpToolList() }
        }
      };
    }

    if (method === "tools/call") {
      const rawName = String(params?.name || "");
      const internalName = rawName.startsWith("zotero_") ? rawName.slice("zotero_".length) : rawName;
      const toolArgs = params?.arguments && typeof params.arguments === "object" ? { ...params.arguments } : {};
      const waitSeconds = Math.max(0, Math.min(120, Number(toolArgs.waitSeconds || 0)));
      delete toolArgs.waitSeconds;

      let res = await InstPDF_AIAgent.executeTool(internalName, toolArgs);

      if (internalName === "start_download_job" && res && res.ok && res.jobId && waitSeconds > 0) {
        const deadline = Date.now() + waitSeconds * 1000;
        while (Date.now() < deadline) {
          const cur = InstPDF_JobManager.getJob(res.jobId);
          if (!cur || !["queued", "running", "paused"].includes(cur.status)) {
            res = { ...res, status: cur?.status || res.status, job: cur || res.job };
            break;
          }
          await InstPDF_Utils.sleep(800);
          res = { ...res, status: cur.status, job: cur };
        }
      }

      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            isError: Boolean(res && res.ok === false)
          }
        }
      };
    }

    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: id ?? null,
        error: { code: -32601, message: `Method not found: ${method}` }
      }
    };
  }

  function extractQueryObject(requestData) {
    const out = {};
    if (requestData && requestData.query && typeof requestData.query === "object") {
      Object.assign(out, requestData.query);
    }
    const sp = requestData && requestData.searchParams;
    if (sp && typeof sp.forEach === "function") {
      sp.forEach((v, k) => {
        out[k] = v;
      });
    } else if (sp && typeof sp.entries === "function") {
      for (const [k, v] of sp.entries()) {
        out[k] = v;
      }
    }
    return out;
  }

  function createEndpoint(supportedMethods, handler, { requireAuth = true } = {}) {
    function Endpoint() {}
    Endpoint.prototype = {
      supportedMethods,
      // Zotero 7–10 server.js checks `supportedDataTypes != '*' && supportedDataTypes.indexOf(contentType) === -1`
      supportedDataTypes: "*",
      permitBookmarklet: false,
      // Authenticated endpoints enforce strict Origin rejection + local Host + Bearer/X-InstPDF-Token,
      // allowing local Electron/PowerShell HTTP clients whose UA starts with Mozilla/ to connect cleanly.
      allowRequestsFromUnsafeWebContent: Boolean(requireAuth),

      // CRITICAL: Zotero 7–10 server.js branches on `endpoint.init.length === 1` to pass
      // `{ method, pathname, pathParams, searchParams, headers, data }` and await the returned tuple!
      init: async function(requestData) {
        try {
          const req = requestData && typeof requestData === "object" ? requestData : {};
          const method = req.method || this.method || supportedMethods[0] || "GET";
          const headers = req.headers || this.headers || {};
          const query = extractQueryObject(req);
          const rawBody = Object.prototype.hasOwnProperty.call(req, "data") ? req.data : undefined;

          if (!isLocalHostHeader(headers)) {
            return [403, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Forbidden host header" })];
          }
          if (getHeader(headers, "origin").trim()) {
            return [403, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Forbidden browser Origin header" })];
          }
          if (requireAuth && !isAuthorized(headers)) {
            return [
              401,
              "application/json; charset=utf-8",
              JSON.stringify({ ok: false, error: "Unauthorized: missing or invalid X-InstPDF-Token / Bearer token" })
            ];
          }

          const body = method === "GET" ? {} : parseJsonBody(rawBody);
          const result = await handler({ method, headers, query, body });
          const status = result && typeof result.status === "number" ? result.status : 200;
          const payload = result && Object.prototype.hasOwnProperty.call(result, "body") ? result.body : result;
          return [status, "application/json; charset=utf-8", JSON.stringify(payload ?? { ok: true })];
        } catch (e) {
          return [
            400,
            "application/json; charset=utf-8",
            JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) })
          ];
        }
      }
    };
    return Endpoint;
  }

  function registerRoute(path, supportedMethods, handler, options) {
    if (typeof Zotero === "undefined" || !Zotero.Server || !Zotero.Server.Endpoints) return false;
    Zotero.Server.Endpoints[path] = createEndpoint(supportedMethods, handler, options);
    _registeredRoutes.push(path);
    return true;
  }

  function init() {
    destroy();

    const enabled = InstPDF_Prefs.getBool("localApiEnabled", true);
    if (!enabled) {
      log("Local API disabled in preferences");
      return false;
    }

    if (typeof Zotero === "undefined" || !Zotero.Server || !Zotero.Server.Endpoints) {
      log("Zotero.Server.Endpoints unavailable");
      return false;
    }

    // Ensure a local token exists
    getToken();

    registerRoute(
      "/instpdf/health",
      ["GET"],
      async () => ({
        ok: true,
        plugin: "Tsking-pdf-download",
        displayName: "Tsking Research Assistant（科研助手）",
        version: (typeof INSTPDF_VERSION !== "undefined" && INSTPDF_VERSION) || "1.3.0",
        zoteroVersion: (typeof Zotero !== "undefined" && Zotero.version) || "unknown",
        authRequired: true,
        mcpEndpoint: getBaseUrl() + "/mcp"
      }),
      { requireAuth: false }
    );

    registerRoute("/instpdf/tools", ["GET"], async () => ({
      ok: true,
      tools: InstPDF_AIAgent.TOOL_SCHEMAS,
      mcpTools: buildMcpToolList()
    }));

    registerRoute("/instpdf/collections", ["GET"], async ({ query }) => {
      const includeCounts = query?.includeCounts !== "false" && query?.includeCounts !== "0";
      return InstPDF_LibraryOps.listCollections({ includeCounts });
    });

    registerRoute("/instpdf/collections/audit", ["POST"], async ({ body }) => {
      return await InstPDF_LibraryOps.auditCollection(body);
    });

    registerRoute("/instpdf/collections/create", ["POST"], async ({ body }) => {
      return await InstPDF_LibraryOps.createCollection(body);
    });

    registerRoute("/instpdf/items/search", ["POST"], async ({ body }) => {
      return await InstPDF_LibraryOps.searchItems(body);
    });

    registerRoute("/instpdf/items/organize", ["POST"], async ({ body }) => {
      return await InstPDF_LibraryOps.organizeItems(body);
    });

    registerRoute("/instpdf/items/import", ["POST"], async ({ body }) => {
      if (body && body.risText) {
        return await InstPDF_LibraryOps.importRisText(body);
      }
      return await InstPDF_LibraryOps.importDois(body);
    });

    registerRoute("/instpdf/scholar/search", ["POST"], async ({ body }) => {
      return await InstPDF_LibraryOps.searchScholarly(body);
    });

    registerRoute("/instpdf/jobs", ["GET"], async ({ query }) => {
      if (query && query.id) {
        const job = InstPDF_JobManager.getJob(String(query.id));
        return job ? { ok: true, job } : { status: 404, body: { ok: false, error: "Job not found" } };
      }
      const limit = query && query.limit ? Number(query.limit) : 20;
      return { ok: true, jobs: InstPDF_JobManager.listJobs({ limit }) };
    });

    registerRoute("/instpdf/jobs/download", ["POST"], async ({ body }) => {
      return await InstPDF_JobManager.startDownloadJob({
        interactiveMode: "full",
        silentProgress: true,
        ...body
      });
    });

    registerRoute("/instpdf/jobs/control", ["POST"], async ({ body }) => {
      const { jobId, action } = body || {};
      if (action === "pause") return InstPDF_JobManager.pauseJob(jobId);
      if (action === "resume") return InstPDF_JobManager.resumeJob(jobId);
      if (action === "cancel") return InstPDF_JobManager.cancelJob(jobId);
      return { status: 400, body: { ok: false, error: `Unknown control action: ${action}` } };
    });

    registerRoute("/instpdf/jobs/relay", ["POST"], async ({ body }) => {
      return await InstPDF_JobManager.relayVerifyHost(body?.jobId, body?.host);
    });

    registerRoute("/instpdf/undo", ["GET", "POST"], async ({ method, body }) => {
      if (method === "GET") {
        return { ok: true, history: InstPDF_LibraryOps.getUndoHistory() };
      }
      return await InstPDF_LibraryOps.undoLastAction(body || {});
    });

    registerRoute("/instpdf/tool", ["POST"], async ({ body }) => {
      const name = String(body?.name || "");
      const internalName = name.startsWith("zotero_") ? name.slice("zotero_".length) : name;
      if (!internalName) {
        return { status: 400, body: { ok: false, error: "Missing tool name" } };
      }
      return await InstPDF_AIAgent.executeTool(internalName, body?.arguments || {}, {
        dryRunOnly: Boolean(body?.dryRunOnly)
      });
    });

    registerRoute("/instpdf/mcp", ["POST"], async ({ body }) => {
      return await handleMcpJsonRpc(body);
    });

    log(`Registered ${_registeredRoutes.length} local control endpoints at ${getBaseUrl()}`);
    return true;
  }

  function destroy() {
    if (typeof Zotero !== "undefined" && Zotero.Server && Zotero.Server.Endpoints) {
      for (const route of _registeredRoutes) {
        try {
          delete Zotero.Server.Endpoints[route];
        } catch (e) {}
      }
    }
    _registeredRoutes = [];
  }

  function reload() {
    destroy();
    return init();
  }

  function getStatus() {
    const baseUrl = getBaseUrl();
    return {
      enabled: InstPDF_Prefs.getBool("localApiEnabled", true),
      registered: _registeredRoutes.length > 0,
      baseUrl,
      mcpUrl: baseUrl + "/mcp",
      routes: [..._registeredRoutes]
    };
  }

  return {
    init,
    destroy,
    reload,
    getToken,
    regenerateToken,
    getBaseUrl,
    getStatus
  };
})();
