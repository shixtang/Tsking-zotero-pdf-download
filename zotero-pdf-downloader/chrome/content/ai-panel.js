"use strict";
var InstPDF_AIPanel = (() => {
  let _sessionId = null;
  let _context = null;
  let _busy = false;
  let _unsubscribeJobs = null;
  let _jobsRenderTimer = null;
  let _slashActiveIdx = 0;
  let _slashFiltered = [];
  let _lockedContext = null;
  let _explicitScope = null;
  let _explicitBaselineSignature = "";
  let _pollTimer = null;
  let _countRequestId = 0;
  let _scopeCounts = null;
  let _lastAutoSignature = "";
  let _centerButtonBound = false;

  function getZotero() {
    try {
      if (typeof Zotero !== "undefined" && Zotero) return Zotero;
    } catch (e) {}
    try {
      if (window.opener && window.opener.Zotero) return window.opener.Zotero;
    } catch (e) {}
    try {
      if (typeof Services !== "undefined" && Services.wm) {
        const win = Services.wm.getMostRecentWindow("navigator:browser");
        if (win && win.Zotero) return win.Zotero;
      }
    } catch (e) {}
    try {
      if (typeof Components !== "undefined" && Components.classes) {
        return Components.classes["@zotero.org/Zotero;1"]
          .getService(Components.interfaces.nsISupports).wrappedJSObject;
      }
    } catch (e) {}
    return null;
  }

  function getPlugin() {
    const z = getZotero();
    return z && z.InstPDF ? z.InstPDF : null;
  }

  function el(id) {
    return document.getElementById(id);
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // Safe DOM-based inline Markdown renderer (bold + inline code)
  function appendInlineMarkdown(parent, text) {
    const str = String(text || "");
    const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let lastIdx = 0;
    let m;
    while ((m = regex.exec(str)) !== null) {
      if (m.index > lastIdx) {
        parent.appendChild(document.createTextNode(str.slice(lastIdx, m.index)));
      }
      const token = m[0];
      if (token.startsWith("**") && token.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if (token.startsWith("`") && token.endsWith("`")) {
        const code = createEl("code", "ai-md-code", token.slice(1, -1));
        parent.appendChild(code);
      }
      lastIdx = regex.lastIndex;
    }
    if (lastIdx < str.length) {
      parent.appendChild(document.createTextNode(str.slice(lastIdx)));
    }
  }

  function renderMarkdownInto(container, mdText) {
    const lines = String(mdText || "").replace(/\r\n/g, "\n").split("\n");
    let ul = null;
    let inCode = false;
    let codeLines = [];

    function flushUl() {
      if (ul) {
        container.appendChild(ul);
        ul = null;
      }
    }

    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        flushUl();
        if (inCode) {
          container.appendChild(createEl("pre", "ai-md-pre", codeLines.join("\n")));
          codeLines = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        flushUl();
        continue;
      }

      if (/^#{1,3}\s+/.test(trimmed)) {
        flushUl();
        const h = createEl("div", "ai-md-h3");
        appendInlineMarkdown(h, trimmed.replace(/^#{1,3}\s+/, ""));
        container.appendChild(h);
      } else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        if (!ul) ul = createEl("ul", "ai-md-ul");
        const li = createEl("li", "ai-md-li");
        appendInlineMarkdown(li, trimmed.replace(/^(?:[-*]|\d+\.)\s+/, ""));
        ul.appendChild(li);
      } else {
        flushUl();
        const p = createEl("div", "ai-md-p");
        appendInlineMarkdown(p, line);
        container.appendChild(p);
      }
    }
    if (inCode && codeLines.length) {
      container.appendChild(createEl("pre", "ai-md-pre", codeLines.join("\n")));
    }
    flushUl();
  }

  function cloneContext(ctx) {
    if (!ctx || typeof ctx !== "object") return null;
    try {
      return JSON.parse(JSON.stringify(ctx));
    } catch (e) {
      return { ...ctx };
    }
  }

  function getSelectionSignature() {
    const plugin = getPlugin();
    if (plugin && plugin.Utils && typeof plugin.Utils.getSelectionSignature === "function") {
      try {
        return plugin.Utils.getSelectionSignature();
      } catch (e) {}
    }
    const ctx = detectCurrentZoteroContext();
    return getContextSignature(ctx);
  }

  function getContextSignature(ctx) {
    if (!ctx) return "";
    const cols = (Array.isArray(ctx.collections) ? ctx.collections : [])
      .map((c) => `${c && c.libraryID !== undefined ? c.libraryID : ctx.libraryID ?? ""}:${(c && (c.key || c.name)) || ""}`)
      .join(",");
    const keys = ctx.mode === "items" && Array.isArray(ctx.itemKeys) ? ctx.itemKeys.join(",") : "";
    return [
      ctx.mode || "",
      ctx.libraryID ?? "",
      ctx.collectionKey || ctx.collectionName || "",
      cols,
      keys,
      ctx.locked ? "locked" : ""
    ].join("|");
  }

  function updateCountsUI() {
    const countsEl = el("ai-scope-counts");
    if (!countsEl) return;
    if (!_scopeCounts) {
      countsEl.textContent = "";
      return;
    }
    if (_scopeCounts.loading) {
      countsEl.textContent = "统计中...";
      return;
    }
    if (_scopeCounts.error) {
      countsEl.textContent = "统计失败";
      return;
    }
    if (_scopeCounts.note) {
      countsEl.textContent = _scopeCounts.note;
      return;
    }
    countsEl.textContent =
      `共 ${_scopeCounts.total} 篇 · 缺 PDF ${_scopeCounts.missingPdf} 篇` +
      (_scopeCounts.truncated ? "（已截断）" : "");
  }

  function updateHeaderBadges() {
    const plugin = getPlugin();
    const ctxPill = el("ai-context-pill");
    if (ctxPill) {
      let scopeText = "";
      if (_context && _context.mode === "collections") {
        const n = Array.isArray(_context.collections) ? _context.collections.length : 0;
        scopeText = `已选择 ${n} 个集合（请选择其一）`;
      } else if (_context && _context.mode === "collection" && _context.collectionName) {
        scopeText = `集合「${_context.collectionName}」`;
      } else if (_context && _context.mode === "items" && _context.itemCount > 0) {
        scopeText = `选中 ${_context.itemCount} 篇文献`;
      } else {
        scopeText = (_context && _context.label) || "整个资料库";
      }
      if (_lockedContext) scopeText = `🔒 已锁定 · ${scopeText}`;
      ctxPill.textContent = scopeText;
      ctxPill.title = scopeText;
    }

    const lockBtn = el("btn-lock-scope");
    if (lockBtn) {
      lockBtn.textContent = _lockedContext ? "取消锁定" : "锁定范围";
      lockBtn.title = _lockedContext
        ? "取消锁定后自动跟随 Zotero 当前选择的集合或文献"
        : "锁定当前范围，切换 Zotero 选择时不自动跟随";
      if (lockBtn.classList && typeof lockBtn.classList.toggle === "function") {
        lockBtn.classList.toggle("ai-btn-lock-active", Boolean(_lockedContext));
      }
    }

    updateCountsUI();

    const modelBadge = el("ai-model-badge");
    if (modelBadge && plugin && plugin.Prefs) {
      const apiKey = plugin.Prefs.getString("aiApiKey", "").trim();
      const baseUrl = plugin.Prefs.getString("aiApiBaseUrl", "").trim();
      const model = plugin.Prefs.getString("aiModel", "gpt-4o-mini").trim();
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(baseUrl);
      if (apiKey || isLocal) {
        modelBadge.textContent = `模型: ${model} · 支持自然语言 + 快捷指令`;
      } else {
        modelBadge.textContent = "未配模型 Key（/audit、/download、/search 快捷指令可直接用）";
      }
    }
  }

  function detectCurrentZoteroContext() {
    const plugin = getPlugin();
    if (!plugin || !plugin.Utils) {
      return { mode: "library", label: "整个资料库", itemKeys: [], collections: [], itemCount: 0, libraryID: null };
    }
    if (typeof plugin.Utils.buildContextFromSelection === "function") {
      try {
        return plugin.Utils.buildContextFromSelection();
      } catch (e) {}
    }
    const cols = typeof plugin.Utils.getSelectedCollections === "function"
      ? (plugin.Utils.getSelectedCollections() || [])
      : [];
    if (cols.length > 1) {
      const collections = cols.map((c) => ({
        id: c.id,
        key: c.key || String(c.id || ""),
        name: c.name || "",
        libraryID: c.libraryID
      }));
      const libs = new Set(collections.map((c) => c.libraryID));
      return {
        mode: "collections",
        collections,
        collectionKey: "",
        collectionName: "",
        itemKeys: [],
        itemCount: 0,
        libraryID: libs.size === 1 ? collections[0].libraryID : null,
        label: `已选择 ${collections.length} 个集合`,
        ambiguous: true
      };
    }
    const col = cols.length === 1
      ? cols[0]
      : (plugin.Utils.getSelectedCollection ? plugin.Utils.getSelectedCollection() : null);
    const items = plugin.Utils.getSelectedItems ? plugin.Utils.getSelectedItems() : [];
    if (col) {
      return {
        mode: "collection",
        collections: [{ id: col.id, key: col.key || String(col.id || ""), name: col.name || "", libraryID: col.libraryID }],
        collectionKey: col.key || String(col.id || ""),
        collectionName: col.name || "",
        itemKeys: [],
        itemCount: 0,
        libraryID: col.libraryID,
        label: col.name || "当前集合",
        ambiguous: false
      };
    }
    if (items && items.length > 0) {
      return {
        mode: "items",
        collections: [],
        collectionKey: "",
        collectionName: "",
        itemKeys: items.map((i) => i.key).filter(Boolean),
        itemCount: items.length,
        libraryID: items[0] && items[0].libraryID,
        label: `选中 ${items.length} 篇文献`,
        ambiguous: false
      };
    }
    return { mode: "library", collections: [], collectionKey: "", collectionName: "", itemKeys: [], itemCount: 0, libraryID: null, label: "整个资料库", ambiguous: false };
  }

  async function computeScopeCounts(ctx, isStale) {
    const plugin = getPlugin();
    if (!ctx || !plugin || !plugin.Utils) {
      return { total: null, missingPdf: null, note: "" };
    }
    if (ctx.mode === "library") {
      return { total: null, missingPdf: null, note: "整个资料库范围不自动扫描" };
    }
    if (ctx.mode === "collections") {
      return { total: null, missingPdf: null, note: "多个集合，请选择其一后统计" };
    }

    let items = [];
    if (ctx.mode === "items") {
      if (plugin.LibraryOps && typeof plugin.LibraryOps.resolveItemsByKeys === "function" && Array.isArray(ctx.itemKeys) && ctx.itemKeys.length) {
        items = await plugin.LibraryOps.resolveItemsByKeys(ctx.itemKeys, ctx.libraryID);
      }
      if (isStale()) return null;
    } else if (ctx.mode === "collection") {
      let collection = null;
      if (plugin.LibraryOps && typeof plugin.LibraryOps.findCollection === "function") {
        const found = plugin.LibraryOps.findCollection({
          collectionKey: ctx.collectionKey || undefined,
          collectionName: ctx.collectionKey ? undefined : (ctx.collectionName || undefined),
          libraryID: ctx.libraryID
        });
        if (found && found.found) collection = found.collection;
      }
      if (!collection) {
        return { total: null, missingPdf: null, note: "未找到当前集合" };
      }
      items = plugin.Utils.getCollectionItems(collection, Boolean(ctx.recursive));
      if (isStale()) return null;
    } else {
      return { total: null, missingPdf: null, note: "" };
    }

    const total = items.length;
    let missingPdf = 0;
    for (let i = 0; i < items.length; i++) {
      if (isStale()) return null;
      let hasPdf = false;
      try {
        hasPdf = await plugin.Utils.hasPDF(items[i]);
      } catch (e) {}
      if (isStale()) return null;
      if (!hasPdf) missingPdf++;
      if (i > 0 && i % 20 === 0 && typeof plugin.Utils.sleep === "function") {
        await plugin.Utils.sleep(0);
      }
    }
    return { total, missingPdf };
  }

  function refreshScopeCounts(context) {
    const token = ++_countRequestId;
    const ctx = cloneContext(context || _context || {});
    const sig = getContextSignature(ctx);
    _scopeCounts = { loading: true, total: null, missingPdf: null, signature: sig };
    updateCountsUI();
    const isStale = () =>
      token !== _countRequestId ||
      getContextSignature(_context) !== sig;

    const promise = (async () => {
      try {
        const res = await computeScopeCounts(ctx, isStale);
        if (!res || isStale()) return null;
        _scopeCounts = {
          loading: false,
          total: res.total,
          missingPdf: res.missingPdf,
          note: res.note || "",
          truncated: Boolean(res.truncated),
          signature: sig
        };
        updateCountsUI();
        return { ..._scopeCounts };
      } catch (e) {
        if (isStale()) return null;
        _scopeCounts = { loading: false, error: e.message || String(e), signature: sig };
        updateCountsUI();
        return { ..._scopeCounts };
      }
    })();
    return promise;
  }

  function scheduleScopeCounts(context) {
    try {
      return refreshScopeCounts(context);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function applyContextToSession() {
    const plugin = getPlugin();
    if (_sessionId && plugin && plugin.AIAgent && typeof plugin.AIAgent.setSessionContext === "function") {
      plugin.AIAgent.setSessionContext(_sessionId, cloneContext(_context));
    }
  }

  function setContext(newContext, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const hasExplicit = Boolean(opts.explicitScope || (newContext && newContext.explicitScope));
    let next = newContext ? cloneContext(newContext) : detectCurrentZoteroContext();

    if (hasExplicit) {
      _explicitScope = cloneContext(next);
      _explicitBaselineSignature = opts.baselineSignature || getSelectionSignature();
      if (_lockedContext) _lockedContext = cloneContext(next);
      _context = next;
    } else if (_lockedContext) {
      _context = cloneContext(_lockedContext);
    } else if (_explicitScope && !opts.forceAuto) {
      const currentSig = getSelectionSignature();
      if (currentSig && currentSig !== _explicitBaselineSignature) {
        _explicitScope = null;
        _explicitBaselineSignature = "";
        _context = next;
      } else {
        _context = cloneContext(_explicitScope);
      }
    } else {
      if (opts.forceAuto) {
        _explicitScope = null;
        _explicitBaselineSignature = "";
      }
      _context = next;
    }

    if (_lockedContext) _context.locked = true;
    else if (_context) delete _context.locked;
    applyContextToSession();
    updateHeaderBadges();
    scheduleScopeCounts(_context);
    return cloneContext(_context);
  }

  function syncContextFromSelection(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    if (_lockedContext) {
      if (getContextSignature(_context) !== getContextSignature(_lockedContext)) {
        _context = cloneContext(_lockedContext);
        _context.locked = true;
        applyContextToSession();
        updateHeaderBadges();
      }
      return false;
    }

    const currentSelectionSig = getSelectionSignature();
    if (_explicitScope && !opts.forceAuto) {
      if (!currentSelectionSig || currentSelectionSig === _explicitBaselineSignature) {
        return false;
      }
      // Actual main-window selection change releases the right-click scope.
      _explicitScope = null;
      _explicitBaselineSignature = "";
    }

    const next = detectCurrentZoteroContext();
    const nextSig = getContextSignature(next);
    if (!opts.force && nextSig === getContextSignature(_context) && nextSig === _lastAutoSignature) {
      return false;
    }
    if (!opts.force && nextSig === getContextSignature(_context)) {
      _lastAutoSignature = nextSig;
      return false;
    }
    _lastAutoSignature = nextSig;
    setContext(next, { forceAuto: true });
    return true;
  }

  function refreshContext() {
    if (_lockedContext) {
      scheduleScopeCounts(_context);
      return cloneContext(_context);
    }
    _explicitScope = null;
    _explicitBaselineSignature = "";
    const next = detectCurrentZoteroContext();
    _lastAutoSignature = getContextSignature(next);
    return setContext(next, { forceAuto: true });
  }

  function toggleLock() {
    if (_lockedContext) {
      _lockedContext = null;
      _explicitScope = null;
      _explicitBaselineSignature = "";
      const next = detectCurrentZoteroContext();
      _lastAutoSignature = getContextSignature(next);
      setContext(next, { forceAuto: true });
    } else {
      _lockedContext = cloneContext(_context);
      if (_lockedContext) _lockedContext.locked = true;
      _explicitScope = null;
      _explicitBaselineSignature = "";
      setContext(_lockedContext || _context);
    }
    updateHeaderBadges();
    return Boolean(_lockedContext);
  }

  function startSelectionPolling() {
    stopSelectionPolling();
    const intervalMs = 700;
    try {
      if (typeof window !== "undefined" && window && typeof window.setInterval === "function") {
        _pollTimer = window.setInterval(() => {
          try { syncContextFromSelection(); } catch (e) {}
        }, intervalMs);
      } else if (typeof setInterval === "function") {
        _pollTimer = setInterval(() => {
          try { syncContextFromSelection(); } catch (e) {}
        }, intervalMs);
      }
    } catch (e) {
      _pollTimer = null;
    }
  }

  function stopSelectionPolling() {
    if (_pollTimer === null) return;
    try {
      if (typeof window !== "undefined" && window && typeof window.clearInterval === "function") {
        window.clearInterval(_pollTimer);
      } else if (typeof clearInterval === "function") {
        clearInterval(_pollTimer);
      }
    } catch (e) {}
    _pollTimer = null;
  }

  function statusLabel(status) {
    const map = {
      queued: "排队中",
      running: "下载中",
      paused: "已暂停",
      awaiting_verification: "待一键接力验证",
      completed: "已完成",
      cancelled: "已取消",
      failed: "异常失败"
    };
    return map[status] || status;
  }

  function renderJobsDock() {
    const dock = el("jobs-dock");
    const plugin = getPlugin();
    if (!dock || !plugin || !plugin.JobManager) return;

    const allJobs = plugin.JobManager.listJobs({ limit: 5 }) || [];
    const visibleJobs = allJobs.filter(
      (j) => j.status === "running" || j.status === "queued" || j.status === "paused" || j.status === "awaiting_verification"
    );
    if (visibleJobs.length === 0 && allJobs.length > 0) {
      visibleJobs.push(allJobs[0]);
    }

    dock.textContent = "";
    if (!visibleJobs.length) {
      dock.classList.add("ai-hidden");
      return;
    }

    dock.classList.remove("ai-hidden");
    for (const job of visibleJobs.slice(0, 2)) {
      const card = createEl("div", "ai-job-card");

      const head = createEl("div", "ai-job-head");
      head.appendChild(createEl("span", "", job.label || job.id));
      head.appendChild(createEl("span", `ai-status-badge ai-status-${job.status}`, statusLabel(job.status)));
      card.appendChild(head);

      const track = createEl("div", "ai-progress-track");
      const fill = createEl("div", "ai-progress-fill");
      const pct = Math.max(0, Math.min(100, Number(job.progress?.percent || 0)));
      fill.style.width = pct + "%";
      track.appendChild(fill);
      card.appendChild(track);

      const meta = createEl("div", "ai-job-meta");
      const p = job.progress || {};
      meta.appendChild(
        createEl(
          "span",
          "",
          `成功 ${p.success || 0} · 待验证 ${p.needsVerification || 0} · 失败 ${p.failed || 0} · 跳过 ${p.skipped || 0}`
        )
      );

      const controls = createEl("div", "ai-job-controls");
      if (job.status === "running") {
        const pauseBtn = createEl("button", "ai-btn ai-btn-sm", "暂停");
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", () => {
          plugin.JobManager.pauseJob(job.id);
          renderJobsDock();
        });
        controls.appendChild(pauseBtn);
      } else if (job.status === "paused") {
        const resumeBtn = createEl("button", "ai-btn ai-btn-sm", "继续");
        resumeBtn.type = "button";
        resumeBtn.addEventListener("click", () => {
          plugin.JobManager.resumeJob(job.id);
          renderJobsDock();
        });
        controls.appendChild(resumeBtn);
      }
      if (job.status === "running" || job.status === "queued" || job.status === "paused") {
        const cancelBtn = createEl("button", "ai-btn ai-btn-sm", "取消");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", () => {
          plugin.JobManager.cancelJob(job.id);
          renderJobsDock();
        });
        controls.appendChild(cancelBtn);
      }
      meta.appendChild(controls);
      card.appendChild(meta);

      // One-Click Relay Verification Card
      const pendingGroups = (job.verificationGroups || []).filter(
        (g) => g.status !== "resolved" && g.status !== "skipped" && g.items && g.items.length > 0
      );
      if (pendingGroups.length > 0) {
        const relayBox = createEl("div", "ai-relay-box");
        relayBox.appendChild(
          createEl(
            "div",
            "ai-relay-title",
            `🔐 以下站点触发人机验证/机构登录，点一次打开可视窗口验证后自动续传同域文献：`
          )
        );

        for (const group of pendingGroups) {
          const row = createEl("div", "ai-relay-row");
          row.appendChild(
            createEl("span", "ai-relay-host", `${group.publisher} (${group.host}) — ${group.items.length} 篇`)
          );
          const relayBtn = createEl(
            "button",
            "ai-btn ai-btn-warn ai-btn-sm",
            group.status === "verifying"
              ? "等待你在 Zotero 窗口完成验证..."
              : `一键接力验证并续传 (${group.items.length} 篇)`
          );
          relayBtn.type = "button";
          relayBtn.disabled = group.status === "verifying";
          relayBtn.addEventListener("click", async () => {
            relayBtn.disabled = true;
            relayBtn.textContent = "正在打开可视窗口，请完成一次验证...";
            try {
              const res = await plugin.JobManager.relayVerifyHost(job.id, group.host);
              appendSystemNotice(
                res.ok
                  ? `✅ 站点 **${res.publisher} (${res.host})** 接力完成：续传成功 **${res.succeededCount}/${res.resumedTotal}** 篇${res.remainingCount > 0 ? `，剩余 ${res.remainingCount} 篇待处理` : ""}。`
                  : `⚠️ 站点 **${group.publisher}** 接力未完成：${res.error || "已取消"}`
              );
            } catch (e) {
              appendSystemNotice(`⚠️ 接力验证异常：${e.message || e}`);
            } finally {
              renderJobsDock();
            }
          });
          row.appendChild(relayBtn);
          relayBox.appendChild(row);
        }
        card.appendChild(relayBox);
      }

      dock.appendChild(card);
    }
  }

  function scrollToBottom() {
    const box = el("chat-messages");
    if (box) box.scrollTop = box.scrollHeight;
  }

  function appendSystemNotice(mdText) {
    const box = el("chat-messages");
    if (!box) return;
    const wrap = createEl("div", "ai-msg ai-msg-assistant");
    const bubble = createEl("div", "ai-bubble");
    renderMarkdownInto(bubble, mdText);
    wrap.appendChild(bubble);
    box.appendChild(wrap);
    scrollToBottom();
  }

  function renderConfirmationCard(approval) {
    const plugin = getPlugin();
    const card = createEl("div", "ai-card ai-card-confirm");
    card.appendChild(createEl("div", "ai-card-title", `⚡ 待确认操作：${approval.toolName}`));
    card.appendChild(createEl("div", "ai-card-summary", approval.summary || ""));

    if (approval.preview && typeof approval.preview === "object") {
      const entries = Object.entries(approval.preview).slice(0, 6);
      for (const [k, v] of entries) {
        if (v === null || v === undefined || v === "" || typeof v === "object") continue;
        card.appendChild(createEl("div", "ai-card-kv", `${k}: ${v}`));
      }
    }

    const actions = createEl("div", "ai-card-actions");
    const okBtn = createEl("button", "ai-btn ai-btn-primary", "✅ 确认执行");
    okBtn.type = "button";
    const cancelBtn = createEl("button", "ai-btn", "取消");
    cancelBtn.type = "button";

    okBtn.addEventListener("click", async () => {
      if (_busy || !plugin?.AIAgent) return;
      setBusy(true);
      okBtn.disabled = true;
      cancelBtn.disabled = true;
      okBtn.textContent = "执行中...";
      try {
        const res = await plugin.AIAgent.approvePendingAction(_sessionId, approval.id);
        renderSessionMessages(res.session, res.pendingApproval);
        renderJobsDock();
      } catch (e) {
        appendSystemNotice(`⚠️ 确认执行出错：${e.message || e}`);
      } finally {
        setBusy(false);
      }
    });

    cancelBtn.addEventListener("click", async () => {
      if (_busy || !plugin?.AIAgent) return;
      setBusy(true);
      try {
        const res = await plugin.AIAgent.rejectPendingAction(_sessionId, approval.id);
        renderSessionMessages(res.session, null);
      } finally {
        setBusy(false);
      }
    });

    actions.appendChild(okBtn);
    actions.appendChild(cancelBtn);
    card.appendChild(actions);
    return card;
  }

  function renderScholarlyCard(candidates) {
    const plugin = getPlugin();
    const card = createEl("div", "ai-card");
    card.appendChild(createEl("div", "ai-card-title", `📚 检索候选论文（${candidates.length} 篇）`));

    const list = createEl("div", "ai-candidate-list");
    const checkboxes = [];

    for (const c of candidates) {
      const row = createEl("label", "ai-candidate-item");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !c.inLibrary && Boolean(c.doi);
      checkboxes.push({ cb, candidate: c });

      const info = createEl("div");
      info.appendChild(createEl("div", "ai-candidate-title", c.title || c.doi || "未知标题"));
      const metaParts = [
        c.year || "",
        c.journal || "",
        c.citedByCount ? `被引 ${c.citedByCount}` : "",
        c.isOa ? "OA" : "",
        c.inLibrary ? "已在库" : "",
        c.doi || "无 DOI"
      ].filter(Boolean);
      info.appendChild(createEl("div", "ai-candidate-meta", metaParts.join(" · ")));

      row.appendChild(cb);
      row.appendChild(info);
      list.appendChild(row);
    }
    card.appendChild(list);

    const actions = createEl("div", "ai-card-actions");
    const importBtn = createEl("button", "ai-btn", "导入选中到当前集合");
    importBtn.type = "button";
    const importAndDownloadBtn = createEl("button", "ai-btn ai-btn-primary", "导入选中并自动下载全文");
    importAndDownloadBtn.type = "button";

    async function doImport(autoDownload) {
      if (_busy || !plugin?.AIAgent) return;
      if (_context && _context.mode === "collections") {
        appendSystemNotice("当前选中了多个集合，请先只选择一个集合或锁定单个集合后再导入。");
        return;
      }
      const selected = checkboxes.filter((x) => x.cb.checked).map((x) => x.candidate);
      if (!selected.length) {
        appendSystemNotice("请先勾选至少一篇论文。");
        return;
      }
      setBusy(true);
      importBtn.disabled = true;
      importAndDownloadBtn.disabled = true;
      try {
        const importRes = await plugin.AIAgent.executeTool("import_dois", {
          itemsMetadata: selected,
          collectionKey: _context && _context.mode === "collection" ? _context.collectionKey : undefined,
          collectionName: _context && _context.mode === "collection" ? _context.collectionName : undefined,
          libraryID: _context && _context.libraryID !== undefined ? _context.libraryID : undefined,
          skipDuplicates: true
        });
        if (!importRes.ok) {
          appendSystemNotice(`❌ 导入失败：${importRes.error}`);
          return;
        }
        const allKeys = [...(importRes.createdItemKeys || []), ...(importRes.linkedItemKeys || [])];
        appendSystemNotice(
          `✅ 导入完成：新建 **${importRes.createdCount}** 篇，关联已有 **${importRes.linkedExistingCount}** 篇，跳过重复 ${importRes.skippedDuplicateCount} 篇。`
        );

        if (autoDownload && allKeys.length > 0) {
          const dlRes = await plugin.AIAgent.executeTool("start_download_job", {
            itemKeys: allKeys,
            libraryID: _context && _context.libraryID !== undefined ? _context.libraryID : undefined,
            mode: "auto",
            interactiveMode: "full",
            label: `新导入论文 (${allKeys.length} 篇)`
          });
          if (dlRes.ok) {
            appendSystemNotice(`⬇️ 已启动异步批量下载任务 \`${dlRes.jobId}\`（即时验证模式）。`);
            renderJobsDock();
          } else {
            appendSystemNotice(`⚠️ 启动下载失败：${dlRes.error}`);
          }
        }
      } finally {
        setBusy(false);
        importBtn.disabled = false;
        importAndDownloadBtn.disabled = false;
      }
    }

    importBtn.addEventListener("click", () => doImport(false));
    importAndDownloadBtn.addEventListener("click", () => doImport(true));

    actions.appendChild(importBtn);
    actions.appendChild(importAndDownloadBtn);
    card.appendChild(actions);
    return card;
  }

  function renderSessionMessages(session, pendingApproval) {
    const box = el("chat-messages");
    if (!box) return;
    box.textContent = "";

    const msgs = (session && session.messages) || [];
    if (msgs.length === 0) {
      const welcome = createEl("div", "ai-msg ai-msg-assistant");
      const bubble = createEl("div", "ai-bubble");
      renderMarkdownInto(
        bubble,
        "### 欢迎使用 Tsking Research Assistant（科研助手）\n" +
          "你可以直接用自然语言指挥 Zotero，也可以用上方快捷按钮或 `/` 指令（**无需模型 Key 也能运行**）：\n" +
          "- 例如：「体检当前集合缺 PDF 的文献，把 Elsevier 下成 Markdown、其余下 PDF，失败项归入子集合『待处理』」\n" +
          "- 例如：「搜索 2024–2026 年 MOF 机器学习气体分离的高引论文，导入并下载」\n" +
          "- 默认 full，遇到验证立即提示，同批失败站点不再弹窗。"
      );
      welcome.appendChild(bubble);
      box.appendChild(welcome);
      return;
    }

    for (const msg of msgs) {
      const wrap = createEl("div", `ai-msg ai-msg-${msg.role === "user" ? "user" : "assistant"}`);

      if (msg.role !== "user" && Array.isArray(msg.toolEvents) && msg.toolEvents.length > 0) {
        const pills = createEl("div", "ai-tool-pills");
        for (const ev of msg.toolEvents) {
          pills.appendChild(createEl("span", "ai-tool-pill", `${ev.ok ? "✓" : "✗"} ${ev.tool}`));
        }
        wrap.appendChild(pills);
      }

      const bubble = createEl("div", "ai-bubble" + (msg.isError ? " ai-bubble-error" : ""));
      if (msg.role === "user") {
        bubble.textContent = msg.content || "";
      } else {
        renderMarkdownInto(bubble, msg.content || "");
      }
      wrap.appendChild(bubble);

      if (Array.isArray(msg.scholarlyCandidates) && msg.scholarlyCandidates.length > 0) {
        wrap.appendChild(renderScholarlyCard(msg.scholarlyCandidates));
      }

      box.appendChild(wrap);
    }

    const activeApproval = pendingApproval || (session && session.pendingApproval);
    if (activeApproval) {
      const wrap = createEl("div", "ai-msg ai-msg-assistant");
      wrap.appendChild(renderConfirmationCard(activeApproval));
      box.appendChild(wrap);
    }

    scrollToBottom();
  }

  function setBusy(flag) {
    _busy = Boolean(flag);
    const btn = el("btn-send");
    const input = el("chat-input");
    if (btn) {
      btn.disabled = _busy;
      btn.textContent = _busy ? "处理中..." : "发送";
    }
    if (input) {
      input.disabled = _busy;
    }
  }

  function hideSlashMenu() {
    const menu = el("slash-menu");
    if (menu) menu.classList.add("ai-hidden");
    _slashFiltered = [];
  }

  function updateSlashMenu() {
    const input = el("chat-input");
    const menu = el("slash-menu");
    const plugin = getPlugin();
    if (!input || !menu || !plugin || !plugin.AIAgent) return;

    const val = input.value;
    if (!val.startsWith("/") || val.includes(" ") || val.includes("\n")) {
      hideSlashMenu();
      return;
    }

    const q = val.toLowerCase();
    const cmds = plugin.AIAgent.SLASH_COMMANDS || [];
    _slashFiltered = cmds.filter((c) => c.command.toLowerCase().startsWith(q));
    if (!_slashFiltered.length) {
      hideSlashMenu();
      return;
    }

    _slashActiveIdx = Math.min(_slashActiveIdx, _slashFiltered.length - 1);
    menu.textContent = "";
    _slashFiltered.forEach((c, idx) => {
      const item = createEl("div", "ai-slash-item" + (idx === _slashActiveIdx ? " active" : ""));
      item.appendChild(createEl("span", "ai-slash-cmd", c.usage));
      item.appendChild(createEl("span", "ai-slash-desc", c.description));
      item.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        selectSlashCommand(c);
      });
      menu.appendChild(item);
    });
    menu.classList.remove("ai-hidden");
  }

  function selectSlashCommand(cmdObj) {
    const input = el("chat-input");
    if (!input || !cmdObj) return;
    const needsArg = cmdObj.command === "/import" || cmdObj.command === "/search";
    input.value = cmdObj.command + (needsArg ? " " : "");
    hideSlashMenu();
    input.focus();
  }

  async function sendText(rawText) {
    const text = String(rawText || "").trim();
    if (!text || _busy) return;
    const plugin = getPlugin();
    if (!plugin || !plugin.AIAgent) {
      appendSystemNotice("⚠️ 插件 AI 模块尚未就绪，请重新打开 Zotero 或检查插件状态。");
      return;
    }

    hideSlashMenu();
    const input = el("chat-input");
    if (input) input.value = "";

    if (text.startsWith("/")) {
      try {
        syncContextFromSelection();
      } catch (e) {}
    }

    setBusy(true);
    try {
      const res = await plugin.AIAgent.sendMessage(_sessionId, text, { context: cloneContext(_context) });
      if (res && res.session) {
        _sessionId = res.session.id;
        renderSessionMessages(res.session, res.pendingApproval);
      } else if (res && res.error) {
        appendSystemNotice(`⚠️ ${res.error}`);
      }
      renderJobsDock();
    } catch (e) {
      appendSystemNotice(`⚠️ 处理失败：${e.message || e}`);
    } finally {
      setBusy(false);
      if (input) input.focus();
    }
  }

  function startNewSession() {
    const plugin = getPlugin();
    if (!plugin || !plugin.AIAgent) return;
    const s = plugin.AIAgent.createSession(_context);
    _sessionId = s.id;
    renderSessionMessages(s, null);
  }

  function scheduleRenderJobsDock() {
    if (_jobsRenderTimer !== null) return;
    _jobsRenderTimer = window.setTimeout(() => {
      _jobsRenderTimer = null;
      try {
        renderJobsDock();
      } catch (e) {}
    }, 120);
  }

  function init() {
    const argContext =
      window.arguments && window.arguments.length > 0 && window.arguments[0]
        ? window.arguments[0]
        : null;
    const initialContext = argContext ? cloneContext(argContext) : detectCurrentZoteroContext();
    if (argContext && argContext.explicitScope) {
      _explicitScope = cloneContext(argContext);
      _explicitBaselineSignature = argContext.baselineSignature || getSelectionSignature();
    }
    _context = initialContext;
    _lastAutoSignature = getContextSignature(initialContext);

    const plugin = getPlugin();
    if (plugin && plugin.AIAgent) {
      const s = plugin.AIAgent.createSession(_context);
      _sessionId = s.id;
      renderSessionMessages(s, null);
    }

    updateHeaderBadges();
    renderJobsDock();
    scheduleScopeCounts(_context);

    if (plugin && plugin.JobManager && typeof plugin.JobManager.subscribe === "function") {
      _unsubscribeJobs = plugin.JobManager.subscribe(() => {
        scheduleRenderJobsDock();
      });
    }

    startSelectionPolling();

    const refreshBtn = el("btn-refresh-context");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
        refreshContext();
      });
    }

    const lockBtn = el("btn-lock-scope");
    if (lockBtn) {
      lockBtn.addEventListener("click", () => {
        toggleLock();
      });
    }

    const newChatBtn = el("btn-new-chat");
    if (newChatBtn) {
      newChatBtn.addEventListener("click", () => {
        startNewSession();
      });
    }

    // Add a quick link to the unified Download Task Center (AI/MCP/menu jobs all live in JobManager)
    try {
      const actions = document.querySelector(".ai-header-actions");
      let centerBtn = el("btn-open-download-center");
      if (!centerBtn && actions) {
        centerBtn = createEl("button", "ai-btn ai-btn-ghost", "📋 任务中心");
        centerBtn.type = "button";
        centerBtn.id = "btn-open-download-center";
        centerBtn.title = "打开下载任务中心查看 AI / MCP / 菜单创建的下载任务";
        actions.insertBefore(centerBtn, actions.firstChild);
      }
      if (centerBtn && !_centerButtonBound) {
        _centerButtonBound = true;
        centerBtn.title = "打开下载任务中心查看 AI / MCP / 菜单创建的下载任务";
        centerBtn.addEventListener("click", () => {
          const p = getPlugin();
          if (p && p.Menu && typeof p.Menu.openDownloadCenter === "function") {
            p.Menu.openDownloadCenter();
          }
        });
      }
    } catch (e) {}

    const chips = document.querySelectorAll(".ai-chip");
    for (const chip of chips) {
      chip.addEventListener("click", () => {
        const cmd = chip.getAttribute("data-cmd");
        const prefill = chip.getAttribute("data-prefill");
        if (cmd) {
          sendText(cmd);
        } else if (prefill) {
          const input = el("chat-input");
          if (input) {
            input.value = prefill;
            input.focus();
          }
        }
      });
    }

    const sendBtn = el("btn-send");
    if (sendBtn) {
      sendBtn.addEventListener("click", () => {
        const input = el("chat-input");
        if (input) sendText(input.value);
      });
    }

    const input = el("chat-input");
    if (input) {
      input.addEventListener("input", () => updateSlashMenu());
      input.addEventListener("keydown", (ev) => {
        const menuVisible = _slashFiltered.length > 0 && !el("slash-menu").classList.contains("ai-hidden");
        if (menuVisible) {
          if (ev.key === "ArrowDown") {
            ev.preventDefault();
            _slashActiveIdx = (_slashActiveIdx + 1) % _slashFiltered.length;
            updateSlashMenu();
            return;
          }
          if (ev.key === "ArrowUp") {
            ev.preventDefault();
            _slashActiveIdx = (_slashActiveIdx - 1 + _slashFiltered.length) % _slashFiltered.length;
            updateSlashMenu();
            return;
          }
          if (ev.key === "Tab" || (ev.key === "Enter" && !ev.shiftKey)) {
            ev.preventDefault();
            selectSlashCommand(_slashFiltered[_slashActiveIdx]);
            return;
          }
          if (ev.key === "Escape") {
            hideSlashMenu();
            return;
          }
        }
        if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          sendText(input.value);
        }
      });
    }

    window.addEventListener("unload", () => {
      stopSelectionPolling();
      _countRequestId++;
      if (_jobsRenderTimer !== null) {
        try { window.clearTimeout(_jobsRenderTimer); } catch (e) {}
        _jobsRenderTimer = null;
      }
      if (typeof _unsubscribeJobs === "function") {
        try { _unsubscribeJobs(); } catch (e) {}
        _unsubscribeJobs = null;
      }
      try {
        const p = getPlugin();
        if (p && p.Menu && typeof p.Menu.onAIPanelClosed === "function") {
          p.Menu.onAIPanelClosed(window);
        }
      } catch (e) {}
      _sessionId = null;
      _context = null;
      _lockedContext = null;
      _explicitScope = null;
      _explicitBaselineSignature = "";
      _scopeCounts = null;
      _lastAutoSignature = "";
      _centerButtonBound = false;
    });
  }

  return {
    init,
    setContext,
    renderJobsDock,
    detectCurrentZoteroContext,
    syncContextFromSelection,
    refreshContext,
    toggleLock,
    isLocked: () => Boolean(_lockedContext),
    getContext: () => cloneContext(_context),
    getLockedContext: () => cloneContext(_lockedContext),
    refreshScopeCounts,
    getScopeCounts: () => (_scopeCounts ? { ..._scopeCounts } : null),
    startSelectionPolling,
    stopSelectionPolling,
    sendText
  };
})();

if (typeof window !== "undefined") {
  window.InstPDF_AIPanel = InstPDF_AIPanel;
  window.addEventListener("DOMContentLoaded", () => {
    try {
      InstPDF_AIPanel.init();
    } catch (e) {}
  }, { once: true });
}
