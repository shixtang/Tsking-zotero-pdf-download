"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockZoteroSandbox } = require("./run-tests.js");

const ROOT = path.resolve(__dirname, "..");
const JOBS_FILE = "/tmp/zotero-data/instpdf-jobs.json";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 5000, interval = 15, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await delay(interval);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message || lastError})` : ""}`
  );
}

function makeHeaders(obj = {}) {
  const map = new Map(Object.entries(obj).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  return {
    get(name) {
      const v = map.get(String(name).toLowerCase());
      return v === undefined ? null : v;
    }
  };
}

function makePdfOfSize(size) {
  const head = Buffer.from("%PDF-1.4\n");
  const tail = Buffer.from("\n%%EOF\n");
  assert(size >= head.length + tail.length, "Requested PDF size is too small");
  const fill = Buffer.alloc(size - head.length - tail.length, 0x20);
  return Buffer.concat([head, fill, tail]);
}

function makeOoxml(marker) {
  return Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from("[Content_Types].xml", "utf8"),
    Buffer.from(marker, "utf8"),
    Buffer.from("PK\x05\x06", "binary"), Buffer.alloc(18)
  ]);
}

function chunkBuffer(buf, chunkSize) {
  const out = [];
  for (let offset = 0; offset < buf.length; offset += chunkSize) {
    out.push(buf.subarray(offset, Math.min(buf.length, offset + chunkSize)));
  }
  return out;
}

function makeHtmlResponse(html, { url = "", status = 200, contentType = "text/html; charset=utf-8" } = {}) {
  return {
    status,
    url,
    headers: makeHeaders({ "content-type": contentType }),
    async text() {
      return html;
    },
    async arrayBuffer() {
      return new Uint8Array(Buffer.from(html, "utf8")).buffer;
    }
  };
}

function makeRedirectResponse(location) {
  return {
    status: 302,
    url: "",
    headers: makeHeaders({ location }),
    body: {
      async cancel() {}
    },
    async text() {
      return "";
    }
  };
}

function makeFileResponse(bytes, options = {}) {
  const list = (options.chunks || [bytes]).map((c) => new Uint8Array(c));
  const tracker = options.tracker || {};
  const headers = {};
  if (options.contentType !== null) headers["content-type"] = options.contentType || "application/pdf";
  if (options.contentLength !== undefined && options.contentLength !== null) {
    headers["content-length"] = String(options.contentLength);
  }
  if (options.contentDisposition) headers["content-disposition"] = options.contentDisposition;

  let idx = 0;
  const body = {
    async cancel() {
      tracker.cancelled = (tracker.cancelled || 0) + 1;
    },
    getReader() {
      return {
        async read() {
          tracker.reads = (tracker.reads || 0) + 1;
          if (options.onRead) await options.onRead(tracker.reads, tracker);
          if (idx >= list.length) return { done: true, value: undefined };
          const value = list[idx++];
          return { done: false, value };
        },
        async cancel() {
          tracker.cancelled = (tracker.cancelled || 0) + 1;
        },
        releaseLock() {}
      };
    }
  };

  return {
    status: options.status || 200,
    url: options.url || "",
    headers: makeHeaders(headers),
    body,
    async arrayBuffer() {
      tracker.arrayBufferCalls = (tracker.arrayBufferCalls || 0) + 1;
      const merged = Buffer.concat(list.map((c) => Buffer.from(c)));
      return new Uint8Array(merged).buffer;
    },
    async text() {
      return Buffer.concat(list.map((c) => Buffer.from(c))).toString("utf8");
    }
  };
}

function installMockFetch(env, fetchFn) {
  const originalGetMainWindow = env.Zotero.getMainWindow;
  env.Zotero.getMainWindow = () => {
    const base = originalGetMainWindow();
    return Object.assign(base, {
      fetch: fetchFn,
      URL,
      AbortController,
      setTimeout,
      clearTimeout
    });
  };
  return fetchFn;
}

function makeFetchRecorder(handler) {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    calls.push({
      url: String(url),
      options: {
        method: options.method,
        headers: { ...(options.headers || {}) },
        redirect: options.redirect,
        credentials: options.credentials,
        hasSignal: Boolean(options.signal)
      }
    });
    return await handler(String(url), options, calls);
  };
  fetchFn.calls = calls;
  return fetchFn;
}

function addPaper(env, { title, doi = "", url = "", hasPdf = false }) {
  const item = new env.Zotero.Item("journalArticle");
  item.setField("title", title);
  if (doi) item.setField("DOI", doi);
  if (url) item.setField("url", url);
  item.addToCollection(env.rootCol.id);
  env.items.set(item.id, item);
  if (hasPdf) addMainPdf(env, item);
  return item;
}

function addMainPdf(env, item) {
  const att = new env.Zotero.Item("attachment");
  att.attachmentContentType = "application/pdf";
  att.setField("title", `${item.getField("title")}.pdf`);
  att._filePath = `/tmp/${item.key}.pdf`;
  env.items.set(att.id, att);
  item._attachments.push(att.id);
  return att;
}

function getAttachmentItems(env, item) {
  return item
    .getAttachments()
    .map((id) => env.items.get(id))
    .filter(Boolean);
}

function assertNoAuthOrCookies(calls) {
  for (const call of calls) {
    assert.strictEqual(call.options.credentials, "omit", "SI fetch must omit credentials/cookies");
    assert.strictEqual(call.options.redirect, "manual", "SI fetch must handle redirects manually");
    const headerNames = Object.keys(call.options.headers).map((k) => k.toLowerCase());
    assert(!headerNames.includes("authorization"), "SI fetch must not send Authorization");
    assert(!headerNames.includes("cookie"), "SI fetch must not send Cookie");
    assert(!headerNames.includes("x-api-key"), "SI fetch must not send API keys");
  }
}

async function testPrefsAndUiToggle() {
  console.log("1) Testing SI pref defaults, clamp/toggles, and preference UI wiring...");
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero } = env;
  const S = sandbox.InstPDF_Supplementary;

  assert.strictEqual(sandbox.InstPDF_Prefs.getBool("supplementaryEnabled", true), false);
  assert.strictEqual(sandbox.InstPDF_Prefs.getInt("supplementaryMaxMB", 99), 20);
  assert.strictEqual(S.isEnabled(), false);
  assert.strictEqual(S.getMaxMB(), 20);
  assert.strictEqual(S.getMaxBytes(), 20 * 1024 * 1024);
  assert.strictEqual(S.getMaxMB({ maxMB: 0 }), 1);
  assert.strictEqual(S.getMaxMB({ maxMB: 999 }), 200);
  assert.strictEqual(S.getMaxMB({ maxMB: "abc" }), 20);

  let fetchCalls = 0;
  installMockFetch(env, async () => {
    fetchCalls++;
    throw new Error("SI fetch must not run while disabled");
  });
  const off = await S.downloadForItem(env.seeded.pExisting, { enabled: false });
  assert.strictEqual(off, null, "Disabled SI must not produce summaries or requests");
  assert.strictEqual(fetchCalls, 0);

  Zotero.Prefs.set("instpdf.supplementaryEnabled", true);
  assert.strictEqual(S.isEnabled(), true, "Pref toggle should enable SI");
  Zotero.Prefs.set("instpdf.supplementaryEnabled", false);
  assert.strictEqual(S.isEnabled(), false);

  const prefsJs = fs.readFileSync(path.join(ROOT, "zotero-pdf-downloader", "prefs.js"), "utf8");
  assert(/supplementaryEnabled",\s*false/.test(prefsJs), "prefs.js must default supplementaryEnabled=false");
  assert(/supplementaryMaxMB",\s*20/.test(prefsJs), "prefs.js must default supplementaryMaxMB=20");

  const xhtml = fs.readFileSync(path.join(ROOT, "zotero-pdf-downloader", "chrome", "content", "prefs.xhtml"), "utf8");
  assert(xhtml.includes("同时下载补充材料（SI）"), "prefs.xhtml must show Chinese SI checkbox label");
  assert(/id="instpdf-supplementary-max-mb"[^>]*min="1"[^>]*max="200"/.test(xhtml));
  assert(/id="instpdf-supplementary-max-mb"[^>]*disabled="disabled"/.test(xhtml));

  const prefsUi = fs.readFileSync(path.join(ROOT, "zotero-pdf-downloader", "chrome", "content", "prefs-ui.js"), "utf8");
  assert(prefsUi.includes("syncSupplementaryControls"), "prefs-ui.js must sync disabled state");
  assert(prefsUi.includes("instpdf-supplementary-enabled"));
  assert(prefsUi.includes("instpdf-supplementary-max-mb"));

  const bootstrap = fs.readFileSync(path.join(ROOT, "zotero-pdf-downloader", "bootstrap.js"), "utf8");
  const idxSi = bootstrap.indexOf("scripts/core/supplementary");
  const idxCore = bootstrap.indexOf("scripts/core/institutional-pdf");
  assert(idxSi > 0 && idxCore > 0 && idxSi < idxCore, "supplementary.js must load before institutional-pdf.js");
  assert(bootstrap.includes("Supplementary: pluginScope.InstPDF_Supplementary"));
}

function testUrlValidationAndExtraction() {
  console.log("2) Testing public-https URL validation and supplementary link extraction...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;

  const ok = S.validatePublicHttpsUrl("https://pubs.rsc.org/suppl/a.pdf");
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.url, "https://pubs.rsc.org/suppl/a.pdf");

  assert.strictEqual(
    S.getSourceIdentity("https://pubs.rsc.org/suppl/a.pdf?token=SECRET&Expires=999"),
    "https://pubs.rsc.org/suppl/a.pdf",
    "Signed query values must not be part of source identity"
  );
  assert.strictEqual(
    S.getSourceIdentity("https://onlinelibrary.wiley.com/action/downloadSupplement?doi=10.1002%2Fanie.1&file=a.pdf&token=SECRET"),
    "https://onlinelibrary.wiley.com/action/downloadSupplement?doi=10.1002%2Fanie.1&file=a.pdf",
    "Safe file-id query keys must differentiate downloadSupplement sources"
  );

  const badUrls = [
    "http://pubs.rsc.org/suppl/a.pdf",
    "https://user:pass@pubs.rsc.org/suppl/a.pdf",
    "https://localhost/suppl/a.pdf",
    "https://127.0.0.1/suppl/a.pdf",
    "https://10.0.0.8/suppl/a.pdf",
    "https://192.168.1.20/suppl/a.pdf",
    "https://169.254.169.254/latest/meta-data",
    "https://172.16.0.1/a.pdf",
    "https://[::1]/a.pdf",
    "https://[fd00::1]/a.pdf",
    "https://2130706433/a.pdf",
    "https://0x7f000001/a.pdf",
    "https://service.local/a.pdf",
    "https://pubs.rsc.org:8443/a.pdf",
    "javascript:alert(1)",
    ""
  ];
  for (const u of badUrls) {
    const res = S.validatePublicHttpsUrl(u);
    assert.strictEqual(res.ok, false, `URL must be rejected: ${u}`);
  }

  const filler = `<p>${"unrelated article body text ".repeat(30)}</p>`;
  const html = `
    <html><body>
      <div><h3>Supplementary Information</h3><a href="/suppl/10.1021/jacs.5b00001/si.pdf">PDF</a></div>
      <div><h3>Supporting Information</h3><a href="https://acs.figshare.com/ndownloader/files/12345">Download</a></div>
      <div><h3>Supplementary data</h3><a href="https://ars.els-cdn.com/content/image/1-s2.0-S0000000000000001-mmc1.pdf">mmc1</a></div>
      <div><h3>Supporting Information</h3><a href="/action/downloadSupplement?doi=10.1002%2Fanie.202400001&amp;file=anie202400001-sup-0001-misc_information.pdf">file</a></div>
      <div><h3>Supplementary Information</h3><a href="https://link.springer.com/article/10.1007/s12345-025-0001/MediaObjects/12345_2025_1_MOESM1_ESM.pdf">PDF</a></div>
      <div><h3>Supplementary information</h3><a href="https://pubs.rsc.org/en/content/articlelanding/2024/sc/d4sc00123a/supplementary-material">Supplementary information</a></div>
      <div><h3>Supplementary Information</h3><a href="https://pubs.acs.org/doi/pdf/10.1021/jacs.5b00001">Download PDF</a></div>
      <div><h3>Supplementary Information</h3><a href="http://example.org/suppl/insecure.pdf">Insecure</a></div>
      <div><h3>Supplementary Information</h3><a href="https://user:pass@example.org/suppl/creds.pdf">Creds</a></div>
      <div><h3>Supplementary Information</h3><a href="https://127.0.0.1/suppl/private.pdf">Private</a></div>
      ${filler}
      <div><a href="https://example.org/files/unmarked.pdf">random file</a></div>
    </body></html>`;

  const links = S.extractSupplementaryLinks(html, "https://pubs.acs.org/doi/10.1021/jacs.5b00001");
  const urls = links.map((l) => l.url);
  assert(urls.includes("https://pubs.acs.org/suppl/10.1021/jacs.5b00001/si.pdf"), "relative SI link should resolve");
  assert(urls.includes("https://acs.figshare.com/ndownloader/files/12345"), "ACS figshare link should be discovered");
  assert(urls.includes("https://ars.els-cdn.com/content/image/1-s2.0-S0000000000000001-mmc1.pdf"), "Elsevier mmc link should be discovered");
  assert(
    urls.some((u) => u.includes("downloadSupplement") && u.includes("anie202400001")),
    "Wiley downloadSupplement link should be discovered"
  );
  assert(
    urls.includes("https://link.springer.com/article/10.1007/s12345-025-0001/MediaObjects/12345_2025_1_MOESM1_ESM.pdf"),
    "Springer MOESM link should be discovered"
  );
  assert(
    urls.includes("https://pubs.rsc.org/en/content/articlelanding/2024/sc/d4sc00123a/supplementary-material"),
    "RSC supplementary-material landing link should be discovered"
  );
  assert(!urls.includes("https://pubs.acs.org/doi/pdf/10.1021/jacs.5b00001"), "Main PDF must not be treated as SI");
  assert(!urls.includes("https://example.org/files/unmarked.pdf"), "Unmarked links must not be speculatively downloaded");
  assert(!urls.some((u) => u.startsWith("http://")), "Insecure links must be rejected");
  assert(!urls.some((u) => u.includes("user:pass")), "Credentialed links must be rejected");
  assert(!urls.some((u) => u.includes("127.0.0.1")), "Private links must be rejected");
}

function testPayloadValidation() {
  console.log("3) Testing SI format/type/signature validation and HTML/login rejection...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;

  const validPdf = makePdfOfSize(512);
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: validPdf,
      contentType: "application/pdf",
      url: "https://pubs.rsc.org/suppl/a.pdf"
    }).ok,
    true
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.concat([Buffer.from("PK\x03\x04zipdataPK\x05\x06", "binary"), Buffer.alloc(18)]),
      contentType: "application/zip",
      url: "https://pubs.rsc.org/suppl/a.zip"
    }).ok,
    true
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("data_test\n_cell_length_a 10.0\n", "utf8"),
      contentType: "chemical/x-cif",
      url: "https://pubs.rsc.org/suppl/a.cif"
    }).ok,
    true
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("a,b\n1,2\n", "utf8"),
      contentType: "text/csv",
      url: "https://pubs.rsc.org/suppl/a.csv"
    }).ok,
    true
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: makeOoxml("xl/workbook.xml"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      url: "https://pubs.rsc.org/suppl/a.xlsx"
    }).ok,
    true
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: makeOoxml("word/document.xml"),
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      url: "https://pubs.rsc.org/suppl/a.docx"
    }).ok,
    true
  );

  const html = Buffer.from("<!DOCTYPE html><html><body>Please sign in</body></html>", "utf8");
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: html,
      contentType: "text/html",
      url: "https://pubs.rsc.org/suppl/a.pdf"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: html,
      contentType: "application/pdf",
      url: "https://pubs.rsc.org/suppl/a.pdf"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("%PDF-1.4\nnot complete", "utf8"),
      contentType: "application/pdf",
      url: "https://pubs.rsc.org/suppl/a.pdf"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("not a zip", "utf8"),
      contentType: "application/zip",
      url: "https://pubs.rsc.org/suppl/a.zip"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("PK\x03\x04no ooxml marker", "binary"),
      contentType: "application/octet-stream",
      url: "https://pubs.rsc.org/suppl/a.xlsx"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("MZ\x90\x00", "binary"),
      contentType: "application/octet-stream",
      url: "https://pubs.rsc.org/suppl/tool.exe"
    }).code,
    "unsupported"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.from("<html>login</html>", "utf8"),
      contentType: "text/csv",
      url: "https://pubs.rsc.org/suppl/a.csv"
    }).code,
    "error"
  );
  assert.strictEqual(
    S.validateSupplementaryPayload({
      bytes: Buffer.alloc(0),
      contentType: "application/pdf",
      url: "https://pubs.rsc.org/suppl/a.pdf"
    }).code,
    "error"
  );
}

async function testBoundedStreamingAndRedirects() {
  console.log("4) Testing bounded streaming cutoff, Content-Length early skip, timeout, and redirect policy...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;
  const url = "https://pubs.rsc.org/suppl/stream.pdf";

  // Strict boundary via actual streamed chunks with no Content-Length: exactly maxBytes must be rejected.
  const exact = makePdfOfSize(1024);
  let tracker = {};
  let response = makeFileResponse(exact, {
    chunks: chunkBuffer(exact, 256),
    contentType: "application/pdf",
    tracker,
    url
  });
  let result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, "oversize");
  assert(tracker.cancelled >= 1, "Oversize stream must cancel reader");
  assert(tracker.reads <= 4, "Should stop at the boundary chunk, not read unbounded");

  // maxBytes - 1 is accepted when streamed without Content-Length.
  const under = makePdfOfSize(1023);
  tracker = {};
  response = makeFileResponse(under, {
    chunks: chunkBuffer(under, 256),
    contentType: "application/pdf",
    tracker,
    url
  });
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.ext, "pdf");
  assert.strictEqual(result.size, 1023);

  // Content-Length >= limit skips early without reading the body.
  tracker = {};
  response = makeFileResponse(makePdfOfSize(4096), {
    contentType: "application/pdf",
    contentLength: 4096,
    tracker,
    url
  });
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.code, "oversize");
  assert.strictEqual(tracker.reads || 0, 0, "Content-Length early skip must not read body");
  assert(tracker.cancelled >= 1);

  // Wrong small Content-Length still gets cut off by the streaming limit.
  tracker = {};
  const big = makePdfOfSize(4096);
  response = makeFileResponse(big, {
    chunks: chunkBuffer(big, 256),
    contentType: "application/pdf",
    contentLength: 10,
    tracker,
    url
  });
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.code, "oversize");
  assert(tracker.cancelled >= 1);
  assert(tracker.reads <= 5, "Streaming cutoff must bound reads even with wrong Content-Length");

  // Missing streaming body must be rejected without unbounded arrayBuffer fallback.
  tracker = {};
  response = {
    status: 200,
    url,
    headers: makeHeaders({ "content-type": "application/pdf", "content-length": "512" }),
    async arrayBuffer() {
      tracker.arrayBufferCalls = (tracker.arrayBufferCalls || 0) + 1;
      return new Uint8Array(makePdfOfSize(512)).buffer;
    }
  };
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(tracker.arrayBufferCalls || 0, 0, "SI binary must not use unbounded arrayBuffer fallback");

  // HTML/login response is rejected before buffering the body.
  tracker = {};
  response = makeFileResponse(Buffer.from("<html>login</html>", "utf8"), {
    contentType: "text/html",
    tracker,
    url
  });
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: async () => response
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, "error");
  assert.strictEqual(tracker.reads || 0, 0, "HTML content-type should be rejected before reading");
  assert(tracker.cancelled >= 1);

  // Timeout aborts a hanging fetch via AbortController.
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 30,
    fetchFn: (u, opts) =>
      new Promise((resolve, reject) => {
        if (opts.signal) {
          opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }
      })
  }).catch((e) => ({ ok: false, code: e.code || "error", error: e.message }));
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, "timeout");

  // Unexpected cross-site redirect is rejected; same-domain redirect is allowed.
  const redirectFetch = makeFetchRecorder(async (u) => {
    if (u === url) return makeRedirectResponse("https://evil.example/suppl/a.pdf");
    throw new Error("unexpected fetch " + u);
  });
  await assert.rejects(
    () =>
      S.downloadSupplementaryFile(url, {
        maxBytes: 1024,
        timeoutMs: 5000,
        fetchFn: redirectFetch
      }),
    /重定向/
  );

  const privateRedirectFetch = makeFetchRecorder(async (u) => {
    if (u === url) return makeRedirectResponse("https://127.0.0.1/a.pdf");
    throw new Error("unexpected fetch " + u);
  });
  await assert.rejects(
    () =>
      S.downloadSupplementaryFile(url, {
        maxBytes: 1024,
        timeoutMs: 5000,
        fetchFn: privateRedirectFetch
      }),
    /重定向/
  );

  const sameDomainFetch = makeFetchRecorder(async (u) => {
    if (u === url) return makeRedirectResponse("https://pubs.rsc.org/suppl/real.pdf");
    if (u === "https://pubs.rsc.org/suppl/real.pdf") {
      return makeFileResponse(under, { contentType: "application/pdf", url: u });
    }
    throw new Error("unexpected fetch " + u);
  });
  result = await S.downloadSupplementaryFile(url, {
    maxBytes: 1024,
    timeoutMs: 5000,
    fetchFn: sameDomainFetch
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.finalUrl, "https://pubs.rsc.org/suppl/real.pdf");
  assertNoAuthOrCookies(sameDomainFetch.calls);
}

async function testDownloadForItemFlow() {
  console.log("5) Testing DOI redirect, relative links, landing follow, dedup, SI marker, hasPDF exclusion, and cleanup...");
  const env = createMockZoteroSandbox();
  const { sandbox } = env;
  const S = sandbox.InstPDF_Supplementary;
  const Utils = sandbox.InstPDF_Utils;

  const doi = "10.1039/d4sc00123a";
  const paper = addPaper(env, { title: "SI Flow Paper", doi });
  const articleUrl = `https://doi.org/${doi}`;
  const landingUrl = "https://pubs.rsc.org/en/content/articlelanding/2024/sc/d4sc00123a";
  const suppPageUrl = "https://pubs.rsc.org/en/content/articlelanding/2024/sc/d4sc00123a/supplementary-material";
  const fileUrl = "https://pubs.rsc.org/supplementary-material/2024/sc/d4sc00123a/suppl_file/d4sc00123a-s1.pdf";
  const pdf = makePdfOfSize(4096);

  const fetchFn = makeFetchRecorder(async (u) => {
    if (u === articleUrl) return makeRedirectResponse(landingUrl);
    if (u === landingUrl) {
      return makeHtmlResponse(
        `<html><body>
          <a href="/en/content/articlelanding/2024/sc/d4sc00123a/supplementary-material">Supplementary Information</a>
          <a href="/en/content/articlelanding/2024/sc/d4sc00123a/supplementary-material">Supplementary Information</a>
        </body></html>`,
        { url: landingUrl }
      );
    }
    if (u === suppPageUrl) {
      return makeHtmlResponse(
        `<html><body><a href="/supplementary-material/2024/sc/d4sc00123a/suppl_file/d4sc00123a-s1.pdf">Download</a></body></html>`,
        { url: suppPageUrl }
      );
    }
    if (u === fileUrl) {
      return makeFileResponse(pdf, {
        chunks: chunkBuffer(pdf, 512),
        contentType: "application/pdf",
        contentLength: pdf.length,
        contentDisposition: 'attachment; filename="d4sc00123a-s1.pdf"',
        url: fileUrl
      });
    }
    throw new Error("Unexpected fetch: " + u);
  });
  installMockFetch(env, fetchFn);

  const summary = await S.downloadForItem(paper, { enabled: true, maxMB: 20, timeoutMs: 5000 });
  assert(summary, "SI summary expected");
  assert.strictEqual(summary.downloaded, 1);
  assert.strictEqual(summary.oversize, 0);
  assert.strictEqual(summary.skipped, 0);
  assert.strictEqual(summary.error, 0);
  assert.strictEqual(summary.files.length, 1);
  assert(summary.files[0].startsWith("[SI] "));
  assertNoAuthOrCookies(fetchFn.calls);

  const atts = getAttachmentItems(env, paper);
  assert.strictEqual(atts.length, 1, "Duplicate links must not create duplicate SI attachments");
  const siAtt = atts[0];
  assert.strictEqual(siAtt.attachmentContentType, "application/pdf");
  assert.strictEqual(siAtt.getField("title"), summary.files[0]);
  assert(siAtt.getTags().some((t) => t.tag === "instpdf-si"), "SI attachment must carry stable SI tag");
  assert(siAtt.getField("extra").includes("InstPDF-SI: 1"), "SI attachment must carry stable SI extra marker");
  assert.strictEqual(await Utils.hasPDF(paper), false, "SI PDF must NOT count as main PDF in hasPDF");
  assert.strictEqual(await S.hasSupplementaryAttachment(paper), true);
  assert.strictEqual(await S.needsSupplementaryCheck(paper), false, "Complete SI paper must not need recheck");
  assert.strictEqual(S.isSupplementaryAttachment(siAtt), true);

  const tempKeys = Array.from(env.files.keys()).filter((k) => k.includes("si-"));
  assert.strictEqual(tempKeys.length, 0, "SI temp file must be cleaned up");

  // Renaming must not break SI dedup or exclusion.
  siAtt.setField("title", "renamed-supplement.pdf");
  assert.strictEqual(await Utils.hasPDF(paper), false, "Renamed SI PDF still must not count as main PDF");
  assert.strictEqual(await S.hasSupplementaryAttachment(paper), true, "Renamed SI must remain deduplicated");

  // Retry/duplicate run must not multiply attachments or issue new fetches.
  const beforeCalls = fetchFn.calls.length;
  const second = await S.downloadForItem(paper, { enabled: true, maxMB: 20, timeoutMs: 5000 });
  assert.strictEqual(second.downloaded, 0);
  assert.strictEqual(second.skipped, 1);
  assert.strictEqual(second.reason, "已存在补充材料");
  assert.strictEqual(fetchFn.calls.length, beforeCalls, "Existing SI must short-circuit before fetching");
  assert.strictEqual(getAttachmentItems(env, paper).length, 1);

  // Adding a main PDF makes hasPDF true while SI remains excluded from main count.
  const mainAtt = addMainPdf(env, paper);
  assert.strictEqual(await Utils.hasPDF(paper), true);
  assert.strictEqual(S.isSupplementaryAttachment(mainAtt), false);
  assert.strictEqual(S.isSupplementaryAttachment(siAtt), true);
}

async function testMultiOutcomeAndCancel() {
  console.log("6) Testing per-paper SI outcome counts (downloaded/oversize/skipped/error) and cancel signal...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;
  const articleUrl = "https://pubs.rsc.org/article/counts";
  const okUrl = "https://pubs.rsc.org/suppl/ok.pdf";
  const bigUrl = "https://pubs.rsc.org/suppl/big.pdf";
  const errorUrl = "https://pubs.rsc.org/suppl/error.pdf";
  const exeUrl = "https://pubs.rsc.org/suppdata/tool.exe";
  const okPdf = makePdfOfSize(4096);
  const bigPdf = makePdfOfSize(1024 * 1024);
  const htmlBytes = Buffer.from("<!DOCTYPE html><html><body>Access denied</body></html>", "utf8");

  const paper = addPaper(env, { title: "Multi Outcome Paper" });
  const fetchFn = makeFetchRecorder(async (u) => {
    if (u === articleUrl) {
      return makeHtmlResponse(
        `<html><body>
          <div><span>Supplementary Information</span><a href="${okUrl}">PDF</a></div>
          <div><span>Supplementary Information</span><a href="${bigUrl}">PDF</a></div>
          <div><span>Supplementary Information</span><a href="${errorUrl}">PDF</a></div>
          <div><span>Supplementary Information</span><a href="${exeUrl}">Tool</a></div>
        </body></html>`,
        { url: articleUrl }
      );
    }
    if (u === okUrl) {
      return makeFileResponse(okPdf, { contentType: "application/pdf", contentLength: okPdf.length, url: u });
    }
    if (u === bigUrl) {
      return makeFileResponse(bigPdf, { contentType: "application/pdf", contentLength: bigPdf.length, url: u });
    }
    if (u === errorUrl) {
      return makeFileResponse(htmlBytes, { contentType: "text/html", contentLength: htmlBytes.length, url: u });
    }
    if (u === exeUrl) {
      return makeFileResponse(Buffer.from("MZ\x90\x00", "binary"), {
        contentType: "application/octet-stream",
        contentLength: 4,
        url: u
      });
    }
    throw new Error("Unexpected fetch: " + u);
  });
  installMockFetch(env, fetchFn);

  const summary = await S.downloadForItem(paper, {
    enabled: true,
    maxMB: 1,
    timeoutMs: 5000,
    articleUrls: [articleUrl]
  });
  assert.strictEqual(summary.downloaded, 1);
  assert.strictEqual(summary.oversize, 1, "Exactly 1 MB must be rejected by strict < 1 MB limit");
  assert.strictEqual(summary.skipped, 1, "Unsupported .exe should count as skipped");
  assert.strictEqual(summary.error, 1, "HTML masquerading as PDF should count as error");
  assert.strictEqual(summary.status, "downloaded");
  assert.strictEqual(summary.files.length, 1);
  assert.strictEqual(getAttachmentItems(env, paper).length, 1);
  assert.strictEqual(await S.hasSupplementaryAttachment(paper), true, "Actual SI remains marked as supplementary");
  assert.strictEqual(await S.needsSupplementaryCheck(paper), true, "Oversize/error sources keep paper incomplete");

  // Renaming existing SI attachment must not break per-source dedup on recheck.
  const firstAtt = getAttachmentItems(env, paper)[0];
  firstAtt.setField("title", "renamed-ok.pdf");

  // Increasing size limit retries incomplete sources only; prior success is not refetched.
  const second = await S.downloadForItem(paper, {
    enabled: true,
    maxMB: 2,
    timeoutMs: 5000,
    articleUrls: [articleUrl]
  });
  assert.strictEqual(second.downloaded, 1, "Only big.pdf should be newly downloaded after raising limit");
  assert(second.files.some((f) => f.includes("big")), "Newly downloaded file should be big.pdf");
  const attsAfterSecond = getAttachmentItems(env, paper);
  assert.strictEqual(attsAfterSecond.length, 2, "Prior success must not be duplicated");
  assert.strictEqual(attsAfterSecond.filter((a) => a.getField("title") === "renamed-ok.pdf").length, 1, "Renamed prior success remains single attachment");
  assert.strictEqual(fetchFn.calls.filter((c) => c.url === okUrl).length, 1, "Completed ok.pdf source must not be refetched");
  assert.strictEqual(fetchFn.calls.filter((c) => c.url === bigUrl).length, 2, "big.pdf should be fetched once before and once after limit increase");
  assert.strictEqual(await S.needsSupplementaryCheck(paper), true, "Error source remains incomplete");
  assert.strictEqual(paper.getField("extra"), "", "Incomplete state must not rely on paper extra field");

  // Renaming newly downloaded SI and rechecking still must not duplicate or refetch completed sources.
  const bigAtt = attsAfterSecond.find((a) => a.getField("title").includes("big"));
  assert(bigAtt, "big.pdf attachment expected");
  bigAtt.setField("title", "renamed-big.pdf");
  const third = await S.downloadForItem(paper, {
    enabled: true,
    maxMB: 2,
    timeoutMs: 5000,
    articleUrls: [articleUrl]
  });
  assert.strictEqual(third.downloaded, 0);
  assert.strictEqual(getAttachmentItems(env, paper).length, 2, "Renamed SI sources must remain deduplicated");
  assert.strictEqual(fetchFn.calls.filter((c) => c.url === okUrl).length, 1);
  assert.strictEqual(fetchFn.calls.filter((c) => c.url === bigUrl).length, 2, "Completed big.pdf must not be refetched after rename");

  // Cancellation during streaming must stop and leave no attachment/temp file.
  const cancelItem = addPaper(env, { title: "Cancel SI Paper" });
  const slowUrl = "https://pubs.rsc.org/suppl/slow.pdf";
  const cancelUrl = "https://pubs.rsc.org/article/cancel";
  const signal = { aborted: false, paused: false, skipPending: false };
  const cancelPdf = makePdfOfSize(2048);
  const cancelFetch = makeFetchRecorder(async (u) => {
    if (u === cancelUrl) {
      return makeHtmlResponse(
        `<html><body><span>Supplementary Information</span><a href="${slowUrl}">PDF</a></body></html>`,
        { url: cancelUrl }
      );
    }
    if (u === slowUrl) {
      return makeFileResponse(cancelPdf, {
        chunks: chunkBuffer(cancelPdf, 256),
        contentType: "application/pdf",
        url: u,
        tracker: {},
        onRead: () => {
          signal.aborted = true;
        }
      });
    }
    throw new Error("Unexpected fetch: " + u);
  });
  installMockFetch(env, cancelFetch);
  const cancelled = await S.downloadForItem(cancelItem, {
    enabled: true,
    maxMB: 20,
    timeoutMs: 5000,
    signal,
    articleUrls: [cancelUrl]
  });
  assert.strictEqual(cancelled.downloaded, 0);
  assert.strictEqual(cancelled.skipped, 1);
  assert(cancelled.reason.includes("取消"));
  assert.strictEqual(getAttachmentItems(env, cancelItem).length, 0, "Cancelled SI must not import attachment");
  assert.strictEqual(
    Array.from(env.files.keys()).filter((k) => k.includes("si-")).length,
    0,
    "Cancelled SI must clean up temp files"
  );

  // Already-aborted signal short-circuits with no fetch.
  const preAborted = await S.downloadForItem(cancelItem, {
    enabled: true,
    signal: { aborted: true },
    articleUrls: [cancelUrl]
  });
  assert.strictEqual(preAborted.skipped, 1);
  assert(preAborted.reason.includes("取消"));
}

async function testJobManagerSkipExistingSiOnlyAndSerialization() {
  console.log("7) Testing JobManager skip-existing SI-only flow, AI preview, serialization, and pref toggle...");
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero, seeded, files } = env;
  const { InstPDF_JobManager, InstPDF_AIAgent, InstPDF_Supplementary, InstPDF_Utils, InstPDF_LibraryOps } = sandbox;

  const doi = seeded.pExisting.getField("DOI");
  const articleUrl = `https://link.springer.com/article/${doi}`;
  const siUrl = `https://link.springer.com/article/${doi}/MediaObjects/12345_2025_1_MOESM1_ESM.pdf`;
  const siPdf = makePdfOfSize(8192);

  const fetchFn = makeFetchRecorder(async (u) => {
    if (u === articleUrl) {
      return makeHtmlResponse(
        `<html><body><span>Supplementary Information</span><a href="/article/${doi}/MediaObjects/12345_2025_1_MOESM1_ESM.pdf">PDF</a></body></html>`,
        { url: articleUrl }
      );
    }
    if (u === siUrl) {
      return makeFileResponse(siPdf, {
        contentType: "application/pdf",
        contentLength: siPdf.length,
        contentDisposition: 'attachment; filename="MOESM1_ESM.pdf"',
        url: siUrl
      });
    }
    if (u === `https://doi.org/${doi}`) return makeRedirectResponse(articleUrl);
    throw new Error("Unexpected fetch: " + u);
  });
  installMockFetch(env, fetchFn);

  let mainDownloadCalls = 0;
  const originalDownload = Zotero.HTTP.download.bind(Zotero.HTTP);
  Zotero.HTTP.download = async (...args) => {
    mainDownloadCalls++;
    return await originalDownload(...args);
  };

  // Disabled: existing main PDF item is skipped, no SI fetch, no new attachment.
  const startOff = await InstPDF_JobManager.startDownloadJob({
    itemKeys: [seeded.pExisting.key],
    mode: "pdf",
    interactiveMode: "relay",
    silentProgress: true,
    concurrency: 1,
    retry: 0,
    skipExisting: true,
    supplementaryEnabled: false
  });
  assert.strictEqual(startOff.ok, true);
  await waitFor(
    () => {
      const j = InstPDF_JobManager.getJob(startOff.jobId);
      return j && !["queued", "running"].includes(j.status) ? j : false;
    },
    { label: "disabled SI job settled" }
  );
  const jobOff = InstPDF_JobManager.getJob(startOff.jobId);
  assert.strictEqual(jobOff.status, "completed");
  assert.strictEqual(jobOff.items[0].status, "skipped");
  assert.strictEqual(jobOff.items[0].siSummary, null);
  assert(Object.prototype.hasOwnProperty.call(jobOff.items[0], "siSummary"), "Serialized item must include siSummary field");
  assert.strictEqual(fetchFn.calls.length, 0, "Disabled SI must not issue any SI requests");
  assert.strictEqual(mainDownloadCalls, 0, "Skipped existing main must not be redownloaded");
  assert.strictEqual(getAttachmentItems(env, seeded.pExisting).length, 1);

  // AI dry-run preview must count SI-only candidate and surface SI params.
  const previewOff = await InstPDF_AIAgent.executeTool(
    "start_download_job",
    { itemKeys: [seeded.pExisting.key], skipExisting: true, supplementaryEnabled: false },
    { dryRunOnly: true }
  );
  assert.strictEqual(previewOff.preview.details.toDownload, 0);
  const previewOn = await InstPDF_AIAgent.executeTool(
    "start_download_job",
    { itemKeys: [seeded.pExisting.key], skipExisting: true, supplementaryEnabled: true, supplementaryMaxMB: 20 },
    { dryRunOnly: true }
  );
  assert.strictEqual(previewOn.preview.details.toDownload, 1, "AI preview must allow SI-only item");
  assert.strictEqual(previewOn.preview.details.siOnlyCandidates, 1);
  assert(previewOn.preview.summary.includes("补充材料"));
  const toolSchema = InstPDF_AIAgent.TOOL_SCHEMAS.find((t) => t.function && t.function.name === "start_download_job");
  assert(toolSchema.function.parameters.properties.supplementaryEnabled, "MCP/AI tool schema must expose supplementaryEnabled");
  assert(toolSchema.function.parameters.properties.supplementaryMaxMB, "MCP/AI tool schema must expose supplementaryMaxMB");

  // Pref toggle ON + omit job flag: JobManager picks pref default and SI-only task downloads SI without main.
  Zotero.Prefs.set("instpdf.supplementaryEnabled", true);
  const startOn = await InstPDF_JobManager.startDownloadJob({
    itemKeys: [seeded.pExisting.key],
    mode: "pdf",
    interactiveMode: "relay",
    silentProgress: true,
    concurrency: 1,
    retry: 0,
    skipExisting: true
  });
  assert.strictEqual(startOn.ok, true);
  await waitFor(
    () => {
      const j = InstPDF_JobManager.getJob(startOn.jobId);
      return j && !["queued", "running"].includes(j.status) ? j : false;
    },
    { label: "SI-only job settled" }
  );
  const jobOn = InstPDF_JobManager.getJob(startOn.jobId);
  assert.strictEqual(jobOn.status, "completed");
  assert.strictEqual(jobOn.params.supplementaryEnabled, true, "Job params must pick up pref toggle");
  assert.strictEqual(jobOn.params.supplementaryMaxMB, 20);
  assert.strictEqual(jobOn.progress.success, 1);
  const rec = jobOn.items[0];
  assert.strictEqual(rec.status, "success");
  assert(rec.source.includes("仅补充材料"), "SI-only task should be labeled as existing PDF + SI");
  assert(rec.siSummary, "Per-item SI summary must be serialized");
  assert.strictEqual(rec.siSummary.downloaded, 1);
  assert.strictEqual(rec.siSummary.oversize, 0);
  assert.strictEqual(rec.siSummary.skipped, 0);
  assert.strictEqual(rec.siSummary.error, 0);
  assert.strictEqual(rec.siSummary.files.length, 1);
  assert(jobOn.summary.includes("补充材料：已下载 1"));
  assert.strictEqual(mainDownloadCalls, 0, "SI-only flow must not redownload main PDF");
  assert.strictEqual(await InstPDF_Utils.hasPDF(seeded.pExisting), true, "Main PDF remains main");
  assert.strictEqual(await InstPDF_Supplementary.hasSupplementaryAttachment(seeded.pExisting), true);
  const atts = getAttachmentItems(env, seeded.pExisting);
  assert.strictEqual(atts.length, 2);
  assert.strictEqual(atts.filter((a) => InstPDF_Supplementary.isSupplementaryAttachment(a)).length, 1);
  assert.strictEqual(
    atts.filter((a) => a.attachmentContentType === "application/pdf" && !InstPDF_Supplementary.isSupplementaryAttachment(a)).length,
    1
  );
  assertNoAuthOrCookies(fetchFn.calls);

  // Persistence keeps SI params and per-item SI summary.
  await InstPDF_JobManager.flushPersistence();
  const persistedBuf = files.get(JOBS_FILE);
  assert(persistedBuf, "Jobs snapshot should exist");
  const persisted = JSON.parse(persistedBuf.toString("utf8"));
  const persistedJob = persisted.jobs.find((j) => j.id === startOn.jobId);
  assert(persistedJob, "SI-only job should be persisted");
  assert.strictEqual(persistedJob.params.supplementaryEnabled, true);
  assert.strictEqual(persistedJob.params.supplementaryMaxMB, 20);
  assert.strictEqual(persistedJob.items[0].siSummary.downloaded, 1);
  assert.strictEqual(persistedJob.items[0].siSummary.oversize, 0);
  assert.strictEqual(persistedJob.items[0].siSummary.skipped, 0);
  assert.strictEqual(persistedJob.items[0].siSummary.error, 0);

  // Audit summary exposes SI counts and treats SI-only PDF as missing main.
  const audit = await InstPDF_LibraryOps.auditCollection({ itemKeys: [seeded.pExisting.key] });
  assert.strictEqual(audit.ok, true);
  assert.strictEqual(audit.summary.hasPdf, 1);
  assert.strictEqual(audit.summary.hasSupplementary, 1);
  assert.strictEqual(audit.summary.siOnlyCandidates, 0);

  // Download center search includes per-item SI reason/status.
  const dcCode = fs.readFileSync(path.join(ROOT, "zotero-pdf-downloader", "chrome", "content", "download-center.js"), "utf8");
  const win = { addEventListener() {} };
  const ctx = { window: win, setTimeout, clearTimeout, console };
  vm.createContext(ctx);
  vm.runInContext(dcCode, ctx, { filename: "download-center.js" });
  const dc = win.InstPDF_DownloadCenter;
  const dcItems = [
    { title: "SI Paper", status: "success", source: rec.source, siSummary: rec.siSummary },
    {
      title: "Oversize Paper",
      status: "success",
      siSummary: {
        status: "oversize",
        downloaded: 0,
        oversize: 1,
        skipped: 0,
        error: 0,
        reason: "文件大小达到/超过限制 1048576 字节"
      }
    },
    { title: "Other Paper", status: "failed", error: "HTTP 403" }
  ];
  assert.strictEqual(dc.filterItems(dcItems, "all", "仅补充材料").length, 1);
  assert.strictEqual(dc.filterItems(dcItems, "all", "超过限制").length, 1);
  assert.strictEqual(dc.filterItems(dcItems, "all", "oversize").length, 1);
  assert(dcCode.includes("dc-item-si"), "Download center should render per-item SI summary row");
}

async function testNewMainSuccessThenSiAndSiFailureSeparate() {
  console.log("8) Testing new main PDF success triggers SI and SI failure remains separate...");
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero, seeded } = env;
  const { InstPDF_Core, InstPDF_Supplementary, InstPDF_Utils } = sandbox;
  const doi = seeded.pSpringer.getField("DOI");
  const articleUrl = `https://link.springer.com/article/${doi}`;
  const siUrl = `https://link.springer.com/article/${doi}/MediaObjects/12345_2025_2_MOESM1_ESM.pdf`;
  const siPdf = makePdfOfSize(4096);

  const fetchFn = makeFetchRecorder(async (u) => {
    if (u === articleUrl) {
      return makeHtmlResponse(
        `<html><body><span>Supplementary Information</span><a href="/article/${doi}/MediaObjects/12345_2025_2_MOESM1_ESM.pdf">PDF</a></body></html>`,
        { url: articleUrl }
      );
    }
    if (u === siUrl) {
      return makeFileResponse(siPdf, { contentType: "application/pdf", contentLength: siPdf.length, url: siUrl });
    }
    throw new Error("Unexpected fetch: " + u);
  });
  installMockFetch(env, fetchFn);

  const res = await InstPDF_Core.runBatch([seeded.pSpringer], "pdf", {
    concurrency: 1,
    retry: 0,
    skipExisting: true,
    interactiveMode: "relay",
    silentProgress: true,
    supplementaryEnabled: true,
    supplementaryMaxMB: 20,
    delayBetweenRequests: 0
  });
  assert.strictEqual(res.success, 1);
  assert.strictEqual(res.results.length, 1);
  const r = res.results[0];
  assert.strictEqual(r.success, true);
  assert(r.siSummary, "New main success should attempt SI");
  assert.strictEqual(r.siSummary.downloaded, 1);
  assert(res.summary.includes("补充材料：已下载 1"));
  assert.strictEqual(await InstPDF_Utils.hasPDF(seeded.pSpringer), true);
  assert.strictEqual(await InstPDF_Supplementary.hasSupplementaryAttachment(seeded.pSpringer), true);
  const atts = getAttachmentItems(env, seeded.pSpringer);
  assert.strictEqual(atts.length, 2);
  assert.strictEqual(atts.filter((a) => InstPDF_Supplementary.isSupplementaryAttachment(a)).length, 1);

  // Main succeeds, but SI endpoint returns HTML/login page: main stays success, SI error is separate.
  const env2 = createMockZoteroSandbox();
  const { sandbox: sb2, seeded: seeded2 } = env2;
  const { InstPDF_Core: Core2, InstPDF_Supplementary: S2, InstPDF_Utils: Utils2 } = sb2;
  const doi2 = seeded2.pSpringer.getField("DOI");
  const articleUrl2 = `https://link.springer.com/article/${doi2}`;
  const badSiUrl = "https://link.springer.com/suppl/bad.pdf";
  installMockFetch(
    env2,
    makeFetchRecorder(async (u) => {
      if (u === articleUrl2) {
        return makeHtmlResponse(
          `<html><body><span>Supplementary Information</span><a href="${badSiUrl}">PDF</a></body></html>`,
          { url: articleUrl2 }
        );
      }
      if (u === badSiUrl) {
        return makeFileResponse(Buffer.from("<!DOCTYPE html><html>login</html>", "utf8"), {
          contentType: "text/html",
          contentLength: 36,
          url: u
        });
      }
      throw new Error("Unexpected fetch: " + u);
    })
  );
  const res2 = await Core2.runBatch([seeded2.pSpringer], "pdf", {
    concurrency: 1,
    retry: 0,
    skipExisting: true,
    interactiveMode: "relay",
    silentProgress: true,
    supplementaryEnabled: true,
    supplementaryMaxMB: 20,
    delayBetweenRequests: 0
  });
  assert.strictEqual(res2.success, 1, "SI failure must not flip main success to failure");
  assert.strictEqual(res2.results[0].success, true);
  assert.strictEqual(res2.results[0].siSummary.downloaded, 0);
  assert.strictEqual(res2.results[0].siSummary.error, 1);
  assert(res2.summary.includes("补充材料：已下载 0"));
  assert.strictEqual(await Utils2.hasPDF(seeded2.pSpringer), true);
  assert.strictEqual(await S2.hasSupplementaryAttachment(seeded2.pSpringer), false);
  assert.strictEqual(getAttachmentItems(env2, seeded2.pSpringer).length, 1);
}

async function testImmediateVerification() {
  console.log("9) Immediate verification, concurrency, failure suppression and batch reset...");
  for (const failure of ["closed", "missing", "exception", "timeout", "success"]) {
    const env = createMockZoteroSandbox();
    const jm = env.sandbox.InstPDF_JobManager;
    const open = env.Zotero.openInViewer;
    let opened = 0;
    env.Zotero.openInViewer = url => {
      opened++;
      if (failure === "closed") return { closed: true };
      if (failure === "missing") return null;
      if (failure === "exception") throw new Error("viewer unavailable");
      if (failure === "timeout") {
        let now = Date.now();
        env.sandbox.Date = class extends Date { static now() { return now += 150000; } };
        return { closed: false, location: { href: "chrome://zotero/content/basicViewer.xhtml" },
          document: { readyState: "complete", querySelector: () => ({}) },
          close() { this.closed = true; } };
      }
      return open(url);
    };
    const items = [env.seeded.pAcs1, env.seeded.pAcs2, env.seeded.pAcs3];
    const run = async (interactiveMode) => {
      const start = await jm.startDownloadJob({ itemKeys: items.map(i => i.key), mode: "pdf",
        interactiveMode, concurrency: 3, retry: 2, silentProgress: true });
      assert(start.ok);
      return waitFor(() => {
        const j = jm.getJob(start.jobId);
        return j && !["queued","running"].includes(j.status) && j;
      });
    };
    const j = await run();
    assert.strictEqual(j.params.interactiveMode, "full");
    assert.strictEqual(opened, 1, failure);
    assert.strictEqual(j.progress.needsVerification, 0);
    assert.strictEqual(j.progress[failure === "success" ? "success" : "failed"], 3);
    assert.strictEqual(j.verificationGroups.length, 0);
    if (failure === "closed") {
      await run();
      assert.strictEqual(opened, 2, "a new batch may prompt again");
      const old = await run("relay");
      assert.strictEqual(old.status, "awaiting_verification");
      const result = await jm.relayVerifyHost(old.id, "pubs.acs.org");
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.job.progress.failed, 3);
      assert.strictEqual(result.job.status, "completed");
      await jm.relayVerifyHost(old.id, "pubs.acs.org");
      assert.strictEqual(opened, 3);
    }
  }
}

async function testPublicSiDiscovery() {
  console.log("10) Article links and DOI-matched public PMC supplements after 403...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;
  const doi = "10.1039/d3ra04555b";
  const paper = addPaper(env, { title: "SI test", doi, hasPdf: true });
  const prefix = "PMC10583262.1/";
  const name = "RA-013-D3RA04555B-s001.pdf";
  const fetchFn = makeFetchRecorder(async url => {
    if (url.includes("doi.org/")) return makeHtmlResponse("denied", { status: 403, url });
    if (url.includes("europepmc/")) return makeHtmlResponse(JSON.stringify({resultList:{result:[
      {doi:"10.1039/other",pmcid:"PMC123",isOpenAccess:"Y"}, {doi,pmcid:"PMC10583262",hasSuppl:"Y",isOpenAccess:"Y"}
    ]}}), {url,contentType:"application/json"});
    if (url.includes("list-type=2")) return makeHtmlResponse(["PMC10583262.1.xml","PMC10583262.1.pdf",name].map(n=>"<Key>"+prefix+n+"</Key>").join(""),{url});
    if (url.endsWith(".xml")) return makeHtmlResponse('<article><media xlink:href="PMC10583262.1.pdf"/><supplementary-material><media xlink:href="'+name+'"/><media xlink:href="missing.zip"/></supplementary-material></article>',{url});
    if (url.endsWith(name) || url.endsWith("abc_si_001.pdf")) return makeFileResponse(makePdfOfSize(4096),{url,contentType:"binary/octet-stream"});
    throw Error("unexpected URL "+url);
  });
  installMockFetch(env,fetchFn);
  const result = await S.downloadForItem(paper,{enabled:true,doi,maxMB:10});
  assert.strictEqual(result.downloaded,1, JSON.stringify(result));
  assert.strictEqual(fetchFn.calls.filter(c=>c.url.endsWith(".pdf")).length,1);
  assertNoAuthOrCookies(fetchFn.calls);
  const links = S.extractSupplementaryLinks('<a href="/doi/suppl/10.1021/x/suppl_file/abc_si_001.pdf">SI</a>', "https://pubs.acs.org/doi/10.1021/x");
  const before = fetchFn.calls.length;
  const r = await S.downloadForItem(env.seeded.pAcs1,{enabled:true,articleLinks:links});
  assert.strictEqual(r.downloaded,1);
  assert.strictEqual(fetchFn.calls.length,before+1);
  const blocked = addPaper(env, { title: "publisher file returns 403", doi, hasPdf: true });
  const alt = await S.downloadForItem(blocked, {enabled:true,doi,articleLinks:[{url:"https://doi.org/suppl/test.pdf"}]});
  assert.strictEqual(alt.downloaded,1);
  assert.strictEqual(alt.error,0);
  const meta = S.extractSupplementaryLinks('<meta name="citation_supplementary_material_url" content="/data/test.pdf">', "https://example.org/paper");
  assert.strictEqual(meta.length,1);
  assert.strictEqual(S.validateSupplementaryPayload({bytes:Buffer.from("PK\x03\x04truncated","binary"),contentType:"application/zip",url:"https://example.org/file.zip"}).ok,false);
  assert.strictEqual(S.validateSupplementaryPayload({bytes:Buffer.from([255,216,255,224,255,217]),contentType:"image/jpeg",url:"https://example.org/MOESM1.jpeg"}).ok,true);
  assert.strictEqual(S.extractSupplementaryLinks('<a href="fig1.jpg">Figure</a>',"https://example.org/").length,0);
}

async function testElsevierInventory() {
  console.log("11) Elsevier XML, SI-only, strict limits, and isolation of publisher headers...");
  const eid = "1-s2.0-S2452199X24000720-mmc1.pdf";
  const xml = '<full-text-retrieval-response><eid>1-s2.0-S2452199X24000720</eid>' +
    '<xocs:attachment-eid>1-s2.0-S2452199X24000720-main.pdf</xocs:attachment-eid>' +
    '<xocs:attachment-eid>' + eid + '</xocs:attachment-eid><object ref="' + eid + '"/>' +
    '<object ref="1-s2.0-S12345678-mmc2.pdf"/><object ref="1-s2.0-S2452199X24000720-gr1.jpg"/>' +
    '</full-text-retrieval-response>';
  for (const scenario of ["existing","new","oversize","cdn","absent","denied"]) {
    const env = createMockZoteroSandbox();
    const core = env.sandbox.InstPDF_Core;
    assert.deepStrictEqual(Array.from(core.readElsevierSiInventory(xml).links, l => l.eid), [eid]);
    assert(!core.extractElsevierPdfEidsFromXml(xml).includes(eid));
    const paper = addPaper(env, {title:"Elsevier",doi:"10.1016/j.bioactmat.2024.02.027",hasPdf:scenario!=="new"});
    env.Zotero.Prefs.set("instpdf.elsevierApiKey","offline-test");
    let metadata = 0, main = 0, files = 0, cdn = 0;
    env.Zotero.HTTP.request = async (method,url) => {
      if (url.includes("view=META")) return {status:200,responseText:'{"full-text-retrieval-response":{"coredata":{"openaccess":"1"}}}'};
      if (url.includes("view=FULL")) {
        metadata++;
        if (scenario==="denied") return {status:403};
        return {status:200,responseText:scenario==="absent" ? "<article><body/></article>" : xml};
      }
      if (url.endsWith("-main.pdf")) {
        main++;
        return {status:200,response:Uint8Array.from(env.samplePdf).buffer};
      }
      return {status:404};
    };
    installMockFetch(env,async (url,opts) => {
      if (url.startsWith("https://api.elsevier.com/")) {
        assert(url.endsWith(eid));
        assert.strictEqual(opts.redirect,"error");
        assert.strictEqual(opts.headers["X-ELS-APIKey"],"offline-test");
        files++;
        if (scenario==="cdn") return makeHtmlResponse("denied",{url,status:403});
        return makeFileResponse(makePdfOfSize(2048),{url,contentLength:scenario==="oversize"?5242880:2048});
      }
      assert(!opts.headers["X-ELS-APIKey"]);
      if (url.startsWith("https://ars.els-cdn.com/")) {
        cdn++;
        return makeFileResponse(makePdfOfSize(2048),{url});
      }
      if (url.includes("europepmc/")) return makeHtmlResponse('{"resultList":{"result":[]}}',{url});
      return makeHtmlResponse("<html></html>",{url});
    });
    const batch = await core.runBatch([paper],"pdf",{supplementaryEnabled:true,supplementaryMaxMB:5,
      skipOaPrefetch:true,silentProgress:true,retry:0,delayBetweenRequests:0});
    assert.strictEqual(metadata,1,scenario);
    assert.strictEqual(main,scenario==="new"?1:0);
    const si=batch.results[0].siSummary;
    assert.strictEqual(files,["absent","denied"].includes(scenario)?0:1,scenario);
    assert.strictEqual(cdn,scenario==="cdn"?1:0);
    if (scenario==="absent") assert.match(si.reason,/Elsevier XML 未列出/);
    else if (scenario==="denied") assert.match(si.reason,/XML 查询失败.*403/);
    else if (scenario==="oversize") assert.strictEqual(si.oversize,1);
    else assert.strictEqual(si.downloaded,1,scenario+" "+JSON.stringify(si));
  }
}

async function testPublicPdfFallback() {
  console.log("12) OA main PDF, broken candidates, closed viewer, host suppression and cancellation...");
  for (const scenario of ["pmc", "chain", "closed", "cancel", "none"]) {
    const env = createMockZoteroSandbox();
    const { Zotero, sandbox, seeded } = env;
    const doi = seeded.pAcs1.getField("DOI");
    Zotero.Prefs.set("instpdf.oaFallback", true);
    const stages = [], signal = {}, failedHosts = new Set();
    let opened = 0, native = 0, semantic = 0;
    Zotero.openInViewer = () => {
      opened++;
      if (scenario === "cancel") signal.aborted = true;
      return { closed: true };
    };
    Zotero.Attachments.getFileResolvers = () => [];
    Zotero.Attachments.downloadFirstAvailableFile = async () => {
      native++;
      return null;
    };
    installMockFetch(env, makeFetchRecorder(async url => {
      if (url.includes("europepmc/")) return makeHtmlResponse(JSON.stringify({ resultList: { result: [
        { doi: "10.1000/unrelated", pmcid: "PMC999", isOpenAccess: "Y" },
        { doi, pmcid: "PMC123", isOpenAccess: "Y" }
      ] } }), { url });
      if (url.includes("prefix=PMC123.")) return makeHtmlResponse(
        "<Key>PMC123.1/mmc1.pdf</Key>" + (scenario === "pmc" ? "<Key>PMC123.2/PMC123.2.pdf</Key>" : ""), { url });
      throw Error(url);
    }));
    sandbox.InstPDF_Utils.fetchJsonWithTimeout = async url => {
      if (url.includes("openalex")) return { locations: [{ pdf_url: "https://repo.example/bad.pdf" }] };
      if (url.includes("unpaywall") && scenario === "chain") return { oa_locations: [{ url_for_pdf: "https://repo.example/ok.pdf" }] };
      if (url.includes("semanticscholar")) {
        semantic++;
        if (scenario === "closed") return { openAccessPdf: { url: "https://repo.example/ok.pdf" } };
      }
      return {};
    };
    const downloads = [];
    Zotero.HTTP.download = async (url, path) => {
      downloads.push(url);
      if (url.endsWith("/ok.pdf") || url.endsWith("/PMC123.2.pdf")) env.files.set(path, env.samplePdf);
      else throw Error("HTTP 403");
    };
    const run = item => sandbox.InstPDF_Core.downloadSingle(item, {
      signal, failedHosts, onStage: (it, stage) => stages.push(stage)
    });
    const r = await run(seeded.pAcs1);
    assert(stages.includes("正在兜底检索"), scenario + JSON.stringify(stages));
    assert(!downloads.some(u => u.includes("mmc1") || u.includes("PMC999")));
    if (scenario === "pmc" || scenario === "chain") {
      assert(r.success && opened === 0, scenario + " " + r.error);
      assert(r.source.includes(scenario === "pmc" ? "PMC" : "Unpaywall"));
      if (scenario === "chain") assert(downloads.some(u => u.endsWith("bad.pdf")));
    } else if (scenario === "closed") {
      assert(r.success && r.source.includes("Semantic Scholar"), r.error);
      assert((await run(seeded.pAcs2)).success);
      assert.strictEqual(opened, 1);
    } else if (scenario === "cancel") {
      assert(!r.success && signal.aborted && !semantic && !native);
    } else {
      assert(!r.success && native === 1 && r.source === "未找到公开全文", r.error);
    }
  }
}

async function testPublisherSupplementaryEndpoints() {
  console.log("13) Publisher endpoints, Office files, main PDF exclusion and scoped session reuse...");
  const env = createMockZoteroSandbox();
  const S = env.sandbox.InstPDF_Supplementary;
  const doi = "10.1371/journal.pone.0250001";
  const base = "https://journals.plos.org/plosone/article?id=" + doi;
  const file = "https://journals.plos.org/plosone/article/file?type=supplementary&id=" + doi + ".s001";
  const links = S.extractSupplementaryLinks([
    '<a href="article/file?type=supplementary&amp;id=' + doi + '.s001">S1</a>',
    '<a href="' + file + '">Duplicate</a>',
    '<a href="article/file?id=' + doi + '.s002&amp;type=supplementary-file">S2</a>',
    '<a href="article/file?id=' + doi + '&amp;type=printable">Article PDF</a>',
    '<a href="/cms/main.pdf">Supplementary Information</a>',
    '<a href="/attachment/article.pdf">Download</a>',
    '<a href="/suppl/mainext.pdf">Download</a>',
    '<a href="#MOESM1">SI</a>',
    '<a href="sample_si001.pdf">S3</a>',
    '<a href="/cms/asset?id=42">S4</a>',
    '<link href="/media/MOESM2_ESM.xlsx" />',
    '<a href="attachment?id=7">S6</a>'
  ].join(""), base);
  assert.strictEqual(links.length, 6, JSON.stringify(links));
  assert.strictEqual(links[0].url, file);
  assert(!links.some(l => /printable|main(ext)?\.pdf|article\.pdf/.test(l.url)));
  const check = (ext, bytes, contentType) => S.validateSupplementaryPayload({
    url: base.split("?")[0] + "/suppl/file" + (ext ? "." + ext : ""), bytes, contentType
  });
  for (const [ext, name, type] of [["doc","WordDocument","msword"],["xls","Workbook","vnd.ms-excel"],["ppt","PowerPoint Document","vnd.ms-powerpoint"]]) {
    const data = Buffer.alloc(1536);
    data.set([208,207,17,224,161,177,26,225]);
    data.write(name, 512, "utf16le");
    assert.strictEqual(check("", data, "application/" + type).ext, ext);
    assert(!check(ext, Buffer.from("not an office document"), "application/" + type).ok);
  }
  const zip = new (require("adm-zip"))();
  zip.addFile("[Content_Types].xml", Buffer.from("<Types/>"));
  zip.addFile("ppt/presentation.xml", Buffer.from("<presentation/>"));
  assert.strictEqual(check("", zip.toBuffer(), "application/vnd.openxmlformats-officedocument.presentationml.presentation").ext, "pptx");
  assert.strictEqual(check("", require("zlib").gzipSync("table data"), "application/gzip").ext, "gz");
  assert.strictEqual(check("txt", Buffer.from("Experimental data"), "text/plain").ext, "txt");
  assert(!check("txt", Buffer.from("Access denied"), "text/plain").ok);
  assert(!check("", Buffer.from("<html>Login</html>"), "text/html").ok);
  const target = "https://corpus-prod.f505aadad1e46610c8f8563037eb3c4b.r2.cloudflarestorage.com/asset";
  const requests = [];
  installMockFetch(env, async (url, init) => {
    requests.push([url, init.credentials]);
    if (url === file && init.credentials === "omit") return makeHtmlResponse("denied", {status:403,url});
    if (url === file) return makeRedirectResponse(target);
    if (url === target) return makeFileResponse(zip.toBuffer(), {url, contentType:"application/zip", contentDisposition:'attachment; filename="data.zip"'});
    throw Error("unexpected URL " + url);
  });
  const paper = addPaper(env, {title:"PLOS", doi, hasPdf:true});
  const result = await S.downloadForItem(paper, {enabled:true, doi, verifiedOrigin:"https://journals.plos.org", articleLinks:[links[0]]});
  assert.strictEqual(result.downloaded, 1, JSON.stringify(result));
  assert.deepStrictEqual(requests, [[file,"omit"],[file,"include"],[target,"omit"]]);
  assert.strictEqual((await S.downloadForItem(paper, {enabled:true, doi,articleLinks:[links[0]]})).downloaded, 0);
}

async function testOaTimeoutAndThrottle() {
  console.log("14) OA 429 cooldown, stalled downloads, native timeout and late cleanup...");
  const env = createMockZoteroSandbox();
  const { Zotero, sandbox, seeded } = env;
  Zotero.Prefs.set("instpdf.oaFallback", true);
  const late = [], stages = [], calls = [];
  const original = Zotero.HTTP.request;
  const oldWin = Zotero.getMainWindow;
  Zotero.getMainWindow = () => Object.assign(oldWin(), {
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 5000 ? 25 : ms), clearTimeout
  });
  sandbox.InstPDF_Supplementary.publicPmcPdf = async () => null;
  Zotero.openInViewer = () => ({ closed: true });
  Zotero.HTTP.request = async (method, url, opts) => {
    if (!/api\.(openalex|unpaywall|semanticscholar)|europepmc/.test(url)) return original(method, url, opts);
    calls.push({ url, opts });
    if (url.includes("semanticscholar")) throw Object.assign(Error("HTTP 429"), { status:429 });
    if (url.includes("unpaywall")) return new Promise(() => {});
    return { status:200, responseText: JSON.stringify(url.includes("openalex")
      ? {locations:[{pdf_url:"https://repo.example/late.pdf"}]} : {}) };
  };
  const hang = file => new Promise(resolve => {
    late.push(() => { env.files.set(file, env.samplePdf); resolve({ url:"https://repo.example/late.pdf" }); });
  });
  Zotero.HTTP.download = async (url, file) => {
    if (url.includes("repo.example")) return hang(file);
    throw Error("403");
  };
  Zotero.Attachments.getFileResolvers = () => [];
  Zotero.Attachments.downloadFirstAvailableFile = (resolvers, file) => hang(file);
  const items = [seeded.pAcs1, seeded.pAcs2, seeded.pAcs3];
  const result = await sandbox.InstPDF_Core.runBatch(items, "pdf", {
    concurrency: 1, delayBetweenRequests: 0, retry: 0, skipOaPrefetch:true,
    silentProgress:true, onStage: (item, stage) => stages.push(stage)
  });
  assert.strictEqual(result.failed, 3);
  assert.strictEqual(calls.filter(c=>c.url.includes("semanticscholar")).length, 1);
  assert(calls.every(c => c.opts.errorDelayMax === 0 && c.opts.noRetryOnThrottle === true));
  assert(stages.includes("兜底检索 · Unpaywall") && stages.includes("兜底检索 · Zotero 内置查找"));
  assert.strictEqual(late.length, 6);
  for (const resolve of late) resolve();
  await new Promise(r => setTimeout(r, 10));
  assert(items.every(item => item.getAttachments().length === 0));
  assert(![...env.files.keys()].some(f => /(?:native-|oa-).*\.pdf$/.test(f)));
}

async function testStaggeredFallback() {
  console.log("15) Staggered OA, single import, cancellation, DOI checks and adaptive order...");
  for (const scenario of ["hedge", "open", "fast", "double"]) {
    const { sandbox, Zotero, seeded, files, samplePdf } = createMockZoteroSandbox();
    Zotero.Prefs.set("instpdf.oaFallback", true);
    const win = Zotero.getMainWindow;
    Zotero.getMainWindow = () => Object.assign(win(), {
      setTimeout: (fn, ms) => setTimeout(fn, ms === 1500 ? 15 : ms), clearTimeout
    });
    const doi = seeded.pAcs1.getField("DOI");
    const calls = [], downloads = [];
    let cancelCount = 0, release, pmcCalls = 0;
    sandbox.InstPDF_Supplementary.publicPmcPdf = async () => {
      pmcCalls++;
      return scenario === "open" ? null : "https://repo.example/pmc.pdf";
    };
    sandbox.InstPDF_Utils.fetchJsonWithTimeout = async url => {
      calls.push(url);
      if (url.includes("openalex") && scenario !== "open") {
        return { locations: [{ pdf_url: "https://repo.example/second.pdf" }] };
      }
      if (url.includes("openaire")) {
        const row = (id,access,name) => ({metadata:{"oaf:entity":{"oaf:result":{
          pid:{$:id}, children:{instance:{accessright:{"@classid":access},webresource:{url:{$:"https://repo.example/" + name}}}}
        }}}});
        return {response:{results:{result:[row("10.1234/other","OPEN","wrong.pdf"),
          row(doi,"CLOSED","closed.pdf"),row(doi,"OPEN","correct.pdf")]}}};
      }
      return {};
    };
    Zotero.HTTP.download = async (url, file, opts) => {
      if (!url.startsWith("https://repo.example/")) throw Error("403");
      downloads.push(url);
      if (url.endsWith("pmc.pdf") && scenario !== "fast") {
        await new Promise(resolve => {
          release = resolve;
          opts.cancellerReceiver(() => { cancelCount++; resolve(); });
        });
      } else if (scenario === "double" && release) release();
      files.set(file, samplePdf);
    };
    const out = await sandbox.InstPDF_Core.downloadSingle(seeded.pAcs1);
    await new Promise(r=>setTimeout(r,10));
    assert(out.success, scenario);
    assert.strictEqual(seeded.pAcs1.getAttachments().length,1);
    assert(![...files.keys()].some(f => /oa-.*\.pdf$/.test(f)));
    if (scenario === "open") assert.deepStrictEqual(downloads,["https://repo.example/correct.pdf"]);
    if (scenario === "fast") assert.strictEqual(calls.filter(u=>u.includes("openalex")).length,0);
    if (scenario === "hedge") {
      assert.strictEqual(cancelCount,1);
      assert(out.source.includes("OpenAlex"));
      assert((await sandbox.InstPDF_Core.downloadSingle(seeded.pAcs2)).success);
      assert.strictEqual(pmcCalls,1,"successful source should be tried first on same DOI prefix");
    }
  }
}

async function main() {
  await testPrefsAndUiToggle();
  testUrlValidationAndExtraction();
  testPayloadValidation();
  await testBoundedStreamingAndRedirects();
  await testDownloadForItemFlow();
  await testMultiOutcomeAndCancel();
  await testJobManagerSkipExistingSiOnlyAndSerialization();
  await testNewMainSuccessThenSiAndSiFailureSeparate();
  await testImmediateVerification();
  await testPublicSiDiscovery();
  await testElsevierInventory();
  await testPublicPdfFallback();
  await testPublisherSupplementaryEndpoints();
  await testOaTimeoutAndThrottle();
  await testStaggeredFallback();
  console.log("\nALL SI TESTS PASSED!");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("SI TEST FAILED:", err);
    process.exit(1);
  });
}

module.exports = { main };
