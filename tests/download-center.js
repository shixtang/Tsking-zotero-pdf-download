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

function readJobsFile(env) {
  const buf = env.files.get(JOBS_FILE);
  if (!buf) return null;
  return JSON.parse(buf.toString("utf8"));
}

function installDownloadGate(env, { gateOnCall = null } = {}) {
  const calls = [];
  let releaseGate = null;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      releaseGate();
    }
  };
  const original = env.Zotero.HTTP.download.bind(env.Zotero.HTTP);
  env.Zotero.HTTP.download = async (url, filePath, options) => {
    calls.push({ url, filePath });
    if (gateOnCall !== null && calls.length === gateOnCall) {
      await gate;
    }
    return original(url, filePath, options);
  };
  return { calls, release };
}

function getJobOrThrow(env, jobId) {
  const job = env.sandbox.InstPDF_JobManager.getJob(jobId);
  assert(job, `Expected job ${jobId} to exist`);
  return job;
}

async function waitJobSettled(env, jobId, label) {
  return waitFor(
    () => {
      const j = getJobOrThrow(env, jobId);
      return !["queued", "running"].includes(j.status) ? j : false;
    },
    { label: label || `job ${jobId} settled` }
  );
}

async function testMenuAndCenterIntegration() {
  console.log("1) Testing menu -> JobManager -> download center integration, recursive collection mode, and Tools menu...");
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero, seeded, rootCol } = env;
  const { InstPDF_Menu, InstPDF_JobManager } = sandbox;

  const openCalls = [];
  const centerWin = {
    closed: false,
    focused: 0,
    selectedJobId: null,
    focus() {
      this.focused++;
    },
    close() {
      this.closed = true;
    },
    addEventListener() {},
    InstPDF_DownloadCenter: {
      selectJob(id) {
        this.selectedJobId = id;
      }
    }
  };
  const fakeMain = {
    Zotero,
    openDialog(url, name, features, args) {
      openCalls.push({ url, name, features, args });
      return centerWin;
    }
  };
  Zotero.getMainWindow = () => fakeMain;

  // Right-click item download -> JobManager -> auto-open center with jobId
  await InstPDF_Menu.handleItemDownload(null, { items: [seeded.pSpringer] });
  await waitFor(() => openCalls.length === 1, { label: "download center auto-open for item" });
  assert.strictEqual(openCalls[0].url, "chrome://instpdf/content/download-center.xhtml");
  const itemJobId = openCalls[0].args && openCalls[0].args.jobId;
  assert(itemJobId, "openDialog should receive jobId");
  let itemJob = getJobOrThrow(env, itemJobId);
  assert.strictEqual(itemJob.source, "menu");
  assert.strictEqual(itemJob.params.silentProgress, true, "menu jobs default to silent progress");
  assert.strictEqual(itemJob.params.interactiveMode, "full");
  await waitJobSettled(env, itemJobId, "menu item job settled");
  itemJob = getJobOrThrow(env, itemJobId);
  assert.strictEqual(itemJob.progress.success, 1);

  // Re-opening reuses window and forwards jobId selection
  const reopened = InstPDF_Menu.openDownloadCenter({ jobId: "another-job" });
  assert.strictEqual(reopened, centerWin);
  assert.strictEqual(centerWin.focused, 1);
  assert.strictEqual(centerWin.InstPDF_DownloadCenter.selectedJobId, "another-job");
  assert.strictEqual(openCalls.length, 1, "existing center window should be reused");
  InstPDF_Menu.closeDownloadCenter();
  assert.strictEqual(centerWin.closed, true);

  // Collection download preserves recursive prompt choice and routes via JobManager
  const childCol = {
    id: 999,
    key: "COL_SUB",
    name: "Sub",
    libraryID: 1,
    getChildItems: () => [],
    getChildCollections: () => []
  };
  rootCol.getChildCollections = () => [childCol];
  let promptSeen = null;
  sandbox.Services.prompt.confirmEx = (win, title, text, flags, btn0, btn1, btn2) => {
    promptSeen = { title, text, btn0, btn2 };
    return 0; // include all subcollections
  };

  openCalls.length = 0;
  centerWin.closed = false;
  await InstPDF_Menu.handleCollectionDownload(null, { collection: rootCol });
  await waitFor(() => openCalls.length === 1, { label: "download center auto-open for collection" });
  assert(promptSeen, "Collection with subcollections must still prompt for recursive scope");
  const collJobId = openCalls[0].args.jobId;
  const collJob = getJobOrThrow(env, collJobId);
  assert.strictEqual(collJob.params.recursive, true);
  assert(collJob.label.includes("含子集合"), "recursive collection label should be preserved");
  assert.strictEqual(collJob.source, "menu");
  // Stop the collection job early (ACS items would await verification)
  InstPDF_JobManager.cancelJob(collJobId);
  await waitFor(
    () => {
      const j = getJobOrThrow(env, collJobId);
      return j.status === "cancelled" || j.status === "awaiting_verification" || j.status === "completed";
    },
    { label: "collection job stopped" }
  );
  InstPDF_Menu.closeDownloadCenter();

  // Tools menu registration exposes Download Task Center on Zotero 8-10 MenuManager path
  const registrations = [];
  Zotero.MenuManager = {
    registerMenu(cfg) {
      registrations.push(cfg);
      return `reg-${registrations.length}`;
    },
    unregisterMenu() {}
  };
  assert.strictEqual(InstPDF_Menu.initGlobal("test-plugin@example.org"), true);
  const toolsReg = registrations.find((r) => r.target === "main/menubar/tools");
  assert(toolsReg, "Tools menu registration should exist");
  const centerMenu = toolsReg.menus.find((m) => m.l10nID === "instpdf-menu-download-center");
  assert(centerMenu, "Tools menu should include download center item");
  openCalls.length = 0;
  centerWin.closed = false;
  centerMenu.onCommand(null, null);
  assert.strictEqual(openCalls.length, 1, "Tools center command should open center");
  InstPDF_Menu.closeDownloadCenter();
  InstPDF_Menu.destroy();
}

async function testPauseStopsDispatchAndResumes() {
  console.log("2) Testing pause stops new dispatch, in-flight finishes, resume continues remaining, and unsubscribe...");
  const env = createMockZoteroSandbox();
  const { InstPDF_JobManager } = env.sandbox;
  const { seeded } = env;
  const gate = installDownloadGate(env, { gateOnCall: 1 });

  let eventCount = 0;
  const unsubscribe = InstPDF_JobManager.subscribe(() => {
    eventCount++;
  });

  try {
    const start = await InstPDF_JobManager.startDownloadJob({
      itemKeys: [seeded.pSpringer.key, seeded.pExisting.key],
      mode: "pdf",
      interactiveMode: "relay",
      silentProgress: true,
      skipExisting: false,
      concurrency: 1,
      retry: 0
    });
    assert.strictEqual(start.ok, true);
    const jobId = start.jobId;

    await waitFor(() => gate.calls.length === 1, { label: "first item dispatch" });
    assert.strictEqual(getJobOrThrow(env, jobId).items[0].status, "running");

    const pauseRes = InstPDF_JobManager.pauseJob(jobId);
    assert.strictEqual(pauseRes.ok, true);
    assert.strictEqual(getJobOrThrow(env, jobId).status, "paused");

    gate.release();
    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.items[0].status === "success" && j.status === "paused";
      },
      { label: "in-flight item completion while paused" }
    );

    await delay(180);
    assert.strictEqual(gate.calls.length, 1, "Pause must not dispatch a new item");
    let job = getJobOrThrow(env, jobId);
    assert.strictEqual(job.status, "paused");
    assert.strictEqual(job.items[0].status, "success");
    assert.strictEqual(job.items[1].status, "pending");
    assert.strictEqual(job.progress.pending, 1);

    // clearFinishedJobs must not remove active/paused jobs
    const clearRes = InstPDF_JobManager.clearFinishedJobs();
    assert.strictEqual(clearRes.ok, true);
    assert(getJobOrThrow(env, jobId), "Paused job must survive clearFinishedJobs");

    assert(eventCount > 0, "Subscribed listener should receive events");
    unsubscribe();
    const countAfterUnsubscribe = eventCount;

    const resumeRes = await InstPDF_JobManager.resumeJob(jobId);
    assert.strictEqual(resumeRes.ok, true);
    assert.strictEqual(getJobOrThrow(env, jobId).status, "running");

    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.status === "completed";
      },
      { label: "resumed job completion" }
    );

    assert.strictEqual(gate.calls.length, 2, "Resume should dispatch remaining item");
    job = getJobOrThrow(env, jobId);
    assert.strictEqual(job.progress.success, 2);
    assert.strictEqual(job.progress.pending, 0);
    assert.strictEqual(job.progress.percent, 100);
    assert.strictEqual(eventCount, countAfterUnsubscribe, "Unsubscribe must stop event delivery");
  } finally {
    gate.release();
  }
}

async function testCancelNeverOverwrittenAndResumeRemaining() {
  console.log("3) Testing cancel stops dispatch, keeps attachments, is never overwritten, and resumes remaining only...");
  const env = createMockZoteroSandbox();
  const { InstPDF_JobManager } = env.sandbox;
  const { seeded } = env;
  const gate = installDownloadGate(env, { gateOnCall: 1 });

  try {
    const start = await InstPDF_JobManager.startDownloadJob({
      itemKeys: [seeded.pSpringer.key, seeded.pExisting.key],
      mode: "pdf",
      interactiveMode: "relay",
      silentProgress: true,
      skipExisting: false,
      concurrency: 1,
      retry: 0
    });
    assert.strictEqual(start.ok, true);
    const jobId = start.jobId;

    await waitFor(() => gate.calls.length === 1, { label: "first item dispatch before cancel" });
    const cancelRes = InstPDF_JobManager.cancelJob(jobId);
    assert.strictEqual(cancelRes.ok, true);
    assert.strictEqual(getJobOrThrow(env, jobId).status, "cancelled", "Cancel should mark status immediately");

    gate.release();
    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.items[0].status === "success" && j.status === "cancelled";
      },
      { label: "in-flight item completion after cancel" }
    );
    await delay(120);

    let job = getJobOrThrow(env, jobId);
    assert.strictEqual(job.status, "cancelled", "Completion must never overwrite cancelled status");
    assert.strictEqual(job.items[0].status, "success");
    assert.strictEqual(job.items[1].status, "pending");
    assert.strictEqual(gate.calls.length, 1, "Cancel must not dispatch a new item");
    assert(
      seeded.pSpringer.getAttachments().length > 0,
      "In-flight completed attachment must be preserved after cancel"
    );

    await InstPDF_JobManager.flushPersistence();
    let persisted = readJobsFile(env);
    let persistedJob = persisted.jobs.find((j) => j.id === jobId);
    assert(persistedJob, "Cancelled job should be persisted");
    assert.strictEqual(persistedJob.status, "cancelled");
    assert.strictEqual(persistedJob.items[0].status, "success");
    assert.strictEqual(persistedJob.items[1].status, "pending");

    const firstUrl = gate.calls[0].url;
    const resumeRes = await InstPDF_JobManager.resumeJob(jobId);
    assert.strictEqual(resumeRes.ok, true);
    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.status === "completed";
      },
      { label: "cancelled job remaining resume" }
    );

    job = getJobOrThrow(env, jobId);
    assert.strictEqual(job.progress.success, 2);
    assert.strictEqual(gate.calls.length, 2, "Resume should only dispatch the remaining pending item");
    assert.strictEqual(
      gate.calls.filter((c) => c.url === firstUrl).length,
      1,
      "Completed item must not be downloaded again"
    );
  } finally {
    gate.release();
  }
}

async function testRetryFailedOnlyAndClearFinished() {
  console.log("4) Testing retry failed only (not completed items) and clear finished records...");
  const env = createMockZoteroSandbox();
  const { sandbox } = env;
  const { seeded } = env;
  const { InstPDF_JobManager } = sandbox;

  const start = await InstPDF_JobManager.startDownloadJob({
    itemKeys: [seeded.pSpringer.key, seeded.pNoDoi.key],
    mode: "pdf",
    interactiveMode: "relay",
    silentProgress: true,
    concurrency: 1,
    retry: 0
  });
  assert.strictEqual(start.ok, true);
  const jobId = start.jobId;

  await waitJobSettled(env, jobId, "initial job with one failure");
  let job = getJobOrThrow(env, jobId);
  assert.strictEqual(job.progress.success, 1);
  assert.strictEqual(job.progress.failed, 1);
  assert.strictEqual(job.items.find((i) => i.itemKey === seeded.pNoDoi.key).status, "failed");
  assert(job.items.find((i) => i.itemKey === seeded.pNoDoi.key).error, "Failure reason should be recorded");

  const originalRunBatch = sandbox.InstPDF_Core.runBatch;
  const recordedBatches = [];
  sandbox.InstPDF_Core.runBatch = async (items, mode, options) => {
    recordedBatches.push(items.map((it) => it.key));
    return originalRunBatch(items, mode, options);
  };

  const retryRes = await InstPDF_JobManager.retryFailedItems(jobId);
  assert.strictEqual(retryRes.ok, true);
  assert.strictEqual(retryRes.retryCount, 1);
  await waitFor(
    () => recordedBatches.length === 1 && getJobOrThrow(env, jobId).status === "completed",
    { label: "retry failed job completion" }
  );
  assert.strictEqual(recordedBatches[0].length, 1, "Retry must only include failed items");
  assert.strictEqual(recordedBatches[0][0], seeded.pNoDoi.key, "Retry must only include failed items");
  job = getJobOrThrow(env, jobId);
  assert.strictEqual(job.items.find((i) => i.itemKey === seeded.pSpringer.key).status, "success");
  assert.strictEqual(job.progress.success, 1);
  assert.strictEqual(job.progress.failed, 1);

  const clearRes = InstPDF_JobManager.clearFinishedJobs();
  assert.strictEqual(clearRes.ok, true);
  assert(clearRes.removedIds.includes(jobId));
  assert.strictEqual(InstPDF_JobManager.getJob(jobId), null, "Finished job should be cleared");
}

async function testSkipPendingItems() {
  console.log("5) Testing skip pending items while paused marks remaining skipped and keeps completed...");
  const env = createMockZoteroSandbox();
  const { InstPDF_JobManager } = env.sandbox;
  const { seeded } = env;
  const gate = installDownloadGate(env, { gateOnCall: 1 });

  try {
    const start = await InstPDF_JobManager.startDownloadJob({
      itemKeys: [seeded.pSpringer.key, seeded.pExisting.key],
      mode: "pdf",
      interactiveMode: "relay",
      silentProgress: true,
      skipExisting: false,
      concurrency: 1,
      retry: 0
    });
    assert.strictEqual(start.ok, true);
    const jobId = start.jobId;

    await waitFor(() => gate.calls.length === 1, { label: "first item dispatch before skip" });
    InstPDF_JobManager.pauseJob(jobId);
    gate.release();
    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.items[0].status === "success" && j.status === "paused";
      },
      { label: "paused first item completion" }
    );

    const skipRes = InstPDF_JobManager.skipPendingItems(jobId);
    assert.strictEqual(skipRes.ok, true);
    await waitFor(
      () => {
        const j = getJobOrThrow(env, jobId);
        return j.status === "completed";
      },
      { label: "skip pending finalization" }
    );

    const job = getJobOrThrow(env, jobId);
    assert.strictEqual(job.items[0].status, "success");
    assert.strictEqual(job.items[1].status, "skipped");
    assert.strictEqual(job.progress.success, 1);
    assert.strictEqual(job.progress.skipped, 1);
    assert.strictEqual(job.progress.pending, 0);
    assert.strictEqual(gate.calls.length, 1, "Skip must not dispatch pending items");
  } finally {
    gate.release();
  }
}

async function testPersistenceSanitizationAndKeys() {
  console.log("6) Testing persistence schema, libraryID+key records, and no secret leakage...");
  const env = createMockZoteroSandbox();
  const { InstPDF_JobManager } = env.sandbox;
  const { seeded } = env;

  const secrets = {
    elsevierApiKey: "mock-elsevier",
    apiKey: "SECRET_GENERIC_API_KEY_456",
    token: "SECRET_TOKEN_789",
    authorization: "Bearer SECRET_AUTH_ABC",
    password: "SECRET_PASSWORD_DEF",
    cookie: "SECRET_COOKIE_GHI"
  };

  const start = await InstPDF_JobManager.startDownloadJob({
    itemKeys: [seeded.pSpringer.key, seeded.pNoDoi.key],
    mode: "pdf",
    interactiveMode: "relay",
    silentProgress: true,
    source: "mcp",
    ...secrets
  });
  assert.strictEqual(start.ok, true);
  const jobId = start.jobId;
  await waitJobSettled(env, jobId, "persistence job settled");
  await InstPDF_JobManager.flushPersistence();

  const rawText = env.files.get(JOBS_FILE).toString("utf8");
  for (const value of Object.values(secrets)) {
    assert(!rawText.includes(value), `Persisted job file must not contain secret value: ${value}`);
  }
  for (const key of Object.keys(secrets)) {
    assert(!rawText.includes(`"${key}"`), `Persisted job file must not contain secret key: ${key}`);
  }

  const snapshot = JSON.parse(rawText);
  assert.strictEqual(snapshot.version, 1);
  assert(snapshot.updatedAt, "Snapshot should have updatedAt");
  const persisted = snapshot.jobs.find((j) => j.id === jobId);
  assert(persisted, "Job should be persisted");
  assert.strictEqual(persisted.status, "completed");
  assert.strictEqual(persisted.source, "mcp");
  assert.strictEqual(persisted.params.silentProgress, true);
  assert.strictEqual(persisted.params.libraryID, 1);
  assert.strictEqual(persisted.params.apiKey, undefined);
  assert.strictEqual(persisted.params.elsevierApiKey, undefined);

  const recSpringer = persisted.items.find((it) => it.itemKey === seeded.pSpringer.key);
  const recNoDoi = persisted.items.find((it) => it.itemKey === seeded.pNoDoi.key);
  assert(recSpringer && recNoDoi, "Persisted item records should be keyed by itemKey");
  assert.strictEqual(recSpringer.libraryID, 1);
  assert.strictEqual(recNoDoi.libraryID, 1);
  assert.strictEqual(recSpringer.status, "success");
  assert.strictEqual(recNoDoi.status, "failed");
  assert(recNoDoi.error, "Failure reason should persist");
}

async function testShutdownSnapshotNoOverwriteAndRestartManualResume() {
  console.log("7) Testing shutdown snapshot (paused, no in-flight overwrite) and restart manual resume without re-download...");
  const env1 = createMockZoteroSandbox();
  const { InstPDF_JobManager } = env1.sandbox;
  const { seeded } = env1;
  const gate = installDownloadGate(env1, { gateOnCall: 2 });

  try {
    const start = await InstPDF_JobManager.startDownloadJob({
      itemKeys: [seeded.pSpringer.key, seeded.pExisting.key, seeded.pNoDoi.key],
      mode: "pdf",
      interactiveMode: "relay",
      silentProgress: true,
      skipExisting: false,
      concurrency: 1,
      retry: 0
    });
    assert.strictEqual(start.ok, true);
    const jobId = start.jobId;

    // First item completes, second is in-flight, third pending.
    await waitFor(() => gate.calls.length === 2, { label: "second item in-flight before shutdown" });
    let job = getJobOrThrow(env1, jobId);
    assert.strictEqual(job.items[0].status, "success");
    assert.strictEqual(job.items[1].status, "running");
    assert.strictEqual(job.items[2].status, "pending");

    await InstPDF_JobManager.shutdown();
    let snapshot = readJobsFile(env1);
    let persistedJob = snapshot.jobs.find((j) => j.id === jobId);
    assert(persistedJob, "Shutdown snapshot should contain active job");
    assert.strictEqual(persistedJob.status, "paused", "Shutdown must snapshot active job as paused");
    assert.strictEqual(persistedJob.items[0].status, "success");
    assert.strictEqual(persistedJob.items[1].status, "pending", "Running item must reset to pending in snapshot");
    assert.strictEqual(persistedJob.items[2].status, "pending");
    assert(persistedJob.summary.includes("手动"), "Shutdown snapshot should tell user to resume manually");

    // Release the in-flight download; shutdown guard must prevent it overwriting the snapshot.
    gate.release();
    await delay(220);
    snapshot = readJobsFile(env1);
    persistedJob = snapshot.jobs.find((j) => j.id === jobId);
    assert.strictEqual(persistedJob.status, "paused", "In-flight completion must not overwrite shutdown snapshot");
    assert.strictEqual(persistedJob.items[0].status, "success");
    assert.strictEqual(persistedJob.items[1].status, "pending");
    assert.strictEqual(persistedJob.items[2].status, "pending");

    const persistedText = env1.files.get(JOBS_FILE).toString("utf8");

    // Simulate a fresh Zotero session loading the same data directory.
    const env2 = createMockZoteroSandbox();
    env2.files.set(JOBS_FILE, Buffer.from(persistedText, "utf8"));
    const dlCalls = [];
    const originalDownload = env2.Zotero.HTTP.download.bind(env2.Zotero.HTTP);
    env2.Zotero.HTTP.download = async (url, filePath, options) => {
      dlCalls.push(url);
      return originalDownload(url, filePath, options);
    };

    const loadRes = await env2.sandbox.InstPDF_JobManager.init();
    assert.strictEqual(loadRes.ok, true);
    assert(loadRes.loaded >= 1, "Persisted job should load");
    const loadedJob = getJobOrThrow(env2, jobId);
    assert.strictEqual(loadedJob.status, "paused");
    assert.strictEqual(loadedJob.items[0].status, "success");
    assert.strictEqual(loadedJob.items[1].status, "pending");
    assert.strictEqual(loadedJob.items[2].status, "pending");
    assert.strictEqual(loadedJob.progress.success, 1);

    // Must NOT auto-run after restart.
    await delay(180);
    assert.strictEqual(dlCalls.length, 0, "Persisted jobs must not auto-run on load");

    const resumeRes = await env2.sandbox.InstPDF_JobManager.resumeJob(jobId);
    assert.strictEqual(resumeRes.ok, true);
    assert.strictEqual(resumeRes.resumedCount, 2, "Only remaining pending items should resume");
    await waitFor(
      () => {
        const j = getJobOrThrow(env2, jobId);
        return j.status === "completed";
      },
      { label: "restarted job manual resume completion" }
    );

    const resumedJob = getJobOrThrow(env2, jobId);
    assert.strictEqual(resumedJob.progress.success, 2);
    assert.strictEqual(resumedJob.progress.failed, 1);
    assert.strictEqual(resumedJob.items[0].status, "success");
    assert.strictEqual(resumedJob.items[0].itemKey, seeded.pSpringer.key);
    assert.strictEqual(dlCalls.length, 1, "Only the remaining downloadable item should be fetched");
    assert(
      !dlCalls.some((u) => u.includes(seeded.pSpringer.getField("DOI"))),
      "Completed item must never be re-downloaded after restart"
    );
  } finally {
    gate.release();
  }
}

function testDownloadCenterHelpersAndMarkup() {
  console.log("8) Testing download center filter/count helpers, mini/full markup, and dark-mode styles...");
  const scriptPath = path.join(
    ROOT,
    "zotero-pdf-downloader",
    "chrome",
    "content",
    "download-center.js"
  );
  const code = fs.readFileSync(scriptPath, "utf8");
  const win = { addEventListener() {} };
  const ctx = { window: win, setTimeout, clearTimeout, console };
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: "download-center.js" });
  const dc = win.InstPDF_DownloadCenter;
  assert(dc, "download-center.js should expose InstPDF_DownloadCenter");

  const items = [
    {
      title: "ACS Paper",
      publisher: "ACS",
      status: "needs_verification",
      error: "",
      doi: "10.1021/jacs.5b00001",
      verificationHost: "pubs.acs.org"
    },
    {
      title: "Springer Paper",
      publisher: "Springer",
      status: "failed",
      error: "HTTP 403 Forbidden",
      doi: "10.1007/s12345-025-0002"
    },
    {
      title: "Skipped Paper",
      publisher: "Wiley",
      status: "skipped",
      error: "用户跳过待处理项",
      doi: "10.1002/abc"
    }
  ];

  assert.strictEqual(dc.filterItems(items, "failed", "").length, 1);
  assert.strictEqual(dc.filterItems(items, "all", "acs").length, 1);
  assert.strictEqual(dc.filterItems(items, "all", "springer").length, 1);
  assert.strictEqual(dc.filterItems(items, "all", "403").length, 1);
  assert.strictEqual(dc.filterItems(items, "all", "pubs.acs.org").length, 1);
  assert.strictEqual(dc.filterItems(items, "pending", "").length, 0);

  const counts = dc.getCounts({
    progress: { total: 4, success: 1, needsVerification: 1, failed: 1, skipped: 0, completed: 3, percent: 75 }
  });
  assert.strictEqual(counts.success, 1);
  assert.strictEqual(counts.needsVerification, 1);
  assert.strictEqual(counts.failed, 1);
  assert.strictEqual(counts.skipped, 0);
  assert.strictEqual(counts.remaining, 1);
  assert.strictEqual(counts.percent, 75);
  assert.strictEqual(dc.getStatusLabel("awaiting_verification"), "待按站验证");
  assert.strictEqual(dc.getItemStatusLabel("needs_verification"), "待验证");

  const xhtml = fs.readFileSync(
    path.join(ROOT, "zotero-pdf-downloader", "chrome", "content", "download-center.xhtml"),
    "utf8"
  );
  for (const id of [
    "full-view",
    "mini-view",
    "task-list",
    "progress-fill",
    "stat-success",
    "stat-needs-verification",
    "stat-failed",
    "stat-skipped",
    "stat-pending",
    "verification-groups",
    "filter-status",
    "filter-search",
    "items-list",
    "btn-pause",
    "btn-resume",
    "btn-cancel",
    "btn-retry-failed",
    "btn-skip-pending",
    "btn-clear-finished",
    "btn-mini",
    "mini-drag"
  ]) {
    assert(xhtml.includes(`id="${id}"`), `download-center.xhtml should include #${id}`);
  }

  const css = fs.readFileSync(
    path.join(ROOT, "zotero-pdf-downloader", "chrome", "content", "download-center.css"),
    "utf8"
  );
  assert(css.includes("prefers-color-scheme: dark"), "Download center CSS should support dark mode");
  assert(css.includes("-moz-window-dragging: drag"), "Mini header should be draggable");
}

function testMenuLifecycle() {
  console.log("9) Menu lifecycle: early windows, stale XUL, reload and legacy fallback...");
  const { Zotero, sandbox } = createMockZoteroSandbox();
  const menu = sandbox.InstPDF_Menu;
  const nodes = [];
  const parent = { appendChild(node) { nodes.push(node); } };
  const win = { document: {
    getElementById(id) {
      if (["zotero-itemmenu", "zotero-collectionmenu", "menu_ToolsPopup"].includes(id)) return parent;
      return nodes.find(n => n.id === id);
    },
    querySelectorAll(selector) { return nodes.filter(n => "#" + n.id === selector); },
    createXULElement() {
      return { setAttribute() {}, addEventListener() {}, remove() {
        const index = nodes.indexOf(this);
        if (index >= 0) nodes.splice(index, 1);
      } };
    }
  } };
  Zotero.version = "10.0.1";
  Zotero.getMainWindows = () => [win];
  delete Zotero.MenuManager;
  nodes.push({ id: "another-plugin" });
  menu.addToWindow(win);
  assert.strictEqual(nodes.length, 1, "Early window must not create legacy menus");
  menu.initGlobal();
  menu.addToWindow(win);
  assert.strictEqual(nodes.length, 1, "A late native API does not imply Zotero 7");
  for (const id of ["instpdf-collmenu-download", "instpdf-collmenu-download", "instpdf-collmenu-ai"]) {
    nodes.push(Object.assign(win.document.createXULElement(), { id }));
  }
  const active = new Set();
  let calls = 0;
  Zotero.MenuManager = {
    registerMenu(cfg) { calls++; active.add(cfg.target); return cfg.target; },
    unregisterMenu(id) { active.delete(id); }
  };
  menu.addToWindow(win);
  menu.initGlobal();
  menu.initGlobal();
  menu.addToWindow(win);
  assert.strictEqual(calls, 3);
  assert.strictEqual(active.size, 3);
  assert.deepStrictEqual(nodes.map(n => n.id), ["another-plugin"]);
  menu.destroy();
  assert.strictEqual(active.size, 0);
  menu.initGlobal();
  assert.strictEqual(calls, 6);
  menu.destroy();
  Zotero.MenuManager.registerMenu = () => false;
  menu.initGlobal();
  menu.addToWindow(win);
  assert.strictEqual(nodes.length, 1, "Native registration failure must not create duplicates");
  menu.destroy();
  delete Zotero.MenuManager;
  Zotero.version = "7.0.15";
  menu.initGlobal();
  menu.addToWindow(win);
  menu.addToWindow(win);
  assert.strictEqual(nodes.length, 7);
  assert.strictEqual(new Set(nodes.map(n => n.id)).size, 7);
  menu.removeFromWindow(win);
  assert.deepStrictEqual(nodes.map(n => n.id), ["another-plugin"]);
}

async function testIndependentQueues() {
  console.log("10) Concurrent main, SI, OA and verification queues with blocked transfers...");
  const env = createMockZoteroSandbox();
  const { sandbox, Zotero } = env;
  const core = sandbox.InstPDF_Core;
  const si = sandbox.InstPDF_Supplementary;
  Zotero.Prefs.set("instpdf.oaFallback", true);
  const items = Array.from({ length: 20 }, (_, i) => {
    const item = new Zotero.Item("journalArticle");
    item.setField("title", "Queue paper " + i);
    item.setField("DOI", i < 8 ? "10.1021/acs.queue." + i : "10.1007/s12345-025-00" + i);
    env.items.set(item.id, item);
    return item;
  });
  let releaseSI, releaseOA, closeViewer;
  const waitSI = new Promise(r => { releaseSI = r; });
  const waitOA = new Promise(r => { releaseOA = r; });
  const active = { main: 0, si: 0, oa: 0, viewer: 0 };
  const peak = { ...active };
  let mainDone = 0, siDone = 0, opened = 0, finished = false, usage;
  function start(k) { peak[k] = Math.max(peak[k], ++active[k]); }
  const original = Zotero.HTTP.download.bind(Zotero.HTTP);
  Zotero.HTTP.download = async (url, file, opts) => {
    start("main");
    try {
      await delay(5);
      await original(url, file, opts);
      mainDone++;
    } finally { active.main--; }
  };
  si.publicPmcPdf = async doi => {
    start("oa");
    try { if (!doi.endsWith(".0")) await waitOA; }
    finally { active.oa--; }
    return null;
  };
  sandbox.InstPDF_Utils.fetchJsonWithTimeout = async () => ({});
  si.downloadForItem = async () => {
    start("si");
    await waitSI;
    siDone++;
    active.si--;
    return { downloaded: 1 };
  };
  Zotero.openInViewer = () => {
    opened++;
    start("viewer");
    return {
      closed: false,
      addEventListener(type, cb) {
        if (type === "load") closeViewer = () => { this.closed = true; active.viewer--; cb(); };
      },
      removeEventListener() {}
    };
  };
  const seen = new Set();
  const batch = core.runBatch(items, "pdf", {
    concurrency: 5, retry: 0, delayBetweenRequests: 0, silentProgress: true,
    skipOaPrefetch: true, supplementaryEnabled: true,
    onLaneCounts: counts => { usage = counts; },
    onProgress: ev => seen.add(ev.lastResult.item.id)
  }).then(r => { finished = true; return r; });
  try {
    await waitFor(() => mainDone === 12 && active.si === 4 && active.oa === 3 && closeViewer,
      { label: "all 12 accessible main PDFs while SI, OA and viewer stay blocked" });
    assert.deepStrictEqual(peak, { main: 5, si: 4, oa: 3, viewer: 1 });
    assert.deepStrictEqual({ ...usage.limits }, peak);
    assert.deepStrictEqual({ ...usage.active }, { main: 0, si: 4, oa: 3, viewer: 1 });
    assert.strictEqual(finished, false);
    releaseOA();
    await delay(30);
    assert.strictEqual(opened, 1);
  } finally {
    releaseSI();
    releaseOA();
    closeViewer?.();
  }
  const result = await batch;
  assert.deepStrictEqual({ ...usage.active }, { main: 0, si: 0, oa: 0, viewer: 0 });
  assert.strictEqual(siDone, 12);
  assert.strictEqual(result.success, 12);
  assert.strictEqual(result.failed, 8);
  assert.strictEqual(seen.size, 20);
  assert.strictEqual(result.results.length, 20);
  assert.strictEqual(opened, 1);
  console.log("Observed simultaneous limits:", peak);
}

async function main() {
  await testMenuAndCenterIntegration();
  await testPauseStopsDispatchAndResumes();
  await testCancelNeverOverwrittenAndResumeRemaining();
  await testRetryFailedOnlyAndClearFinished();
  await testSkipPendingItems();
  await testPersistenceSanitizationAndKeys();
  await testShutdownSnapshotNoOverwriteAndRestartManualResume();
  testDownloadCenterHelpersAndMarkup();
  testMenuLifecycle();
  await testIndependentQueues();
  console.log("\nALL DOWNLOAD CENTER TESTS PASSED!");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("DOWNLOAD CENTER TEST FAILED:", err);
    process.exit(1);
  });
}

module.exports = { main };
