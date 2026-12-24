"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockZoteroSandbox } = require("./run-tests.js");

const ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR = path.join(ROOT, "zotero-pdf-downloader");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 4000, interval = 10, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function addCollection(env, data) {
  const col = new env.Zotero.Collection(data);
  env.collections.set(col.id, col);
  return col;
}

function addPaper(env, { title, doi, libraryID = 1, collections = [], hasPdf = false }) {
  const item = new env.Zotero.Item("journalArticle");
  item.libraryID = libraryID;
  item.setField("title", title || "Untitled");
  if (doi) item.setField("DOI", doi);
  item.setField("date", "2025");
  for (const col of collections) item.addToCollection(col.id);
  env.items.set(item.id, item);
  if (hasPdf) {
    const att = new env.Zotero.Item("attachment");
    att.libraryID = libraryID;
    att.attachmentContentType = "application/pdf";
    att.setField("title", (title || "Untitled") + ".pdf");
    env.items.set(att.id, att);
    item._attachments.push(att.id);
  }
  return item;
}

function installZotero10Selection(env, initial = {}) {
  const sel = {
    collections: initial.collections ? initial.collections.slice() : [],
    items: initial.items ? initial.items.slice() : []
  };
  const calls = {
    panePlural: 0,
    paneSingular: 0,
    viewPlural: 0,
    viewSingular: 0
  };
  const pane = {
    getSelectedCollections() {
      calls.panePlural++;
      return sel.collections.slice();
    },
    getSelectedCollection() {
      calls.paneSingular++;
      throw new Error("getSelectedCollection() was removed in Zotero 10");
    },
    getSelectedItems() {
      return sel.items.slice();
    },
    collectionsView: {
      getSelectedCollections() {
        calls.viewPlural++;
        return sel.collections.slice();
      },
      getSelectedCollection() {
        calls.viewSingular++;
        throw new Error("getSelectedCollection() was removed in Zotero 10");
      }
    }
  };
  env.Zotero.version = "10.0.0";
  env.Zotero.getActiveZoteroPane = () => pane;
  env.Zotero.getMainWindow = () => ({ Zotero: env.Zotero, ZoteroPane: pane });
  return {
    sel,
    calls,
    pane,
    setCollections(list) {
      sel.collections = (list || []).slice();
    },
    setItems(list) {
      sel.items = (list || []).slice();
    }
  };
}

function makeFakeElement(tag, id) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    id: id || "",
    className: "",
    textContent: "",
    value: "",
    disabled: false,
    title: "",
    type: "",
    scrollTop: 0,
    scrollHeight: 0,
    style: {},
    children: [],
    listeners: Object.create(null),
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
      }
    },
    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((x) => x !== fn);
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    insertBefore(child) {
      this.children.unshift(child);
      return child;
    },
    remove() {},
    focus() {},
    click() {
      for (const fn of this.listeners.click || []) fn({ preventDefault() {} });
    },
    getAttribute(name) {
      return this.attrs && this.attrs[name] !== undefined ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      if (!this.attrs) this.attrs = {};
      this.attrs[name] = String(value);
    }
  };
  return el;
}

function loadPanel(env, { args = [], setupElements = null } = {}) {
  const ids = [
    "ai-context-pill",
    "ai-scope-counts",
    "ai-model-badge",
    "btn-refresh-context",
    "btn-lock-scope",
    "btn-new-chat",
    "btn-open-download-center",
    "btn-send",
    "chat-input",
    "chat-messages",
    "jobs-dock",
    "slash-menu"
  ];
  const elements = new Map();
  for (const id of ids) elements.set(id, makeFakeElement("div", id));
  const headerActions = makeFakeElement("div", "");
  if (setupElements) setupElements(elements, headerActions);

  const document = {
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      return makeFakeElement(tag);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    querySelector(sel) {
      if (sel === ".ai-header-actions") return headerActions;
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  let nextIntervalId = 1;
  const intervals = new Map();
  const clearedIntervals = [];
  const listeners = Object.create(null);
  const win = {
    arguments: args,
    document,
    opener: null,
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      clearedIntervals.push(id);
      intervals.delete(id);
    },
    setTimeout,
    clearTimeout,
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener() {}
  };

  const ctx = {
    window: win,
    document,
    Zotero: env.Zotero,
    Services: env.sandbox.Services,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Map,
    Set,
    WeakSet,
    WeakMap,
    Date,
    Math,
    JSON,
    RegExp,
    Error,
    Array,
    Object,
    String,
    Number,
    Boolean
  };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(PLUGIN_DIR, "chrome/content/ai-panel.js"), "utf8");
  vm.runInContext(code, ctx, { filename: "ai-panel.js" });

  const panel = win.InstPDF_AIPanel;
  assert(panel, "ai-panel.js should expose InstPDF_AIPanel");
  panel.init();

  return {
    panel,
    win,
    elements,
    headerActions,
    intervals,
    clearedIntervals,
    triggerPoll() {
      for (const rec of Array.from(intervals.values())) rec.fn();
    },
    unload() {
      for (const fn of listeners.unload || []) fn();
    }
  };
}

async function testZotero10PluralSelection() {
  console.log("1) Testing Zotero 10 plural pane selection (singular throws)...");
  const env = createMockZoteroSandbox();
  const colB = addCollection(env, { id: 50, key: "COL_B", name: "Collection B" });
  const z10 = installZotero10Selection(env, { collections: [env.rootCol], items: [] });
  const { InstPDF_Utils, InstPDF_Menu } = env.sandbox;

  const cols = InstPDF_Utils.getSelectedCollections();
  assert.strictEqual(cols.length, 1);
  assert.strictEqual(cols[0].key, "COL_MOF");
  assert.strictEqual(InstPDF_Utils.getSelectedCollection().key, "COL_MOF");
  assert.strictEqual(z10.calls.paneSingular, 0, "Legacy singular must not be called when plural succeeds");
  assert.strictEqual(z10.calls.viewSingular, 0, "collectionsView singular must not be called");

  const ctx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(ctx.mode, "collection");
  assert.strictEqual(ctx.collectionKey, "COL_MOF");
  assert.strictEqual(ctx.libraryID, 1);

  // Multiple collections: no arbitrary first
  z10.setCollections([env.rootCol, colB]);
  assert.strictEqual(InstPDF_Utils.getSelectedCollection(), null, "Multiple collections must not pick first");
  assert.strictEqual(InstPDF_Utils.getSelectedCollections().length, 2);
  const multiCtx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(multiCtx.mode, "collections");
  assert.strictEqual(multiCtx.ambiguous, true);
  assert.strictEqual(multiCtx.collectionKey, "");

  // Menu handles context.collections and context.collection explicitly
  const menuMulti = InstPDF_Menu.resolveContext({ collections: [env.rootCol, colB] });
  assert.strictEqual(menuMulti.mode, "collections");
  assert.strictEqual(menuMulti.ambiguous, true);
  assert.strictEqual(menuMulti.collectionKey, "");
  const menuSingle = InstPDF_Menu.resolveContext({ collection: colB });
  assert.strictEqual(menuSingle.mode, "collection");
  assert.strictEqual(menuSingle.collectionKey, "COL_B");
  const menuItems = InstPDF_Menu.resolveContext({ items: [env.seeded.pAcs1] });
  assert.strictEqual(menuItems.mode, "items");
  assert.deepStrictEqual(Array.from(menuItems.itemKeys), [env.seeded.pAcs1.key]);

  // AIAgent ambiguous prompt choose one (no arbitrary first, no approval)
  const { InstPDF_AIAgent } = env.sandbox;
  const s = InstPDF_AIAgent.createSession(multiCtx);
  const auditRes = await InstPDF_AIAgent.sendMessage(s.id, "/audit", { context: multiCtx });
  assert(auditRes.reply.includes("多个集合"), "Ambiguous /audit should ask user to choose one");
  assert.strictEqual(auditRes.toolEvents.length, 0);
  const dlRes = await InstPDF_AIAgent.sendMessage(s.id, "/download", { context: multiCtx });
  assert(dlRes.reply.includes("多个集合"), "Ambiguous /download should ask user to choose one");
  assert.strictEqual(dlRes.pendingApproval, null, "Ambiguous /download must not create an approval");
}

async function testCollectionsViewAndLegacyFallback() {
  console.log("2) Testing collectionsView plural support and legacy singular fallback...");
  const env = createMockZoteroSandbox();
  const { InstPDF_Utils } = env.sandbox;
  const colB = addCollection(env, { id: 51, key: "COL_VIEW", name: "View Collection" });
  let singularCalls = 0;

  // Pane has no plural; collectionsView plural should be used before legacy singular
  const pane = {
    getSelectedCollection() {
      singularCalls++;
      throw new Error("removed");
    },
    getSelectedItems() {
      return [];
    },
    collectionsView: {
      getSelectedCollections() {
        return [colB];
      }
    }
  };
  env.Zotero.version = "10.0.0";
  env.Zotero.getActiveZoteroPane = () => pane;
  env.Zotero.getMainWindow = () => ({ Zotero: env.Zotero, ZoteroPane: pane });

  const cols = InstPDF_Utils.getSelectedCollections();
  assert.strictEqual(cols.length, 1);
  assert.strictEqual(cols[0].key, "COL_VIEW");
  assert.strictEqual(singularCalls, 0, "collectionsView plural should avoid singular fallback");

  // Plural exists but returns [] -> authoritative empty, do not call singular
  const emptyPane = {
    getSelectedCollections() {
      return [];
    },
    getSelectedCollection() {
      singularCalls++;
      return env.rootCol;
    },
    getSelectedItems() {
      return [];
    }
  };
  env.Zotero.getActiveZoteroPane = () => emptyPane;
  env.Zotero.getMainWindow = () => ({ Zotero: env.Zotero, ZoteroPane: emptyPane });
  assert.deepStrictEqual(Array.from(InstPDF_Utils.getSelectedCollections()), []);
  assert.strictEqual(singularCalls, 0, "Empty plural result must not fall back to singular");

  // Legacy environment: no plural API at all -> singular fallback works
  const legacyEnv = createMockZoteroSandbox();
  legacyEnv.Zotero.version = "8.0.0";
  const legacyCols = legacyEnv.sandbox.InstPDF_Utils.getSelectedCollections();
  assert.strictEqual(legacyCols.length, 1);
  assert.strictEqual(legacyCols[0].key, "COL_MOF");
  assert.strictEqual(legacyEnv.sandbox.InstPDF_Utils.getSelectedCollection().key, "COL_MOF");
}

async function testSwitchCollectionAndItemsPrecedence() {
  console.log("3) Testing collection switch A -> B with stale rows and item vs collection precedence...");
  const env = createMockZoteroSandbox();
  const colB = addCollection(env, { id: 52, key: "COL_B2", name: "Collection B2" });
  const itemB = addPaper(env, { title: "B Paper", doi: "10.1000/b1", collections: [colB], hasPdf: true });
  const z10 = installZotero10Selection(env, {
    collections: [colB],
    // Stale selected rows from collection A (rootCol) while collection B is active
    items: [env.seeded.pAcs1, env.seeded.pSpringer]
  });
  const { InstPDF_Utils } = env.sandbox;

  let ctx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(ctx.mode, "collection", "Collection switch must take precedence over stale selected rows");
  assert.strictEqual(ctx.collectionKey, "COL_B2");
  assert.deepStrictEqual(Array.from(ctx.itemKeys), []);

  // Explicit selected regular item inside B takes precedence
  z10.setItems([itemB]);
  ctx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(ctx.mode, "items");
  assert.deepStrictEqual(Array.from(ctx.itemKeys), [itemB.key]);
  assert.strictEqual(ctx.libraryID, 1);

  // No collection selected -> selected regular items
  z10.setCollections([]);
  z10.setItems([env.seeded.pAcs2]);
  ctx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(ctx.mode, "items");
  assert.deepStrictEqual(Array.from(ctx.itemKeys), [env.seeded.pAcs2.key]);

  // No collection and no items -> library (not arbitrary fallback)
  z10.setItems([]);
  ctx = InstPDF_Utils.buildContextFromSelection();
  assert.strictEqual(ctx.mode, "library");
}

async function testPanelAutoFollowLockUnlockExplicitAndCounts() {
  console.log("4) Testing AI panel auto-follow, lock/unlock, right-click scope, manual refresh, and async counts...");
  const env = createMockZoteroSandbox();
  const colB = addCollection(env, { id: 53, key: "COL_B3", name: "Collection B3" });
  const itemB = addPaper(env, { title: "B3 Paper", doi: "10.1000/b3", collections: [colB], hasPdf: true });
  const z10 = installZotero10Selection(env, { collections: [env.rootCol], items: [] });
  const { InstPDF_Utils, InstPDF_Menu } = env.sandbox;

  const ui = loadPanel(env);
  const { panel, elements, win, clearedIntervals } = ui;

  assert.strictEqual(panel.getContext().mode, "collection");
  assert.strictEqual(panel.getContext().collectionKey, "COL_MOF");

  // Auto-follow via lightweight polling callback
  z10.setCollections([colB]);
  ui.triggerPoll();
  assert.strictEqual(panel.getContext().collectionKey, "COL_B3", "Open panel should auto-follow selection changes");

  // Lock current scope B3
  panel.toggleLock();
  assert.strictEqual(panel.isLocked(), true);
  assert.strictEqual(elements.get("btn-lock-scope").textContent, "取消锁定");
  assert(elements.get("ai-context-pill").textContent.includes("已锁定"));

  // Switch to A while locked: must remain B3
  z10.setCollections([env.rootCol]);
  panel.syncContextFromSelection();
  assert.strictEqual(panel.getContext().collectionKey, "COL_B3", "Locked scope must ignore selection changes");

  // Unlock: immediately follows current selection A
  panel.toggleLock();
  assert.strictEqual(panel.isLocked(), false);
  assert.strictEqual(elements.get("btn-lock-scope").textContent, "锁定范围");
  assert.strictEqual(panel.getContext().collectionKey, "COL_MOF", "Unlock should follow current selection");

  // Explicit right-click scope persists until actual selection change
  const explicitItemsCtx = {
    mode: "items",
    collections: [],
    collectionKey: "",
    collectionName: "",
    itemKeys: [env.seeded.pAcs1.key],
    itemCount: 1,
    libraryID: 1,
    label: "所选 1 篇文献"
  };
  panel.setContext(explicitItemsCtx, {
    explicitScope: true,
    baselineSignature: InstPDF_Utils.getSelectionSignature()
  });
  assert.strictEqual(panel.getContext().mode, "items");
  panel.syncContextFromSelection();
  assert.strictEqual(panel.getContext().mode, "items", "Explicit right-click scope must persist while selection unchanged");
  assert.deepStrictEqual(Array.from(panel.getContext().itemKeys), [env.seeded.pAcs1.key]);

  // Actual selection change releases explicit scope
  z10.setCollections([colB]);
  panel.syncContextFromSelection();
  assert.strictEqual(panel.getContext().mode, "collection");
  assert.strictEqual(panel.getContext().collectionKey, "COL_B3");

  // Manual refresh picks up current selection and recalculates counts
  z10.setCollections([env.rootCol]);
  panel.refreshContext();
  assert.strictEqual(panel.getContext().collectionKey, "COL_MOF");
  const counts = await waitFor(() => {
    const c = panel.getScopeCounts();
    return c && !c.loading && c.total === 6 ? c : null;
  }, { label: "manual refresh counts for MOF collection" });
  assert.strictEqual(counts.total, 6);
  assert.strictEqual(counts.missingPdf, 5);

  // Async counts stale-race protection
  const realHasPDF = InstPDF_Utils.hasPDF;
  InstPDF_Utils.hasPDF = async (item) => {
    await delay(35);
    return realHasPDF(item);
  };
  const ctxA = {
    mode: "collection",
    collectionKey: env.rootCol.key,
    collectionName: env.rootCol.name,
    libraryID: 1
  };
  const ctxB = {
    mode: "collection",
    collectionKey: colB.key,
    collectionName: colB.name,
    libraryID: 1
  };
  panel.setContext(ctxA);
  const stalePromise = panel.refreshScopeCounts(ctxA);
  panel.setContext(ctxB);
  const staleResult = await stalePromise;
  InstPDF_Utils.hasPDF = realHasPDF;
  assert.strictEqual(staleResult, null, "Stale count request must be discarded");
  const countsB = await waitFor(() => {
    const c = panel.getScopeCounts();
    return c && !c.loading && c.signature.includes("COL_B3") && c.total === 1 ? c : null;
  }, { label: "fresh counts for collection B3" });
  assert.strictEqual(countsB.total, 1);
  assert.strictEqual(countsB.missingPdf, 0);

  // Library scope must not scan full library
  let getAllCalls = 0;
  const realGetAll = env.Zotero.Items.getAll;
  env.Zotero.Items.getAll = async (...args) => {
    getAllCalls++;
    return realGetAll.apply(env.Zotero.Items, args);
  };
  const libCtx = { mode: "library", libraryID: 1 };
  panel.setContext(libCtx);
  const libCounts = await panel.refreshScopeCounts(libCtx);
  env.Zotero.Items.getAll = realGetAll;
  assert.strictEqual(getAllCalls, 0, "Library scope counts must not perform a full library scan");
  assert.strictEqual(libCounts.total, null);
  assert(libCounts.note.includes("不自动扫描"));

  // Already-open panel receives explicit right-click context via Menu.openAIPanel
  const openedPanelCalls = [];
  const fakePanelWin = {
    closed: false,
    focus() {},
    InstPDF_AIPanel: {
      setContext(ctx, opts) {
        openedPanelCalls.push({ ctx, opts });
      }
    }
  };
  let openDialogCalls = 0;
  env.Zotero.getMainWindow = () => ({
    Zotero: env.Zotero,
    ZoteroPane: z10.pane,
    openDialog() {
      openDialogCalls++;
      return fakePanelWin;
    }
  });
  InstPDF_Menu.openAIPanel({ collection: colB });
  InstPDF_Menu.openAIPanel({ collection: env.rootCol });
  assert.strictEqual(openDialogCalls, 1, "Existing AI panel should be reused");
  assert(openedPanelCalls.length >= 1);
  assert.strictEqual(openedPanelCalls[openedPanelCalls.length - 1].ctx.collectionKey, "COL_MOF");
  assert.strictEqual(openedPanelCalls[openedPanelCalls.length - 1].opts.explicitScope, true);

  // Unload cleanup stops polling and clears state
  const intervalCountBefore = ui.intervals.size;
  assert(intervalCountBefore >= 1, "Panel should start lightweight polling");
  ui.unload();
  assert.strictEqual(ui.intervals.size, 0, "Polling must be cleaned up on unload");
  assert(clearedIntervals.length >= 1);
  assert.strictEqual(panel.getContext(), null);

  // UI markup checks
  const xhtml = fs.readFileSync(path.join(PLUGIN_DIR, "chrome/content/ai-panel.xhtml"), "utf8");
  for (const needle of ["btn-lock-scope", "锁定范围", "btn-refresh-context", "ai-scope-counts", "btn-open-download-center", "任务中心"]) {
    assert(xhtml.includes(needle), `ai-panel.xhtml should include ${needle}`);
  }
  assert(win && true);
}

async function testAuditDownloadImportGroupScopeAndPendingIsolation() {
  console.log("5) Testing /audit, /download, /import scope + group libraryID + pending approval isolation...");
  const env = createMockZoteroSandbox();
  const { InstPDF_AIAgent, InstPDF_JobManager } = env.sandbox;

  // Stub download execution so no network or file download occurs
  env.sandbox.InstPDF_Core.runBatch = async () => ({
    results: [],
    skippedItems: [],
    verificationGroups: [],
    summary: "stub"
  });

  const groupColA = addCollection(env, { id: 200, key: "GRP_A", name: "Group A", libraryID: 2 });
  const groupColB = addCollection(env, { id: 201, key: "GRP_B", name: "Group B", libraryID: 2 });
  const groupItem1 = addPaper(env, {
    title: "Group Paper 1",
    doi: "10.5555/grp1",
    libraryID: 2,
    collections: [groupColA],
    hasPdf: true
  });
  const groupItem2 = addPaper(env, {
    title: "Group Paper 2",
    doi: "10.5555/grp2",
    libraryID: 2,
    collections: [groupColA],
    hasPdf: false
  });
  const groupBItem = addPaper(env, {
    title: "Group B Paper",
    doi: "10.5555/grpb",
    libraryID: 2,
    collections: [groupColB],
    hasPdf: false
  });

  const groupCtx = {
    mode: "collection",
    collectionKey: "GRP_A",
    collectionName: "Group A",
    collections: [{ id: groupColA.id, key: "GRP_A", name: "Group A", libraryID: 2 }],
    itemKeys: [],
    itemCount: 0,
    libraryID: 2,
    label: "Group A",
    locked: true
  };

  const s1 = InstPDF_AIAgent.createSession(groupCtx);
  const auditRes = await InstPDF_AIAgent.sendMessage(s1.id, "/audit", { context: groupCtx });
  assert(auditRes.reply.includes("Group A"), "Audit should target locked group collection");
  assert(auditRes.reply.includes("总文献数：**2**"), "Audit should count only group collection items");
  assert(!auditRes.reply.includes("MOF-Separation"), "Audit must not fall back to user collection");

  // Explicit name overrides locked collection (within same group library)
  const auditExplicit = await InstPDF_AIAgent.sendMessage(s1.id, "/audit Group B", { context: groupCtx });
  assert(auditExplicit.reply.includes("Group B"), "Explicit collection name should override locked scope");
  assert(auditExplicit.reply.includes("总文献数：**1**"));

  // /download locked collection targets group libraryID and collection key
  const dlRes = await InstPDF_AIAgent.sendMessage(s1.id, "/download --yes", { context: groupCtx });
  assert.strictEqual(dlRes.jobs.length, 1, "Download should start a job");
  const job = dlRes.jobs[0];
  assert.strictEqual(job.params.libraryID, 2, "Job must retain group libraryID");
  assert.strictEqual(job.params.collectionKey, "GRP_A");
  assert.deepStrictEqual(
    Array.from(job.items.map((i) => i.itemKey)).sort(),
    [groupItem1.key, groupItem2.key].sort(),
    "Download should target only locked group collection items"
  );

  // /download locked item scope targets selected items + libraryID
  const itemCtx = {
    mode: "items",
    collections: [],
    collectionKey: "",
    collectionName: "",
    itemKeys: [groupItem2.key],
    itemCount: 1,
    libraryID: 2,
    label: "选中 1 篇文献",
    locked: true
  };
  const s2 = InstPDF_AIAgent.createSession(itemCtx);
  const dlItemRes = await InstPDF_AIAgent.sendMessage(s2.id, "/download --yes", { context: itemCtx });
  assert.strictEqual(dlItemRes.jobs.length, 1);
  assert.strictEqual(dlItemRes.jobs[0].params.libraryID, 2);
  assert.deepStrictEqual(Array.from(dlItemRes.jobs[0].items.map((i) => i.itemKey)), [groupItem2.key]);

  // Explicit collection name overrides locked item scope
  const dlExplicitRes = await InstPDF_AIAgent.sendMessage(s2.id, "/download Group B --yes", { context: itemCtx });
  assert.strictEqual(dlExplicitRes.jobs.length, 1);
  assert.strictEqual(dlExplicitRes.jobs[0].params.collectionKey, "GRP_B");
  assert.deepStrictEqual(Array.from(dlExplicitRes.jobs[0].items.map((i) => i.itemKey)), [groupBItem.key]);

  // /import honors locked group collection scope
  const importRes = await InstPDF_AIAgent.sendMessage(s1.id, "/import 10.5555/newdoi", { context: groupCtx });
  assert(importRes.pendingApproval, "/import should require confirmation by default");
  assert.strictEqual(importRes.pendingApproval.args.collectionKey, "GRP_A");
  assert.strictEqual(importRes.pendingApproval.args.libraryID, 2);
  await InstPDF_AIAgent.rejectPendingAction(s1.id, importRes.pendingApproval.id);

  // Pending approval isolation: change context/selection after approval created
  const userCtxA = {
    mode: "collection",
    collectionKey: env.rootCol.key,
    collectionName: env.rootCol.name,
    collections: [{ id: env.rootCol.id, key: env.rootCol.key, name: env.rootCol.name, libraryID: 1 }],
    itemKeys: [],
    itemCount: 0,
    libraryID: 1,
    label: env.rootCol.name
  };
  const userCtxB = {
    mode: "collection",
    collectionKey: "GRP_A",
    collectionName: "Group A",
    collections: [{ id: groupColA.id, key: "GRP_A", name: "Group A", libraryID: 2 }],
    itemKeys: [],
    itemCount: 0,
    libraryID: 2,
    label: "Group A"
  };
  const s3 = InstPDF_AIAgent.createSession(userCtxA);
  const pendingDl = await InstPDF_AIAgent.sendMessage(s3.id, "/download", { context: userCtxA });
  assert(pendingDl.pendingApproval, "/download should create pending approval when confirmWrites is on");
  const approvalId = pendingDl.pendingApproval.id;
  const approvalArgsSnapshot = JSON.stringify(pendingDl.pendingApproval.args);
  assert.strictEqual(pendingDl.pendingApproval.args.collectionKey, env.rootCol.key);
  assert.strictEqual(pendingDl.pendingApproval.args.libraryID, 1);

  // Context changes to another collection/library while approval is pending
  InstPDF_AIAgent.setSessionContext(s3.id, userCtxB);
  const afterContextChange = InstPDF_AIAgent.getSession(s3.id);
  assert.strictEqual(JSON.stringify(afterContextChange.pendingApproval.args), approvalArgsSnapshot, "Pending approval args must not retarget on context change");

  const approved = await InstPDF_AIAgent.approvePendingAction(s3.id, approvalId);
  assert.strictEqual(approved.ok, true);
  assert.strictEqual(approved.jobs.length, 1, "Approved download should create job with original target");
  const approvedJob = approved.jobs[0];
  assert.strictEqual(approvedJob.params.collectionKey, env.rootCol.key, "Approved job must keep original collection");
  assert.strictEqual(approvedJob.params.libraryID, 1, "Approved job must keep original libraryID");
  assert(!approvedJob.items.some((i) => i.itemKey === groupItem1.key), "Approved job must not include new context group items");
  assert(approvedJob.items.some((i) => i.itemKey === env.seeded.pAcs1.key), "Approved job should include original collection items");

  // Running jobs unaffected by later selection changes
  const runningJobBefore = InstPDF_JobManager.getJob(approvedJob.id);
  assert(runningJobBefore);
  assert.strictEqual(runningJobBefore.params.collectionKey, env.rootCol.key);
}

async function main() {
  await testZotero10PluralSelection();
  await testCollectionsViewAndLegacyFallback();
  await testSwitchCollectionAndItemsPrecedence();
  await testPanelAutoFollowLockUnlockExplicitAndCounts();
  await testAuditDownloadImportGroupScopeAndPendingIsolation();
  console.log("\nALL SELECTION TESTS PASSED!");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("SELECTION TEST FAILED:", err);
    process.exit(1);
  });
}

module.exports = { main };
