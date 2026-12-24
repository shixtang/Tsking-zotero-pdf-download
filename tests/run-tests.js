"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const http = require("http");
const crypto = require("crypto");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const PLUGIN_DIR = path.join(ROOT, "zotero-pdf-downloader");

function makeSamplePdfBuffer() {
  const pad = "% " + "0123456789abcdef".repeat(4) + "\n";
  return Buffer.from(
    "%PDF-1.4\n" +
      pad.repeat(80) +
      "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n" +
      "2 0 obj<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>endobj\n" +
      "3 0 obj<< /Type /Page /Parent 2 0 R >>endobj\n" +
      "4 0 obj<< /Type /Page /Parent 2 0 R >>endobj\n" +
      "trailer<< /Root 1 0 R >>\n%%EOF\n"
  );
}

function createMockZoteroSandbox() {
  let nextId = 100;
  const prefsStore = new Map([
    ["concurrency", 2],
    ["skipExisting", true],
    ["supplementaryEnabled", false],
    ["supplementaryMaxMB", 20],
    ["retry", 0],
    ["timeout", 15000],
    ["delayBetweenRequests", 0],
    ["userAgent", ""],
    ["publishers", "{}"],
    ["debug", false],
    ["elsevierApiKey", ""],
    ["elsevierInstToken", ""],
    ["wileyTdmToken", ""],
    ["elsevierAction", "xml"],
    ["interactiveViewer", true],
    ["interactiveViewerTimeout", 30000],
    ["oaFallback", false],
    ["fetchMetadata", false],
    ["renamePdf", false],
    ["renamePdfTemplate", "{year}-{title}"],
    ["genericResolver", true],
    ["discoveredPublishers", "{}"],
    ["outputDirEnabled", false],
    ["outputDirPath", ""],
    ["localApiEnabled", true],
    ["localApiToken", ""],
    ["aiApiBaseUrl", "http://127.0.0.1:9999/v1"],
    ["aiApiKey", "test-key"],
    ["aiModel", "test-model"],
    ["aiConfirmWrites", true],
    ["aiSystemPromptExtra", ""]
  ]);

  const files = new Map();
  const collections = new Map();
  const items = new Map();
  let selectedCollection = null;
  let selectedItems = [];
  let viewerOpenCount = 0;
  let viewerSessionVerified = false;
  let mockLlmHandler = null;
  const samplePdf = makeSamplePdfBuffer();

  class MockCollection {
    constructor(data = {}) {
      this.id = data.id || nextId++;
      this.key = data.key || ("COL" + this.id);
      this.libraryID = data.libraryID || 1;
      this.name = data.name || "";
      this.parentID = data.parentID || null;
      this.deleted = false;
    }
    getChildItems() {
      const out = [];
      for (const it of items.values()) {
        if (!it.deleted && it._collections.has(this.id)) out.push(it);
      }
      return out;
    }
    getChildCollections() {
      const out = [];
      for (const c of collections.values()) {
        if (!c.deleted && c.parentID === this.id) out.push(c);
      }
      return out;
    }
    async saveTx() {
      collections.set(this.id, this);
    }
    async eraseTx() {
      this.deleted = true;
      collections.delete(this.id);
    }
  }

  class MockItem {
    constructor(itemType = "journalArticle") {
      this.id = nextId++;
      this.key = "ITM" + this.id;
      this.libraryID = 1;
      this.itemType = itemType;
      this.deleted = false;
      this._fields = {};
      this._creators = [];
      this._tags = new Set();
      this._collections = new Set();
      this._attachments = [];
      this._isAttachment = itemType === "attachment";
      this._filePath = "";
      this.attachmentContentType = "";
    }
    isRegularItem() {
      return !this._isAttachment && !this.deleted;
    }
    isAttachment() {
      return this._isAttachment;
    }
    getField(f) {
      return this._fields[f] || "";
    }
    setField(f, v) {
      this._fields[f] = String(v ?? "");
    }
    getCreators() {
      return [...this._creators];
    }
    setCreators(c) {
      this._creators = [...(c || [])];
    }
    getTags() {
      return Array.from(this._tags).map((tag) => ({ tag }));
    }
    addTag(t) {
      this._tags.add(String(t));
    }
    removeTag(t) {
      this._tags.delete(String(t));
    }
    getCollections() {
      return Array.from(this._collections);
    }
    addToCollection(colId) {
      this._collections.add(colId);
    }
    removeFromCollection(colId) {
      this._collections.delete(colId);
    }
    getAttachments() {
      return [...this._attachments];
    }
    async getFilePathAsync() {
      return this._filePath || null;
    }
    async saveTx() {
      items.set(this.id, this);
    }
  }

  // Seed initial collection & items
  const rootCol = new MockCollection({ id: 1, key: "COL_MOF", name: "MOF-Separation" });
  collections.set(rootCol.id, rootCol);
  selectedCollection = rootCol;

  function addPaper({ title, doi, year = "2025", hasPdf = false }) {
    const it = new MockItem("journalArticle");
    it.setField("title", title);
    if (doi) it.setField("DOI", doi);
    it.setField("date", year);
    it.addToCollection(rootCol.id);
    items.set(it.id, it);
    if (hasPdf) {
      const att = new MockItem("attachment");
      att.attachmentContentType = "application/pdf";
      att.setField("title", title + ".pdf");
      att._filePath = `/tmp/${it.key}.pdf`;
      files.set(att._filePath, samplePdf);
      items.set(att.id, att);
      it._attachments.push(att.id);
    }
    return it;
  }

  const pExisting = addPaper({ title: "Already Has PDF", doi: "10.1007/s12345-025-0001", hasPdf: true });
  const pSpringer = addPaper({ title: "Springer Open Direct", doi: "10.1007/s12345-025-0002", hasPdf: false });
  const pAcs1 = addPaper({ title: "ACS Blocked 1", doi: "10.1021/jacs.5b00001", hasPdf: false });
  const pAcs2 = addPaper({ title: "ACS Blocked 2", doi: "10.1021/jacs.5b00002", hasPdf: false });
  const pAcs3 = addPaper({ title: "ACS Blocked 3", doi: "10.1021/jacs.5b00003", hasPdf: false });
  const pNoDoi = addPaper({ title: "Paper Without DOI", doi: "", hasPdf: false });

  const Zotero = {
    version: "8.0.0",
    debug() {},
    logError() {},
    Libraries: { userLibraryID: 1 },
    DataDirectory: { dir: "/tmp/zotero-data" },
    getTempDirectory() {
      return { path: "/tmp" };
    },
    getActiveZoteroPane() {
      return {
        getSelectedCollection: () => selectedCollection,
        getSelectedItems: () => selectedItems
      };
    },
    getMainWindow() {
      return {
        Zotero,
        openDialog() {
          return { closed: false, focus() {}, close() {}, addEventListener() {} };
        }
      };
    },
    Prefs: {
      get(key) {
        const k = key.startsWith("instpdf.") ? key.slice("instpdf.".length) : key;
        return prefsStore.get(k);
      },
      set(key, val) {
        const k = key.startsWith("instpdf.") ? key.slice("instpdf.".length) : key;
        prefsStore.set(k, val);
      },
      clear(key) {
        const k = key.startsWith("instpdf.") ? key.slice("instpdf.".length) : key;
        prefsStore.delete(k);
      }
    },
    Collection: MockCollection,
    Item: MockItem,
    Collections: {
      get(id) {
        return collections.get(id) || null;
      },
      getByLibrary(libID) {
        return Array.from(collections.values()).filter((c) => !c.deleted && c.libraryID === libID);
      },
      getByLibraryAndKey(libID, key) {
        return Array.from(collections.values()).find((c) => !c.deleted && c.libraryID === libID && c.key === key) || null;
      }
    },
    Items: {
      get(id) {
        return items.get(id) || null;
      },
      async getAsync(id) {
        return items.get(id) || null;
      },
      getByLibraryAndKey(libID, key) {
        return Array.from(items.values()).find((it) => !it.deleted && it.libraryID === libID && it.key === key) || null;
      },
      async getByLibraryAndKeyAsync(libID, key) {
        return Array.from(items.values()).find((it) => !it.deleted && it.libraryID === libID && it.key === key) || null;
      },
      async getAll(libID) {
        return Array.from(items.values()).filter((it) => !it.deleted && it.libraryID === libID);
      }
    },
    Attachments: {
      async importFromFile({ file, parentItemID, title }) {
        const parent = items.get(parentItemID);
        const att = new MockItem("attachment");
        const lower = String(file || "").toLowerCase();
        if (lower.endsWith(".pdf")) att.attachmentContentType = "application/pdf";
        else if (lower.endsWith(".zip") || lower.endsWith(".xlsx") || lower.endsWith(".docx")) att.attachmentContentType = "application/zip";
        else if (lower.endsWith(".cif") || lower.endsWith(".csv")) att.attachmentContentType = "text/plain";
        else att.attachmentContentType = "application/octet-stream";
        att.setField("title", title || path.basename(file));
        att._filePath = file;
        items.set(att.id, att);
        if (parent) parent._attachments.push(att.id);
        return att;
      }
    },
    VersionHeader: {
      registerPlainUAHost() {}
    },
    Server: {
      Endpoints: {}
    },
    HTTP: {
      async download(url, filePath) {
        if (url.includes("link.springer.com")) {
          files.set(filePath, samplePdf);
          return;
        }
        if (url.includes("pubs.acs.org")) {
          if (viewerSessionVerified) {
            files.set(filePath, samplePdf);
            return;
          }
          const err = new Error("HTTP 403 Forbidden");
          err.status = 403;
          throw err;
        }
        const err = new Error("HTTP 404");
        err.status = 404;
        throw err;
      },
      async request(method, url, options = {}) {
        if (url.includes("127.0.0.1:9999/v1/chat/completions") && mockLlmHandler) {
          return mockLlmHandler(JSON.parse(options.body || "{}"));
        }
        if (url.includes("api.crossref.org/works/")) {
          const doi = decodeURIComponent(url.split("/works/")[1]);
          return {
            status: 200,
            responseText: JSON.stringify({
              message: {
                title: ["CrossRef Title for " + doi],
                author: [{ given: "Alice", family: "Smith" }],
                published: { "date-parts": [[2025]] },
                "container-title": ["Journal of Testing"]
              }
            })
          };
        }
        if (url.includes("api.openalex.org/works")) {
          return {
            status: 200,
            responseText: JSON.stringify({
              meta: { count: 2 },
              results: [
                {
                  display_name: "ML for MOF C2H4/C2H6 Separation",
                  publication_year: 2025,
                  cited_by_count: 88,
                  doi: "https://doi.org/10.1021/jacs.5b99999",
                  open_access: { is_oa: true, oa_url: "https://example.org/oa.pdf" },
                  primary_location: { source: { display_name: "JACS" } },
                  authorships: [{ author: { display_name: "Jane Doe" } }],
                  abstract_inverted_index: { MOF: [0], separation: [1], study: [2] }
                }
              ]
            })
          };
        }
        if (url.includes("pubs.acs.org") || url.includes("doi.org/10.1021/")) {
          if (viewerSessionVerified) {
            if (options.responseType === "arraybuffer") {
              const ab = samplePdf.buffer.slice(samplePdf.byteOffset, samplePdf.byteOffset + samplePdf.byteLength);
              return { status: 200, response: ab, getResponseHeader: () => "application/pdf" };
            }
            const m = url.match(/10\.1021\/[^\s?#]+/);
            const doiPart = m ? m[0] : "10.1021/jacs.5b00001";
            const finalArticleUrl = `https://pubs.acs.org/doi/${doiPart}`;
            return {
              status: 200,
              responseURL: finalArticleUrl,
              responseText: `<html><head><title>ACS Paper</title><meta name="citation_pdf_url" content="https://pubs.acs.org/doi/pdf/${doiPart}"/><meta name="citation_title" content="ACS Paper"/></head><body>${"<p>Full article content paragraph for ACS publication testing.</p>".repeat(12)}</body></html>`,
              getResponseHeader: () => "text/html"
            };
          }
          return {
            status: 403,
            responseURL: url,
            responseText: "<title>Just a moment...</title>",
            getResponseHeader: () => "challenge"
          };
        }
        if (url.includes("link.springer.com")) {
          return { status: 200, responseText: "", getResponseHeader: () => "application/pdf" };
        }
        return { status: 404, responseText: "", getResponseHeader: () => "" };
      }
    },
    openInViewer(startUrl) {
      viewerOpenCount++;
      viewerSessionVerified = true;
      const m = String(startUrl).match(/10\.1021\/[^\s?#]+/);
      const doiPart = m ? m[0] : "10.1021/jacs.5b00001";
      const landedUrl = `https://pubs.acs.org/doi/${doiPart}`;
      const pdfUrl = `https://pubs.acs.org/doi/pdf/${doiPart}`;
      const fakeBrowser = {
        currentURI: { spec: landedUrl },
        contentDocument: {
          readyState: "complete",
          title: "ACS Article",
          documentElement: {
            outerHTML: `<html><head><title>ACS Paper</title><meta name="citation_pdf_url" content="${pdfUrl}"/><meta name="citation_title" content="ACS Paper"/></head><body>${"<p>Full article content paragraph for ACS publication testing.</p>".repeat(12)}</body></html>`
          }
        }
      };
      const fakeWin = {
        closed: false,
        location: { href: "chrome://zotero/content/basicViewer.xhtml" },
        document: {
          readyState: "complete",
          querySelector: (sel) => (sel === "browser" ? fakeBrowser : null),
          getElementsByTagName: (tag) => (tag === "browser" ? [fakeBrowser] : [])
        },
        addEventListener() {},
        removeEventListener() {},
        close() {
          this.closed = true;
        }
      };
      return fakeWin;
    }
  };

  const IOUtils = {
    async write(p, uint8) {
      files.set(p, Buffer.from(uint8));
    },
    async writeUTF8(p, text) {
      files.set(p, Buffer.from(String(text), "utf8"));
    },
    async read(p, opts) {
      const buf = files.get(p);
      if (!buf) throw new Error("ENOENT: " + p);
      const start = opts && opts.offset ? opts.offset : 0;
      const end = opts && opts.maxBytes ? start + opts.maxBytes : buf.length;
      return new Uint8Array(buf.slice(start, end));
    },
    async readUTF8(p) {
      const buf = files.get(p);
      if (!buf) throw new Error("ENOENT: " + p);
      return buf.toString("utf8");
    },
    async stat(p) {
      const buf = files.get(p);
      if (!buf) throw new Error("ENOENT: " + p);
      return { size: buf.length };
    },
    async exists(p) {
      return files.has(p);
    },
    async remove(p) {
      files.delete(p);
    },
    async makeDirectory() {}
  };

  const PathUtils = {
    join(...parts) {
      return parts.join("/");
    }
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    AbortController,
    Map,
    Set,
    WeakSet,
    WeakMap,
    Promise,
    Date,
    Math,
    JSON,
    RegExp,
    Error,
    crypto: crypto.webcrypto,
    Zotero,
    IOUtils,
    PathUtils,
    Services: {
      prefs: { getPrefType: () => 0 },
      wm: { addListener() {}, removeListener() {}, getMostRecentWindow: () => Zotero.getMainWindow() },
      prompt: {
        prompt() {
          throw new Error("Modal prompt must NOT be called in relay/headless mode!");
        }
      }
    },
    Components: { classes: {}, interfaces: {}, utils: {} },
    INSTPDF_VERSION: "1.4.0"
  };
  sandbox._globalThis = sandbox;
  vm.createContext(sandbox);

  const loadOrder = [
    "chrome/content/scripts/core/utils.js",
    "chrome/content/scripts/core/prefs-manager.js",
    "chrome/content/scripts/core/xml-to-md.js",
    "chrome/content/scripts/core/supplementary.js",
    "chrome/content/scripts/core/institutional-pdf.js",
    "chrome/content/scripts/core/library-ops.js",
    "chrome/content/scripts/core/job-manager.js",
    "chrome/content/scripts/core/ai-agent.js",
    "chrome/content/scripts/core/local-api.js",
    "chrome/content/scripts/core/menu.js"
  ];

  for (const rel of loadOrder) {
    const code = fs.readFileSync(path.join(PLUGIN_DIR, rel), "utf8");
    vm.runInContext(code, sandbox, { filename: rel });
  }

  Zotero.InstPDF = {
    Utils: sandbox.InstPDF_Utils,
    Prefs: sandbox.InstPDF_Prefs,
    XmlToMd: sandbox.InstPDF_XmlToMd,
    Supplementary: sandbox.InstPDF_Supplementary,
    Core: sandbox.InstPDF_Core,
    LibraryOps: sandbox.InstPDF_LibraryOps,
    JobManager: sandbox.InstPDF_JobManager,
    AIAgent: sandbox.InstPDF_AIAgent,
    LocalAPI: sandbox.InstPDF_LocalAPI,
    Menu: sandbox.InstPDF_Menu
  };

  return {
    sandbox,
    Zotero,
    rootCol,
    files,
    samplePdf,
    collections,
    items,
    seeded: { pExisting, pSpringer, pAcs1, pAcs2, pAcs3, pNoDoi },
    getViewerOpenCount: () => viewerOpenCount,
    resetViewerTestState: () => {
      viewerOpenCount = 0;
      viewerSessionVerified = false;
      sandbox.InstPDF_Core.resetViewerSessionState();
    },
    setMockLlmHandler: (fn) => {
      mockLlmHandler = fn;
    },
    setSelectedItems: (arr) => {
      selectedItems = arr;
    }
  };
}

function testPreferencePersistence() {
  console.log("Checking clean install, immediate preference writes and profile isolation...");
  const defaults = new Map();
  vm.runInNewContext(fs.readFileSync(path.join(PLUGIN_DIR, "prefs.js"), "utf8"), {
    pref: (key, value) => defaults.set(key.replace(/^extensions\.zotero\./, ""), value)
  });
  const script = fs.readFileSync(path.join(PLUGIN_DIR, "chrome/content/prefs-ui.js"), "utf8");
  const xhtml = fs.readFileSync(path.join(PLUGIN_DIR, "chrome/content/prefs.xhtml"), "utf8");
  function mount(profile) {
    const fields = {}, events = {};
    for (const m of xhtml.matchAll(/<html:(input|select|button|div)\b[^>]*\bid="instpdf-([^"]+)"[^>]*>/g)) {
      const attr = k => m[0].match(new RegExp(k + '="([^"]*)"'))?.[1] || "";
      const handlers = {};
      fields["instpdf-" + m[2]] = {
        localName: m[1], type: attr("type"), defaultValue: attr("value"), value: "", min: attr("min"), max: attr("max"),
        addEventListener: (k, f) => (handlers[k] ??= []).push(f),
        fire: k => (handlers[k] || []).forEach(f => f())
      };
    }
    const document = { getElementById: id => fields[id], addEventListener() {} };
    const window = { addEventListener: (k, f) => events[k] = f, setTimeout: () => 1, clearTimeout() {} };
    const Zotero = { Prefs: { get: k => profile.get(k) ?? defaults.get(k), set: (k,v) => profile.set(k,v) } };
    vm.runInNewContext(script, { window, document, Zotero });
    return { field: name => fields["instpdf-" + name], close: () => events.pagehide() };
  }
  const profile = new Map();
  const pane = mount(profile);
  assert.strictEqual(Number(pane.field("concurrency").value), 5);
  const values = {"ai-api-key":"test-only-key","elsevier-key":"publisher-test","elsevier-insttoken":"institution-test",
    "wiley-tdm-token":"wiley-test","ai-base-url":"https://example.invalid/v1","ai-model":"test-model",
    "local-api-token":"local-test","output-dir-path":"D:/test","supplementary-max-mb":"15","concurrency":"3","retry":"0"};
  for (const [name,value] of Object.entries(values)) {
    const el = pane.field(name);
    el.value = value;
    el.fire("input");
  }
  pane.field("supplementary-enabled").checked = true;
  pane.field("supplementary-enabled").fire("change");
  pane.field("ai-api-key").value = ""; // Simulate a stale, untouched control.
  pane.field("concurrency").fire("change");
  assert.strictEqual(profile.get("instpdf.aiApiKey"), values["ai-api-key"]);
  pane.close();
  const reopened = mount(profile);
  for (const [name,value] of Object.entries(values)) assert.strictEqual(String(reopened.field(name).value), value, name);
  assert(reopened.field("supplementary-enabled").checked);
  const clean = mount(new Map());
  for (const name of ["ai-api-key","elsevier-key","elsevier-insttoken","wiley-tdm-token","local-api-token","output-dir-path"]) {
    assert.strictEqual(clean.field(name).value, "", name);
  }
  assert.strictEqual(clean.field("ai-base-url").value, "https://api.openai.com/v1");
  assert.strictEqual(clean.field("ai-model").value, "gpt-4o-mini");
}

async function runTests() {
  testPreferencePersistence();
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero, rootCol, seeded } = env;
  const { InstPDF_LibraryOps, InstPDF_JobManager, InstPDF_AIAgent, InstPDF_LocalAPI, InstPDF_Menu } = sandbox;

  // 1. Collection listing & audit
  console.log("1) Testing InstPDF_LibraryOps listCollections & auditCollection...");
  const cols = InstPDF_LibraryOps.listCollections();
  assert.strictEqual(cols.ok, true);
  assert.strictEqual(cols.totalCollections, 1);
  assert.strictEqual(cols.flat[0].key, "COL_MOF");

  const audit = await InstPDF_LibraryOps.auditCollection({ collectionName: "MOF-Separation" });
  assert.strictEqual(audit.ok, true);
  assert.strictEqual(audit.summary.totalItems, 6);
  assert.strictEqual(audit.summary.hasTargetAttachment, 1);
  assert.strictEqual(audit.summary.missingTargetAttachment, 5);
  assert.strictEqual(audit.summary.missingDoi, 1);
  assert.strictEqual(audit.publisherBreakdown.ACS.missing, 3);

  // 2. DOI extraction, RIS parsing, Import + Dedup + Organize + Undo
  console.log("2) Testing DOI/RIS import, organize dryRun, and undo...");
  const dois = InstPDF_LibraryOps.extractDoisFromText("See https://doi.org/10.1021/jacs.5b00001, and 10.1038/s41586-025-11111.");
  assert.deepStrictEqual(Array.from(dois), ["10.1021/jacs.5b00001", "10.1038/s41586-025-11111"]);

  const sampleRisPath = path.join(ROOT, "test", "silicate_new_papers.ris");
  if (fs.existsSync(sampleRisPath)) {
    const risRecords = InstPDF_LibraryOps.parseRisText(fs.readFileSync(sampleRisPath, "utf8"));
    assert(risRecords.length > 0, "Should parse real RIS file");
  }

  const impDry = await InstPDF_LibraryOps.importDois({
    dois: ["10.1021/jacs.5b00001", "10.1038/s41586-025-11111"],
    collectionKey: "COL_MOF",
    dryRun: true
  });
  assert.strictEqual(impDry.ok, true);
  assert.strictEqual(impDry.dryRun, true);
  assert.strictEqual(impDry.willCreate, 1);
  assert.strictEqual(impDry.duplicates, 1);

  const impReal = await InstPDF_LibraryOps.importDois({
    dois: ["10.1021/jacs.5b00001", "10.1038/s41586-025-11111"],
    collectionKey: "COL_MOF"
  });
  assert.strictEqual(impReal.ok, true);
  assert.strictEqual(impReal.createdCount, 1);
  assert(impReal.undoId);

  const undoImp = await InstPDF_LibraryOps.undoLastAction({ undoId: impReal.undoId });
  assert.strictEqual(undoImp.ok, true);

  const orgRes = await InstPDF_LibraryOps.organizeItems({
    itemKeys: [seeded.pAcs1.key, seeded.pAcs2.key],
    collectionKey: "COL_MOF",
    action: "add_tags",
    tags: ["priority"]
  });
  assert.strictEqual(orgRes.ok, true);
  assert.strictEqual(orgRes.affectedCount, 2);
  assert(seeded.pAcs1.getTags().some((t) => t.tag === "priority"));

  const undoTag = await InstPDF_LibraryOps.undoLastAction({ count: 1 });
  assert.strictEqual(undoTag.ok, true);
  assert(!seeded.pAcs1.getTags().some((t) => t.tag === "priority"));

  // 3. Headless Relay Batch Download + One-Click Relay Verification + Same-Domain Cookie Reuse
  console.log("3) Testing JobManager relay batch download & one-click relay verification...");
  env.resetViewerTestState();
  const jobStart = await InstPDF_JobManager.startDownloadJob({
    itemKeys: [seeded.pSpringer.key, seeded.pAcs1.key, seeded.pAcs2.key, seeded.pAcs3.key],
    mode: "pdf",
    interactiveMode: "relay",
    tagOnVerification: "need-verify",
    silentProgress: true
  });
  assert.strictEqual(jobStart.ok, true);

  // Wait for async job completion
  let jobState = null;
  for (let i = 0; i < 60; i++) {
    jobState = InstPDF_JobManager.getJob(jobStart.jobId);
    if (jobState && !["queued", "running"].includes(jobState.status)) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.strictEqual(jobState.status, "awaiting_verification", "Job should await one-click relay verification");
  assert.strictEqual(env.getViewerOpenCount(), 0, "Viewer MUST NOT open mid-batch in relay mode");
  assert.strictEqual(jobState.progress.success, 1, "Springer should succeed immediately");
  assert.strictEqual(jobState.progress.needsVerification, 3, "3 ACS items should be deferred to verificationGroups");
  assert.strictEqual(jobState.verificationGroups.length, 1);
  assert.strictEqual(jobState.verificationGroups[0].host, "pubs.acs.org");
  assert(seeded.pAcs1.getTags().some((t) => t.tag === "need-verify"), "Post-action tagOnVerification should apply");

  // Trigger ONE-CLICK RELAY VERIFY on pubs.acs.org!
  const relayRes = await InstPDF_JobManager.relayVerifyHost(jobStart.jobId, "pubs.acs.org");
  assert.strictEqual(relayRes.ok, true);
  assert.strictEqual(relayRes.verifiedFirstItem, true);
  assert.strictEqual(relayRes.succeededCount, 3, "All 3 ACS papers should complete (1 viewer + 2 silent cookie reuse)");
  assert.strictEqual(relayRes.remainingCount, 0);
  assert.strictEqual(env.getViewerOpenCount(), 1, "Viewer should open ONLY ONCE for all 3 ACS items!");
  assert.strictEqual(relayRes.job.status, "completed");
  assert.strictEqual(relayRes.job.progress.success, 4);

  // 4. AI Agent slash commands & OpenAI tool-calling confirmation card loop
  console.log("4) Testing InstPDF_AIAgent slash commands & LLM confirmation gate...");
  const s = InstPDF_AIAgent.createSession({ mode: "collection", collectionKey: "COL_MOF", collectionName: "MOF-Separation" });
  const slashAudit = await InstPDF_AIAgent.sendMessage(s.id, "/audit");
  assert(slashAudit.reply.includes("MOF-Separation"));

  const slashSearch = await InstPDF_AIAgent.sendMessage(s.id, "/search MOF ethylene");
  assert.strictEqual(slashSearch.scholarlyCandidates.length, 1);

  let llmCallCount = 0;
  env.setMockLlmHandler((req) => {
    llmCallCount++;
    if (llmCallCount === 1) {
      return {
        status: 200,
        responseText: JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "call_1", type: "function", function: { name: "list_collections", arguments: "{}" } }
                ]
              }
            }
          ]
        })
      };
    }
    if (llmCallCount === 2) {
      return {
        status: 200,
        responseText: JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "我准备新建一个子集合，请确认。",
                tool_calls: [
                  {
                    id: "call_2",
                    type: "function",
                    function: { name: "create_collection", arguments: JSON.stringify({ name: "待人工核查", parentKey: "COL_MOF" }) }
                  }
                ]
              }
            }
          ]
        })
      };
    }
    return {
      status: 200,
      responseText: JSON.stringify({
        choices: [{ message: { role: "assistant", content: "已为你创建子集合「待人工核查」。" } }]
      })
    };
  });

  const turn1 = await InstPDF_AIAgent.sendMessage(s.id, "帮我在当前集合下建一个待人工核查子集合");
  assert(turn1.pendingApproval, "Write tool must pause with a confirmation card");
  assert.strictEqual(turn1.pendingApproval.toolName, "create_collection");

  const turn2 = await InstPDF_AIAgent.approvePendingAction(s.id, turn1.pendingApproval.id);
  assert.strictEqual(turn2.ok, true);
  assert(turn2.reply.includes("待人工核查"));
  assert.strictEqual(InstPDF_LibraryOps.findCollection({ collectionName: "待人工核查" }).found, true);

  // 5. Local HTTP Control API & Built-in HTTP MCP + Security Guards
  console.log("5) Testing InstPDF_LocalAPI security guards, REST routes, Zotero 7-10 init.length=1, and /instpdf/mcp...");
  assert.strictEqual(InstPDF_LocalAPI.init(), true);
  const token = InstPDF_LocalAPI.getToken();
  assert(token.length >= 16);

  // Verify Zotero 7–10 server.js 1-arg async contract strictly on every registered route
  for (const [route, Ep] of Object.entries(Zotero.Server.Endpoints)) {
    assert.strictEqual(Ep.prototype.init.length, 1, `${route} must have init.length === 1 for Zotero 7-10 server.js`);
    assert.strictEqual(Ep.prototype.supportedDataTypes, "*", `${route} must allow wildcard supportedDataTypes`);
  }

  async function callEndpoint(route, { method = "GET", headers = {}, searchParams = null, data = "" } = {}) {
    const Ep = Zotero.Server.Endpoints[route];
    assert(Ep, `Endpoint missing: ${route}`);
    const inst = new Ep();
    const [status, contentType, bodyText] = await inst.init({
      method,
      headers,
      searchParams: searchParams || new URLSearchParams(),
      data
    });
    return { status, contentType, body: JSON.parse(bodyText) };
  }

  const health = await callEndpoint("/instpdf/health");
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.body.ok, true);

  const jobBySearchParam = await callEndpoint("/instpdf/jobs", {
    headers: { host: "127.0.0.1:23119", authorization: "Bearer " + token },
    searchParams: new URLSearchParams("id=" + jobStart.jobId)
  });
  assert.strictEqual(jobBySearchParam.status, 200);
  assert.strictEqual(jobBySearchParam.body.job.id, jobStart.jobId);

  const unauth = await callEndpoint("/instpdf/collections", { headers: { host: "127.0.0.1:23119" } });
  assert.strictEqual(unauth.status, 401);

  const badHost = await callEndpoint("/instpdf/collections", {
    headers: { host: "evil.example.com", "x-instpdf-token": token }
  });
  assert.strictEqual(badHost.status, 403);

  const badOrigin = await callEndpoint("/instpdf/collections", {
    headers: { host: "127.0.0.1:23119", origin: "https://evil.example.com", "x-instpdf-token": token }
  });
  assert.strictEqual(badOrigin.status, 403);

  const authedCols = await callEndpoint("/instpdf/collections", {
    headers: { host: "127.0.0.1:23119", authorization: "Bearer " + token }
  });
  assert.strictEqual(authedCols.status, 200);
  assert.strictEqual(authedCols.body.ok, true);

  const mcpList = await callEndpoint("/instpdf/mcp", {
    method: "POST",
    headers: { host: "127.0.0.1:23119", authorization: "Bearer " + token },
    data: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  });
  assert.strictEqual(mcpList.status, 200);
  assert.strictEqual(mcpList.body.result.tools.length, 13);

  const mcpCall = await callEndpoint("/instpdf/mcp", {
    method: "POST",
    headers: { host: "127.0.0.1:23119", authorization: "Bearer " + token },
    data: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "zotero_list_collections", arguments: {} }
    })
  });
  assert.strictEqual(mcpCall.status, 200);
  assert.strictEqual(mcpCall.body.result.isError, false);

  // 6. Live Stdio MCP Server end-to-end test against real local HTTP bridge
  console.log("6) Testing mcp-server/index.js stdio JSON-RPC end-to-end...");
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const route = u.pathname;
    const Ep = Zotero.Server.Endpoints[route];
    if (!Ep) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
      return;
    }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const inst = new Ep();
    const [status, ct, text] = await inst.init({
      method: req.method,
      headers: req.headers,
      searchParams: u.searchParams,
      data: rawBody
    });
    res.writeHead(status, { "Content-Type": ct });
    res.end(text);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const mcpResponses = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, "mcp-server", "index.js")], {
        env: {
          ...process.env,
          INSTPDF_API_URL: `http://127.0.0.1:${port}/instpdf`,
          INSTPDF_TOKEN: token
        },
        stdio: ["pipe", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) return reject(new Error(`MCP server exited ${code}: ${stderr}`));
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
        resolve(lines);
      });

      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "zotero_list_collections", arguments: {} }
        }) + "\n"
      );
      child.stdin.end();
    });

    assert.strictEqual(mcpResponses.length, 3);
    assert.strictEqual(mcpResponses[0].result.serverInfo.name, "tsking-zotero-pdf-download");
    assert.strictEqual(mcpResponses[1].result.tools.length, 13);
    const parsedToolOut = JSON.parse(mcpResponses[2].result.content[0].text);
    assert.strictEqual(parsedToolOut.ok, true);
    assert(parsedToolOut.totalCollections >= 2);
  } finally {
    server.close();
  }

  // 7. Menu context resolution check (selected items inside collection should open items mode)
  console.log("7) Testing InstPDF_Menu context & teardown...");
  env.setSelectedItems([seeded.pAcs1]);
  const openedWin = InstPDF_Menu.openAIPanel({ items: [seeded.pAcs1] });
  assert(openedWin, "openAIPanel should open dialog");
  InstPDF_Menu.closeAIPanel();
  InstPDF_LocalAPI.destroy();
  assert.strictEqual(Object.keys(Zotero.Server.Endpoints).length, 0, "destroy() must unregister all routes");

  console.log("\nALL TESTS PASSED!");
}

if (require.main === module) {
  runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
  });
}

module.exports = { createMockZoteroSandbox, makeSamplePdfBuffer };
