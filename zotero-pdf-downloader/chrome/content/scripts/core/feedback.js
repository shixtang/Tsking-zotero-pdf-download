"use strict";
var InstPDF_Feedback = (() => {
  // Only the public Worker URL is injected at packaging time.
  const endpoint = "";
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  const version = v => /^[\d.]{1,24}$/.test(v) ? v : "未知";
  function redact(text) {
    return text.trim()
      .replace(/^.*(?:authorization|cookie|api[-_ ]?key|token|password|密钥|令牌|密码|bearer\s|sk-|github_pat_|gh[pousr]_|[a-z]:[\\/]|\\\\|\/(?:home|Users|tmp|var)\/).*$/gim, "[敏感行已隐藏]")
      .replace(/(?:https?|file|zotero):\/\/\S+|[\w.+-]+@[\w.-]+\.\w+|\b(?:\d{1,3}\.){3}\d{1,3}\b|10\.\d{4,9}\/\S+/gi, "[已隐藏]");
  }
  function report(description, z, job) {
    const os = z.isWin ? "Windows" : z.isMac ? "macOS" : z.isLinux ? "Linux" : "未知";
    const lines = [redact(description), "", "科研助手 " + version(z.InstPDF?.version) + " · Zotero " + version(z.version) + " · " + os];
    if (!job) return lines.join("\n");
    const p = job.progress || {}, cfg = job.params || {};
    const items = job.items || [];
    const sum = key => items.reduce((n, item) => n + count(item.siSummary?.[key]), 0);
    const mode = ["pdf", "auto", "xml", "xmlmd"].includes(cfg.mode) ? cfg.mode : "未知";
    lines.push("进度 " + count(p.completed) + "/" + count(p.total) + " · 成功 " + count(p.success) + " · 失败 " + count(p.failed) + " · 待验证 " + count(p.needsVerification) + " · 跳过 " + count(p.skipped),
      "模式 " + mode + " · 并发 " + count(cfg.concurrency) + " · 重试 " + count(cfg.retry) + " · SI " + (cfg.supplementaryEnabled ? count(cfg.supplementaryMaxMB) + " MB" : "关"),
      "SI 文件 · 下载 " + sum("downloaded") + " · 超限 " + sum("oversize") + " · 跳过 " + sum("skipped") + " · 错误 " + sum("error"));
    if (job.lanes) {
      const labels = { main: "正文", si: "SI", oa: "公开全文", viewer: "验证" };
      lines.push(Object.keys(labels).map(k => labels[k] + " " + count(job.lanes.active[k]) + "/" + count(job.lanes.limits[k])).join(" · "));
    }
    const errors = new Map();
    for (const item of items) {
      for (const [label, msg] of [["正文", item.status === "failed" && item.error], ["SI", item.siSummary?.error && item.siSummary.reason]]) {
        if (!msg) continue;
        const code = String(msg).match(/\bHTTP\s*([45]\d\d)\b/i);
        const key = label + " " + (code ? "HTTP " + code[1] : /超时|timeout/i.test(msg) ? "超时" : /验证/.test(msg) ? "验证未通过" : "其他错误");
        errors.set(key, (errors.get(key) || 0) + 1);
      }
    }
    for (const [key, n] of errors) lines.push(key + " × " + n);
    return lines.join("\n");
  }
  function bind(z, selectedJob) {
    const byId = id => document.getElementById("fb-" + id);
    const dialog = byId("dialog"), input = byId("description"), preview = byId("preview");
    const include = byId("include"), send = byId("send"), status = byId("status");
    let job, busy = false, sent = false;
    const refresh = () => {
      preview.value = report(input.value, z, include.checked ? job : null);
      send.disabled = busy || sent || !endpoint || !input.value.trim();
      status.textContent = endpoint ? "" : "此版本未连接反馈服务，请复制报告后手动分享给开发者。";
    };
    byId("open").onclick = () => {
      job = selectedJob();
      include.checked = !!job;
      include.disabled = !job;
      sent = false;
      input.value = "";
      refresh();
      dialog.showModal();
      input.focus();
    };
    input.oninput = include.onchange = refresh;
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    byId("close").onclick = () => dialog.close();
    byId("copy").onclick = () => {
      try {
        Components.classes["@mozilla.org/widget/clipboardhelper;1"].getService(Components.interfaces.nsIClipboardHelper).copyString(preview.value);
        status.textContent = "报告已复制。";
      } catch (_) {
        preview.focus();
        preview.select();
        status.textContent = "请按 Ctrl+C 或 ⌘C 复制。";
      }
    };
    send.onclick = async () => {
      if (send.disabled || busy || sent || !endpoint) return;
      busy = true;
      const controls = [input, include, send, byId("close"), byId("copy")];
      controls.forEach(node => { node.disabled = true; });
      status.textContent = "正在提交…";
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        const res = await fetch(endpoint, {
          method: "POST", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ report: preview.value }), signal: controller.signal
        });
        if (res.status === 429) status.textContent = "提交太频繁，请稍后再试。";
        else if (res.status === 400) status.textContent = "请移除敏感信息或缩短描述后再试。";
        else {
          if (res.status !== 201) throw Error();
          const data = await res.json();
          if (!Number.isSafeInteger(data.number) || data.number <= 0) throw Error();
          sent = true;
          status.textContent = "已收到反馈，编号 #" + data.number + "。请保留编号。";
        }
      } catch (_) {
        status.textContent = "未确认是否收到，请保留报告，避免重复提交。";
      } finally {
        clearTimeout(timer);
        busy = false;
        controls.forEach(node => { node.disabled = sent && node !== byId("close") && node !== byId("copy"); });
        include.disabled = sent || !job;
      }
    };
  }
  return { bind, report };
})();
