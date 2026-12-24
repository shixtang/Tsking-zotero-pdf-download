"use strict";
var InstPDF_JobManager = (() => {
  const MAX_JOBS = 30;
  const JOB_FILE_NAME = "instpdf-jobs.json";
  const ITEM_STATUSES = new Set(["pending", "running", "success", "needs_verification", "failed", "skipped"]);
  const TERMINAL_JOB_STATUSES = new Set(["completed", "cancelled", "failed"]);

  const _jobs = new Map();
  const _signals = new Map();
  const _listeners = new Set();
  let _queueTail = Promise.resolve();
  let _pendingRuns = 0;
  let _activeJobId = null;
  let _loaded = false;
  let _shuttingDown = false;
  let _persistTimer = null;
  let _persistChain = Promise.resolve();
  let _shutdownPersistPromise = null;

  function log(msg) {
    try {
      InstPDF_Utils.log("[JobManager] " + msg);
    } catch (e) {}
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function getPathUtilsSafe() {
    try {
      if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.getPathUtils === "function") {
        return InstPDF_Utils.getPathUtils();
      }
    } catch (e) {}
    try {
      if (typeof PathUtils !== "undefined" && PathUtils) return PathUtils;
    } catch (e) {}
    return null;
  }

  function getJobsFilePath() {
    try {
      if (typeof Zotero === "undefined" || !Zotero || !Zotero.DataDirectory || !Zotero.DataDirectory.dir) return null;
      const pu = getPathUtilsSafe();
      if (!pu || typeof pu.join !== "function") return null;
      return pu.join(Zotero.DataDirectory.dir, JOB_FILE_NAME);
    } catch (e) {
      return null;
    }
  }

  function getDefaultLibraryID() {
    try {
      if (typeof Zotero !== "undefined" && Zotero && Zotero.Libraries && Zotero.Libraries.userLibraryID != null) {
        return Number(Zotero.Libraries.userLibraryID);
      }
    } catch (e) {}
    return 1;
  }

  function getItemLibraryID(item, params, fallback) {
    const candidates = [
      item && item.libraryID,
      item && item.library && item.library.libraryID,
      params && params.libraryID,
      fallback
    ];
    for (const c of candidates) {
      if (c === undefined || c === null || c === "") continue;
      const n = Number(c);
      if (!Number.isNaN(n)) return n;
    }
    return getDefaultLibraryID();
  }

  function getItemKey(item) {
    if (!item) return "";
    if (item.key) return String(item.key);
    if (item.id !== undefined && item.id !== null) return String(item.id);
    return "";
  }

  function getRecordKey(rec) {
    if (!rec) return "";
    if (rec.itemKey) return String(rec.itemKey);
    if (rec.itemID !== undefined && rec.itemID !== null) return String(rec.itemID);
    return "";
  }

  // Allow-list job params. Never persist API keys / tokens / cookies / arbitrary user secrets.
  function clampSupplementaryMaxMB(value, fallback = 20) {
    const n = parseInt(String(value === undefined || value === null || value === "" ? fallback : value), 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(200, Math.max(1, n));
  }

  function normalizeSiSummary(raw) {
    if (!raw || typeof raw !== "object") return null;
    const files = Array.isArray(raw.files) ? raw.files.slice(0, 20).map((f) => String(f).slice(0, 200)) : [];
    const out = {
      status: String(raw.status || "skipped").slice(0, 40),
      downloaded: Number(raw.downloaded) || 0,
      oversize: Number(raw.oversize) || 0,
      skipped: Number(raw.skipped) || 0,
      error: Number(raw.error) || 0,
      reason: String(raw.reason || "").slice(0, 300),
      files
    };
    if (raw.maxBytes !== undefined && raw.maxBytes !== null && Number.isFinite(Number(raw.maxBytes))) {
      out.maxBytes = Number(raw.maxBytes);
    }
    return out;
  }

  function sanitizeParams(params = {}) {
    const p = params && typeof params === "object" ? params : {};
    const out = {
      collectionKey: p.collectionKey ? String(p.collectionKey) : "",
      collectionName: p.collectionName ? String(p.collectionName) : "",
      recursive: Boolean(p.recursive),
      mode: p.mode || "auto",
      elsevierAction: p.elsevierAction || null,
      concurrency: Number(p.concurrency) || 5,
      retry: p.retry !== undefined ? Number(p.retry) || 0 : 1,
      skipExisting: p.skipExisting !== false,
      supplementaryEnabled: Boolean(p.supplementaryEnabled),
      supplementaryMaxMB: clampSupplementaryMaxMB(p.supplementaryMaxMB, 20),
      interactiveMode: p.interactiveMode || "full",
      publisherFilter: Array.isArray(p.publisherFilter) ? p.publisherFilter.map(String) : null,
      tagOnFailure: p.tagOnFailure || null,
      tagOnVerification: p.tagOnVerification || null,
      moveFailedToSubcollection: p.moveFailedToSubcollection || null,
      silentProgress: p.silentProgress !== false,
      libraryID: p.libraryID !== undefined && p.libraryID !== null && p.libraryID !== "" ? Number(p.libraryID) : null
    };
    if (typeof p.source === "string" && p.source.trim()) {
      out.source = p.source.trim().slice(0, 40);
    }
    return out;
  }

  function normalizeGroup(g, defaultLib) {
    const items = Array.isArray(g && g.items) ? g.items : [];
    const normalizedItems = items.map((it) => ({
      libraryID: it && it.libraryID !== undefined && it.libraryID !== null ? Number(it.libraryID) : Number(defaultLib || getDefaultLibraryID()),
      itemID: it && it.itemID !== undefined ? it.itemID : null,
      itemKey: it && it.itemKey ? String(it.itemKey) : (it && it.itemID !== undefined && it.itemID !== null ? String(it.itemID) : ""),
      doi: (it && it.doi) || "",
      title: (it && it.title) || "",
      action: (it && it.action) || "pdf",
      url: (it && it.url) || "",
      requireMultiPage: Boolean(it && it.requireMultiPage),
      error: (it && it.error) || ""
    }));
    let status = (g && g.status) || "pending";
    if (!["pending", "verifying", "resolved", "skipped"].includes(status)) status = "pending";
    return {
      host: (g && g.host) || "unknown",
      publisher: (g && g.publisher) || (g && g.host) || "未知出版商",
      sampleUrl: (g && g.sampleUrl) || "",
      status,
      count: normalizedItems.length,
      items: normalizedItems
    };
  }

  function cloneVerificationGroups(groups, defaultLib) {
    return (groups || []).map((g) => normalizeGroup(g, defaultLib));
  }

  function serializeJob(job) {
    if (!job) return null;
    const params = sanitizeParams(job.params);
    return {
      id: job.id,
      status: job.status,
      label: job.label,
      ...(job.lanes && ["running", "paused"].includes(job.status) ? {
        lanes: { active: { ...job.lanes.active }, limits: { ...job.lanes.limits } }
      } : {}),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt,
      params,
      progress: { ...(job.progress || {}) },
      verificationGroups: cloneVerificationGroups(job.verificationGroups, params.libraryID),
      items: (job.items || []).map((it) => ({
        libraryID: it.libraryID !== undefined && it.libraryID !== null ? Number(it.libraryID) : (params.libraryID || getDefaultLibraryID()),
        itemKey: it.itemKey || (it.itemID !== undefined && it.itemID !== null ? String(it.itemID) : ""),
        itemID: it.itemID !== undefined ? it.itemID : null,
        doi: it.doi || "",
        title: it.title || "",
        publisher: it.publisher || "",
        action: it.action || "pdf",
        status: ITEM_STATUSES.has(it.status) ? it.status : "pending",
        error: it.error || "",
        source: it.source || "",
        verificationHost: it.verificationHost || "",
        verificationUrl: it.verificationUrl || "",
        requireMultiPage: Boolean(it.requireMultiPage),
        siSummary: normalizeSiSummary(it.siSummary),
        updatedAt: it.updatedAt || ""
      })),
      itemsTruncated: false,
      postActions: job.postActions && typeof job.postActions === "object" ? JSON.parse(JSON.stringify(job.postActions)) : null,
      summary: job.summary || "",
      error: job.error || null,
      source: job.source || params.source || ""
    };
  }

  function recomputeProgress(job) {
    if (!job) return;
    const items = job.items || [];
    let success = 0;
    let failed = 0;
    let skipped = 0;
    let needsVerification = 0;
    let pending = 0;
    let running = 0;
    for (const it of items) {
      if (it.status === "success") success++;
      else if (it.status === "failed") failed++;
      else if (it.status === "skipped") skipped++;
      else if (it.status === "needs_verification") needsVerification++;
      else if (it.status === "running") running++;
      else pending++;
    }
    const total = items.length || Number(job.progress && job.progress.total) || 0;
    const completed = success + failed + skipped + needsVerification;
    job.progress = {
      total,
      completed,
      success,
      failed,
      skipped,
      needsVerification,
      pending: pending + running,
      running,
      percent: total > 0 ? Math.round((completed / total) * 100) : 100
    };
  }

  function emit(type, job) {
    const event = { type, job: job ? serializeJob(job) : null };
    if (type === "jobs_loaded" || type === "jobs_cleared") {
      event.jobs = listJobs({ limit: 50 });
    }
    for (const fn of Array.from(_listeners)) {
      try {
        fn(event);
      } catch (e) {}
    }
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    _listeners.add(listener);
    return () => {
      _listeners.delete(listener);
    };
  }

  function buildSnapshotObject() {
    return {
      version: 1,
      updatedAt: nowIso(),
      jobs: Array.from(_jobs.values()).map(serializeJob)
    };
  }

  function writeSnapshotString(jsonText, { force = false } = {}) {
    _persistChain = _persistChain.then(async () => {
      if (_shuttingDown && !force) return;
      const filePath = getJobsFilePath();
      if (!filePath) return;
      try {
        await InstPDF_Utils.writeTextFile(filePath, jsonText);
      } catch (e) {
        log("persist error: " + (e && e.message ? e.message : e));
      }
    });
    return _persistChain;
  }

  function persistJobsSnapshot({ force = false } = {}) {
    if (_shuttingDown && !force) return Promise.resolve();
    const snapshot = buildSnapshotObject();
    const jsonText = JSON.stringify(snapshot, null, 2);
    return writeSnapshotString(jsonText, { force });
  }

  function schedulePersist(immediate = false) {
    if (_shuttingDown) return;
    if (immediate) {
      if (_persistTimer !== null) {
        try { clearTimeout(_persistTimer); } catch (e) {}
        _persistTimer = null;
      }
      persistJobsSnapshot().catch(() => {});
      return;
    }
    if (_persistTimer !== null) return;
    const timerFn = typeof setTimeout === "function" ? setTimeout : null;
    if (!timerFn) {
      persistJobsSnapshot().catch(() => {});
      return;
    }
    _persistTimer = timerFn(() => {
      _persistTimer = null;
      persistJobsSnapshot().catch(() => {});
    }, 180);
  }

  async function flushPersistence() {
    if (_persistTimer !== null) {
      try { clearTimeout(_persistTimer); } catch (e) {}
      _persistTimer = null;
    }
    if (_shuttingDown) {
      if (_shutdownPersistPromise) await _shutdownPersistPromise;
      else await _persistChain;
      return true;
    }
    await persistJobsSnapshot({ force: true });
    return true;
  }

  function pruneOldJobs() {
    if (_jobs.size <= MAX_JOBS) return;
    const keys = Array.from(_jobs.keys());
    for (const k of keys) {
      if (_jobs.size <= MAX_JOBS) break;
      const j = _jobs.get(k);
      if (j && !_signals.has(k) && j.status !== "running" && j.status !== "queued" && j.status !== "paused" && j.status !== "awaiting_verification") {
        _jobs.delete(k);
        _signals.delete(k);
      }
    }
  }

  async function resolveJobItems(params) {
    const libraryID = params.libraryID;
    let sourceCollection = null;
    let label = "";

    if (Array.isArray(params.itemKeys) && params.itemKeys.length > 0) {
      const items = await InstPDF_LibraryOps.resolveItemsByKeys(params.itemKeys, libraryID);
      label = params.label || `批量下载 (${items.length} 篇指定文献)`;
      return { ok: true, items, sourceCollection: null, label };
    }

    if (params.collectionKey || params.collectionName || params.collectionPath) {
      const found = InstPDF_LibraryOps.findCollection({
        collectionKey: params.collectionKey,
        collectionName: params.collectionName,
        path: params.collectionPath,
        libraryID
      });
      if (!found.found) {
        return { ok: false, error: found.error, candidates: found.candidates || [] };
      }
      sourceCollection = found.collection;
      const items = InstPDF_Utils.getCollectionItems(sourceCollection, Boolean(params.recursive));
      label = params.label || `集合「${found.info.name}」${params.recursive ? " (含子集合)" : ""}`;
      return { ok: true, items, sourceCollection, collectionInfo: found.info, label };
    }

    // Fallback to current Zotero UI selection (Zotero 10 plural-aware,
    // collection switch takes precedence over stale rows, explicit regular
    // selected items take precedence when intentionally selected).
    let selectionContext = null;
    try {
      if (typeof InstPDF_Utils.buildContextFromSelection === "function") {
        selectionContext = InstPDF_Utils.buildContextFromSelection();
      }
    } catch (e) {}

    if (selectionContext && selectionContext.mode === "collections") {
      return {
        ok: false,
        error: "当前选中了多个集合，请先只选择一个集合后再启动下载"
      };
    }

    if (selectionContext && selectionContext.mode === "collection") {
      const selectedCols = typeof InstPDF_Utils.getSelectedCollections === "function"
        ? InstPDF_Utils.getSelectedCollections()
        : [];
      const selectedCol = selectedCols.length === 1
        ? selectedCols[0]
        : (typeof InstPDF_Utils.getSelectedCollection === "function" ? InstPDF_Utils.getSelectedCollection() : null);
      if (selectedCol) {
        const items = InstPDF_Utils.getCollectionItems(selectedCol, Boolean(params.recursive));
        label = params.label || `集合「${selectedCol.name}」${params.recursive ? " (含子集合)" : ""}`;
        return {
          ok: true,
          items,
          sourceCollection: selectedCol,
          collectionInfo: {
            id: selectedCol.id,
            key: selectedCol.key,
            name: selectedCol.name,
            libraryID: selectedCol.libraryID
          },
          label
        };
      }
    }

    if (selectionContext && selectionContext.mode === "items") {
      const selectedItems =
        Array.isArray(selectionContext.itemKeys) && selectionContext.itemKeys.length > 0
          ? await InstPDF_LibraryOps.resolveItemsByKeys(selectionContext.itemKeys, selectionContext.libraryID)
          : InstPDF_Utils.getRegularItems();
      if (selectedItems.length > 0) {
        label = params.label || `选中条目 (${selectedItems.length} 篇)`;
        return {
          ok: true,
          items: selectedItems,
          sourceCollection: null,
          libraryID: selectionContext.libraryID ?? undefined,
          label
        };
      }
    }

    const selectedCol = typeof InstPDF_Utils.getSelectedCollection === "function"
      ? InstPDF_Utils.getSelectedCollection()
      : null;
    if (selectedCol) {
      const items = InstPDF_Utils.getCollectionItems(selectedCol, Boolean(params.recursive));
      label = params.label || `集合「${selectedCol.name}」`;
      return {
        ok: true,
        items,
        sourceCollection: selectedCol,
        collectionInfo: { id: selectedCol.id, key: selectedCol.key, name: selectedCol.name, libraryID: selectedCol.libraryID },
        label
      };
    }

    const selectedItems = InstPDF_Utils.getRegularItems();
    if (selectedItems.length > 0) {
      label = params.label || `选中条目 (${selectedItems.length} 篇)`;
      return { ok: true, items: selectedItems, sourceCollection: null, label };
    }

    return { ok: false, error: "未指定集合或文献条目，且 Zotero 当前未选中任何集合或文献" };
  }

  function resolveItemActionSafe(item, params) {
    try {
      return InstPDF_Core.resolveItemAction(item, params.mode, params.elsevierAction);
    } catch (e) {
      return "pdf";
    }
  }

  function makeItemRecord(item, action, libraryID, now) {
    const doi = InstPDF_Core.normalizeDoi(item && item.getField ? item.getField("DOI") : "") || "";
    const title = String((item && item.getField ? item.getField("title") : "") || doi || "未知文献");
    let publisher = "";
    try {
      const pub = InstPDF_Core.identifyPublisher(doi);
      publisher = (pub && pub.name) || "";
    } catch (e) {}
    return {
      libraryID: getItemLibraryID(item, { libraryID }, libraryID),
      itemKey: getItemKey(item),
      itemID: item && item.id !== undefined ? item.id : null,
      doi,
      title,
      publisher,
      action: action || "pdf",
      status: "pending",
      error: "",
      source: "",
      verificationHost: "",
      verificationUrl: "",
      requireMultiPage: false,
      siSummary: null,
      updatedAt: now
    };
  }

  function findJobItem(job, item, libraryID) {
    if (!job || !item) return null;
    const key = getItemKey(item);
    const lib = getItemLibraryID(item, job.params, libraryID);
    let rec = (job.items || []).find((r) => r.itemKey === key && Number(r.libraryID) === Number(lib));
    if (!rec) rec = (job.items || []).find((r) => r.itemKey === key);
    if (!rec && item.id !== undefined && item.id !== null) {
      rec = (job.items || []).find((r) => r.itemID === item.id);
    }
    return rec || null;
  }

  function applyResultToJobItem(job, r, libraryIDFallback) {
    if (!job || !r || !r.item) return null;
    const item = r.item;
    const lib = getItemLibraryID(item, job.params, libraryIDFallback);
    const doi = InstPDF_Core.normalizeDoi(item.getField ? item.getField("DOI") : "") || "";
    const title = String((item.getField ? item.getField("title") : "") || doi || "未知文献");
    let publisher = r.publisher || "";
    if (!publisher) {
      try {
        const pub = InstPDF_Core.identifyPublisher(doi);
        publisher = (pub && pub.name) || "";
      } catch (e) {}
    }
    let rec = findJobItem(job, item, lib);
    if (!rec) {
      rec = makeItemRecord(item, r.action || "pdf", lib, nowIso());
      job.items.push(rec);
    }
    rec.libraryID = lib;
    rec.itemKey = getItemKey(item) || rec.itemKey;
    rec.itemID = item.id !== undefined ? item.id : rec.itemID;
    rec.doi = doi || rec.doi;
    rec.title = title || rec.title;
    rec.publisher = publisher || rec.publisher;
    rec.action = r.action || rec.action;
    rec.status = r.success ? "success" : (r.needsVerification ? "needs_verification" : "failed");
    rec.error = r.success ? "" : (r.error || "");
    rec.source = r.source || "";
    rec.verificationHost = r.verificationHost || "";
    rec.verificationUrl = r.verificationUrl || "";
    rec.requireMultiPage = Boolean(r.requireMultiPage);
    if (r.siSummary !== undefined) {
      rec.siSummary = normalizeSiSummary(r.siSummary);
    } else if (rec.siSummary === undefined) {
      rec.siSummary = null;
    }
    rec.updatedAt = nowIso();
    return rec;
  }

  function applySkippedToJobItem(job, s) {
    if (!job || !s || !s.item) return;
    const lib = getItemLibraryID(s.item, job.params);
    const rec = findJobItem(job, s.item, lib);
    if (!rec) return;
    if (rec.status === "pending" || rec.status === "running") {
      rec.status = "skipped";
      rec.error = s.reason || "已跳过";
      rec.source = "跳过";
      rec.updatedAt = nowIso();
    }
  }

  function mergeVerificationGroups(job, groups, defaultLib) {
    if (!job || !Array.isArray(groups)) return;
    if (!Array.isArray(job.verificationGroups)) job.verificationGroups = [];
    const byHost = new Map();
    for (const g of job.verificationGroups) {
      byHost.set(String(g.host || "unknown").toLowerCase(), g);
    }
    for (const raw of groups) {
      const ng = normalizeGroup(raw, defaultLib || job.params.libraryID);
      ng.status = ng.status === "resolved" ? "pending" : ng.status;
      const hostKey = String(ng.host).toLowerCase();
      const existing = byHost.get(hostKey);
      if (!existing) {
        job.verificationGroups.push(ng);
        byHost.set(hostKey, ng);
      } else {
        const itemMap = new Map();
        for (const it of existing.items || []) {
          itemMap.set(`${it.libraryID}:${it.itemKey}`, it);
        }
        for (const it of ng.items || []) {
          itemMap.set(`${it.libraryID}:${it.itemKey}`, it);
        }
        existing.items = Array.from(itemMap.values());
        existing.count = existing.items.length;
        if (existing.items.length > 0 && existing.status === "resolved") existing.status = "pending";
        if (!existing.sampleUrl && ng.sampleUrl) existing.sampleUrl = ng.sampleUrl;
        if (!existing.publisher && ng.publisher) existing.publisher = ng.publisher;
      }
    }
  }

  async function applyPostDownloadActions(job, sourceCollection) {
    const failedKeys = (job.items || []).filter((i) => i.status === "failed" && i.itemKey).map((i) => i.itemKey);
    const verifyKeys = (job.items || []).filter((i) => i.status === "needs_verification" && i.itemKey).map((i) => i.itemKey);
    const postSummary = {};

    if (job.params.tagOnFailure && failedKeys.length > 0) {
      postSummary.tagOnFailure = await InstPDF_LibraryOps.organizeItems({
        itemKeys: failedKeys,
        action: "add_tags",
        tags: Array.isArray(job.params.tagOnFailure) ? job.params.tagOnFailure : [job.params.tagOnFailure],
        libraryID: job.params.libraryID
      });
    }

    if (job.params.tagOnVerification && verifyKeys.length > 0) {
      postSummary.tagOnVerification = await InstPDF_LibraryOps.organizeItems({
        itemKeys: verifyKeys,
        action: "add_tags",
        tags: Array.isArray(job.params.tagOnVerification) ? job.params.tagOnVerification : [job.params.tagOnVerification],
        libraryID: job.params.libraryID
      });
    }

    const needHandleKeys = [...failedKeys, ...verifyKeys];
    if (job.params.moveFailedToSubcollection && needHandleKeys.length > 0) {
      postSummary.moveFailed = await InstPDF_LibraryOps.organizeItems({
        itemKeys: needHandleKeys,
        collectionKey: sourceCollection ? sourceCollection.key : undefined,
        createSubcollectionName: String(job.params.moveFailedToSubcollection),
        action: "copy",
        libraryID: job.params.libraryID
      });
    }

    return Object.keys(postSummary).length > 0 ? postSummary : null;
  }

  function enqueueRun(fn) {
    _pendingRuns++;
    const next = _queueTail.then(fn, fn).finally(() => {
      _pendingRuns = Math.max(0, _pendingRuns - 1);
    });
    _queueTail = next.catch(() => {});
    return next;
  }

  function finalizeSkipPending(job, reason = "用户跳过待处理项") {
    const now = nowIso();
    let skippedAdded = 0;
    for (const rec of job.items || []) {
      if (rec.status === "pending" || rec.status === "running" || rec.status === "needs_verification") {
        rec.status = "skipped";
        rec.error = reason;
        if (!rec.source) rec.source = "跳过";
        rec.updatedAt = now;
        skippedAdded++;
      }
    }
    for (const g of job.verificationGroups || []) {
      if (g.status !== "resolved") {
        g.status = "skipped";
        g.items = [];
        g.count = 0;
      }
    }
    job.status = "completed";
    job.summary = `⏭️ 已跳过待处理项（${skippedAdded} 篇）`;
    job.finishedAt = now;
    job.updatedAt = now;
    job.skipRequested = false;
    recomputeProgress(job);
    emit("job_done", job);
    schedulePersist(true);
  }

  async function executeJobRun(job, itemsToRun, signal, context = {}) {
    if (_shuttingDown) {
      if (_signals.get(job.id) === signal) _signals.delete(job.id);
      return;
    }

    if (job.status === "completed") {
      if (_signals.get(job.id) === signal) _signals.delete(job.id);
      return;
    }

    if (job.status === "cancelled" || job.cancelRequested || signal.aborted) {
      const now = nowIso();
      job.status = "cancelled";
      job.finishedAt = job.finishedAt || now;
      job.updatedAt = now;
      job.summary = "任务已取消：停止派发新条目，已下载附件保留";
      for (const rec of job.items || []) {
        if (rec.status === "running") {
          rec.status = "pending";
          rec.updatedAt = now;
        }
      }
      recomputeProgress(job);
      if (_signals.get(job.id) === signal) _signals.delete(job.id);
      emit("job_done", job);
      schedulePersist(true);
      return;
    }

    if (signal.skipPending || job.skipRequested) {
      finalizeSkipPending(job);
      if (_signals.get(job.id) === signal) _signals.delete(job.id);
      return;
    }

    _activeJobId = job.id;
    job.status = "running";
    job.error = null;
    job.updatedAt = nowIso();
    emit("job_updated", job);
    schedulePersist(true);

    try {
      const params = job.params;
      const res = await InstPDF_Core.runBatch(itemsToRun, params.mode || "auto", {
        concurrency: params.concurrency,
        retry: params.retry,
        skipExisting: params.skipExisting,
        interactiveMode: params.interactiveMode,
        silentProgress: params.silentProgress,
        elsevierAction: params.elsevierAction,
        publisherFilter: params.publisherFilter,
        supplementaryEnabled: params.supplementaryEnabled,
        supplementaryMaxMB: params.supplementaryMaxMB,
        signal,
        preserveVerifiedHosts: Boolean(context.preserveVerifiedHosts),
        skipOaPrefetch: Boolean(context.skipOaPrefetch),
        onLaneCounts: counts => {
          if (!_shuttingDown) job.lanes = counts;
        },
        onItemStart: (ev) => {
          if (_shuttingDown) return;
          const rec = findJobItem(job, ev && ev.item, job.params.libraryID);
          if (rec && (rec.status === "pending" || rec.status === "skipped")) {
            rec.status = "running";
            rec.source = ev.siOnly ? "正在处理补充材料" : "正在处理正文";
            rec.error = "";
            rec.updatedAt = nowIso();
            emit("job_updated", job);
            schedulePersist();
          }
        },
        onStage: (item, stage) => {
          if (_shuttingDown || signal.aborted || signal.skipPending) return;
          const rec = findJobItem(job, item, job.params.libraryID);
          if (!rec || rec.status !== "running") return;
          rec.source = stage;
          rec.updatedAt = nowIso();
          emit("job_updated", job);
        },
        onProgress: (ev) => {
          if (_shuttingDown) return;
          if (ev && ev.lastResult) applyResultToJobItem(job, ev.lastResult, job.params.libraryID);
          recomputeProgress(job);
          job.updatedAt = nowIso();
          emit("job_progress", job);
          schedulePersist();
        }
      });

      if (_shuttingDown) return;

      for (const r of (res && res.results) || []) {
        applyResultToJobItem(job, r, job.params.libraryID);
      }
      for (const s of (res && res.skippedItems) || []) {
        applySkippedToJobItem(job, s);
      }
      if (context.mergeGroups !== false) {
        mergeVerificationGroups(job, (res && res.verificationGroups) || [], job.params.libraryID);
      }
      recomputeProgress(job);

      if (signal.aborted || job.cancelRequested || job.status === "cancelled" || (res && res.cancelled)) {
        const now = nowIso();
        // Stopped continuations that never obtained a slot can be resumed later.
        for (const rec of job.items) {
          if (rec.status !== "running") continue;
          rec.status = "pending";
          rec.source = "";
          rec.updatedAt = now;
        }
        recomputeProgress(job);
        job.status = "cancelled";
        job.finishedAt = job.finishedAt || now;
        job.updatedAt = now;
        job.summary = (res && res.summary) || "任务已取消：停止派发新条目，已下载附件保留";
        emit("job_done", job);
        schedulePersist(true);
        return;
      }

      if (signal.skipPending || job.skipRequested || (res && res.skipPending)) {
        finalizeSkipPending(job);
        return;
      }

      for (const rec of job.items || []) {
        if (rec.status === "running") {
          rec.status = "pending";
          rec.updatedAt = nowIso();
        }
      }
      recomputeProgress(job);

      if (context.applyPostActions !== false) {
        try {
          job.postActions = await applyPostDownloadActions(job, context.sourceCollection || null);
        } catch (e) {
          log("post actions error: " + (e && e.message ? e.message : e));
        }
        if (_shuttingDown) return;
        if (signal.aborted || job.cancelRequested || job.status === "cancelled") {
          const now = nowIso();
          job.status = "cancelled";
          job.finishedAt = now;
          job.updatedAt = now;
          job.summary = "任务已取消：停止派发新条目，已下载附件保留";
          recomputeProgress(job);
          emit("job_done", job);
          schedulePersist(true);
          return;
        }
      }

      recomputeProgress(job);
      const pendingRemaining = (job.items || []).filter((i) => i.status === "pending" || i.status === "running").length;
      const unresolvedGroups = (job.verificationGroups || []).filter(
        (g) => g.status !== "resolved" && g.status !== "skipped" && g.items.length > 0
      );
      const now = nowIso();
      if (pendingRemaining > 0) {
        job.status = "paused";
        job.summary = job.summary || `已暂停：仍有 ${pendingRemaining} 篇待处理`;
        job.updatedAt = now;
        emit("job_updated", job);
      } else if (unresolvedGroups.length > 0) {
        job.status = "awaiting_verification";
        job.summary = (res && res.summary) || job.summary || `待验证：${unresolvedGroups.length} 个站点`;
        job.finishedAt = now;
        job.updatedAt = now;
        emit("job_done", job);
      } else {
        job.status = "completed";
        job.summary = (res && res.summary) || job.summary || `完成：成功 ${job.progress.success}，失败 ${job.progress.failed}，跳过 ${job.progress.skipped}`;
        job.finishedAt = now;
        job.updatedAt = now;
        emit("job_done", job);
      }
      schedulePersist(true);
    } catch (e) {
      if (_shuttingDown) return;
      log("Job execution error: " + (e && e.message ? e.message : e));
      const now = nowIso();
      for (const rec of job.items || []) {
        if (rec.status === "running") {
          rec.status = "pending";
          rec.updatedAt = now;
        }
      }
      if (signal.aborted || job.cancelRequested || job.status === "cancelled") {
        job.status = "cancelled";
        job.summary = "任务已取消：停止派发新条目，已下载附件保留";
      } else {
        job.status = "failed";
        job.error = (e && e.message) || String(e);
        job.summary = "任务异常终止: " + job.error;
      }
      recomputeProgress(job);
      job.finishedAt = now;
      job.updatedAt = now;
      emit("job_done", job);
      schedulePersist(true);
    } finally {
      delete job.lanes;
      if (_activeJobId === job.id) _activeJobId = null;
      if (_signals.get(job.id) === signal) _signals.delete(job.id);
    }
  }

  async function startDownloadJob(params = {}) {
    const resolved = await resolveJobItems(params);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, candidates: resolved.candidates || [] };
    }

    const { items, sourceCollection, collectionInfo, label } = resolved;
    if (!items.length) {
      return { ok: false, error: `${label} 中没有常规文献条目` };
    }

    const firstItemLib = items.find((it) => it && it.libraryID !== undefined && it.libraryID !== null)?.libraryID;
    const libraryID =
      params.libraryID !== undefined && params.libraryID !== null && params.libraryID !== ""
        ? Number(params.libraryID)
        : Number(collectionInfo?.libraryID ?? sourceCollection?.libraryID ?? resolved.libraryID ?? firstItemLib ?? getDefaultLibraryID());

    const jobId = "job-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const now = nowIso();
    const signal = { aborted: false, paused: false, skipPending: false };

    const normalizedParams = {
      collectionKey: collectionInfo?.key || params.collectionKey || "",
      collectionName: collectionInfo?.name || params.collectionName || "",
      recursive: Boolean(params.recursive),
      mode: params.mode || "auto",
      elsevierAction: params.elsevierAction || null,
      concurrency: params.concurrency || InstPDF_Prefs.getInt("concurrency", 5),
      retry: params.retry !== undefined ? params.retry : InstPDF_Prefs.getInt("retry", 1),
      skipExisting: params.skipExisting ?? InstPDF_Prefs.getBool("skipExisting", true),
      supplementaryEnabled: params.supplementaryEnabled !== undefined
        ? Boolean(params.supplementaryEnabled)
        : InstPDF_Prefs.getBool("supplementaryEnabled", false),
      supplementaryMaxMB: clampSupplementaryMaxMB(
        params.supplementaryMaxMB,
        InstPDF_Prefs.getInt("supplementaryMaxMB", 20)
      ),
      interactiveMode: params.interactiveMode || "full",
      publisherFilter: Array.isArray(params.publisherFilter) ? params.publisherFilter : null,
      tagOnFailure: params.tagOnFailure || null,
      tagOnVerification: params.tagOnVerification || null,
      moveFailedToSubcollection: params.moveFailedToSubcollection || null,
      silentProgress: params.silentProgress !== false,
      libraryID,
      source: typeof params.source === "string" ? params.source.slice(0, 40) : undefined
    };
    if (normalizedParams.source === undefined) delete normalizedParams.source;

    const itemRecords = items.map((item) => {
      const action = resolveItemActionSafe(item, normalizedParams);
      return makeItemRecord(item, action, libraryID, now);
    });

    const isBusy = Boolean(_activeJobId) || _pendingRuns > 0;
    const job = {
      id: jobId,
      status: isBusy ? "queued" : "running",
      label,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      params: normalizedParams,
      progress: null,
      verificationGroups: [],
      items: itemRecords,
      postActions: null,
      summary: isBusy ? "任务已排队，准备开始..." : "准备开始下载...",
      error: null,
      source: normalizedParams.source || ""
    };
    recomputeProgress(job);

    _jobs.set(jobId, job);
    _signals.set(jobId, signal);
    pruneOldJobs();
    emit("job_created", job);
    schedulePersist(true);

    enqueueRun(() => executeJobRun(job, items, signal, {
      sourceCollection,
      applyPostActions: true,
      mergeGroups: true
    }));

    return {
      ok: true,
      jobId,
      status: job.status,
      totalItems: items.length,
      job: serializeJob(job)
    };
  }

  function findJobForRelay(jobId) {
    if (jobId) return _jobs.get(jobId) || null;
    const all = Array.from(_jobs.values()).reverse();
    return all.find((j) =>
      j.status === "awaiting_verification" &&
      j.verificationGroups.some((g) => g.status !== "resolved" && g.status !== "skipped" && g.items.length > 0)
    ) || null;
  }

  async function relayVerifyHost(jobId, host) {
    const job = findJobForRelay(jobId);
    if (!job) {
      return { ok: false, error: jobId ? `未找到任务 ${jobId}` : "当前没有待人工验证的下载任务" };
    }
    if (job.status === "cancelled") {
      return { ok: false, error: "任务已取消，无法执行接力验证", job: serializeJob(job) };
    }

    const pendingGroups = job.verificationGroups.filter(
      (g) => g.status !== "resolved" && g.status !== "skipped" && g.items.length > 0
    );
    if (!pendingGroups.length) {
      return { ok: false, error: "该任务没有待验证的站点队列", job: serializeJob(job) };
    }

    const group = host
      ? pendingGroups.find(
          (g) =>
            String(g.host).toLowerCase() === String(host).toLowerCase() ||
            String(g.publisher).toLowerCase() === String(host).toLowerCase()
        )
      : pendingGroups[0];

    if (!group) {
      return {
        ok: false,
        error: `任务中未找到待验证站点 "${host}"`,
        availableHosts: pendingGroups.map((g) => g.host),
        job: serializeJob(job)
      };
    }

    if (group.status === "verifying") {
      return {
        ok: false,
        host: group.host,
        error: `站点 ${group.publisher} (${group.host}) 正在等待验证，请先完成当前已打开的可视窗口`,
        job: serializeJob(job)
      };
    }

    const groupLibraryID = group.items[0]?.libraryID ?? job.params.libraryID ?? getDefaultLibraryID();
    const groupKeys = group.items.map((it) => it.itemKey || (it.itemID !== null && it.itemID !== undefined ? String(it.itemID) : "")).filter(Boolean);
    const resolvedItems = await InstPDF_LibraryOps.resolveItemsByKeys(groupKeys, groupLibraryID);
    if (!resolvedItems.length) {
      return { ok: false, error: "未能重新加载待验证文献条目", job: serializeJob(job) };
    }

    group.status = "verifying";
    job.updatedAt = nowIso();
    emit("job_updated", job);
    schedulePersist(true);

    // 1. 打开可视窗口，由用户针对首篇完成一次人工验证/机构登录
    const firstItem = resolvedItems[0];
    const firstKey = firstItem.key || String(firstItem.id);
    const firstMeta = group.items.find((it) => it.itemKey === firstKey) || group.items[0];
    const firstRes = await InstPDF_Core.verifyHostAndDownloadItem(firstItem, {
      host: group.host,
      verificationUrl: (firstMeta && firstMeta.url) || group.sampleUrl,
      sourceLabel: `${group.publisher} (一键接力验证)`,
      requireMultiPage: Boolean(firstMeta && firstMeta.requireMultiPage),
      supplementaryEnabled: job.params.supplementaryEnabled,
      supplementaryMaxMB: job.params.supplementaryMaxMB
    });

    if (!firstRes || !firstRes.success) {
      // Legacy deferred jobs may still exist after upgrade. An unsuccessful
      // prompt is terminal for this host, never requeue it for confirmation.
      group.status = "skipped";
      const keys = new Set(groupKeys);
      job.updatedAt = nowIso();
      for (const rec of job.items) {
        if (rec.status !== "needs_verification" || !keys.has(rec.itemKey || String(rec.itemID))) continue;
        rec.status = "failed";
        rec.error = firstRes?.error || "本站验证未通过，本批不再提示";
        rec.updatedAt = job.updatedAt;
      }
      recomputeProgress(job);
      if (!job.progress.needsVerification && job.status !== "cancelled") {
        job.status = "completed";
        job.finishedAt = job.updatedAt;
      }
      job.summary = group.publisher + " 验证未通过，本批不再提示。失败 " + job.progress.failed + " 篇";
      emit(job.status === "completed" ? "job_done" : "job_updated", job);
      schedulePersist(true);
      return {
        ok: false,
        host: group.host,
        verifiedFirstItem: false,
        error: (firstRes && firstRes.error) || "可视窗口未完成验证",
        job: serializeJob(job)
      };
    }

    // 首篇验证并下载成功，更新记录
    let succeededCount = 1;
    const succeededKeys = new Set([firstKey]);
    applyResultToJobItem(job, {
      ...firstRes,
      item: firstItem,
      success: true,
      source: firstRes.source || `${group.publisher} (接力验证)`
    }, groupLibraryID);

    // 2. 自动复用同域已验证 Cookie 会话，静默续传该站点其余文献
    const remainingItems = resolvedItems.slice(1);
    const remainingFailed = [];
    if (remainingItems.length > 0) {
      const batchRes = await InstPDF_Core.runBatch(remainingItems, job.params.mode || "auto", {
        interactiveMode: "relay",
        silentProgress: true,
        skipExisting: true,
        preserveVerifiedHosts: true,
        elsevierAction: job.params.elsevierAction,
        supplementaryEnabled: job.params.supplementaryEnabled,
        supplementaryMaxMB: job.params.supplementaryMaxMB,
        concurrency: Math.min(2, job.params.concurrency || 2),
        retry: 0,
        skipOaPrefetch: true
      });

      for (const r of (batchRes && batchRes.results) || []) {
        const key = r?.item?.key || String(r?.item?.id || "");
        if (r && r.success) {
          succeededCount++;
          if (key) succeededKeys.add(key);
          applyResultToJobItem(job, r, groupLibraryID);
        } else {
          remainingFailed.push({
            libraryID: groupLibraryID,
            itemID: r?.item?.id ?? null,
            itemKey: key,
            doi: InstPDF_Core.normalizeDoi(r?.item?.getField?.("DOI")) || "",
            title: String(r?.item?.getField?.("title") || ""),
            action: r?.action || "pdf",
            url: r?.verificationUrl || "",
            requireMultiPage: Boolean(r?.requireMultiPage),
            error: r?.error || "续传失败"
          });
          if (r) applyResultToJobItem(job, { ...r, needsVerification: false }, groupLibraryID);
        }
      }
    }

    const now = nowIso();
    // 更新 job.items 与 verificationGroups 状态
    for (const itemRec of job.items || []) {
      if (succeededKeys.has(itemRec.itemKey) || (itemRec.itemID !== null && itemRec.itemID !== undefined && succeededKeys.has(String(itemRec.itemID)))) {
        itemRec.status = "success";
        itemRec.error = "";
        if (!itemRec.source) itemRec.source = `${group.publisher} (接力验证/会话复用)`;
        itemRec.updatedAt = now;
      }
    }

    group.items = remainingFailed;
    group.count = remainingFailed.length;
    group.status = remainingFailed.length === 0 ? "resolved" : "skipped";

    const totalPending = job.verificationGroups.reduce(
      (sum, g) => sum + (g.status === "resolved" || g.status === "skipped" ? 0 : g.items.length),
      0
    );
    recomputeProgress(job);
    job.progress.needsVerification = totalPending;
    job.status = totalPending === 0 ? "completed" : "awaiting_verification";
    job.summary =
      totalPending === 0
        ? `🎉 接力验证完成！${group.publisher} 续传成功 ${succeededCount} 篇，全部任务已完成（累计成功 ${job.progress.success} 篇）`
        : `✅ ${group.publisher} 接力成功 ${succeededCount} 篇，仍有 ${totalPending} 篇待其他站点验证`;
    job.updatedAt = now;
    if (job.status === "completed") job.finishedAt = now;

    emit(job.status === "completed" ? "job_done" : "job_updated", job);
    schedulePersist(true);

    return {
      ok: true,
      host: group.host,
      publisher: group.publisher,
      verifiedFirstItem: true,
      resumedTotal: resolvedItems.length,
      succeededCount,
      remainingCount: remainingFailed.length,
      job: serializeJob(job)
    };
  }

  function pauseJob(jobId) {
    const job = _jobs.get(jobId);
    const sig = _signals.get(jobId);
    if (!job) return { ok: false, error: `未找到任务 ${jobId}` };
    if (!sig) return { ok: false, error: `任务当前状态为 ${job.status}，无法暂停` };
    if (job.status !== "running") return { ok: false, error: `任务当前状态为 ${job.status}，无法暂停` };
    sig.paused = true;
    job.status = "paused";
    job.updatedAt = nowIso();
    job.summary = "已暂停：停止派发新条目，在途条目完成并保留附件";
    emit("job_updated", job);
    schedulePersist(true);
    return { ok: true, job: serializeJob(job) };
  }

  async function resolveRecordsToItems(records, params) {
    const byLib = new Map();
    for (const rec of records || []) {
      const lib = rec.libraryID !== undefined && rec.libraryID !== null
        ? Number(rec.libraryID)
        : Number((params && params.libraryID) || getDefaultLibraryID());
      if (!byLib.has(lib)) byLib.set(lib, []);
      byLib.get(lib).push(rec);
    }
    const pairs = [];
    const missing = [];
    for (const [lib, recs] of byLib.entries()) {
      const keys = recs.map((r) => getRecordKey(r)).filter(Boolean);
      let resolved = [];
      try {
        resolved = await InstPDF_LibraryOps.resolveItemsByKeys(keys, lib);
      } catch (e) {
        resolved = [];
      }
      const byKey = new Map();
      for (const it of resolved) byKey.set(getItemKey(it), it);
      for (const rec of recs) {
        const key = getRecordKey(rec);
        let item = key ? byKey.get(key) : null;
        if (!item && rec.itemID !== undefined && rec.itemID !== null) {
          item = resolved.find((it) => it.id === rec.itemID) || null;
        }
        if (item) pairs.push({ rec, item, libraryID: lib });
        else missing.push(rec);
      }
    }
    return { pairs, missing };
  }

  async function resumeInactiveJob(job, remainingRecords) {
    const now = nowIso();
    const { pairs, missing } = await resolveRecordsToItems(remainingRecords, job.params);
    for (const rec of missing) {
      rec.status = "skipped";
      rec.error = "条目不存在或已删除";
      rec.source = "跳过";
      rec.updatedAt = now;
    }
    for (const p of pairs) {
      p.rec.status = "pending";
      p.rec.error = "";
      p.rec.updatedAt = now;
    }

    const pairMap = new Map();
    for (const p of pairs) {
      pairMap.set(`${p.libraryID}:${getRecordKey(p.rec)}`, p.item);
    }
    const itemsToRun = [];
    for (const rec of remainingRecords) {
      const lib = rec.libraryID !== undefined && rec.libraryID !== null
        ? Number(rec.libraryID)
        : Number(job.params.libraryID || getDefaultLibraryID());
      const item = pairMap.get(`${lib}:${getRecordKey(rec)}`);
      if (item) itemsToRun.push(item);
    }

    recomputeProgress(job);
    if (!itemsToRun.length) {
      const unresolvedGroups = (job.verificationGroups || []).filter(
        (g) => g.status !== "resolved" && g.status !== "skipped" && g.items.length > 0
      );
      job.status = unresolvedGroups.length > 0 ? "awaiting_verification" : "completed";
      job.finishedAt = now;
      job.updatedAt = now;
      if (!job.summary || job.summary.includes("恢复")) {
        job.summary = missing.length > 0 ? `没有可恢复的剩余条目（${missing.length} 篇已不存在）` : "没有剩余待处理条目";
      }
      emit(job.status === "completed" ? "job_done" : "job_updated", job);
      schedulePersist(true);
      return { ok: true, resumedCount: 0, skippedMissing: missing.length, job: serializeJob(job) };
    }

    const signal = { aborted: false, paused: false, skipPending: false };
    _signals.set(job.id, signal);
    job.cancelRequested = false;
    job.skipRequested = false;
    job.error = null;
    job.finishedAt = null;
    const isBusy = Boolean(_activeJobId) || _pendingRuns > 0;
    job.status = isBusy ? "queued" : "running";
    job.updatedAt = now;
    job.summary = `正在恢复剩余 ${itemsToRun.length} 篇（已完成条目不重下）...`;
    emit("job_updated", job);
    schedulePersist(true);

    enqueueRun(() => executeJobRun(job, itemsToRun, signal, {
      applyPostActions: false,
      mergeGroups: true
    }));

    return { ok: true, resumedCount: itemsToRun.length, skippedMissing: missing.length, job: serializeJob(job) };
  }

  function resumeJob(jobId) {
    const job = _jobs.get(jobId);
    if (!job) return { ok: false, error: `未找到任务 ${jobId}` };
    const sig = _signals.get(jobId);
    if (sig) {
      if (job.status !== "paused") {
        return { ok: false, error: `任务当前状态为 ${job.status}，无法继续` };
      }
      sig.paused = false;
      job.status = "running";
      job.updatedAt = nowIso();
      job.summary = "已继续：恢复派发剩余条目";
      emit("job_updated", job);
      schedulePersist(true);
      return { ok: true, job: serializeJob(job) };
    }

    if (job.status === "awaiting_verification") {
      return { ok: false, error: "任务正在等待按站验证，请使用按站验证或跳过待处理项", job: serializeJob(job) };
    }
    if (!["paused", "interrupted", "cancelled", "failed"].includes(job.status)) {
      return { ok: false, error: `任务当前状态为 ${job.status}，无法继续` };
    }

    const remainingRecords = (job.items || []).filter((it) => it.status === "pending" || it.status === "running");
    return resumeInactiveJob(job, remainingRecords);
  }

  function cancelJob(jobId) {
    const job = _jobs.get(jobId);
    if (!job) return { ok: false, error: `未找到任务 ${jobId}` };
    if (job.status === "completed" || job.status === "failed") {
      return { ok: false, error: `任务已结束 (${job.status})，无法取消` };
    }
    if (job.status === "cancelled" && !_signals.has(jobId)) {
      return { ok: true, alreadyCancelled: true, job: serializeJob(job) };
    }

    const now = nowIso();
    const sig = _signals.get(jobId);
    if (sig) {
      sig.aborted = true;
      sig.paused = false;
      sig.skipPending = false;
      job.cancelRequested = true;
      job.status = "cancelled";
      job.updatedAt = now;
      job.finishedAt = job.finishedAt || now;
      job.summary = "任务已取消：停止派发新条目，在途条目完成后保留已下载附件";
      emit("job_updated", job);
      schedulePersist(true);
      return { ok: true, job: serializeJob(job) };
    }

    if (job.status === "awaiting_verification") {
      for (const rec of job.items || []) {
        if (rec.status === "needs_verification" || rec.status === "pending" || rec.status === "running") {
          rec.status = "skipped";
          rec.error = "任务已取消";
          rec.updatedAt = now;
        }
      }
      for (const g of job.verificationGroups || []) {
        if (g.status !== "resolved") {
          g.status = "skipped";
          g.items = [];
          g.count = 0;
        }
      }
      job.status = "cancelled";
      job.finishedAt = now;
      job.updatedAt = now;
      job.summary = "任务已取消，已下载附件保留";
      recomputeProgress(job);
      emit("job_done", job);
      schedulePersist(true);
      return { ok: true, job: serializeJob(job) };
    }

    if (job.status === "paused" || job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      job.cancelRequested = true;
      job.finishedAt = now;
      job.updatedAt = now;
      job.summary = "任务已取消，已下载附件保留";
      recomputeProgress(job);
      emit("job_done", job);
      schedulePersist(true);
      return { ok: true, job: serializeJob(job) };
    }

    return { ok: true, job: serializeJob(job) };
  }

  async function retryFailedItems(jobId) {
    const job = _jobs.get(jobId);
    if (!job) return { ok: false, error: `未找到任务 ${jobId}` };
    if (_signals.has(jobId) || ["running", "queued", "paused"].includes(job.status)) {
      return { ok: false, error: "任务仍在进行，无法重试失败条目" };
    }
    const failedRecords = (job.items || []).filter((it) => it.status === "failed");
    if (!failedRecords.length) {
      return { ok: false, error: "没有失败条目可重试", job: serializeJob(job) };
    }

    const now = nowIso();
    const { pairs, missing } = await resolveRecordsToItems(failedRecords, job.params);
    for (const rec of failedRecords) {
      rec.status = "pending";
      rec.error = "";
      rec.source = "";
      rec.updatedAt = now;
    }
    for (const rec of missing) {
      rec.status = "failed";
      rec.error = "条目不存在或已删除";
      rec.updatedAt = now;
    }
    const itemsToRun = pairs.map((p) => p.item);
    recomputeProgress(job);
    if (!itemsToRun.length) {
      job.updatedAt = now;
      emit("job_updated", job);
      schedulePersist(true);
      return { ok: false, error: "失败条目均不存在或已删除", job: serializeJob(job) };
    }

    const signal = { aborted: false, paused: false, skipPending: false };
    _signals.set(job.id, signal);
    job.cancelRequested = false;
    job.skipRequested = false;
    job.error = null;
    job.finishedAt = null;
    const isBusy = Boolean(_activeJobId) || _pendingRuns > 0;
    job.status = isBusy ? "queued" : "running";
    job.updatedAt = now;
    job.summary = `正在只重试 ${itemsToRun.length} 篇失败条目（已完成条目不重下）...`;
    emit("job_updated", job);
    schedulePersist(true);

    enqueueRun(() => executeJobRun(job, itemsToRun, signal, {
      applyPostActions: false,
      mergeGroups: true
    }));

    return { ok: true, retryCount: itemsToRun.length, job: serializeJob(job) };
  }

  function skipPendingItems(jobId) {
    const job = _jobs.get(jobId);
    if (!job) return { ok: false, error: `未找到任务 ${jobId}` };
    const sig = _signals.get(jobId);
    if (sig) {
      if (job.status === "queued") {
        sig.skipPending = true;
        sig.paused = false;
        job.skipRequested = true;
        finalizeSkipPending(job, "用户跳过待处理项");
        return { ok: true, job: serializeJob(job) };
      }
      if (job.status === "running" || job.status === "paused") {
        sig.skipPending = true;
        sig.paused = false;
        job.skipRequested = true;
        if (job.status === "paused") job.status = "running";
        job.updatedAt = nowIso();
        emit("job_updated", job);
        schedulePersist();
        return { ok: true, job: serializeJob(job) };
      }
    }

    const hasPending = (job.items || []).some((it) =>
      it.status === "pending" || it.status === "running" || it.status === "needs_verification"
    );
    const hasGroups = (job.verificationGroups || []).some(
      (g) => g.status !== "resolved" && g.status !== "skipped" && g.items.length > 0
    );
    if (!hasPending && !hasGroups) {
      return { ok: false, error: "没有待处理项可跳过", job: serializeJob(job) };
    }
    finalizeSkipPending(job, "用户跳过待处理项");
    return { ok: true, job: serializeJob(job) };
  }

  function clearFinishedJobs() {
    const removedIds = [];
    for (const [id, job] of Array.from(_jobs.entries())) {
      if (TERMINAL_JOB_STATUSES.has(job.status) && !_signals.has(id)) {
        _jobs.delete(id);
        _signals.delete(id);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      emit("jobs_cleared", null);
      schedulePersist(true);
    }
    return { ok: true, removedCount: removedIds.length, removedIds };
  }

  function getJob(jobId) {
    return serializeJob(_jobs.get(jobId) || null);
  }

  function listJobs({ limit = 20 } = {}) {
    const cap = Math.max(1, Math.min(50, Number(limit) || 20));
    return Array.from(_jobs.values())
      .reverse()
      .slice(0, cap)
      .map(serializeJob);
  }

  function deserializePersistedJob(raw) {
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    const now = nowIso();
    const params = sanitizeParams(raw.params || {});
    let libraryID = params.libraryID;
    if (libraryID === null || libraryID === undefined || Number.isNaN(Number(libraryID))) {
      const firstWithLib = (Array.isArray(raw.items) ? raw.items : []).find((it) => it && it.libraryID !== undefined && it.libraryID !== null);
      libraryID = firstWithLib ? Number(firstWithLib.libraryID) : getDefaultLibraryID();
    }
    params.libraryID = Number(libraryID);

    const items = (Array.isArray(raw.items) ? raw.items : []).map((it) => {
      let status = ITEM_STATUSES.has(it && it.status) ? it.status : "pending";
      if (status === "running") status = "pending";
      return {
        libraryID: it && it.libraryID !== undefined && it.libraryID !== null ? Number(it.libraryID) : Number(libraryID),
        itemKey: (it && it.itemKey) || (it && it.itemID !== undefined && it.itemID !== null ? String(it.itemID) : ""),
        itemID: it && it.itemID !== undefined ? it.itemID : null,
        doi: (it && it.doi) || "",
        title: (it && it.title) || "",
        publisher: (it && it.publisher) || "",
        action: (it && it.action) || "pdf",
        status,
        error: (it && it.error) || "",
        source: (it && it.source) || "",
        verificationHost: (it && it.verificationHost) || "",
        verificationUrl: (it && it.verificationUrl) || "",
        requireMultiPage: Boolean(it && it.requireMultiPage),
        siSummary: normalizeSiSummary(it && it.siSummary),
        updatedAt: (it && it.updatedAt) || raw.updatedAt || now
      };
    });

    const verificationGroups = (Array.isArray(raw.verificationGroups) ? raw.verificationGroups : []).map((g) => {
      const ng = normalizeGroup(g, Number(libraryID));
      if (ng.status === "verifying") ng.status = "pending";
      return ng;
    });

    let status = String(raw.status || "paused");
    if (status === "running" || status === "queued") status = "paused";
    if (!["queued", "running", "paused", "awaiting_verification", "completed", "cancelled", "failed"].includes(status)) {
      status = "paused";
    }

    const job = {
      id: String(raw.id),
      status,
      label: String(raw.label || "恢复的下载任务"),
      createdAt: raw.createdAt || now,
      updatedAt: raw.updatedAt || now,
      finishedAt: status === "paused" ? null : (raw.finishedAt || null),
      params,
      progress: null,
      verificationGroups,
      items,
      postActions: raw.postActions && typeof raw.postActions === "object" ? JSON.parse(JSON.stringify(raw.postActions)) : null,
      summary: String(raw.summary || ""),
      error: raw.error || null,
      source: raw.source || params.source || ""
    };

    if (status === "paused" && (raw.status === "running" || raw.status === "queued")) {
      job.summary = "上次退出时任务尚未完成，已暂停；请手动点击继续恢复剩余条目";
    }

    if (items.length > 0) {
      recomputeProgress(job);
    } else {
      const p = raw.progress && typeof raw.progress === "object" ? raw.progress : {};
      const total = Number(p.total) || 0;
      const completed = Number(p.completed) || 0;
      job.progress = {
        total,
        completed,
        success: Number(p.success) || 0,
        failed: Number(p.failed) || 0,
        skipped: Number(p.skipped) || 0,
        needsVerification: Number(p.needsVerification) || 0,
        pending: p.pending !== undefined ? Number(p.pending) || 0 : Math.max(0, total - completed),
        running: 0,
        percent: Number(p.percent) || (total > 0 ? Math.round((completed / total) * 100) : 0)
      };
    }
    return job;
  }

  async function loadPersistedJobs() {
    if (_loaded) return { ok: true, loaded: 0, alreadyLoaded: true };
    const filePath = getJobsFilePath();
    if (!filePath) {
      _loaded = true;
      return { ok: false, error: "无法定位 Zotero 数据目录" };
    }
    let text = null;
    try {
      if (typeof IOUtils !== "undefined" && IOUtils && typeof IOUtils.readUTF8 === "function") {
        text = await IOUtils.readUTF8(filePath);
      } else if (typeof Zotero !== "undefined" && Zotero.File && typeof Zotero.File.getContentsAsync === "function") {
        text = await Zotero.File.getContentsAsync(filePath);
      }
    } catch (e) {
      text = null;
    }
    if (!text) {
      _loaded = true;
      return { ok: true, loaded: 0 };
    }
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      _loaded = true;
      return { ok: false, error: "任务快照 JSON 损坏" };
    }
    const rawJobs = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.jobs) ? parsed.jobs : []);
    let loaded = 0;
    for (const raw of rawJobs) {
      if (!raw || typeof raw !== "object" || !raw.id || _jobs.has(String(raw.id))) continue;
      const job = deserializePersistedJob(raw);
      if (!job) continue;
      _jobs.set(job.id, job);
      loaded++;
    }
    _loaded = true;
    if (loaded > 0) emit("jobs_loaded", null);
    return { ok: true, loaded };
  }

  function init() {
    return loadPersistedJobs();
  }

  function abortAll() {
    for (const [id, sig] of _signals.entries()) {
      sig.aborted = true;
      sig.paused = false;
      sig.skipPending = false;
      const job = _jobs.get(id);
      if (job && (job.status === "running" || job.status === "queued" || job.status === "paused")) {
        job.cancelRequested = true;
        job.status = "cancelled";
        job.finishedAt = nowIso();
        job.summary = "任务已取消：停止派发新条目，已下载附件保留";
        job.updatedAt = job.finishedAt;
      }
    }
    _listeners.clear();
    if (!_shuttingDown) schedulePersist(true);
  }

  function shutdown() {
    if (_shuttingDown) return _shutdownPersistPromise || Promise.resolve();
    if (_persistTimer !== null) {
      try { clearTimeout(_persistTimer); } catch (e) {}
      _persistTimer = null;
    }
    const now = nowIso();
    for (const job of _jobs.values()) {
      if (job.status === "running" || job.status === "queued") {
        job.status = "paused";
        job.finishedAt = null;
        job.updatedAt = now;
        job.summary = "上次退出时任务尚未完成，已暂停；请手动点击继续恢复剩余条目";
      }
      for (const rec of job.items || []) {
        if (rec.status === "running") {
          rec.status = "pending";
          rec.updatedAt = now;
        }
      }
      for (const g of job.verificationGroups || []) {
        if (g.status === "verifying") g.status = "pending";
      }
      recomputeProgress(job);
    }

    const snapshotText = JSON.stringify(buildSnapshotObject(), null, 2);
    _shuttingDown = true;
    for (const sig of _signals.values()) {
      sig.aborted = true;
      sig.paused = false;
      sig.skipPending = true;
    }
    _listeners.clear();
    _shutdownPersistPromise = writeSnapshotString(snapshotText, { force: true });
    return _shutdownPersistPromise;
  }

  return {
    startDownloadJob,
    relayVerifyHost,
    pauseJob,
    resumeJob,
    cancelJob,
    retryFailedItems,
    retryFailedJob: retryFailedItems,
    retryFailed: retryFailedItems,
    skipPendingItems,
    skipPendingJob: skipPendingItems,
    clearFinishedJobs,
    clearFinished: clearFinishedJobs,
    getJob,
    listJobs,
    subscribe,
    abortAll,
    shutdown,
    init,
    loadPersistedJobs,
    persistJobsSnapshot,
    flushPersistence
  };
})();
