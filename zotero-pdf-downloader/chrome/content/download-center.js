"use strict";
var InstPDF_DownloadCenter = (() => {
  const JOB_STATUS_LABELS = {
    queued: "排队中",
    running: "下载中",
    paused: "已暂停",
    awaiting_verification: "待按站验证",
    completed: "已完成",
    cancelled: "已取消",
    failed: "异常失败",
    interrupted: "已中断"
  };
  const ITEM_STATUS_LABELS = {
    pending: "待处理",
    running: "在途",
    success: "成功",
    needs_verification: "待验证",
    failed: "失败",
    skipped: "跳过"
  };

  let _selectedJobId = null;
  let _filterStatus = "all";
  let _search = "";
  let _unsubscribeJobs = null;
  let _renderTimer = null;
  let _noticeTimer = null;
  let _mini = false;
  let _normalBounds = null;
  let _dragState = null;
  let _initialized = false;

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

  function getJobManager() {
    const p = getPlugin();
    return p && p.JobManager ? p.JobManager : null;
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

  function setHidden(node, hidden) {
    if (!node) return;
    if (hidden) node.classList.add("dc-hidden");
    else node.classList.remove("dc-hidden");
  }

  function getStatusLabel(status) {
    return JOB_STATUS_LABELS[status] || status || "";
  }

  function getItemStatusLabel(status) {
    return ITEM_STATUS_LABELS[status] || status || "";
  }

  function formatSiSummary(si) {
    if (!si || typeof si !== "object") return "";
    const parts = [
      `已下载 ${Number(si.downloaded) || 0}`,
      `超限 ${Number(si.oversize) || 0}`,
      `跳过 ${Number(si.skipped) || 0}`,
      `错误 ${Number(si.error) || 0}`
    ];
    let text = "补充材料：" + parts.join(" · ");
    if (si.reason) text += `（${si.reason}）`;
    return text;
  }

  function filterItems(items, filterStatus, search) {
    const list = Array.isArray(items) ? items : [];
    const f = filterStatus || "all";
    const q = String(search || "").trim().toLowerCase();
    return list.filter((it) => {
      if (f !== "all") {
        if (f === "pending") {
          if (it.status !== "pending" && it.status !== "running") return false;
        } else if (it.status !== f) {
          return false;
        }
      }
      if (!q) return true;
      const hay = [
        it.title,
        it.publisher,
        it.doi,
        it.error,
        it.verificationHost,
        it.source,
        it.itemKey,
        it.status,
        it.siSummary && it.siSummary.reason,
        it.siSummary && it.siSummary.status
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function getCounts(job) {
    const p = (job && job.progress) || {};
    const success = Number(p.success) || 0;
    const needsVerification = Number(p.needsVerification) || 0;
    const failed = Number(p.failed) || 0;
    const skipped = Number(p.skipped) || 0;
    const total = Number(p.total) || 0;
    const completed = Number(p.completed);
    const remaining =
      p.pending !== undefined && p.pending !== null
        ? Number(p.pending) || 0
        : Math.max(0, total - (Number.isNaN(completed) ? success + needsVerification + failed + skipped : completed));
    const percent = Math.max(0, Math.min(100, Number(p.percent) || 0));
    return { success, needsVerification, failed, skipped, remaining, total, percent };
  }

  function formatTime(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    } catch (e) {
      return String(iso);
    }
  }

  function sourceLabel(source) {
    const map = { menu: "右键菜单", ai: "AI 助手", mcp: "MCP / 本地 API", localApi: "本地 API" };
    return map[source] || source || "";
  }

  function setNotice(text, isError = false) {
    const box = el("center-notice");
    if (!box) return;
    if (!text) {
      setHidden(box, true);
      return;
    }
    box.textContent = String(text);
    box.classList.toggle("dc-notice-error", Boolean(isError));
    setHidden(box, false);
    if (_noticeTimer !== null) {
      try { clearTimeout(_noticeTimer); } catch (e) {}
      _noticeTimer = null;
    }
    const timerFn = window.setTimeout ? window.setTimeout.bind(window) : (typeof setTimeout === "function" ? setTimeout : null);
    if (timerFn) {
      _noticeTimer = timerFn(() => {
        _noticeTimer = null;
        setHidden(box, true);
      }, 5000);
    }
  }

  function refreshJobs() {
    const jm = getJobManager();
    let jobs = [];
    if (jm && typeof jm.listJobs === "function") {
      try {
        jobs = jm.listJobs({ limit: 50 }) || [];
      } catch (e) {
        jobs = [];
      }
    }
    if (_selectedJobId && !jobs.some((j) => j.id === _selectedJobId)) {
      _selectedJobId = null;
    }
    if (!_selectedJobId && jobs.length > 0) {
      const active = jobs.find((j) => ["running", "paused", "queued", "awaiting_verification"].includes(j.status));
      _selectedJobId = (active || jobs[0]).id;
    }
    return jobs;
  }

  function renderTaskList(jobs) {
    const list = el("task-list");
    const countEl = el("task-count");
    if (countEl) countEl.textContent = String(jobs.length);
    if (!list) return;
    list.textContent = "";
    if (!jobs.length) {
      list.appendChild(createEl("div", "dc-muted", "暂无任务"));
      return;
    }
    for (const job of jobs) {
      const btn = createEl("button", "dc-task-item" + (job.id === _selectedJobId ? " dc-selected" : ""));
      btn.type = "button";
      btn.setAttribute("data-job-id", job.id);
      const top = createEl("div", "dc-task-item-top");
      top.appendChild(createEl("span", "dc-task-item-label", job.label || job.id));
      top.appendChild(createEl("span", `dc-badge dc-badge-${job.status}`, getStatusLabel(job.status)));
      btn.appendChild(top);

      const counts = getCounts(job);
      const meta = createEl("div", "dc-task-item-meta");
      const src = sourceLabel(job.source);
      meta.appendChild(createEl("span", "", `${counts.success + counts.needsVerification + counts.failed + counts.skipped}/${counts.total} 篇${src ? " · " + src : ""}`));
      meta.appendChild(createEl("span", "", `${counts.percent}%`));
      btn.appendChild(meta);
      btn.addEventListener("click", () => selectJob(job.id));
      list.appendChild(btn);
    }
  }

  function renderVerificationGroups(job) {
    const section = el("verification-section");
    const list = el("verification-groups");
    if (!section || !list) return;
    const groups = ((job && job.verificationGroups) || []).filter(
      (g) => g.status !== "resolved" && g.status !== "skipped" && Array.isArray(g.items) && g.items.length > 0
    );
    if (!groups.length) {
      setHidden(section, true);
      list.textContent = "";
      return;
    }
    setHidden(section, false);
    list.textContent = "";
    for (const group of groups) {
      const row = createEl("div", "dc-verify-row");
      const info = createEl("div", "dc-verify-info");
      info.appendChild(createEl("div", "dc-verify-host", `${group.publisher || group.host} (${group.host})`));
      info.appendChild(createEl("div", "dc-verify-meta", `${group.items.length} 篇待验证${group.status === "verifying" ? " · 等待你在 Zotero 窗口完成验证" : ""}`));
      row.appendChild(info);

      const btn = createEl(
        "button",
        "dc-btn dc-btn-primary dc-btn-sm",
        group.status === "verifying" ? "等待验证..." : `验证并续传 (${group.items.length} 篇)`
      );
      btn.type = "button";
      btn.disabled = group.status === "verifying";
      btn.addEventListener("click", async () => {
        const jm = getJobManager();
        if (!jm) return;
        btn.disabled = true;
        btn.textContent = "正在打开验证窗口...";
        try {
          const res = await jm.relayVerifyHost(job.id, group.host);
          if (res && res.ok) {
            setNotice(`✅ ${res.publisher || group.host} 接力完成：成功 ${res.succeededCount}/${res.resumedTotal} 篇${res.remainingCount > 0 ? `，剩余 ${res.remainingCount} 篇` : ""}`);
          } else {
            setNotice(`⚠️ 按站验证未完成：${(res && res.error) || "已取消"}`, true);
          }
        } catch (e) {
          setNotice(`⚠️ 按站验证异常：${e && e.message ? e.message : e}`, true);
        } finally {
          render();
        }
      });
      row.appendChild(btn);
      list.appendChild(row);
    }
  }

  function renderItems(job) {
    const list = el("items-list");
    const countEl = el("items-count");
    if (!list) return;
    const items = (job && job.items) || [];
    const filtered = filterItems(items, _filterStatus, _search);
    if (countEl) countEl.textContent = `${filtered.length} / ${items.length}`;
    list.textContent = "";
    if (!items.length) {
      list.appendChild(createEl("div", "dc-muted", "暂无逐篇记录"));
      return;
    }
    if (!filtered.length) {
      list.appendChild(createEl("div", "dc-muted", "当前筛选条件下没有条目"));
      return;
    }
    for (const it of filtered) {
      const row = createEl("div", `dc-item-row dc-item-${it.status || "pending"}`);
      const main = createEl("div", "dc-item-main");
      main.appendChild(createEl("div", "dc-item-title", it.title || it.doi || it.itemKey || "未知文献"));

      const metaParts = [];
      if (it.publisher) metaParts.push(it.publisher);
      if (it.doi) metaParts.push(it.doi);
      if (it.action) metaParts.push(`模式: ${it.action}`);
      if (it.itemKey) metaParts.push(`key: ${it.itemKey}`);
      if (it.libraryID !== undefined && it.libraryID !== null) metaParts.push(`库 ${it.libraryID}`);
      if (metaParts.length) main.appendChild(createEl("div", "dc-item-meta", metaParts.join(" · ")));

      if (it.error) {
        main.appendChild(createEl("div", "dc-item-error", `原因：${it.error}`));
      } else if (it.verificationHost) {
        main.appendChild(createEl("div", "dc-item-meta", `待验证站点：${it.verificationHost}`));
      }
      const siText = formatSiSummary(it.siSummary);
      if (siText) {
        main.appendChild(createEl("div", "dc-item-meta dc-item-si", siText));
      }
      row.appendChild(main);

      const side = createEl("div", "dc-item-side");
      side.appendChild(createEl("span", `dc-badge dc-badge-${it.status || "pending"}`, getItemStatusLabel(it.status)));
      if (it.source) side.appendChild(createEl("span", "dc-muted", it.source));
      row.appendChild(side);
      list.appendChild(row);
    }
  }

  function updateActionButtons(job) {
    const pauseBtn = el("btn-pause");
    const resumeBtn = el("btn-resume");
    const cancelBtn = el("btn-cancel");
    const retryBtn = el("btn-retry-failed");
    const skipBtn = el("btn-skip-pending");
    if (!job) return;
    const counts = getCounts(job);
    const active = job.status === "running" || job.status === "queued" || job.status === "paused";
    const resumable =
      job.status === "paused" ||
      ((job.status === "cancelled" || job.status === "failed" || job.status === "interrupted") && counts.remaining > 0);

    if (pauseBtn) {
      pauseBtn.disabled = job.status !== "running";
      setHidden(pauseBtn, !(job.status === "running" || job.status === "paused"));
    }
    if (resumeBtn) {
      resumeBtn.disabled = !resumable;
      setHidden(resumeBtn, !resumable);
      resumeBtn.textContent = job.status === "paused" ? "继续" : "恢复剩余";
    }
    if (cancelBtn) {
      cancelBtn.disabled = !(job.status === "running" || job.status === "queued" || job.status === "paused" || job.status === "awaiting_verification");
      setHidden(cancelBtn, !(job.status === "running" || job.status === "queued" || job.status === "paused" || job.status === "awaiting_verification"));
    }
    if (retryBtn) {
      retryBtn.disabled = !(counts.failed > 0 && !active);
      setHidden(retryBtn, !(counts.failed > 0));
    }
    if (skipBtn) {
      const hasPending =
        counts.remaining > 0 ||
        counts.needsVerification > 0 ||
        job.status === "awaiting_verification" ||
        ((job.verificationGroups || []).some((g) => g.status !== "resolved" && g.status !== "skipped" && g.items && g.items.length > 0));
      skipBtn.disabled = !hasPending;
      setHidden(skipBtn, !hasPending);
    }
  }

  function renderFull(job) {
    const empty = el("empty-state");
    const view = el("job-view");
    setHidden(empty, Boolean(job));
    setHidden(view, !job);
    if (!job) return;

    const label = el("job-label");
    if (label) label.textContent = job.label || job.id;
    const statusLine = el("job-status-line");
    if (statusLine) {
      const parts = [`状态：${getStatusLabel(job.status)}`];
      const src = sourceLabel(job.source);
      if (src) parts.push(`来源：${src}`);
      if (job.createdAt) parts.push(`创建：${formatTime(job.createdAt)}`);
      if (job.updatedAt) parts.push(`更新：${formatTime(job.updatedAt)}`);
      if (job.params && job.params.recursive) parts.push("含子集合");
      if (job.params && job.params.mode) parts.push(`模式：${job.params.mode}`);
      if (job.params && job.params.supplementaryEnabled) parts.push("补充材料：开");
      statusLine.textContent = parts.join(" · ");
    }

    const counts = getCounts(job);
    const percent = el("progress-percent");
    if (percent) percent.textContent = `${counts.percent}%`;
    const fill = el("progress-fill");
    if (fill) fill.style.width = `${counts.percent}%`;
    const setText = (id, value) => {
      const node = el(id);
      if (node) node.textContent = String(value);
    };
    setText("stat-success", counts.success);
    setText("stat-needs-verification", counts.needsVerification);
    setText("stat-failed", counts.failed);
    setText("stat-skipped", counts.skipped);
    setText("stat-pending", counts.remaining);
    const lanes = job.lanes;
    setHidden(el("lane-usage"), !lanes);
    if (lanes) {
      const labels = { main: "正文", si: "补充材料", oa: "公开全文", viewer: "验证" };
      setText("lane-usage", "并发占用  " + Object.keys(labels)
        .map(key => labels[key] + " " + lanes.active[key] + "/" + lanes.limits[key]).join("  ·  "));
    }

    const summary = el("job-summary");
    if (summary) {
      let text = job.summary || "";
      if (job.status === "running" && lanes) {
        const queued = (job.items || []).filter(it => it.status === "running" && it.source === "等待兜底检索").length;
        text = "已处理 " + (counts.total - counts.remaining) + " / " + counts.total + " 篇";
        if (lanes.active.oa || queued) text += " · 公开全文检索中 " + lanes.active.oa + " 篇，排队 " + queued + " 篇";
      }
      if (job.error) text += (text ? "\n" : "") + `错误：${job.error}`;
      summary.textContent = text;
    }

    for (const card of document.querySelectorAll(".dc-stat[data-filter]")) {
      card.setAttribute("aria-pressed", String(card.dataset.filter === _filterStatus));
    }
    const filterSelect = el("filter-status");
    if (filterSelect && filterSelect.value !== _filterStatus) filterSelect.value = _filterStatus;
    const searchInput = el("filter-search");
    if (searchInput && searchInput.value !== _search) searchInput.value = _search;

    updateActionButtons(job);
    renderVerificationGroups(job);
    renderItems(job);
  }

  function renderMini(job) {
    const label = el("mini-job-label");
    const fill = el("mini-progress-fill");
    const stats = el("mini-stats");
    const status = el("mini-status");
    const counts = job ? getCounts(job) : null;

    if (label) label.textContent = job ? (job.label || job.id) : "暂无任务";
    if (fill) fill.style.width = `${counts ? counts.percent : 0}%`;
    if (stats) {
      stats.textContent = counts
        ? `成功 ${counts.success} · 待验证 ${counts.needsVerification} · 失败 ${counts.failed} · 跳过 ${counts.skipped} · 剩余 ${counts.remaining}`
        : "在 Zotero 中右键集合或条目开始下载";
    }
    if (status) status.textContent = job ? getStatusLabel(job.status) : "";

    const pauseBtn = el("mini-btn-pause");
    const resumeBtn = el("mini-btn-resume");
    const cancelBtn = el("mini-btn-cancel");
    if (pauseBtn) pauseBtn.disabled = !(job && job.status === "running");
    if (resumeBtn) {
      const resumable = Boolean(
        job &&
          (job.status === "paused" ||
            ((job.status === "cancelled" || job.status === "failed" || job.status === "interrupted") &&
              counts &&
              counts.remaining > 0))
      );
      resumeBtn.disabled = !resumable;
    }
    if (cancelBtn) {
      cancelBtn.disabled = !(
        job &&
        ["running", "queued", "paused", "awaiting_verification"].includes(job.status)
      );
    }
  }

  function render() {
    const jobs = refreshJobs();
    const job = jobs.find((j) => j.id === _selectedJobId) || null;
    renderTaskList(jobs);
    renderFull(job);
    renderMini(job);
  }

  function scheduleRender(delay = 60) {
    if (_renderTimer !== null) return;
    const timerFn = window.setTimeout ? window.setTimeout.bind(window) : (typeof setTimeout === "function" ? setTimeout : null);
    if (!timerFn) {
      render();
      return;
    }
    _renderTimer = timerFn(() => {
      _renderTimer = null;
      try {
        render();
      } catch (e) {}
    }, delay);
  }

  function selectJob(jobId) {
    if (!jobId) return;
    if (_selectedJobId !== String(jobId)) {
      _filterStatus = "all";
      _search = "";
    }
    _selectedJobId = String(jobId);
    render();
  }

  async function runAction(action) {
    const jm = getJobManager();
    if (!jm) {
      setNotice("任务管理器尚未就绪", true);
      return;
    }
    if (!_selectedJobId) {
      setNotice("请先选择一个任务", true);
      return;
    }
    try {
      let res;
      if (action === "pause") res = jm.pauseJob(_selectedJobId);
      else if (action === "resume") res = await jm.resumeJob(_selectedJobId);
      else if (action === "cancel") res = jm.cancelJob(_selectedJobId);
      else if (action === "retry") res = await jm.retryFailedItems(_selectedJobId);
      else if (action === "skip") res = jm.skipPendingItems(_selectedJobId);
      if (res && res.ok === false) {
        setNotice(res.error || "操作失败", true);
      } else if (action === "cancel") {
        setNotice("已取消任务：停止派发新条目，已下载附件保留");
      } else if (action === "retry") {
        setNotice(`正在只重试失败条目（${res && res.retryCount ? res.retryCount : ""} 篇）`);
      } else if (action === "skip") {
        setNotice("已跳过待处理项");
      } else if (action === "resume") {
        setNotice("已继续任务");
      } else if (action === "pause") {
        setNotice("已暂停派发新条目，在途条目完成后保留附件");
      }
    } catch (e) {
      setNotice(`操作异常：${e && e.message ? e.message : e}`, true);
    } finally {
      render();
    }
  }

  function updateAlwaysOnTop(flag) {
    try {
      const ci = Components.interfaces;
      const appWindow = window.docShell.treeOwner
        .QueryInterface(ci.nsIInterfaceRequestor).getInterface(ci.nsIAppWindow);
      appWindow.zLevel = flag ? ci.nsIAppWindow.raisedZ : ci.nsIAppWindow.normalZ;
      return;
    } catch (e) { /* Older hosts may expose only window attributes. */ }
    try {
      const root = document.documentElement;
      if (!root) return;
      if (flag) root.setAttribute("alwaysontop", "true");
      else root.removeAttribute("alwaysontop");
    } catch (e) {}
  }

  function setMini(flag) {
    const next = Boolean(flag);
    if (_mini === next) {
      render();
      return;
    }
    const full = el("full-view");
    const mini = el("mini-view");
    if (next) {
      _normalBounds = {
        x: typeof window.screenX === "number" ? window.screenX : (typeof window.screenLeft === "number" ? window.screenLeft : 0),
        y: typeof window.screenY === "number" ? window.screenY : (typeof window.screenTop === "number" ? window.screenTop : 0),
        w: Number(window.outerWidth) || 1060,
        h: Number(window.outerHeight) || 740
      };
      document.body.classList.add("dc-mini-mode");
      setHidden(full, true);
      setHidden(mini, false);
      updateAlwaysOnTop(true);
      try {
        if (typeof window.resizeTo === "function") window.resizeTo(400, 224);
      } catch (e) {}
    } else {
      document.body.classList.remove("dc-mini-mode");
      setHidden(full, false);
      setHidden(mini, true);
      updateAlwaysOnTop(false);
      if (_normalBounds) {
        try {
          if (typeof window.resizeTo === "function") window.resizeTo(_normalBounds.w, _normalBounds.h);
          if (typeof window.moveTo === "function") window.moveTo(_normalBounds.x, _normalBounds.y);
        } catch (e) {}
        _normalBounds = null;
      }
    }
    _mini = next;
    render();
  }

  function toggleMini() {
    setMini(!_mini);
  }

  function onDragMove(ev) {
    if (!_dragState) return;
    try {
      const dx = (ev.screenX || 0) - _dragState.startX;
      const dy = (ev.screenY || 0) - _dragState.startY;
      if (typeof window.moveTo === "function") {
        window.moveTo(_dragState.winX + dx, _dragState.winY + dy);
      }
    } catch (e) {}
  }

  function stopDrag() {
    if (!_dragState) return;
    try {
      window.removeEventListener("mousemove", onDragMove);
      window.removeEventListener("mouseup", stopDrag);
    } catch (e) {}
    _dragState = null;
  }

  function onDragStart(ev) {
    const target = ev && ev.target;
    if (target && typeof target.closest === "function" && target.closest("button")) return;
    const winX = typeof window.screenX === "number" ? window.screenX : (typeof window.screenLeft === "number" ? window.screenLeft : 0);
    const winY = typeof window.screenY === "number" ? window.screenY : (typeof window.screenTop === "number" ? window.screenTop : 0);
    _dragState = {
      startX: ev && typeof ev.screenX === "number" ? ev.screenX : 0,
      startY: ev && typeof ev.screenY === "number" ? ev.screenY : 0,
      winX,
      winY
    };
    try {
      window.addEventListener("mousemove", onDragMove);
      window.addEventListener("mouseup", stopDrag);
    } catch (e) {}
  }

  function bindControls() {
    const on = (id, event, handler) => {
      const node = el(id);
      if (node) node.addEventListener(event, handler);
    };

    on("btn-clear-finished", "click", () => {
      const jm = getJobManager();
      if (!jm || typeof jm.clearFinishedJobs !== "function") return;
      const res = jm.clearFinishedJobs();
      setNotice(`已清除 ${res && res.removedCount ? res.removedCount : 0} 条结束记录`);
      render();
    });
    on("btn-mini", "click", () => setMini(true));
    on("btn-mini-expand", "click", () => setMini(false));
    on("btn-mini-close", "click", () => { try { window.close(); } catch (e) {} });
    on("btn-close", "click", () => { try { window.close(); } catch (e) {} });
    on("btn-pause", "click", () => runAction("pause"));
    on("btn-resume", "click", () => runAction("resume"));
    on("btn-cancel", "click", () => runAction("cancel"));
    on("btn-retry-failed", "click", () => runAction("retry"));
    on("btn-skip-pending", "click", () => runAction("skip"));
    on("mini-btn-pause", "click", () => runAction("pause"));
    on("mini-btn-resume", "click", () => runAction("resume"));
    on("mini-btn-cancel", "click", () => runAction("cancel"));
    for (const card of document.querySelectorAll(".dc-stat[data-filter]")) {
      card.addEventListener("click", () => {
        // A count covers the whole task, including rows hidden by text search.
        _filterStatus = _filterStatus === card.dataset.filter && !_search ? "all" : card.dataset.filter;
        _search = "";
        render();
        const list = el("items-list");
        list.scrollTop = 0;
        list.parentElement.scrollIntoView({ block: "nearest" });
      });
    }
    on("filter-status", "change", (ev) => {
      _filterStatus = (ev && ev.target && ev.target.value) || "all";
      render();
    });
    on("filter-search", "input", (ev) => {
      _search = (ev && ev.target && ev.target.value) || "";
      render();
    });
    on("mini-drag", "mousedown", onDragStart);
  }

  function cleanup() {
    if (_renderTimer !== null) {
      try { clearTimeout(_renderTimer); } catch (e) {}
      _renderTimer = null;
    }
    if (_noticeTimer !== null) {
      try { clearTimeout(_noticeTimer); } catch (e) {}
      _noticeTimer = null;
    }
    stopDrag();
    if (typeof _unsubscribeJobs === "function") {
      try { _unsubscribeJobs(); } catch (e) {}
      _unsubscribeJobs = null;
    }
    try {
      const p = getPlugin();
      if (p && p.Menu && typeof p.Menu.onDownloadCenterClosed === "function") {
        p.Menu.onDownloadCenterClosed(window);
      }
    } catch (e) {}
    _initialized = false;
  }

  function init() {
    if (_initialized) return;
    _initialized = true;

    let ctx = null;
    try {
      if (window.arguments && window.arguments.length > 0) ctx = window.arguments[0] || null;
    } catch (e) {}
    if (ctx && ctx.jobId) _selectedJobId = String(ctx.jobId);

    bindControls();

    const jm = getJobManager();
    if (typeof InstPDF_Feedback !== "undefined") {
      InstPDF_Feedback.bind(getZotero() || {}, () => jm?.getJob?.(_selectedJobId));
    }
    if (jm && typeof jm.subscribe === "function") {
      _unsubscribeJobs = jm.subscribe((event) => {
        if (event && event.type === "job_created" && event.job && event.job.id) {
          // Keep explicit user selection when browsing history, but if nothing was selected select new job.
          if (!_selectedJobId) _selectedJobId = event.job.id;
        }
        if (event && (event.type === "jobs_loaded" || event.type === "jobs_cleared")) {
          scheduleRender(0);
        } else {
          scheduleRender();
        }
      });
    }

    try {
      window.addEventListener("unload", cleanup, { once: true });
    } catch (e) {}
    render();
  }

  return {
    init,
    render,
    scheduleRender,
    selectJob,
    setMini,
    toggleMini,
    filterItems,
    getStatusLabel,
    getItemStatusLabel,
    getCounts,
    cleanup,
    isMini: () => _mini
  };
})();

if (typeof window !== "undefined") {
  window.InstPDF_DownloadCenter = InstPDF_DownloadCenter;
  if (typeof document !== "undefined") {
    window.addEventListener("DOMContentLoaded", () => {
      try {
        InstPDF_DownloadCenter.init();
      } catch (e) {}
    }, { once: true });
  }
}
