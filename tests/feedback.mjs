import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import worker from "../feedback-worker/worker.mjs";

const root = "zotero-pdf-downloader/chrome/content/";
const script = fs.readFileSync(root + "scripts/core/feedback.js", "utf8");
const html = fs.readFileSync(root + "download-center.xhtml", "utf8");
const nodes = Object.fromEntries([...html.matchAll(/id="fb-([\w-]+)"/g)].map(m => [m[1], { focus() {}, showModal() {}, select() {} }]));
const job = { label: "secret", params: { collectionName: "secret", concurrency: 5 }, progress: { completed: 39, total: 50 },
  lanes: { active: { oa: 3 }, limits: { oa: 3 } },
  items: [{ title: "secret", doi: "10.1234/hidden", status: "failed", error: "HTTP 403 secret", siSummary: { error: 1, reason: "超时 secret" } }] };
const z = { version: "8.0.1", isWin: true, InstPDF: { version: "1.6.0" } };
let calls = 0, isPrivate = true, allowed = true, sentBody;
const limit = async () => ({ success: allowed });
const env = { LIMIT: { limit }, TOTAL: { limit }, FEEDBACK_REPO: "owner/reports", GITHUB_TOKEN: "mock" };
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  calls++;
  assert.equal(opts.headers.Authorization, "Bearer mock");
  if (url.endsWith("/issues")) {
    sentBody = JSON.parse(opts.body).body;
    return Response.json({ number: 42, private_field: "secret" }, { status: 201 });
  }
  return Response.json({ private: isPrivate, has_issues: true, full_name: env.FEEDBACK_REPO });
};
const endpoint = "https://example.org/feedback";
const post = report => worker.fetch(new Request(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ report }) }), env);
function open(online) {
  const ctx = vm.createContext({
    document: { getElementById: id => nodes[id.slice(3)] }, setTimeout, clearTimeout, AbortController,
    fetch: (url, opts) => worker.fetch(new Request(url, opts), env)
  });
  vm.runInContext(online ? script.replace('const endpoint = "";', 'const endpoint = "' + endpoint + '";') : script, ctx);
  ctx.InstPDF_Feedback.bind(z, () => job);
  nodes.open.onclick();
  nodes.description.value = "卡住了\nAPI Key: secret\nhttps://example.org/secret\n10.1234/hidden\nC:\\Users\\secret";
  nodes.description.oninput();
}
try {
  open(false);
  assert(nodes.send.disabled);
  assert.doesNotMatch(nodes.preview.value, /secret|hidden/);
  assert.match(nodes.preview.value, /39\/50.*\n.*并发 5/s);
  assert.match(nodes.preview.value, /公开全文 3\/3/);
  assert.match(nodes.preview.value, /HTTP 403 × 1/);
  nodes.include.checked = false;
  nodes.include.onchange();
  assert.doesNotMatch(nodes.preview.value, /39\/50/);
  open(true);
  assert.equal(calls, 0);
  await Promise.all([nodes.send.onclick(), nodes.send.onclick()]);
  assert.equal(calls, 2);
  assert.equal(sentBody, nodes.preview.value.split("\n").map(s => "    " + s).join("\n"));
  assert.match(nodes.status.textContent, /#42/);
  assert(nodes.send.disabled);
  isPrivate = false;
  assert.equal((await post("测试")).status, 503);
  assert.equal(calls, 3);
  for (const text of ["", "token=secret", "x".repeat(14000), "https://example.org"]) assert.equal((await post(text)).status, 400);
  allowed = false;
  assert.equal((await post("测试")).status, 429);
  assert.equal(calls, 3);
  console.log("Feedback: preview, privacy, consent, deduplication, private destination and limits passed");
} finally {
  globalThis.fetch = originalFetch;
}
