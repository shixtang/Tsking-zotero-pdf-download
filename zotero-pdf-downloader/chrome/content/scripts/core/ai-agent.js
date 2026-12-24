"use strict";
var InstPDF_AIAgent = (() => {
  const MAX_TOOL_STEPS = 10;
  const MAX_SESSIONS = 20;
  const _sessions = new Map();
  const _pendingApprovals = new Map();

  const WRITE_TOOLS = new Set([
    "create_collection",
    "import_dois",
    "import_ris",
    "organize_items",
    "start_download_job"
  ]);

  const TOOL_SCHEMAS = [
    {
      type: "function",
      function: {
        name: "list_collections",
        description: "列出当前 Zotero 资料库的全部集合树与平面列表（含 key、路径、条目数量）。只读操作。",
        parameters: {
          type: "object",
          properties: {
            includeCounts: { type: "boolean", description: "是否统计每个集合直接包含的常规文献数，默认 true" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "audit_collection",
        description: "对指定集合进行附件体检，统计已有/缺失目标附件数量、缺 DOI 条目和按出版商分布。只读操作。",
        parameters: {
          type: "object",
          properties: {
            collectionKey: { type: "string", description: "集合 Key（优先使用）" },
            collectionName: { type: "string", description: "集合名称或路径（例如 Parent/Child）" },
            recursive: { type: "boolean", description: "是否包含子集合，默认 false" },
            targetMode: { type: "string", enum: ["auto", "pdf", "xml", "xmlmd"], description: "检查的目标附件类型，默认 auto" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "search_library",
        description: "在本地 Zotero 资料库或指定集合中按关键词、标签、出版商、年份或附件状态检索文献。只读操作。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "标题/DOI/作者/期刊/标签关键词" },
            collectionKey: { type: "string" },
            collectionName: { type: "string" },
            recursive: { type: "boolean" },
            tag: { type: "string" },
            hasAttachment: { type: "string", enum: ["", "pdf", "xml", "md", "none", "any"] },
            publisher: { type: "string", description: "出版商名或 DOI 前缀，如 Elsevier / ACS / 10.1021" },
            yearFrom: { type: "integer" },
            yearTo: { type: "integer" },
            limit: { type: "integer", description: "最多返回条数，默认 50" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "search_scholarly_papers",
        description: "通过 OpenAlex / CrossRef 检索公开学术论文候选，返回标题、作者、年份、期刊、DOI、被引次数与是否已在本地库中。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "英文或学术检索关键词" },
            limit: { type: "integer", description: "返回数量（1–30），默认 10" },
            yearFrom: { type: "integer" },
            yearTo: { type: "integer" },
            openAccessOnly: { type: "boolean" },
            sort: { type: "string", description: "OpenAlex 排序，如 cited_by_count:desc 或 publication_date:desc" }
          },
          required: ["query"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "create_collection",
        description: "在 Zotero 中新建集合或子集合（若同名已存在则幂等返回）。支持 dryRun 与撤销。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "新集合名称" },
            parentKey: { type: "string", description: "父集合 Key（可选）" },
            parentName: { type: "string", description: "父集合名称（可选）" },
            dryRun: { type: "boolean" }
          },
          required: ["name"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "import_dois",
        description: "批量通过 DOI 列表、包含 DOI 的文本或候选元数据导入文献到 Zotero 指定集合（自动去重并补全 CrossRef 元数据）。支持 dryRun 与撤销。",
        parameters: {
          type: "object",
          properties: {
            dois: { type: "array", items: { type: "string" }, description: "DOI 列表" },
            rawText: { type: "string", description: "任意包含 DOI 的文本，插件会自动提取" },
            itemsMetadata: { type: "array", items: { type: "object" }, description: "已结构化的候选论文元数据列表" },
            collectionKey: { type: "string" },
            collectionName: { type: "string" },
            createCollectionName: { type: "string", description: "若目标集合不存在则新建此集合" },
            skipDuplicates: { type: "boolean", description: "跳过已存在 DOI，默认 true" },
            dryRun: { type: "boolean" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "import_ris",
        description: "解析标准 RIS 文本并将文献条目批量导入 Zotero 集合（自动按 DOI 去重）。支持 dryRun 与撤销。",
        parameters: {
          type: "object",
          properties: {
            risText: { type: "string", description: "RIS 格式文本内容" },
            collectionKey: { type: "string" },
            collectionName: { type: "string" },
            createCollectionName: { type: "string" },
            skipDuplicates: { type: "boolean" },
            dryRun: { type: "boolean" }
          },
          required: ["risText"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "organize_items",
        description: "批量整理文献条目：打标签、移除标签、复制/移动到目标集合或自动新建子集合。支持 dryRun 与撤销。",
        parameters: {
          type: "object",
          properties: {
            itemKeys: { type: "array", items: { type: "string" }, description: "要操作的条目 key 列表" },
            collectionKey: { type: "string", description: "源集合 key（未传 itemKeys 时作用于源集合）" },
            collectionName: { type: "string" },
            targetCollectionKey: { type: "string" },
            targetCollectionName: { type: "string" },
            createSubcollectionName: { type: "string", description: "在源集合下新建或复用子集合名" },
            action: { type: "string", enum: ["add_tags", "remove_tags", "copy", "move", "remove_from_collection"] },
            tags: { type: "array", items: { type: "string" } },
            dryRun: { type: "boolean" }
          },
          required: ["action"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "start_download_job",
        description: "对指定集合或文献条目启动异步机构批量下载任务。默认 full，遇到验证立即提示，同批失败站点不再弹窗。",
        parameters: {
          type: "object",
          properties: {
            collectionKey: { type: "string" },
            collectionName: { type: "string" },
            itemKeys: { type: "array", items: { type: "string" } },
            recursive: { type: "boolean", description: "是否递归下载子集合，默认 false" },
            mode: { type: "string", enum: ["auto", "pdf", "xml", "xmlmd"], description: "下载模式，默认 auto" },
            elsevierAction: { type: "string", enum: ["xml", "xmlmd", "pdf"], description: "本批次 Elsevier 覆盖模式" },
            concurrency: { type: "integer", description: "并发数 1–5" },
            skipExisting: { type: "boolean", description: "是否跳过已有目标附件，默认 true" },
            supplementaryEnabled: { type: "boolean", description: "是否同时下载补充材料（SI），默认沿用插件设置（默认关闭）；开启后对已有 PDF 的条目仅补下 SI" },
            supplementaryMaxMB: { type: "integer", description: "单个补充材料文件大小上限（MB，1–200，严格小于），默认沿用插件设置 20" },
            interactiveMode: { type: "string", enum: ["relay", "headless", "full"], description: "默认 full，遇到验证立即提示，同批失败站点不再弹窗。" },
            publisherFilter: { type: "array", items: { type: "string" }, description: "仅下载指定出版商或 DOI 前缀" },
            tagOnFailure: { type: "string", description: "下载失败条目自动添加的标签（可选）" },
            tagOnVerification: { type: "string", description: "需人工验证条目自动添加的标签（可选）" },
            moveFailedToSubcollection: { type: "string", description: "失败/待验证条目自动归入的子集合名（可选）" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "get_download_job_status",
        description: "查询异步下载任务进度、完成摘要及待一键接力验证的站点列表。只读操作。",
        parameters: {
          type: "object",
          properties: {
            jobId: { type: "string", description: "任务 ID；留空则返回最近任务列表" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "control_download_job",
        description: "控制进行中的下载任务：暂停、继续或取消。",
        parameters: {
          type: "object",
          properties: {
            jobId: { type: "string" },
            action: { type: "string", enum: ["pause", "resume", "cancel"] }
          },
          required: ["jobId", "action"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "relay_verify_host",
        description: "触发“点一次接力弹窗”：针对任务中某个被 Cloudflare/机构登录拦截的站点，在 Zotero 打开一次可视验证窗口，用户通过后自动复用 Cookie 静默续传该站点其余文献。",
        parameters: {
          type: "object",
          properties: {
            jobId: { type: "string", description: "任务 ID（留空自动选择最近的待验证任务）" },
            host: { type: "string", description: "待验证站点域名或出版商名（留空自动选择第一个待验证站点）" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "undo_last_action",
        description: "撤销最近一次集合/标签/导入写入操作。",
        parameters: {
          type: "object",
          properties: {
            undoId: { type: "string" },
            count: { type: "integer", description: "撤销步数，默认 1" }
          }
        }
      }
    }
  ];

  const SLASH_COMMANDS = [
    { command: "/help", usage: "/help", description: "查看全部快捷指令与用法" },
    { command: "/collections", usage: "/collections", description: "列出 Zotero 集合树与条目统计" },
    { command: "/audit", usage: "/audit [集合名] [--recursive]", description: "体检当前或指定集合的缺 PDF/DOI 与出版商分布" },
    { command: "/download", usage: "/download [集合名] [--recursive] [--mode=auto|pdf|xml|xmlmd]", description: "对当前或指定集合启动即时验证批量下载" },
    { command: "/status", usage: "/status [jobId]", description: "查看当前或最近批量下载任务进度与待验证队列" },
    { command: "/relay", usage: "/relay [host]", description: "对被拦截站点执行“点一次接力弹窗”验证并自动续传" },
    { command: "/import", usage: "/import <DOI或含DOI文本>", description: "提取 DOI 导入当前集合（自动去重补全元数据）" },
    { command: "/search", usage: "/search <英文关键词>", description: "通过 OpenAlex 检索高引学术论文并支持一键导入" },
    { command: "/undo", usage: "/undo", description: "撤销上一次写入操作（建集合/打标/移动/导入）" }
  ];

  function log(msg) {
    try {
      InstPDF_Utils.log("[AIAgent] " + msg);
    } catch (e) {}
  }

  function formatPublisherBreakdown(bd) {
    if (!bd || typeof bd !== "object") return "无";
    const entries = Object.entries(bd).sort((a, b) => (b[1].missing || 0) - (a[1].missing || 0));
    if (!entries.length) return "无";
    return entries.map(([name, c]) => `${name} (${c.missing}/${c.total} 缺)`).join("、");
  }

  async function buildActionPreview(name, args) {
    if (name === "start_download_job") {
      const siEnabled = args.supplementaryEnabled !== undefined
        ? Boolean(args.supplementaryEnabled)
        : InstPDF_Prefs.getBool("supplementaryEnabled", false);
      let siMaxMB = args.supplementaryMaxMB !== undefined
        ? Number(args.supplementaryMaxMB)
        : InstPDF_Prefs.getInt("supplementaryMaxMB", 20);
      if (!Number.isFinite(siMaxMB)) siMaxMB = 20;
      siMaxMB = Math.min(200, Math.max(1, Math.trunc(siMaxMB)));

      if (Array.isArray(args.itemKeys) && args.itemKeys.length > 0) {
        const items = await InstPDF_LibraryOps.resolveItemsByKeys(args.itemKeys, args.libraryID);
        let missingMain = 0;
        let siOnlyCandidates = 0;
        if (args.skipExisting !== false) {
          for (const it of items) {
            const hasMain = await InstPDF_Utils.hasPDF(it);
            if (!hasMain) {
              missingMain++;
            } else if (siEnabled) {
              let needsSi = true;
              try {
                if (typeof InstPDF_Supplementary !== "undefined" && InstPDF_Supplementary && typeof InstPDF_Supplementary.needsSupplementaryCheck === "function") {
                  needsSi = await InstPDF_Supplementary.needsSupplementaryCheck(it);
                }
              } catch (e) {}
              if (needsSi) siOnlyCandidates++;
            }
          }
        }
        const toDownload = args.skipExisting === false ? items.length : missingMain + (siEnabled ? siOnlyCandidates : 0);
        return {
          ok: true,
          summary: `将为指定的 ${items.length} 篇文献启动异步下载（模式: ${args.mode || "auto"}，拦截策略: ${args.interactiveMode || "full"}${siEnabled ? `，同时下载补充材料 SI < ${siMaxMB}MB` : ""}）`,
          details: {
            itemCount: items.length,
            toDownload,
            siOnlyCandidates,
            libraryID: args.libraryID,
            mode: args.mode || "auto",
            interactiveMode: args.interactiveMode || "full",
            supplementaryEnabled: siEnabled,
            supplementaryMaxMB: siMaxMB,
            elsevierAction: args.elsevierAction || InstPDF_Prefs.getString("elsevierAction", "xml"),
            tagOnFailure: args.tagOnFailure || "",
            moveFailedToSubcollection: args.moveFailedToSubcollection || ""
          }
        };
      }
      const audit = await InstPDF_LibraryOps.auditCollection({
        collectionKey: args.collectionKey,
        collectionName: args.collectionName,
        path: args.collectionPath,
        recursive: Boolean(args.recursive),
        targetMode: args.mode || "auto",
        elsevierAction: args.elsevierAction,
        libraryID: args.libraryID
      });
      if (!audit.ok) return { ok: false, error: audit.error };
      const s = audit.summary;
      const siOnly = siEnabled ? (s.siOnlyCandidates || 0) : 0;
      const toDownload = args.skipExisting === false ? s.totalItems : s.missingTargetAttachment + siOnly;
      return {
        ok: true,
        summary: `将对集合「${audit.collection.name}」${args.recursive ? "（含子集合）" : ""}启动批量下载：共 ${s.totalItems} 篇，跳过 ${Math.max(0, s.totalItems - toDownload)} 篇，待下载 ${toDownload} 篇（模式 ${args.mode || "auto"}，即时验证${siEnabled ? `，同时下载补充材料 SI < ${siMaxMB}MB（其中仅补 SI ${siOnly} 篇）` : ""}）`,
        details: {
          collection: audit.collection.name,
          libraryID: args.libraryID,
          totalItems: s.totalItems,
          skipExisting: Math.max(0, s.totalItems - toDownload),
          toDownload,
          siOnlyCandidates: siOnly,
          missingDoi: s.missingDoi,
          publisherBreakdown: formatPublisherBreakdown(audit.publisherBreakdown),
          interactiveMode: args.interactiveMode || "full",
          supplementaryEnabled: siEnabled,
          supplementaryMaxMB: siMaxMB
        }
      };
    }

    if (name === "create_collection") {
      const res = await InstPDF_LibraryOps.createCollection({ ...args, dryRun: true });
      if (!res.ok) return res;
      return {
        ok: true,
        summary: res.existed
          ? `集合「${res.collection.name}」已存在，将直接复用`
          : `将新建集合「${args.name}」${args.parentName ? `（位于「${args.parentName}」下）` : ""}`,
        details: res.preview || res.collection
      };
    }

    if (name === "import_dois") {
      const res = await InstPDF_LibraryOps.importDois({ ...args, dryRun: true });
      if (!res.ok) return res;
      return {
        ok: true,
        summary: `将导入 ${res.willCreate} 篇新文献（跳过/关联重复 ${res.duplicates} 篇）${res.targetCollection ? `到集合「${res.targetCollection.name}」` : ""}`,
        details: res
      };
    }

    if (name === "import_ris") {
      const res = await InstPDF_LibraryOps.importRisText({ ...args, dryRun: true });
      if (!res.ok) return res;
      return {
        ok: true,
        summary: `将从 RIS 导入 ${res.willCreate} 篇新文献（重复 ${res.duplicates} 篇）${res.targetCollection ? `到集合「${res.targetCollection.name}」` : ""}`,
        details: res
      };
    }

    if (name === "organize_items") {
      const res = await InstPDF_LibraryOps.organizeItems({ ...args, dryRun: true });
      if (!res.ok) return res;
      return {
        ok: true,
        summary: `将对 ${res.itemCount} 篇文献执行「${res.action}」${res.targetCollection ? ` → 目标集合「${res.targetCollection.name}」` : ""}${res.tags && res.tags.length ? `（标签: ${res.tags.join(", ")}）` : ""}`,
        details: res
      };
    }

    return { ok: true, summary: `将执行工具 ${name}`, details: args };
  }

  function cloneArgs(args) {
    if (!args || typeof args !== "object") return {};
    try {
      return JSON.parse(JSON.stringify(args));
    } catch (e) {
      return { ...args };
    }
  }

  function normalizeLibraryID(value) {
    if (value === undefined || value === null || value === "") return null;
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
  }

  function buildAmbiguousScopeError(context, action) {
    const names = (Array.isArray(context && context.collections) ? context.collections : [])
      .map((c) => (c && (c.name || c.key)) || "")
      .filter(Boolean);
    const label = names.length ? names.join("、") : "多个";
    if (action === "import") {
      return `当前选中了多个集合（${label}），请先只选择一个集合或锁定单个集合范围后再导入。`;
    }
    return `当前选中了多个集合（${label}），请先指定其中一个集合再执行 /${action}（例如 /${action} 集合名）。`;
  }

  // Resolve effective tool args from the session/locked scope. Explicit
  // collection/item args always override the scope; ambiguous multi-collection
  // selection must never pick an arbitrary first collection or fall back to
  // the whole library.
  function applyScopeToToolArgs(name, rawArgs, context) {
    const args = rawArgs && typeof rawArgs === "object" ? { ...rawArgs } : {};
    if (!context || typeof context !== "object") return { args };

    const ctx = context;
    const ctxLib = normalizeLibraryID(ctx.libraryID);
    const hasExplicitCollection = Boolean(args.collectionKey || args.collectionName || args.collectionPath);
    const hasExplicitItems = Array.isArray(args.itemKeys) && args.itemKeys.length > 0;
    const ambiguous = Boolean(
      ctx.mode === "collections" ||
      (Array.isArray(ctx.collections) && ctx.collections.length > 1 && !ctx.collectionKey && !ctx.collectionName)
    );

    const setLibrary = () => {
      if (args.libraryID === undefined || args.libraryID === null || args.libraryID === "") {
        if (ctxLib !== null) args.libraryID = ctxLib;
      }
    };

    if (name === "audit_collection") {
      if (hasExplicitCollection || hasExplicitItems) {
        setLibrary();
        return { args };
      }
      if (ambiguous) return { error: buildAmbiguousScopeError(ctx, "audit") };
      if (ctx.mode === "collection" && (ctx.collectionKey || ctx.collectionName)) {
        if (ctx.collectionKey) args.collectionKey = ctx.collectionKey;
        if (ctx.collectionName) args.collectionName = ctx.collectionName;
        setLibrary();
        return { args };
      }
      if (ctx.mode === "items" && Array.isArray(ctx.itemKeys) && ctx.itemKeys.length > 0) {
        args.itemKeys = ctx.itemKeys.slice();
        setLibrary();
        return { args };
      }
      if (ctx.mode === "library") {
        return { error: "当前范围为整个资料库，请先选择集合/文献或指定集合名称（例如 /audit 集合名）" };
      }
      return { args };
    }

    if (name === "start_download_job") {
      if (hasExplicitCollection || hasExplicitItems) {
        setLibrary();
        return { args };
      }
      if (ambiguous) return { error: buildAmbiguousScopeError(ctx, "download") };
      if (ctx.mode === "collection" && (ctx.collectionKey || ctx.collectionName)) {
        if (ctx.collectionKey) args.collectionKey = ctx.collectionKey;
        if (ctx.collectionName) args.collectionName = ctx.collectionName;
        setLibrary();
        return { args };
      }
      if (ctx.mode === "items" && Array.isArray(ctx.itemKeys) && ctx.itemKeys.length > 0) {
        args.itemKeys = ctx.itemKeys.slice();
        setLibrary();
        return { args };
      }
      if (ctx.mode === "library") {
        return { error: "当前范围为整个资料库，请先选择集合/文献或指定集合名称（例如 /download 集合名）" };
      }
      return { args };
    }

    if (name === "import_dois" || name === "import_ris") {
      if (hasExplicitCollection || args.createCollectionName) {
        setLibrary();
        return { args };
      }
      if (ambiguous) return { error: buildAmbiguousScopeError(ctx, "import") };
      if (ctx.mode === "collection" && (ctx.collectionKey || ctx.collectionName)) {
        if (ctx.collectionKey) args.collectionKey = ctx.collectionKey;
        if (ctx.collectionName) args.collectionName = ctx.collectionName;
        setLibrary();
        return { args };
      }
      // Item or library scope: import to the current library only, never an
      // unrelated fallback collection.
      setLibrary();
      return { args };
    }

    // Other tools (create/organize/search): preserve explicit args and carry
    // the context libraryID when absent (important for group libraries).
    setLibrary();
    return { args };
  }

  async function executeTool(name, rawArgs = {}, options = {}) {
    let args = rawArgs && typeof rawArgs === "object" ? { ...rawArgs } : {};
    if (options && options.context && typeof options.context === "object") {
      const scoped = applyScopeToToolArgs(name, args, options.context);
      if (scoped.error) return { ok: false, error: scoped.error, ambiguous: true };
      args = scoped.args;
    }
    if (options.dryRunOnly && WRITE_TOOLS.has(name)) {
      const preview = await buildActionPreview(name, args);
      return { ok: preview.ok !== false, dryRun: true, preview, error: preview.error };
    }

    try {
      switch (name) {
        case "list_collections":
          return InstPDF_LibraryOps.listCollections(args);
        case "audit_collection":
          return await InstPDF_LibraryOps.auditCollection(args);
        case "search_library":
          return await InstPDF_LibraryOps.searchItems(args);
        case "search_scholarly_papers":
          return await InstPDF_LibraryOps.searchScholarly(args);
        case "create_collection":
          return await InstPDF_LibraryOps.createCollection(args);
        case "import_dois":
          return await InstPDF_LibraryOps.importDois(args);
        case "import_ris":
          return await InstPDF_LibraryOps.importRisText(args);
        case "organize_items":
          return await InstPDF_LibraryOps.organizeItems(args);
        case "start_download_job":
          return await InstPDF_JobManager.startDownloadJob({
            interactiveMode: "full",
            silentProgress: true,
            ...args
          });
        case "get_download_job_status":
          if (args.jobId) {
            const job = InstPDF_JobManager.getJob(args.jobId);
            return job ? { ok: true, job } : { ok: false, error: `未找到任务 ${args.jobId}` };
          }
          return { ok: true, jobs: InstPDF_JobManager.listJobs({ limit: 10 }) };
        case "control_download_job":
          if (args.action === "pause") return InstPDF_JobManager.pauseJob(args.jobId);
          if (args.action === "resume") return InstPDF_JobManager.resumeJob(args.jobId);
          if (args.action === "cancel") return InstPDF_JobManager.cancelJob(args.jobId);
          return { ok: false, error: `未知控制动作: ${args.action}` };
        case "relay_verify_host":
          return await InstPDF_JobManager.relayVerifyHost(args.jobId, args.host);
        case "undo_last_action":
          return await InstPDF_LibraryOps.undoLastAction(args);
        default:
          return { ok: false, error: `未知工具: ${name}` };
      }
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }

  function createSession(context = null) {
    const id = "chat-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const now = new Date().toISOString();
    const session = {
      id,
      title: (context && context.label) || "新会话",
      createdAt: now,
      updatedAt: now,
      context: context || null,
      messages: [],
      llmMessages: [],
      pendingApproval: null
    };
    _sessions.set(id, session);
    if (_sessions.size > MAX_SESSIONS) {
      const firstKey = _sessions.keys().next().value;
      _sessions.delete(firstKey);
    }
    return serializeSession(session);
  }

  function serializeSession(session) {
    if (!session) return null;
    return {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      context: session.context ? { ...session.context } : null,
      messages: session.messages.map((m) => ({ ...m })),
      pendingApproval: session.pendingApproval
        ? {
            id: session.pendingApproval.id,
            toolName: session.pendingApproval.toolName,
            args: session.pendingApproval.args,
            summary: session.pendingApproval.summary,
            preview: session.pendingApproval.preview
          }
        : null
    };
  }

  function getSession(id) {
    return serializeSession(_sessions.get(id) || null);
  }

  function listSessions() {
    return Array.from(_sessions.values())
      .reverse()
      .map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        messageCount: s.messages.length,
        context: s.context
      }));
  }

  function deleteSession(id) {
    _sessions.delete(id);
    return true;
  }

  function setSessionContext(id, context) {
    const s = _sessions.get(id);
    if (!s) return null;
    s.context = context || null;
    s.updatedAt = new Date().toISOString();
    return serializeSession(s);
  }

  function ensureSession(sessionId, context) {
    let s = sessionId ? _sessions.get(sessionId) : null;
    if (!s) {
      const created = createSession(context);
      s = _sessions.get(created.id);
    } else if (context) {
      s.context = context;
    }
    return s;
  }

  function buildSystemPrompt(context) {
    const ctxLines = [];
    const lockNote = context && context.locked ? "（用户已锁定范围）" : "";
    const libNote = context && context.libraryID !== undefined && context.libraryID !== null
      ? `，libraryID=${context.libraryID}`
      : "";
    if (context && context.mode === "collections") {
      const names = (context.collections || []).map((c) => `${c.name || ""}(${c.key || ""})`).join("、");
      ctxLines.push(`当前 Zotero 选中了多个集合（${names}）。操作前必须让用户明确指定其中一个集合，绝不能擅自选择第一个。`);
    } else if (context && context.mode === "collection" && (context.collectionName || context.collectionKey)) {
      ctxLines.push(`当前用户在 Zotero 选中的集合${lockNote}：名称="${context.collectionName || ""}"，key="${context.collectionKey || ""}"${libNote}。`);
    } else if (context && context.mode === "items" && Array.isArray(context.itemKeys) && context.itemKeys.length > 0) {
      ctxLines.push(`当前用户在 Zotero 选中了 ${context.itemKeys.length} 篇文献${lockNote}，itemKeys=${JSON.stringify(context.itemKeys.slice(0, 30))}${libNote}。`);
    } else {
      ctxLines.push(`当前上下文为整个 Zotero 资料库（未限定特定集合）${lockNote}。`);
    }

    const extra = InstPDF_Prefs.getString("aiSystemPromptExtra", "").trim();
    return [
      "你是 Tsking Research Assistant（科研助手），直接运行在用户本地 Zotero 插件内。",
      ctxLines.join(" "),
      "工作原则：",
      "1. 用户要求检查或下载集合文献时，优先调用只读工具（list_collections / audit_collection / search_library）摸清缺附件情况，再用 start_download_job 启动异步下载。",
      "2. 默认 full，遇到验证立即提示，同批失败站点不再弹窗。",
      "3. 当用户要找新论文并导入下载时，先调用 search_scholarly_papers 展示候选，再在确认后调用 import_dois + start_download_job。",
      "4. 涉及集合整理、批量打标或导入失败项分类时，清晰说明影响的篇数与可撤销性（undo_last_action）。",
      "5. 回复保持简洁、结构化、中文优先（除非用户使用英文提问）。",
      extra
    ].filter(Boolean).join("\n");
  }

  function normalizeChatEndpoint(baseUrl) {
    const raw = String(baseUrl || InstPDF_Prefs.getString("aiApiBaseUrl", "https://api.openai.com/v1")).trim();
    const cleaned = raw.replace(/\/+$/, "");
    if (!cleaned) return "https://api.openai.com/v1/chat/completions";
    if (/\/chat\/completions$/i.test(cleaned)) return cleaned;
    return cleaned + "/chat/completions";
  }

  async function callOpenAICompatible(messages, { includeTools = true, baseUrl, apiKey, model, maxTokens } = {}) {
    const endpoint = normalizeChatEndpoint(baseUrl);
    const key = String(apiKey !== undefined ? apiKey : InstPDF_Prefs.getString("aiApiKey", "")).trim();
    const targetModel = String(model !== undefined ? model : InstPDF_Prefs.getString("aiModel", "gpt-4o-mini")).trim() || "gpt-4o-mini";

    const isLocalHost = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(endpoint);
    if (!key && !isLocalHost) {
      throw new Error("未配置 AI API Key。请前往 Zotero 设置 → Tsking Research Assistant（科研助手） 配置 API Key，或先使用 /audit、/download、/search 等免 Key 快捷指令。");
    }

    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (key) headers.Authorization = "Bearer " + key;

    const payload = {
      model: targetModel,
      messages,
      temperature: 0.2
    };
    if (maxTokens) payload.max_tokens = maxTokens;
    if (includeTools) {
      payload.tools = TOOL_SCHEMAS;
      payload.tool_choice = "auto";
    }

    const resp = await Zotero.HTTP.request("POST", endpoint, {
      headers,
      body: JSON.stringify(payload),
      timeout: Math.max(30000, InstPDF_Prefs.getInt("timeout", 30000) * 2),
      responseType: "text",
      successCodes: false
    });

    if (resp.status < 200 || resp.status >= 300) {
      let detail = "";
      try {
        const errJson = JSON.parse(resp.responseText || "{}");
        detail = errJson?.error?.message || errJson?.message || resp.responseText.slice(0, 200);
      } catch (e) {
        detail = String(resp.responseText || "").slice(0, 200);
      }
      throw new Error(`模型 API 返回 HTTP ${resp.status}${detail ? ": " + detail : ""}`);
    }

    const data = JSON.parse(resp.responseText || "{}");
    const choice = data?.choices?.[0];
    if (!choice || !choice.message) {
      throw new Error("模型返回格式异常（缺少 choices[0].message）");
    }
    return { message: choice.message, model: data.model || targetModel, usage: data.usage || null };
  }

  async function testConnection({ baseUrl, apiKey, model } = {}) {
    const t0 = Date.now();
    try {
      const res = await callOpenAICompatible(
        [{ role: "user", content: "Reply with OK only." }],
        { includeTools: false, baseUrl, apiKey, model, maxTokens: 16 }
      );
      return {
        ok: true,
        model: res.model,
        latencyMs: Date.now() - t0,
        reply: String(res.message.content || "OK").trim().slice(0, 60)
      };
    } catch (e) {
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        error: e.message || String(e)
      };
    }
  }

  function parseSlashArgs(raw) {
    const flags = {};
    const positional = [];
    const tokens = String(raw || "").trim().match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    for (const tok of tokens) {
      if (tok.startsWith("--")) {
        const eq = tok.indexOf("=");
        if (eq > 2) {
          flags[tok.slice(2, eq)] = tok.slice(eq + 1).replace(/^"|"$/g, "");
        } else {
          flags[tok.slice(2)] = true;
        }
      } else {
        positional.push(tok.replace(/^"|"$/g, ""));
      }
    }
    return { flags, positional };
  }

  async function handleSlashCommand(session, text) {
    const trimmed = text.trim();
    const spaceIdx = trimmed.indexOf(" ");
    const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();
    const { flags, positional } = parseSlashArgs(rest);
    const ctx = session.context || {};
    const confirmWrites = InstPDF_Prefs.getBool("aiConfirmWrites", true) && !flags.yes;

    let reply = "";
    let pendingApproval = null;
    let jobs = [];
    let scholarlyCandidates = [];
    const toolEvents = [];

    if (cmd === "/help") {
      reply = "### 可用快捷指令（无需配置模型 Key 即可直接使用）\n" +
        SLASH_COMMANDS.map((c) => `- \`${c.usage}\` — ${c.description}`).join("\n");
    } else if (cmd === "/collections") {
      const res = await executeTool("list_collections", { includeCounts: true });
      toolEvents.push({ tool: "list_collections", ok: res.ok });
      if (res.ok) {
        const lines = res.flat.slice(0, 40).map((c) => `- **${c.path}** (\`${c.key}\`) — ${c.directItemCount} 篇`);
        reply = `共找到 **${res.totalCollections}** 个集合：\n` + (lines.length ? lines.join("\n") : "（当前资料库暂无集合）");
      } else {
        reply = `查询集合失败：${res.error}`;
      }
    } else if (cmd === "/audit") {
      const targetName = positional.join(" ").trim();
      const baseArgs = {
        collectionName: targetName || undefined,
        recursive: Boolean(flags.recursive),
        targetMode: flags.mode || "auto"
      };
      const scoped = applyScopeToToolArgs("audit_collection", baseArgs, ctx);
      if (scoped.error) {
        reply = scoped.error;
      } else {
        const args = scoped.args;
        const res = await executeTool("audit_collection", args);
        toolEvents.push({ tool: "audit_collection", ok: res.ok, args });
        if (res.ok) {
          const s = res.summary;
          const scopeTitle = res.scope === "items" ? "所选文献" : res.collection.name;
          reply =
            `### 集合体检：${scopeTitle}${res.recursive ? "（含子集合）" : ""}\n` +
            `- 总文献数：**${s.totalItems}** 篇 | 已有目标附件：**${s.hasTargetAttachment}** 篇 | 缺失待下：**${s.missingTargetAttachment}** 篇 | 缺 DOI：**${s.missingDoi}** 篇\n` +
            `- 出版商分布：${formatPublisherBreakdown(res.publisherBreakdown)}\n` +
            (s.missingTargetAttachment > 0
              ? `\n可直接输入 \`/download${targetName ? " " + targetName : ""}${res.recursive ? " --recursive" : ""}\` 启动即时验证批量下载。`
              : "\n所有文献均已有目标附件。");
        } else {
          reply = `体检失败：${res.error}`;
        }
      }
    } else if (cmd === "/download") {
      const targetName = positional.join(" ").trim();
      const baseArgs = {
        collectionName: targetName || undefined,
        recursive: Boolean(flags.recursive),
        mode: flags.mode || "auto",
        interactiveMode: flags.relay ? "relay" : "full"
      };
      if (flags.si || flags.supplementary) baseArgs.supplementaryEnabled = true;
      if (flags["no-si"] || flags.nosi) baseArgs.supplementaryEnabled = false;
      const scoped = applyScopeToToolArgs("start_download_job", baseArgs, ctx);
      if (scoped.error) {
        reply = scoped.error;
      } else {
        const args = scoped.args;

        if (confirmWrites) {
          const preview = await buildActionPreview("start_download_job", args);
          if (!preview.ok) {
            reply = `无法创建下载计划：${preview.error}`;
          } else {
            const approvalId = "appr-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
            const approval = {
              id: approvalId,
              source: "slash",
              toolName: "start_download_job",
              args: cloneArgs(args),
              summary: preview.summary,
              preview: preview.details
            };
            session.pendingApproval = approval;
            _pendingApprovals.set(approvalId, { sessionId: session.id, approval });
            pendingApproval = serializeSession(session).pendingApproval;
            reply = `已生成批量下载计划，请点击下方卡片确认执行：`;
          }
        } else {
          const res = await executeTool("start_download_job", args);
          toolEvents.push({ tool: "start_download_job", ok: res.ok, args });
          if (res.ok) {
            jobs.push(res.job);
            reply = `已启动异步下载任务 \`${res.jobId}\`（共 ${res.totalItems} 篇，即时验证模式）。可在顶部任务栏实时查看进度；同批验证失败的站点不再弹窗。`;
          } else {
            reply = `启动下载失败：${res.error}`;
          }
        }
      }
    } else if (cmd === "/status") {
      const jobId = positional[0] || "";
      const res = await executeTool("get_download_job_status", jobId ? { jobId } : {});
      toolEvents.push({ tool: "get_download_job_status", ok: res.ok });
      if (res.ok) {
        const list = res.job ? [res.job] : (res.jobs || []);
        jobs = list;
        if (!list.length) {
          reply = "当前暂无下载任务记录。";
        } else {
          reply = list.slice(0, 5).map((j) =>
            `- \`${j.id}\` **${j.label}** [${j.status}]：成功 ${j.progress.success} / 待验证 ${j.progress.needsVerification} / 失败 ${j.progress.failed} / 跳过 ${j.progress.skipped}`
          ).join("\n");
        }
      } else {
        reply = res.error;
      }
    } else if (cmd === "/relay") {
      const host = positional[0] || "";
      const res = await executeTool("relay_verify_host", host ? { host } : {});
      toolEvents.push({ tool: "relay_verify_host", ok: res.ok, args: { host } });
      if (res.job) jobs.push(res.job);
      reply = res.ok
        ? `✅ 站点 **${res.publisher} (${res.host})** 接力验证完成：成功下载 **${res.succeededCount}/${res.resumedTotal}** 篇${res.remainingCount > 0 ? `，仍有 ${res.remainingCount} 篇未成功` : ""}。`
        : `接力验证未完成：${res.error}`;
    } else if (cmd === "/import") {
      const dois = InstPDF_LibraryOps.extractDoisFromText(rest);
      if (!dois.length) {
        reply = "未在输入中识别到有效 DOI，例如：`/import 10.1021/jacs.xxx 10.1016/j.xxx`";
      } else {
        const baseArgs = {
          dois,
          skipDuplicates: true
        };
        const scoped = applyScopeToToolArgs("import_dois", baseArgs, ctx);
        if (scoped.error) {
          reply = scoped.error;
        } else {
          const args = scoped.args;
          if (confirmWrites) {
            const preview = await buildActionPreview("import_dois", args);
            if (!preview.ok) {
              reply = `无法创建导入计划：${preview.error}`;
            } else {
              const approvalId = "appr-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
              const approval = {
                id: approvalId,
                source: "slash",
                toolName: "import_dois",
                args: cloneArgs(args),
                summary: preview.summary,
                preview: preview.details
              };
              session.pendingApproval = approval;
              _pendingApprovals.set(approvalId, { sessionId: session.id, approval });
              pendingApproval = serializeSession(session).pendingApproval;
              reply = `已解析 ${dois.length} 个 DOI，请确认导入：`;
            }
          } else {
            const res = await executeTool("import_dois", args);
            toolEvents.push({ tool: "import_dois", ok: res.ok });
            reply = res.ok
              ? `导入完成：新建 **${res.createdCount}** 篇，关联已有 **${res.linkedExistingCount}** 篇，跳过重复 ${res.skippedDuplicateCount} 篇。`
              : `导入失败：${res.error}`;
          }
        }
      }
    } else if (cmd === "/search") {
      if (!rest) {
        reply = "请提供检索关键词，例如：`/search MOF machine learning ethylene ethane`";
      } else {
        const res = await executeTool("search_scholarly_papers", {
          query: positional.join(" "),
          limit: Number(flags.limit) || 10,
          yearFrom: flags.from ? Number(flags.from) : undefined,
          yearTo: flags.to ? Number(flags.to) : undefined
        });
        toolEvents.push({ tool: "search_scholarly_papers", ok: res.ok });
        if (res.ok) {
          scholarlyCandidates = res.candidates || [];
          reply = `在 **${res.source}** 检索到 ${res.totalFound} 篇相关论文，下方展示高引前 ${scholarlyCandidates.length} 篇（可勾选直接导入并下载）：`;
        } else {
          reply = `学术检索失败：${res.error}`;
        }
      }
    } else if (cmd === "/undo") {
      const res = await executeTool("undo_last_action", { count: 1 });
      toolEvents.push({ tool: "undo_last_action", ok: res.ok });
      if (res.ok && res.undone && res.undone.length) {
        reply = `↩️ 已撤销：${res.undone.map((u) => u.description).join("；")}（剩余可撤销记录 ${res.remainingUndoCount} 条）。`;
      } else {
        reply = res.error || "撤销失败。";
      }
    } else {
      reply = `未识别的斜杠指令 \`${cmd}\`，输入 \`/help\` 查看所有可用指令。`;
    }

    session.messages.push({
      role: "assistant",
      content: reply,
      timestamp: new Date().toISOString(),
      toolEvents,
      jobs,
      scholarlyCandidates
    });
    session.updatedAt = new Date().toISOString();

    return {
      session: serializeSession(session),
      reply,
      toolEvents,
      pendingApproval,
      jobs,
      scholarlyCandidates
    };
  }

  async function runAgentLoop(session, { onEvent } = {}) {
    const confirmWrites = InstPDF_Prefs.getBool("aiConfirmWrites", true);
    const toolEvents = [];
    const jobs = [];
    let scholarlyCandidates = [];
    let finalReply = "";

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      const llmMsgs = [
        { role: "system", content: buildSystemPrompt(session.context) },
        ...session.llmMessages
      ];

      const { message } = await callOpenAICompatible(llmMsgs, { includeTools: true });
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

      if (toolCalls.length === 0) {
        finalReply = String(message.content || "").trim() || "已完成。";
        session.llmMessages.push({ role: "assistant", content: finalReply });
        break;
      }

      session.llmMessages.push({
        role: "assistant",
        content: message.content || null,
        tool_calls: toolCalls
      });

      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i];
        const fnName = tc?.function?.name || "";
        let fnArgs = {};
        try {
          fnArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch (e) {
          fnArgs = {};
        }

        // Resolve scope (including locked / right-click / selected collection
        // and group libraryID) before preview/approval so pending approvals
        // freeze their exact target and can never retarget later.
        const scoped = applyScopeToToolArgs(fnName, fnArgs, session.context);
        if (scoped.error) {
          const errResult = { ok: false, error: scoped.error, ambiguous: true };
          toolEvents.push({ tool: fnName, args: fnArgs, ok: false });
          session.llmMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: fnName,
            content: JSON.stringify(errResult).slice(0, 12000)
          });
          continue;
        }
        fnArgs = scoped.args;

        // Write/download safety confirmation gate
        if (confirmWrites && WRITE_TOOLS.has(fnName) && !fnArgs.dryRun) {
          const preview = await buildActionPreview(fnName, fnArgs);
          if (preview.ok) {
            const approvalId = "appr-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
            const approval = {
              id: approvalId,
              source: "llm",
              toolCallId: tc.id,
              remainingToolCalls: toolCalls.slice(i + 1),
              context: session.context ? cloneArgs(session.context) : null,
              toolName: fnName,
              args: cloneArgs(fnArgs),
              summary: preview.summary,
              preview: preview.details
            };
            session.pendingApproval = approval;
            _pendingApprovals.set(approvalId, { sessionId: session.id, approval });

            const waitMsg = String(message.content || "").trim() || "以下操作需要你的确认后执行：";
            session.messages.push({
              role: "assistant",
              content: waitMsg,
              timestamp: new Date().toISOString(),
              toolEvents,
              jobs,
              scholarlyCandidates
            });
            session.updatedAt = new Date().toISOString();

            return {
              session: serializeSession(session),
              reply: waitMsg,
              toolEvents,
              pendingApproval: serializeSession(session).pendingApproval,
              jobs,
              scholarlyCandidates
            };
          }
        }

        if (typeof onEvent === "function") {
          try { onEvent({ type: "tool_start", tool: fnName, args: fnArgs }); } catch (e) {}
        }

        const result = await executeTool(fnName, fnArgs);
        toolEvents.push({ tool: fnName, args: fnArgs, ok: Boolean(result && result.ok !== false) });
        if (result && result.job) jobs.push(result.job);
        if (fnName === "search_scholarly_papers" && result && Array.isArray(result.candidates)) {
          scholarlyCandidates = result.candidates;
        }

        if (typeof onEvent === "function") {
          try { onEvent({ type: "tool_done", tool: fnName, ok: Boolean(result && result.ok !== false) }); } catch (e) {}
        }

        const serializedResult = JSON.stringify(result).slice(0, 12000);
        session.llmMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: fnName,
          content: serializedResult
        });
      }
    }

    if (!finalReply) {
      finalReply = "已完成工具调用。";
    }

    session.messages.push({
      role: "assistant",
      content: finalReply,
      timestamp: new Date().toISOString(),
      toolEvents,
      jobs,
      scholarlyCandidates
    });
    session.updatedAt = new Date().toISOString();

    return {
      session: serializeSession(session),
      reply: finalReply,
      toolEvents,
      pendingApproval: null,
      jobs,
      scholarlyCandidates
    };
  }

  async function sendMessage(sessionId, userText, { context, onEvent } = {}) {
    const text = String(userText || "").trim();
    if (!text) return { error: "消息不能为空" };

    const session = ensureSession(sessionId, context);
    if (session.messages.length === 0) {
      session.title = text.slice(0, 28);
    }

    session.messages.push({
      role: "user",
      content: text,
      timestamp: new Date().toISOString()
    });
    session.updatedAt = new Date().toISOString();

    if (text.startsWith("/")) {
      return handleSlashCommand(session, text);
    }

    session.llmMessages.push({ role: "user", content: text });

    try {
      return await runAgentLoop(session, { onEvent });
    } catch (e) {
      const errReply = `⚠️ 请求失败：${e.message || e}`;
      session.messages.push({
        role: "assistant",
        content: errReply,
        timestamp: new Date().toISOString(),
        isError: true
      });
      session.updatedAt = new Date().toISOString();
      return {
        session: serializeSession(session),
        reply: errReply,
        toolEvents: [],
        pendingApproval: null,
        jobs: [],
        scholarlyCandidates: [],
        error: e.message || String(e)
      };
    }
  }

  async function approvePendingAction(sessionId, approvalId, { onEvent } = {}) {
    const rec = _pendingApprovals.get(approvalId);
    const session = _sessions.get(sessionId || (rec && rec.sessionId));
    if (!session || !session.pendingApproval || session.pendingApproval.id !== approvalId) {
      return { ok: false, error: "未找到待确认的操作或该操作已处理" };
    }

    const approval = session.pendingApproval;
    session.pendingApproval = null;
    _pendingApprovals.delete(approvalId);

    const res = await executeTool(approval.toolName, approval.args);
    const toolEvents = [{ tool: approval.toolName, args: approval.args, ok: Boolean(res && res.ok !== false) }];
    const jobs = res && res.job ? [res.job] : [];

    if (approval.source === "slash") {
      let reply;
      if (approval.toolName === "start_download_job") {
        reply = res.ok
          ? `✅ 已启动批量下载任务 \`${res.jobId}\`（共 ${res.totalItems} 篇，即时验证模式）。遇到验证时请在 Zotero 窗口中完成，同批失败站点不再弹窗。`
          : `❌ 启动下载失败：${res.error}`;
      } else if (approval.toolName === "import_dois") {
        reply = res.ok
          ? `✅ 导入完成：新建 **${res.createdCount}** 篇，关联已有 **${res.linkedExistingCount}** 篇，跳过重复 ${res.skippedDuplicateCount} 篇。`
          : `❌ 导入失败：${res.error}`;
      } else {
        reply = res.ok ? `✅ 已执行 ${approval.toolName}。` : `❌ 执行失败：${res.error}`;
      }
      session.messages.push({
        role: "assistant",
        content: reply,
        timestamp: new Date().toISOString(),
        toolEvents,
        jobs
      });
      session.updatedAt = new Date().toISOString();
      return {
        ok: true,
        session: serializeSession(session),
        reply,
        toolEvents,
        pendingApproval: null,
        jobs,
        scholarlyCandidates: []
      };
    }

    // Resume LLM tool-calling loop
    session.llmMessages.push({
      role: "tool",
      tool_call_id: approval.toolCallId,
      name: approval.toolName,
      content: JSON.stringify(res).slice(0, 12000)
    });

    // Execute any remaining tool calls from the same assistant turn
    for (const tc of approval.remainingToolCalls || []) {
      const fnName = tc?.function?.name || "";
      let fnArgs = {};
      try { fnArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch (e) {}
      const remScoped = applyScopeToToolArgs(fnName, fnArgs, approval.context || null);
      const r2 = remScoped.error
        ? { ok: false, error: remScoped.error, ambiguous: true }
        : await executeTool(fnName, remScoped.args);
      toolEvents.push({ tool: fnName, args: remScoped.args || fnArgs, ok: Boolean(r2 && r2.ok !== false) });
      if (r2 && r2.job) jobs.push(r2.job);
      session.llmMessages.push({
        role: "tool",
        tool_call_id: tc.id,
        name: fnName,
        content: JSON.stringify(r2).slice(0, 12000)
      });
    }

    try {
      const loopRes = await runAgentLoop(session, { onEvent });
      loopRes.toolEvents = [...toolEvents, ...(loopRes.toolEvents || [])];
      loopRes.jobs = [...jobs, ...(loopRes.jobs || [])];
      return { ok: true, ...loopRes };
    } catch (e) {
      const fallbackReply = res.ok
        ? `✅ 已执行「${approval.summary}」（后续总结生成失败：${e.message || e}）。`
        : `❌ 操作执行失败：${res.error}`;
      session.messages.push({
        role: "assistant",
        content: fallbackReply,
        timestamp: new Date().toISOString(),
        toolEvents,
        jobs
      });
      return {
        ok: true,
        session: serializeSession(session),
        reply: fallbackReply,
        toolEvents,
        pendingApproval: null,
        jobs,
        scholarlyCandidates: []
      };
    }
  }

  async function rejectPendingAction(sessionId, approvalId) {
    const rec = _pendingApprovals.get(approvalId);
    const session = _sessions.get(sessionId || (rec && rec.sessionId));
    if (!session || !session.pendingApproval || session.pendingApproval.id !== approvalId) {
      return { ok: false, error: "未找到待确认的操作" };
    }

    const approval = session.pendingApproval;
    session.pendingApproval = null;
    _pendingApprovals.delete(approvalId);

    if (approval.source === "llm" && approval.toolCallId) {
      session.llmMessages.push({
        role: "tool",
        tool_call_id: approval.toolCallId,
        name: approval.toolName,
        content: JSON.stringify({ ok: false, cancelledByUser: true, message: "用户取消了该操作" })
      });
      for (const tc of approval.remainingToolCalls || []) {
        session.llmMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc?.function?.name || "",
          content: JSON.stringify({ ok: false, cancelledByUser: true })
        });
      }
    }

    const reply = `已取消操作：${approval.summary}`;
    session.messages.push({
      role: "assistant",
      content: reply,
      timestamp: new Date().toISOString()
    });
    session.updatedAt = new Date().toISOString();
    return { ok: true, session: serializeSession(session), reply };
  }

  return {
    TOOL_SCHEMAS,
    SLASH_COMMANDS,
    WRITE_TOOLS,
    executeTool,
    createSession,
    getSession,
    listSessions,
    deleteSession,
    setSessionContext,
    sendMessage,
    approvePendingAction,
    rejectPendingAction,
    testConnection,
    applyScopeToToolArgs
  };
})();
