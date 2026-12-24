"use strict";
var InstPDF_Supplementary = (() => {
  const SI_TAG = "instpdf-si";
  const SI_MARKER = "InstPDF-SI: 1";
  const SI_SOURCE_PREFIX = "InstPDF-SI-Source: ";
  const SI_SOURCE_TAG_PREFIX = "instpdf-si-src:";
  const SI_INCOMPLETE_TAG_PREFIX = "instpdf-si-incomplete:";
  const SI_SAFE_QUERY_KEYS = new Set([
    "file",
    "filename",
    "file_name",
    "fileid",
    "file_id",
    "id",
    "download",
    "attachment",
    "attachmentid",
    "attachment_id",
    "eid",
    "name",
    "doi"
  ]);
  const SI_TITLE_PREFIX = "[SI] ";
  const ALLOWED_EXTENSIONS = new Set(["pdf", "zip", "cif", "csv", "xlsx", "docx", "pptx", "doc", "xls", "ppt", "gz", "txt", "jpeg", "jpg", "png"]);
  const ALLOWED_CONTENT_TYPES = new Set([
    "image/jpeg", "image/png",
    "application/pdf",
    "application/x-pdf",
    "application/zip",
    "application/x-zip-compressed",
    "chemical/x-cif",
    "text/x-cif",
    "text/csv",
    "application/csv",
    "text/plain",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/octet-stream",
    "binary/octet-stream",
    "application/x-download",
    "application/force-download",
    "application/download"
  ]);
  const ALLOWED_CONTENT_TYPE_EXT = {
    "application/msword": "doc",
    "application/vnd.ms-excel": "xls",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/gzip": "gz",
    "application/x-gzip": "gz",
    "text/plain": "txt",
    "application/pdf": "pdf",
    "application/x-pdf": "pdf",
    "application/zip": "zip",
    "application/x-zip-compressed": "zip",
    "chemical/x-cif": "cif",
    "text/x-cif": "cif",
    "text/csv": "csv",
    "application/csv": "csv",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx"
  };
  for (const mime of Object.keys(ALLOWED_CONTENT_TYPE_EXT)) ALLOWED_CONTENT_TYPES.add(mime);
  const REJECTED_CONTENT_TYPE_RE = /(?:text\/html|application\/xhtml\+xml|(?:application|text)\/(?:xml|json|javascript|ecmascript)|image\/(?!(?:jpeg|png)$)|audio\/|video\/)/i;
  const ALLOWED_DOWNLOAD_REDIRECT_DOMAINS = new Set([
    "figshare.com",
    "acs.org",
    "rsc.org",
    "wiley.com",
    "springer.com",
    "springernature.com",
    "elsevier.com",
    "els-cdn.com",
    "sciencedirect.com",
    "science.org",
    "nature.com",
    "tandfonline.com",
    "iop.org",
    "pnas.org",
    "plos.org",
    "arxiv.org"
  ]);
  const MAX_HTML_BYTES = 5 * 1024 * 1024;
  const MAX_REDIRECTS = 5;
  const MAX_LINKS = 12;
  const MAX_LANDING_PAGES = 2;

  function log(msg) {
    try {
      if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.log === "function") {
        InstPDF_Utils.log("[Supplementary] " + msg);
      }
    } catch (e) {}
  }

  function debug(msg) {
    try {
      if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.debug === "function") {
        InstPDF_Utils.debug("[Supplementary] " + msg);
      }
    } catch (e) {}
  }

  function getPrefBool(key, defaultValue) {
    try {
      if (typeof InstPDF_Prefs !== "undefined" && InstPDF_Prefs) return InstPDF_Prefs.getBool(key, defaultValue);
    } catch (e) {}
    return defaultValue;
  }

  function getPrefInt(key, defaultValue) {
    try {
      if (typeof InstPDF_Prefs !== "undefined" && InstPDF_Prefs) return InstPDF_Prefs.getInt(key, defaultValue);
    } catch (e) {}
    return defaultValue;
  }

  function isEnabled(options = {}) {
    if (options && options.enabled !== undefined) return Boolean(options.enabled);
    return getPrefBool("supplementaryEnabled", false);
  }

  function getMaxMB(options = {}) {
    let raw = options && options.maxMB !== undefined
      ? Number(options.maxMB)
      : getPrefInt("supplementaryMaxMB", 20);
    if (!Number.isFinite(raw)) raw = 20;
    return Math.min(200, Math.max(1, Math.trunc(raw)));
  }

  function getMaxBytes(options = {}) {
    return getMaxMB(options) * 1024 * 1024;
  }

  function getMainWindowSafe() {
    try {
      if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.getMainWindow === "function") {
        return InstPDF_Utils.getMainWindow();
      }
    } catch (e) {}
    return null;
  }

  function getUrlCtor() {
    try {
      if (typeof URL === "function") return URL;
    } catch (e) {}
    try {
      const win = getMainWindowSafe();
      if (win && typeof win.URL === "function") return win.URL;
    } catch (e) {}
    return null;
  }

  function parseUrl(raw, base) {
    const Ctor = getUrlCtor();
    if (!Ctor) throw new Error("URL 接口不可用");
    return base ? new Ctor(raw, base) : new Ctor(raw);
  }

  // Stable source identity: safe https origin/path plus only safe file-id query keys.
  // Volatile/signed query values (token, signature, expiry, etc.) are never persisted.
  function getSourceIdentity(rawUrl) {
    try {
      const u = parseUrl(String(rawUrl || "").trim());
      if (!u || u.protocol !== "https:") return "";
      const host = String(u.hostname || "").toLowerCase();
      if (!host) return "";
      let pathname = String(u.pathname || "/");
      if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "");
      const params = [];
      if (u.searchParams && typeof u.searchParams.forEach === "function") {
        u.searchParams.forEach((value, key) => {
          const k = String(key || "").toLowerCase();
          if (SI_SAFE_QUERY_KEYS.has(k)) params.push([k, String(value || "")]);
        });
      } else {
        const search = String(u.search || "").replace(/^\?/, "");
        for (const part of search.split("&")) {
          if (!part) continue;
          const eq = part.indexOf("=");
          const rawKey = eq >= 0 ? part.slice(0, eq) : part;
          const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
          let k = rawKey;
          let v = rawVal;
          try { k = decodeURIComponent(rawKey.replace(/\+/g, " ")); } catch (e) {}
          try { v = decodeURIComponent(rawVal.replace(/\+/g, " ")); } catch (e) {}
          k = String(k || "").toLowerCase();
          if (SI_SAFE_QUERY_KEYS.has(k)) params.push([k, v]);
        }
      }
      params.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
      let identity = "https://" + host + pathname;
      if (params.length) {
        identity += "?" + params.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
      }
      return identity;
    } catch (e) {
      return "";
    }
  }

  function hashSourceIdentity(identity) {
    const s = String(identity || "");
    let h1 = 0x811c9dc5;
    let h2 = (0x9e3779b9 ^ 0x01000193) >>> 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= c + i;
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  }

  function getSourceHash(rawUrl) {
    const identity = getSourceIdentity(rawUrl) || String(rawUrl || "").trim();
    return identity ? hashSourceIdentity(identity) : "";
  }

  function readTags(obj) {
    if (!obj) return [];
    try {
      const tags = typeof obj.getTags === "function" ? obj.getTags() : (Array.isArray(obj.tags) ? obj.tags : []);
      const out = [];
      for (const t of tags || []) {
        const s = String(typeof t === "string" ? t : (t && t.tag) || "").trim();
        if (s) out.push(s);
      }
      return out;
    } catch (e) {
      return [];
    }
  }

  function addTagQuiet(obj, tag) {
    if (!obj || !tag) return false;
    try {
      const tags = readTags(obj);
      const lower = String(tag).toLowerCase();
      if (tags.some((t) => t.toLowerCase() === lower)) return false;
      if (typeof obj.addTag === "function") {
        obj.addTag(tag);
        return true;
      }
      if (typeof obj.setTags === "function") {
        obj.setTags([...tags.map((t) => ({ tag: t })), { tag }]);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function removeTagQuiet(obj, tag) {
    if (!obj || !tag) return false;
    try {
      const tags = readTags(obj);
      const lower = String(tag).toLowerCase();
      if (!tags.some((t) => t.toLowerCase() === lower)) return false;
      if (typeof obj.removeTag === "function") {
        obj.removeTag(tag);
        return true;
      }
      if (typeof obj.setTags === "function") {
        obj.setTags(tags.filter((t) => t.toLowerCase() !== lower).map((t) => ({ tag: t })));
        return true;
      }
    } catch (e) {}
    return false;
  }

  async function saveItemQuiet(obj) {
    if (!obj || typeof obj.saveTx !== "function") return;
    try { await obj.saveTx(); } catch (e) {}
  }

  function resolveAttachmentEntry(entry) {
    if (!entry) return null;
    if (typeof entry === "number" || typeof entry === "string") {
      try {
        return typeof Zotero !== "undefined" && Zotero && Zotero.Items && typeof Zotero.Items.get === "function"
          ? Zotero.Items.get(Number(entry) || entry)
          : null;
      } catch (e) {
        return null;
      }
    }
    return entry;
  }

  function getIncompleteSourceHashes(item) {
    const out = new Set();
    for (const tag of readTags(item)) {
      const lower = tag.toLowerCase();
      if (lower.startsWith(SI_INCOMPLETE_TAG_PREFIX)) {
        const h = lower.slice(SI_INCOMPLETE_TAG_PREFIX.length).trim();
        if (h) out.add(h);
      }
    }
    return out;
  }

  async function markIncompleteSource(item, sourceHash) {
    if (!item || !sourceHash) return;
    const tag = SI_INCOMPLETE_TAG_PREFIX + sourceHash;
    if (addTagQuiet(item, tag)) await saveItemQuiet(item);
  }

  async function clearIncompleteSource(item, sourceHash) {
    if (!item || !sourceHash) return;
    const tag = SI_INCOMPLETE_TAG_PREFIX + sourceHash;
    if (removeTagQuiet(item, tag)) await saveItemQuiet(item);
  }

  async function getCompleteSourceHashes(item) {
    const out = new Set();
    if (!item) return out;
    try {
      const attachments = typeof item.getAttachments === "function" ? item.getAttachments() : [];
      for (const entry of attachments || []) {
        const att = resolveAttachmentEntry(entry);
        if (!att || att.deleted || !isSupplementaryAttachment(att)) continue;
        for (const tag of readTags(att)) {
          const lower = tag.toLowerCase();
          if (lower.startsWith(SI_SOURCE_TAG_PREFIX)) {
            const h = lower.slice(SI_SOURCE_TAG_PREFIX.length).trim();
            if (h) out.add(h);
          }
        }
        try {
          if (typeof att.getField === "function") {
            const extra = String(att.getField("extra") || "");
            for (const line of extra.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed.startsWith(SI_SOURCE_PREFIX)) continue;
              const raw = trimmed.slice(SI_SOURCE_PREFIX.length).trim();
              const canonical = getSourceIdentity(raw) || raw;
              if (canonical) out.add(hashSourceIdentity(canonical));
            }
          }
        } catch (e) {}
      }
    } catch (e) {}
    return out;
  }

  function getFetchContext(overrides = {}) {
    const win = getMainWindowSafe();
    let fetchFn = overrides && typeof overrides.fetchFn === "function" ? overrides.fetchFn : null;
    if (!fetchFn) {
      try {
        if (typeof fetch === "function") fetchFn = fetch;
      } catch (e) {}
    }
    if (!fetchFn && win && typeof win.fetch === "function") {
      fetchFn = win.fetch.bind(win);
    }

    let AbortCtrl = overrides && typeof overrides.AbortController === "function" ? overrides.AbortController : null;
    if (!AbortCtrl) {
      try {
        if (typeof AbortController === "function") AbortCtrl = AbortController;
      } catch (e) {}
    }
    if (!AbortCtrl && win && typeof win.AbortController === "function") AbortCtrl = win.AbortController;

    let setTimer = overrides && typeof overrides.setTimeout === "function" ? overrides.setTimeout : null;
    if (!setTimer) {
      try {
        if (typeof setTimeout === "function") setTimer = setTimeout;
      } catch (e) {}
    }
    if (!setTimer && win && typeof win.setTimeout === "function") setTimer = win.setTimeout.bind(win);

    let clearTimer = overrides && typeof overrides.clearTimeout === "function" ? overrides.clearTimeout : null;
    if (!clearTimer) {
      try {
        if (typeof clearTimeout === "function") clearTimer = clearTimeout;
      } catch (e) {}
    }
    if (!clearTimer && win && typeof win.clearTimeout === "function") clearTimer = win.clearTimeout.bind(win);

    return { fetchFn, AbortCtrl, setTimer, clearTimer, win };
  }

  function isPrivateHostname(hostname) {
    const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
    if (!host) return true;
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".localdomain") ||
      host.endsWith(".internal") ||
      host.endsWith(".intranet") ||
      host.endsWith(".lan") ||
      host.endsWith(".home.arpa")
    ) {
      return true;
    }

    if (host.includes(":")) {
      const h = host.replace(/^\[|\]$/g, "");
      if (h === "::" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
      if (/^f[cd][0-9a-f]{0,2}:/i.test(h)) return true; // fc00::/7 unique local
      if (/^fe[89ab][0-9a-f]?:/i.test(h)) return true; // fe80::/10 link local
      if (/^ff[0-9a-f]{0,2}:/i.test(h)) return true; // multicast
      if (/::ffff:/i.test(h)) {
        const tail = h.split("::ffff:")[1] || "";
        if (/^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(tail)) return true;
        if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(tail)) return true;
      }
      return false;
    }

    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      const parts = host.split(".").map((n) => parseInt(n, 10));
      if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a >= 224) return true;
      return false;
    }

    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
    // Reject single-label hostnames (usually internal services).
    if (!host.includes(".")) return true;
    return false;
  }

  function validatePublicHttpsUrl(raw, baseUrl) {
    const rawStr = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!rawStr) return { ok: false, error: "空链接" };
    let parsed;
    try {
      parsed = parseUrl(rawStr, baseUrl);
    } catch (e) {
      return { ok: false, error: "无效链接" };
    }
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "仅允许 https 链接" };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: "链接不允许包含凭据" };
    }
    if (parsed.port && parsed.port !== "443") {
      return { ok: false, error: "链接端口不受允许" };
    }
    const host = parsed.hostname;
    if (!host || isPrivateHostname(host)) {
      return { ok: false, error: "不允许访问本地或私有地址" };
    }
    if (parsed.hash) parsed.hash = "";
    return { ok: true, url: parsed.href, urlObj: parsed };
  }

  function getHeader(response, name) {
    if (!response) return "";
    const headers = response.headers;
    if (headers) {
      if (typeof headers.get === "function") {
        try {
          const v = headers.get(name);
          if (v !== undefined && v !== null) return String(v);
        } catch (e) {}
      } else if (typeof headers === "object") {
        const target = String(name).toLowerCase();
        for (const key of Object.keys(headers)) {
          if (String(key).toLowerCase() === target) return String(headers[key] === undefined || headers[key] === null ? "" : headers[key]);
        }
      }
    }
    if (typeof response.getResponseHeader === "function") {
      try {
        const v = response.getResponseHeader(name);
        if (v !== undefined && v !== null) return String(v);
      } catch (e) {}
    }
    return "";
  }

  function parseContentLength(value) {
    const s = String(value || "").trim();
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function isStopped(signal) {
    return Boolean(signal && (signal.aborted || signal.skipPending));
  }

  function createAbortControl(ctx, timeoutMs, externalSignal) {
    let controller = null;
    if (ctx && typeof ctx.AbortCtrl === "function") {
      try {
        controller = new ctx.AbortCtrl();
      } catch (e) {
        controller = null;
      }
    }
    if (!controller) {
      const signal = { aborted: false };
      controller = {
        signal,
        abort() {
          signal.aborted = true;
        }
      };
    }

    let timedOut = false;
    let timerId = null;
    const onAbort = () => {
      try { controller.abort(); } catch (e) {}
    };
    if (ctx && typeof ctx.setTimer === "function" && timeoutMs > 0) {
      timerId = ctx.setTimer(() => {
        timedOut = true;
        onAbort();
      }, timeoutMs);
    }
    if (externalSignal && typeof externalSignal.addEventListener === "function") {
      try {
        if (externalSignal.aborted) onAbort();
        else externalSignal.addEventListener("abort", onAbort, { once: true });
      } catch (e) {}
    }

    return {
      controller,
      signal: controller.signal,
      isTimedOut: () => timedOut,
      abort: onAbort,
      cleanup() {
        if (timerId !== null && ctx && typeof ctx.clearTimer === "function") {
          try { ctx.clearTimer(timerId); } catch (e) {}
          timerId = null;
        }
        if (externalSignal && typeof externalSignal.removeEventListener === "function") {
          try { externalSignal.removeEventListener("abort", onAbort); } catch (e) {}
        }
      }
    };
  }

  function getRegistrableDomain(host) {
    const h = String(host || "").toLowerCase();
    const parts = h.split(".").filter(Boolean);
    if (parts.length <= 2) return h;
    const lastTwo = parts.slice(-2).join(".");
    if (/(?:co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join(".");
    }
    return lastTwo;
  }

  function isAllowedDownloadRedirect(fromUrl, toUrl) {
    try {
      const from = parseUrl(fromUrl);
      const to = parseUrl(toUrl);
      if (from.hostname.toLowerCase() === to.hostname.toLowerCase()) return true;
      const fromDomain = getRegistrableDomain(from.hostname);
      const toDomain = getRegistrableDomain(to.hostname);
      if (fromDomain && fromDomain === toDomain) return true;
      // Only the PLOS file endpoint can redirect to this specific public corpus bucket.
      if (from.hostname === "journals.plos.org" && /^\/[\w-]+\/article\/file$/.test(from.pathname) &&
          /^supplementary(?:-file)?$/i.test(from.searchParams.get("type") || "") &&
          /^10\.1371\/journal\.[a-z]+\.\d+\.s\d+$/i.test(from.searchParams.get("id") || "") &&
          to.hostname === "corpus-prod.f505aadad1e46610c8f8563037eb3c4b.r2.cloudflarestorage.com") return true;
      if (ALLOWED_DOWNLOAD_REDIRECT_DOMAINS.has(toDomain)) return true;
      return false;
    } catch (e) {
      return false;
    }
  }

  async function cancelResponseBody(response) {
    if (!response) return;
    try {
      if (response.body && typeof response.body.cancel === "function") {
        await response.body.cancel();
        return;
      }
    } catch (e) {}
    try {
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        if (reader && typeof reader.cancel === "function") await reader.cancel();
      }
    } catch (e) {}
  }

  async function openValidatedResponse(rawUrl, options = {}) {
    const ctx = options.ctx || getFetchContext(options);
    if (!ctx.fetchFn) throw new Error("当前环境不支持 fetch");
    const timeoutMs = options.timeoutMs !== undefined && options.timeoutMs !== null
      ? Number(options.timeoutMs)
      : getPrefInt("timeout", 30000);
    const policy = options.redirectPolicy || "article";
    const maxRedirects = options.maxRedirects !== undefined ? Math.max(0, Number(options.maxRedirects) || 0) : MAX_REDIRECTS;
    const externalSignal = options.signal || null;
    const headers = options.headers && typeof options.headers === "object" ? { ...options.headers } : {};
    const method = options.method || "GET";

    const abort = createAbortControl(ctx, Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000, externalSignal);
    const cleanup = () => {
      abort.cleanup();
    };

    try {
      let current = validatePublicHttpsUrl(rawUrl);
      if (!current.ok) throw new Error(current.error);

      for (let redirects = 0; redirects <= maxRedirects; redirects++) {
        if (isStopped(externalSignal) || abort.signal.aborted) {
          const err = new Error(abort.isTimedOut() ? "请求超时" : "任务已取消");
          err.code = abort.isTimedOut() ? "timeout" : "cancelled";
          throw err;
        }

        let response;
        try {
          response = await ctx.fetchFn(current.url, {
            method,
            headers,
            redirect: "manual",
            credentials: "omit",
            signal: abort.signal
          });
          // Reuse only a publisher session already verified in this batch. Never
          // send it to a redirect target, an archive, or an arbitrary item URL.
          if ((response.status === 401 || response.status === 403) && redirects === 0 &&
              ctx.verifiedOrigin && current.urlObj.origin === ctx.verifiedOrigin &&
              !isStopped(externalSignal) && !abort.signal.aborted) {
            await cancelResponseBody(response);
            response = await ctx.fetchFn(current.url, {
              method, headers, redirect: "manual", credentials: "include", signal: abort.signal
            });
          }
        } catch (e) {
          if (abort.isTimedOut()) {
            const err = new Error("请求超时");
            err.code = "timeout";
            throw err;
          }
          if (isStopped(externalSignal)) {
            const err = new Error("任务已取消");
            err.code = "cancelled";
            throw err;
          }
          throw e;
        }

        // Firefox may expose manual redirects as an opaque response; retry with follow
        // and validate the final URL/host below.
        if (response && Number(response.status) === 0 && response.type === "opaqueredirect") {
          let followed;
          try {
            followed = await ctx.fetchFn(current.url, {
              method,
              headers,
              redirect: "follow",
              credentials: "omit",
              signal: abort.signal
            });
          } catch (e) {
            if (abort.isTimedOut()) {
              const err = new Error("请求超时");
              err.code = "timeout";
              throw err;
            }
            if (isStopped(externalSignal)) {
              const err = new Error("任务已取消");
              err.code = "cancelled";
              throw err;
            }
            throw e;
          }
          const finalUrlStr = followed && followed.url ? String(followed.url) : current.url;
          const finalCheck = validatePublicHttpsUrl(finalUrlStr);
          if (!finalCheck.ok) throw new Error("重定向目标不受允许: " + finalCheck.error);
          if (policy === "download" && !isAllowedDownloadRedirect(current.url, finalCheck.url)) {
            throw new Error("检测到意外的跨站重定向");
          }
          return { response: followed, finalUrl: finalCheck.url, abort, cleanup };
        }

        const status = Number(response && response.status) || 0;
        if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
          const location = getHeader(response, "location");
          await cancelResponseBody(response);
          if (!location) throw new Error("重定向缺少目标地址");
          const next = validatePublicHttpsUrl(location, current.url);
          if (!next.ok) throw new Error("重定向目标不受允许: " + next.error);
          if (policy === "download" && !isAllowedDownloadRedirect(current.url, next.url)) {
            throw new Error("检测到意外的跨站重定向");
          }
          if (redirects >= maxRedirects) throw new Error("重定向次数过多");
          current = next;
          continue;
        }

        const respUrlStr = response && response.url ? String(response.url) : current.url;
        if (respUrlStr && respUrlStr !== current.url) {
          const finalCheck = validatePublicHttpsUrl(respUrlStr);
          if (!finalCheck.ok) throw new Error("重定向目标不受允许: " + finalCheck.error);
          if (policy === "download" && !isAllowedDownloadRedirect(current.url, finalCheck.url)) {
            throw new Error("检测到意外的跨站重定向");
          }
          current = finalCheck;
        }
        return { response, finalUrl: current.url, abort, cleanup };
      }
      throw new Error("重定向次数过多");
    } catch (e) {
      cleanup();
      throw e;
    }
  }

  function decodeUtf8(bytes) {
    try {
      if (typeof TextDecoder === "function") return new TextDecoder("utf-8").decode(bytes);
    } catch (e) {}
    try {
      let out = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      return out;
    } catch (e) {
      return "";
    }
  }

  function decodeLatin1(bytes) {
    try {
      if (typeof TextDecoder === "function") return new TextDecoder("latin1").decode(bytes);
    } catch (e) {}
    try {
      let out = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      return out;
    } catch (e) {
      return "";
    }
  }

  function toUint8Array(chunk) {
    if (!chunk) return new Uint8Array(0);
    if (chunk instanceof Uint8Array) return chunk;
    if (typeof ArrayBuffer !== "undefined" && chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
    if (chunk.buffer && typeof chunk.byteLength === "number") {
      return new Uint8Array(chunk.buffer, chunk.byteOffset || 0, chunk.byteLength);
    }
    if (Array.isArray(chunk)) return new Uint8Array(chunk);
    try {
      return new Uint8Array(chunk);
    } catch (e) {
      return new Uint8Array(0);
    }
  }

  function concatChunks(chunks, total) {
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  async function readResponseTextBounded(response, maxBytes, externalSignal, abort) {
    const contentLength = parseContentLength(getHeader(response, "content-length"));
    if (contentLength !== null && contentLength > maxBytes) {
      throw new Error("响应内容过大");
    }
    const limit = maxBytes || MAX_HTML_BYTES;

    if (response && response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          if (isStopped(externalSignal) || (abort && abort.signal && abort.signal.aborted)) {
            try { await reader.cancel(); } catch (e) {}
            throw new Error("任务已取消");
          }
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = toUint8Array(value);
          if (!chunk.length) continue;
          total += chunk.length;
          if (total > limit) {
            try { await reader.cancel(); } catch (e) {}
            throw new Error("响应内容过大");
          }
          chunks.push(chunk);
        }
      } finally {
        try { if (reader && typeof reader.releaseLock === "function") reader.releaseLock(); } catch (e) {}
      }
      return decodeUtf8(concatChunks(chunks, total));
    }

    if (response && typeof response.text === "function") {
      const text = await response.text();
      if (String(text || "").length > limit) throw new Error("响应内容过大");
      return String(text || "");
    }
    if (response && typeof response.responseText === "string") {
      if (response.responseText.length > limit) throw new Error("响应内容过大");
      return response.responseText;
    }
    return "";
  }

  async function streamResponseToBuffer(response, maxBytes, externalSignal, abort) {
    const contentType = getHeader(response, "content-type").toLowerCase();
    const baseContentType = contentType.split(";")[0].trim();
    if (baseContentType && REJECTED_CONTENT_TYPE_RE.test(baseContentType)) {
      await cancelResponseBody(response);
      return {
        ok: false,
        code: "error",
        error: "响应类型为 HTML/登录/错误页面 (" + baseContentType + ")"
      };
    }

    const contentLength = parseContentLength(getHeader(response, "content-length"));
    if (contentLength !== null && contentLength >= maxBytes) {
      await cancelResponseBody(response);
      return {
        ok: false,
        code: "oversize",
        error: `文件大小 ${contentLength} 字节达到/超过限制 ${maxBytes} 字节`,
        size: contentLength,
        limitBytes: maxBytes
      };
    }

    if (response && response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          if (isStopped(externalSignal) || (abort && abort.signal && abort.signal.aborted)) {
            try { await reader.cancel(); } catch (e) {}
            return {
              ok: false,
              code: abort && abort.isTimedOut && abort.isTimedOut() ? "timeout" : "cancelled",
              error: abort && abort.isTimedOut && abort.isTimedOut() ? "请求超时" : "任务已取消"
            };
          }
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = toUint8Array(value);
          if (!chunk.length) continue;
          if (total + chunk.length >= maxBytes) {
            try { await reader.cancel(); } catch (e) {}
            return {
              ok: false,
              code: "oversize",
              error: `文件大小达到/超过限制 ${maxBytes} 字节`,
              size: total + chunk.length,
              limitBytes: maxBytes
            };
          }
          chunks.push(chunk);
          total += chunk.length;
        }
      } catch (e) {
        try { await reader.cancel(); } catch (e2) {}
        if (abort && abort.isTimedOut && abort.isTimedOut()) {
          return { ok: false, code: "timeout", error: "请求超时" };
        }
        if (isStopped(externalSignal)) {
          return { ok: false, code: "cancelled", error: "任务已取消" };
        }
        return { ok: false, code: "error", error: e && e.message ? e.message : String(e) };
      } finally {
        try { if (reader && typeof reader.releaseLock === "function") reader.releaseLock(); } catch (e) {}
      }
      if (total === 0) return { ok: false, code: "error", error: "响应内容为空" };
      return {
        ok: true,
        bytes: concatChunks(chunks, total),
        contentType: baseContentType,
        size: total
      };
    }

    // Binary SI downloads require a streaming body so size limits stay bounded.
    await cancelResponseBody(response);
    return {
      ok: false,
      code: "error",
      error: "响应不支持流式大小限制，已拒绝下载"
    };
  }

  function decodeHtmlEntities(text) {
    return String(text || "")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        try { return String.fromCodePoint(parseInt(hex, 16)); } catch (e) { return ""; }
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        try { return String.fromCodePoint(parseInt(dec, 10)); } catch (e) { return ""; }
      });
  }

  function stripHtmlTags(html) {
    return decodeHtmlEntities(String(html || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
  }

  function getAttribute(attrs, name) {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
    const m = String(attrs || "").match(re);
    if (!m) return "";
    return decodeHtmlEntities(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3] || "").trim();
  }

  function parseAnchors(html) {
    const anchors = [];
    const re = /<a\b([^>]*)>([\s\S]{0,2000}?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      const attrs = m[1] || "";
      const href = getAttribute(attrs, "href");
      if (!href) continue;
      anchors.push({
        attrs,
        href,
        innerText: stripHtmlTags(m[2] || ""),
        index: m.index,
        length: m[0].length
      });
    }
    return anchors;
  }

  function getUrlExtension(url) {
    try {
      const u = parseUrl(url);
      const path = decodeURIComponent(u.pathname || "");
      const last = path.split("/").pop() || "";
      const m = last.match(/\.([a-z0-9]{1,8})$/i);
      return m ? m[1].toLowerCase() : "";
    } catch (e) {
      return "";
    }
  }

  function isMainArticleFile(url) {
    return /(?:^|[\/_-])(?:main(?:ext)?|article)\.pdf(?:[?#]|$)|[?&]type=printable(?:[&#]|$)/i.test(url);
  }

  function isAttachmentEndpoint(url) {
    return /(?:[?&]type=supplementary(?:[-_]?file)?(?:[&#]|$)|supplementary[-_]?file|\/cms\/|(?:^|[\/_-])attachments?(?:[\/?._-]|$)|mmc\d+)/i.test(url);
  }

  function isObviousMainPdfUrl(url) {
    const lower = String(url || "").toLowerCase();
    return /\/doi\/pdf\/|\/articlepdf\/|pdfdirect|\/content\/pdf\/|\/pdf\/|\/epdf\/|\/fulltext\/pdf|\/article\/[^?#]+\/pdf(?:\?|$)/i.test(lower);
  }

  function isSupplementaryContext(url, linkText, attrs, context) {
    const lowerUrl = String(url || "").toLowerCase();
    if (/^(?:#|javascript:|mailto:|tel:|data:|blob:)/i.test(lowerUrl)) return false;
    const cleanPath = lowerUrl.split("#")[0].split("?")[0];
    if (/\.(?:css|js|gif|svg|ico|woff2?|ttf|eot|map)$/i.test(cleanPath)) return false;
    if (/\.(?:png|jpe?g)$/i.test(cleanPath) && !/(?:moesm\d+|suppdata|suppl_file|supplementary|mmc\d+)/i.test(cleanPath)) return false;

    const attrText = String(attrs || "").toLowerCase();
    const text = String(linkText || "").toLowerCase();
    const ctx = String(context || "").toLowerCase();

    const urlMarkerRe = /(?:suppl(?:ement(?:ary|al)?|_file)?|supporting[-_ ]?information|supporting[-_ ]?info|supporting[-_ ]?material|suppdata|mmc\d*|moesm\d*|\/esm\/|esm[-_]|downloadsupplement|additional[-_ ]?file|figshare|ndownloader|si[-_]?file|supp[-_]?info|supplementary[-_ ]?material)/i;
    const contextMarkerRe = /(?:supplementary|supplemental|supporting\s+information|supporting\s+info|supporting\s+material|supplementary\s+material|supplementary\s+data|supplementary\s+files?|supp\s+info|additional\s+file|figshare|suppdata|补充材料|支撑材料|附录)/i;
    const urlMarked = isAttachmentEndpoint(lowerUrl) ||
      (/(?:_si\d+|supp_|supporting)/i.test(cleanPath) && ALLOWED_EXTENSIONS.has(cleanPath.split(".").pop())) ||
      urlMarkerRe.test(lowerUrl) || /(?:_si_\d+|[-_]s\d{3})\.(?:pdf|zip|cif|docx|xlsx|csv)$/i.test(cleanPath)
      || /\/article\/10\.3390\/[^/]+\/s\d+$/i.test(cleanPath);
    const contextMarked = contextMarkerRe.test(ctx) || contextMarkerRe.test(text) || contextMarkerRe.test(attrText);

    if (isObviousMainPdfUrl(lowerUrl) && !urlMarked) return false;
    if (!urlMarked && !contextMarkerRe.test(text) && !contextMarkerRe.test(attrText) &&
        !/(?:supp|support|additional|appendix|download|media|attachment|file)/i.test(cleanPath) &&
        !/^(?:table|data|file|appendix|figure|s\d+)\b/i.test(text)) return false;
    if (!urlMarked && !contextMarked) return false;

    // Require either an SI URL marker or an SI context marker plus a file/download-ish link.
    if (!urlMarked) {
      const linkish = ALLOWED_EXTENSIONS.has(cleanPath.split(".").pop()) || /(?:\.(?:pdf|zip|cif|csv|xlsx|docx)(?:\?|$)|download|file|attachment|media|suppl|support|figshare)/i.test(lowerUrl + " " + attrText);
      if (!linkish) return false;
      if (/\.pdf(?:\?|$)/i.test(cleanPath) && /^(?:pdf|full text|download pdf|article pdf)$/i.test(text)) return false;
    }
    return true;
  }

  function extractSupplementaryLinks(html, finalUrl, options = {}) {
    const source = String(html || "");
    if (!source) return [];
    const anchors = parseAnchors(source);
    // Publishers also use link/area tags and anchors with long nested markup.
    for (const m of source.matchAll(/<(?:a|area|link)\b[^>]{1,4096}>/gi)) {
      const href = getAttribute(m[0], "href");
      if (href && (isAttachmentEndpoint(href) || ALLOWED_EXTENSIONS.has(href.split(/[?#]/)[0].split(".").pop().toLowerCase()))) {
        anchors.push({ href, index: m.index, length: m[0].length, attrs: m[0], innerText: "" });
      }
    }
    // Several publishers expose SI in metadata or article JSON, not as visible anchors.
    for (const m of source.matchAll(/<meta\b[^>]{1,4096}>/gi)) {
      if (!/^(?:citation_supplementary_material|citation_supplementary_material_url|citation_supplementary_url)$/i.test(getAttribute(m[0], "name"))) continue;
      const href = getAttribute(m[0], "content");
      if (href) anchors.push({ href, index: m.index, length: m[0].length, attrs: "", innerText: "Supplementary material" });
    }
    const articlePii = String(finalUrl || "").match(/\/pii\/([a-z0-9]+)/i)?.[1];
    for (const m of source.replace(/\\u002[fF]|\\\//g,"/").matchAll(/https:\/\/ars\.els-cdn\.com\/content\/image\/1-s2\.0-[a-z0-9]+-mmc\d+\.(?:pdf|zip|docx?|xlsx?|pptx?|gz|txt|csv|cif)\b/gi)) {
      if (articlePii && !m[0].toLowerCase().includes("1-s2.0-" + articlePii.toLowerCase() + "-")) continue;
      anchors.push({ href: m[0], index: m.index, length: m[0].length, attrs: "", innerText: "Supplementary material" });
    }
    const results = [];
    const seen = new Set();
    const landingMode = Boolean(options.landingMode);

    for (const anchor of anchors) {
      const href = anchor.href;
      if (!href || isMainArticleFile(href) || /\/s\/supporting-information(?:[?#]|$)/i.test(href)) continue;
      if (/^(?:#|javascript:|mailto:|tel:|data:|blob:)/i.test(href)) continue;
      const before = source.slice(Math.max(0, anchor.index - 450), anchor.index);
      const after = source.slice(anchor.index + anchor.length, Math.min(source.length, anchor.index + anchor.length + 450));
      const context = before + " " + anchor.innerText + " " + after;

      if (!landingMode) {
        if (!isSupplementaryContext(href, anchor.innerText, anchor.attrs, context)) continue;
      } else {
        const lowerHref = href.toLowerCase();
        const ext = getUrlExtension(href);
        const marker = /(?:suppdata|mmc\d*|moesm\d*|downloadsupplement|\/esm\/|ndownloader|figshare|suppl_file|supplementary|supplemental|supporting[-_ ]?information|additional[-_ ]?file|download)/i.test(lowerHref);
        if (!isAttachmentEndpoint(href) && !marker && (!ALLOWED_EXTENSIONS.has(ext) || /^(png|jpe?g)$/.test(ext))) continue;
        if (isObviousMainPdfUrl(lowerHref)) continue;
      }

      const resolved = validatePublicHttpsUrl(href, finalUrl);
      if (!resolved.ok) continue;
      const url = resolved.url;
      const identity = getSourceIdentity(url) || url;
      if (seen.has(identity)) continue;
      seen.add(identity);
      results.push({
        url,
        text: (anchor.innerText || getAttribute(anchor.attrs, "title") || getAttribute(anchor.attrs, "aria-label") || "").slice(0, 200),
        source: landingMode ? "supplementary-page" : "article"
      });
      if (results.length >= 100) break;
    }
    return results;
  }

  function extractLandingDownloadLinks(html, finalUrl) {
    return extractSupplementaryLinks(html, finalUrl, { landingMode: true });
  }

  function isDirectSupplementaryFileLink(url) {
    const ext = getUrlExtension(url);
    if (isMainArticleFile(url)) return false;
    if (ALLOWED_EXTENSIONS.has(ext) || isAttachmentEndpoint(url)) return true;
    if (/^https:\/\/(?:www\.)?mdpi\.com\/article\/10\.3390\/[^/]+\/s\d+(?:[?#]|$)/i.test(url)) return true;
    const lower = String(url || "").toLowerCase();
    return /(?:ndownloader|downloadsupplement|suppdata|mmc\d*|moesm\d*|\/esm\/|suppl_file|download\.(?:php|aspx|ashx)|file=.*(?:pdf|zip|cif|csv|xlsx|docx))/i.test(lower);
  }

  async function fetchArticleHtml(url, options = {}) {
    const ctx = options.ctx || getFetchContext(options);
    const timeoutMs = options.timeoutMs;
    const signal = options.signal || null;
    const opened = await openValidatedResponse(url, {
      ctx,
      timeoutMs,
      signal,
      redirectPolicy: "article",
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"
      }
    });
    try {
      const resp = opened.response;
      const status = Number(resp && resp.status) || 0;
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP ${status}`);
      }
      const ct = getHeader(resp, "content-type").toLowerCase().split(";")[0].trim();
      if (ct && /(?:application\/pdf|application\/zip|image\/(?!(?:jpeg|png)$)|audio\/|video\/)/i.test(ct)) {
        return { ok: false, html: "", finalUrl: opened.finalUrl, error: "文章页面返回的不是 HTML" };
      }
      const html = await readResponseTextBounded(resp, MAX_HTML_BYTES, signal, opened.abort);
      return { ok: true, html, finalUrl: opened.finalUrl || url };
    } finally {
      opened.cleanup();
    }
  }

  async function resolveSupplementaryLinksFromPages(initialLinks, options = {}) {
    const ctx = options.ctx || getFetchContext(options);
    const timeoutMs = options.timeoutMs;
    const signal = options.signal || null;
    const direct = [];
    const landing = [];
    const seen = new Set();
    const pushUnique = (arr, item) => {
      if (!item || !item.url) return;
      const identity = getSourceIdentity(item.url) || item.url;
      if (seen.has(identity)) return;
      seen.add(identity);
      arr.push(item);
    };

    for (const link of initialLinks || []) {
      if (isDirectSupplementaryFileLink(link.url)) pushUnique(direct, link);
      else pushUnique(landing, link);
    }

    let followed = 0;
    for (const link of landing) {
      if (followed >= MAX_LANDING_PAGES) break;
      if (isStopped(signal)) break;
      // Only follow clearly supplementary landing pages (suppl/figshare/etc.).
      const lower = String(link.url || "").toLowerCase();
      if (!/(?:suppl|supplementary|supporting|figshare|suppdata|mmc|esm|media)/i.test(lower)) continue;
      followed++;
      try {
        const page = await fetchArticleHtml(link.url, { ctx, timeoutMs, signal });
        if (!page.ok) continue;
        const extracted = extractLandingDownloadLinks(page.html, page.finalUrl || link.url);
        for (const item of extracted) {
          if (isDirectSupplementaryFileLink(item.url)) pushUnique(direct, item);
          else pushUnique(landing, item);
        }
      } catch (e) {
        debug(`补充材料页面解析跳过: ${link.url} - ${e && e.message ? e.message : e}`);
      }
    }

    return direct;
  }

  function buildArticleUrls(item, doi, options = {}) {
    const urls = [];
    const seen = new Set();
    const add = (raw) => {
      const checked = validatePublicHttpsUrl(raw);
      if (!checked.ok || seen.has(checked.url)) return;
      seen.add(checked.url);
      urls.push(checked.url);
    };
    for (const u of options.articleUrls || []) add(u);
    try {
      const itemUrl = item && typeof item.getField === "function"
        ? (item.getField("url") || item.getField("URL") || "")
        : "";
      if (itemUrl) add(itemUrl);
    } catch (e) {}
    if (doi) add(`https://doi.org/${String(doi).trim()}`);
    if (!urls.length) {
      try {
        if (typeof InstPDF_Core !== "undefined" && InstPDF_Core && typeof InstPDF_Core.identifyPublisher === "function") {
          const pub = InstPDF_Core.identifyPublisher(doi);
          if (pub && typeof pub.articleUrl === "function") add(pub.articleUrl(doi));
        }
      } catch (e) {}
    }
    return urls;
  }

  // Public metadata only. A PMC object must be referenced by the article's
  // supplementary-material section AND present in that article's public inventory.
  async function publicMetadata(url, options) {
    const opened = await openValidatedResponse(url, {
      ...options, redirectPolicy: "download", timeoutMs: Math.min(options.timeoutMs || 12000, 12000),
      headers: { Accept: "application/json,application/xml,text/xml,*/*;q=0.1" }
    });
    try {
      const resp = opened.response;
      if (resp.status !== 200) {
        await cancelResponseBody(resp);
        throw new Error("HTTP " + resp.status);
      }
      return await readResponseTextBounded(resp, MAX_HTML_BYTES, options.signal, opened.abort);
    } finally { opened.cleanup(); }
  }

  async function publicPmcInventory(doi, options) {
    const base = "https://www.ebi.ac.uk/europepmc/webservices/rest/";
    const query = encodeURIComponent('DOI:"' + doi + '"');
    const data = JSON.parse(await publicMetadata(base + "search?query=" + query + "&format=json", options));
    const hit = (data.resultList?.result || []).find(r =>
      String(r.doi || "").toLowerCase() === doi.toLowerCase() && /^PMC\d+$/.test(r.pmcid) &&
      r.isOpenAccess === "Y");
    if (options.report) options.report.pmcid = hit?.pmcid || null;
    if (options.report) options.report.archiveNote = hit
      ? "PMC 公开存档未列出可下载的 SI" : "未匹配到 PMC 开放全文";
    if (!hit || isStopped(options.signal)) return null;
    const bucket = "https://pmc-oa-opendata.s3.amazonaws.com/";
    const inventory = await publicMetadata(bucket + "?list-type=2&prefix=" + hit.pmcid + ".", options);
    const keys = new Set(Array.from(inventory.matchAll(/<Key>([^<]+)<\/Key>/g), m => decodeHtmlEntities(m[1])));
    const sizes = new Map();
    for (const part of inventory.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = part[1].match(/<Key>([^<]+)<\/Key>/)?.[1];
      const size = part[1].match(/<Size>(\d+)<\/Size>/)?.[1];
      if (key && size) sizes.set(decodeHtmlEntities(key), Number(size));
    }
    return { bucket, keys, sizes, hit };
  }

  async function publicPmcPdf(doi, options = {}) {
    const inventory = await publicPmcInventory(doi, options);
    if (!inventory || isStopped(options.signal)) return null;
    const { bucket, keys, hit } = inventory;
    // Match only the main object in the newest version containing a PDF.
    const versions = Array.from(keys, key => key.split("/")[0])
      .filter(v => v.startsWith(hit.pmcid + ".") && /^PMC\d+\.\d+$/.test(v) && keys.has(v + "/" + v + ".pdf"));
    const v = versions.sort((a,b) => Number(b.split(".")[1]) - Number(a.split(".")[1]))[0];
    return v ? bucket + v + "/" + v + ".pdf" : null;
  }

  async function publicPmcLinks(doi, options) {
    const inventory = await publicPmcInventory(doi, options);
    if (!inventory) return [];
    const { bucket, keys, sizes, hit } = inventory;
    const versions = Array.from(new Set(Array.from(keys, k => k.split("/")[0])))
      .filter(v => v.startsWith(hit.pmcid + ".") && /^PMC\d+\.\d+$/.test(v) && keys.has(v + "/" + v + ".xml"));
    const v = versions.sort((a,b) => Number(b.split(".")[1]) - Number(a.split(".")[1]))[0];
    if (!v || isStopped(options.signal)) return [];
    const xml = await publicMetadata(bucket + v + "/" + v + ".xml", options);
    const links = new Map();
    for (const block of xml.matchAll(/<supplementary-material\b[^>]*?(?:\/>|>[\s\S]*?<\/supplementary-material>)/gi)) {
      for (const m of block[0].matchAll(/<(?:media|supplementary-material)\b[^>]*?\b(?:xlink:)?href=["']([^"']+)["']/gi)) {
        const name = decodeHtmlEntities(m[1]);
        if (/[\/\\?#]/.test(name) || !keys.has(v + "/" + name)) continue;
        const url = bucket + v + "/" + encodeURIComponent(name);
        if (ALLOWED_EXTENSIONS.has(getUrlExtension(url))) links.set(url, { url, source: "PMC", text: name, size: sizes.get(v + "/" + name) });
      }
    }
    return Array.from(links.values());
  }

  async function discoverSupplementaryLinks({ item, doi, articleUrls, articleLinks, ctx, timeoutMs, signal, maxLinks } = {}) {
    const result = { links: [], attempted: 0, succeeded: 0, errors: [], checkedArchive: false };
    const opts = { ctx, timeoutMs, signal };
    const seen = new Set();
    async function collect(links) {
      const fresh = (links || []).filter(l => {
        if (!l?.url || seen.has(l.url) || isMainArticleFile(l.url)) return false;
        if (/^10\.1371\//i.test(doi) && /^https:\/\/journals\.plos\.org\/[^/]+\/article\/file\?/i.test(l.url)) {
          const id = parseUrl(l.url).searchParams.get("id") || "";
          return id.replace(/\.s\d+$/i, "").toLowerCase() === doi.toLowerCase() && /\.s\d+$/i.test(id);
        }
        return true;
      });
      for (const l of fresh) seen.add(l.url);
      if (fresh.length) result.links = (await resolveSupplementaryLinksFromPages(fresh, opts)).slice(0, maxLinks || MAX_LINKS);
    }
    await collect(articleLinks);
    if (result.links.length) return result;
    for (const url of buildArticleUrls(item, doi, { articleUrls })) {
      if (isStopped(signal)) return result;
      result.attempted++;
      try {
        const page = await fetchArticleHtml(url, opts);
        if (!page.ok) { result.errors.push(page.error || "无法读取文章页"); continue; }
        if (/<title[^>]*>\s*(?:Just a moment|Access denied|Attention Required|Verify you are human)/i.test(page.html)) {
          result.errors.push("文章页要求验证"); continue;
        }
        result.succeeded++;
        await collect(extractSupplementaryLinks(page.html, page.finalUrl || url));
        if (result.links.length) return result;
      } catch (e) {
        result.errors.push(e.message || String(e));
        if (e.code === "cancelled") return result;
      }
    }
    if (!/^10\.\d{4,9}\/[^\s"<>]+$/i.test(doi || "") || isStopped(signal)) return result;
    try {
      result.checkedArchive = true;
      result.links = (await publicPmcLinks(doi, { ...opts, report: result })).slice(0, maxLinks || MAX_LINKS);
    } catch (e) { result.archiveNote = "PMC 查询未完成"; debug("PMC 补充材料查询失败: " + e.message); }
    if (!result.links.length && /^10\.1021\//i.test(doi) && !isStopped(signal)) {
      // ACS registers supplementary components separately. Use only an exact
      // component record and an article-matched publisher link, never a guessed file.
      try {
        const component = doi + ".s001";
        const rec = JSON.parse(await publicMetadata("https://api.crossref.org/works/" + encodeURI(component).replace(/[?#]/g, encodeURIComponent), opts)).message;
        const checked = validatePublicHttpsUrl(rec?.resource?.primary?.URL);
        if (checked.ok && String(rec.DOI).toLowerCase() === component.toLowerCase() &&
            checked.url.toLowerCase().startsWith("https://pubs.acs.org/doi/suppl/" + doi.toLowerCase() + "/suppl_file/")) {
          await collect([{ url: checked.url, source: "Crossref" }]);
        }
      } catch (e) { debug("ACS 补充材料元数据查询失败: " + e.message); }
    }
    return result;
  }

  function isZipSignature(bytes) {
    if (!bytes || bytes.length < 4) return false;
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
    return (
      (bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08)
    );
  }

  function containsAscii(bytes, text) {
    if (!bytes || !bytes.length || !text) return false;
    const needle = String(text).toLowerCase();
    const head = decodeLatin1(bytes.subarray(0, 65536)).toLowerCase();
    if (head.includes(needle)) return true;
    return bytes.length > 65536 && decodeLatin1(bytes.subarray(-65536)).toLowerCase().includes(needle);
  }

  function looksLikeHtmlOrErrorText(text) {
    const s = String(text || "").replace(/^\uFEFF/, "").trimStart().toLowerCase();
    if (!s) return true;
    if (/^(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b|<title\b|<form\b|\{[\s\S]*"error")/i.test(s)) return true;
    if (/(?:<html\b|<!doctype\s+html|<head\b|<body\b|<script\b|just a moment\.\.\.|access denied|sign in|log in|login required|captcha|cloudflare)/i.test(s.slice(0, 4096))) return true;
    return false;
  }

  function validateSupplementaryPayload({ bytes, contentType, url, contentDisposition } = {}) {
    const data = toUint8Array(bytes);
    if (!data.length) return { ok: false, code: "error", error: "补充材料内容为空" };

    const ct = String(contentType || "").toLowerCase().split(";")[0].trim();
    if (ct && REJECTED_CONTENT_TYPE_RE.test(ct)) {
      return { ok: false, code: "error", error: "响应类型为 HTML/登录/错误页面 (" + ct + ")" };
    }
    if (ct && !ALLOWED_CONTENT_TYPES.has(ct)) {
      return { ok: false, code: "unsupported", error: "不支持的补充材料响应类型: " + ct };
    }

    const urlExt = getUrlExtension(url);
    let cdExt = "";
    try {
      const cd = String(contentDisposition || "");
      const m = cd.match(/filename\*?\s*=\s*(?:UTF-8''|utf-8'')?["']?([^;"']+)/i);
      if (m) {
        const fn = decodeURIComponent(m[1].trim());
        const em = fn.match(/\.([a-z0-9]{1,8})$/i);
        if (em) cdExt = em[1].toLowerCase();
      }
    } catch (e) {}

    const ctExt = ALLOWED_CONTENT_TYPE_EXT[ct] || "";
    const endpoint = /^(?:php|aspx?|ashx|jsp|cgi|s\d+)$/i.test(urlExt);
    const extCandidate = ALLOWED_EXTENSIONS.has(urlExt) ? urlExt : (cdExt || (endpoint ? "" : urlExt));
    if (extCandidate && !ALLOWED_EXTENSIONS.has(extCandidate)) {
      if (/^(?:html?|xhtml|xml|json|php|aspx?|jsp|cgi)$/i.test(extCandidate)) {
        return { ok: false, code: "error", error: "响应为网页/登录/错误页面 (." + extCandidate + ")" };
      }
      if (!ctExt || !ALLOWED_EXTENSIONS.has(ctExt)) {
        return { ok: false, code: "unsupported", error: "不支持的补充材料格式: ." + extCandidate };
      }
    }

    const isPdfSig = data.length >= 5 && data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46 && data[4] === 0x2d;
    const isZipSig = isZipSignature(data);
    const textHead = decodeUtf8(data.subarray(0, Math.min(data.length, 131072)));

    let ext = extCandidate;
    if (!ext) {
      if (isPdfSig) ext = "pdf";
      else if (isZipSig) ext = ["xlsx","docx","pptx"].includes(ctExt) ? ctExt : "zip";
      else if (data[0] === 31 && data[1] === 139) ext = "gz";
      else if (["doc","xls","ppt"].includes(ctExt)) ext = ctExt;
      else if (/^\s*(?:#[^\n]*\n\s*)*data_/i.test(textHead)) ext = "cif";
      else if (ct === "text/plain") ext = "txt";
      else if (ct === "text/csv" || ct === "application/csv") ext = "csv";
      else return { ok: false, code: "unsupported", error: "无法识别补充材料格式" };
    }

    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, code: "unsupported", error: "不支持的补充材料格式: " + ext };
    }

    if (ext === "jpg" || ext === "jpeg") {
      const ok = data.length > 4 && data[0] === 255 && data[1] === 216 && data[2] === 255 &&
        data[data.length - 2] === 255 && data[data.length - 1] === 217;
      return ok ? { ok: true, ext, contentType: "image/jpeg" } : { ok: false, code: "error", error: "JPEG 文件无效或不完整" };
    }
    if (ext === "png") {
      const ok = data.length >= 33 && [137,80,78,71,13,10,26,10].every((b,i) => data[i] === b) &&
        containsAscii(data.subarray(data.length - 12), "IEND");
      return ok ? { ok: true, ext, contentType: "image/png" } : { ok: false, code: "error", error: "PNG 文件无效或不完整" };
    }
    if (ext === "pdf") {
      if (!isPdfSig) return { ok: false, code: "error", error: "响应不是有效 PDF（已拒绝 HTML/登录/错误页面）" };
      const tail = decodeLatin1(data.subarray(Math.max(0, data.length - 4096)));
      if (!tail.includes("%%EOF")) return { ok: false, code: "error", error: "PDF 文件不完整" };
      return { ok: true, ext: "pdf", contentType: ct };
    }

    if (ext === "txt") {
      if (data.includes(0) || looksLikeHtmlOrErrorText(textHead) ||
          /^\s*(?:[{<]|error\b|forbidden\b|unauthorized\b|not found\b|(?:403|404|500|502|503)\b)/i.test(textHead) ||
          !/^(?:text\/plain|(?:application|binary)\/octet-stream|)$/.test(ct)) {
        return { ok: false, code: "error", error: "无效文本或错误页面" };
      }
      return { ok: true, ext, contentType: "text/plain" };
    }
    if (ext === "gz") {
      const ok = data.length >= 20 && data[0] === 31 && data[1] === 139 && data[2] === 8 && !(data[3] & 224);
      return ok ? { ok: true, ext, contentType: "application/gzip" } : { ok: false, code: "error", error: "GZIP 文件头无效" };
    }
    if (["doc","xls","ppt"].includes(ext)) {
      const signature = [208,207,17,224,161,177,26,225];
      const names = { doc: ["WordDocument"], xls: ["Workbook","Book"], ppt: ["PowerPoint Document"] };
      const ok = data.length >= 1024 && signature.every((b,i) => data[i] === b) &&
        names[ext].some(n => containsAscii(data, n.split("").join("\0") + "\0"));
      return ok ? { ok: true, ext, contentType: ct } : { ok: false, code: "error", error: "Office 文档结构不匹配" };
    }
    if (["zip","xlsx","docx","pptx"].includes(ext)) {
      if (!isZipSig) return { ok: false, code: "error", error: "响应不是有效 ZIP/OOXML 文件" };
      // A truncated transfer can still contain the initial PK header.
      let hasEnd = false;
      for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
        if (data[i] === 80 && data[i+1] === 75 && data[i+2] === 5 && data[i+3] === 6 &&
            i + 22 + data[i+20] + 256 * data[i+21] === data.length) { hasEnd = true; break; }
      }
      if (!hasEnd) return { ok: false, code: "error", error: "ZIP 文件不完整" };
      if (ext === "pptx" && (!containsAscii(data, "ppt/presentation.xml") || !containsAscii(data, "[Content_Types].xml"))) {
        return { ok: false, code: "error", error: "PPTX 缺少演示文稿结构" };
      }
      if (ext === "xlsx") {
        if (ct && ct !== "application/octet-stream" && !/spreadsheetml|zip|octet-stream/i.test(ct)) {
          return { ok: false, code: "error", error: "XLSX 响应类型不匹配" };
        }
        if (!containsAscii(data, "xl/") && !containsAscii(data, "[Content_Types].xml")) {
          return { ok: false, code: "error", error: "XLSX 缺少 OOXML 内部结构" };
        }
      }
      if (ext === "docx") {
        if (ct && ct !== "application/octet-stream" && !/wordprocessingml|zip|octet-stream/i.test(ct)) {
          return { ok: false, code: "error", error: "DOCX 响应类型不匹配" };
        }
        if (!containsAscii(data, "word/") && !containsAscii(data, "[Content_Types].xml")) {
          return { ok: false, code: "error", error: "DOCX 缺少 OOXML 内部结构" };
        }
      }
      return { ok: true, ext, contentType: ct };
    }

    if (ext === "cif") {
      if (looksLikeHtmlOrErrorText(textHead)) return { ok: false, code: "error", error: "响应不是有效 CIF（已拒绝 HTML/错误页面）" };
      if (!/^\s*(?:#[^\n]*\n\s*)*data_/i.test(textHead)) {
        return { ok: false, code: "error", error: "响应缺少 CIF 的 data_ 签名" };
      }
      return { ok: true, ext: "cif", contentType: ct };
    }

    if (ext === "csv") {
      if (looksLikeHtmlOrErrorText(textHead)) return { ok: false, code: "error", error: "响应不是有效 CSV（已拒绝 HTML/错误页面）" };
      if (data.includes(0)) return { ok: false, code: "error", error: "CSV 包含二进制内容" };
      const sample = textHead.slice(0, 8192);
      if (!sample.trim()) return { ok: false, code: "error", error: "CSV 内容为空" };
      const hasDelimiter = /[,\t;\n\r]/.test(sample);
      if (!hasDelimiter && ct !== "text/csv" && ct !== "application/csv") {
        return { ok: false, code: "error", error: "响应缺少 CSV 结构" };
      }
      return { ok: true, ext: "csv", contentType: ct };
    }

    return { ok: false, code: "error", error: "无法验证补充材料格式" };
  }

  function sanitizeName(name, maxLen = 100) {
    let s = String(name || "")
      .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+|\.+$/g, "");
    if (!s) s = "supplementary";
    if (s.length > maxLen) s = s.slice(0, maxLen);
    return s;
  }

  function getFilenameBase(url, contentDisposition, fallbackBase) {
    let name = "";
    try {
      const cd = String(contentDisposition || "");
      const m = cd.match(/filename\*?\s*=\s*(?:UTF-8''|utf-8'')?["']?([^;"']+)/i);
      if (m) {
        try { name = decodeURIComponent(m[1].trim()); } catch (e) { name = m[1].trim(); }
      }
    } catch (e) {}
    if (!name) {
      try {
        const u = parseUrl(url);
        const last = decodeURIComponent((u.pathname || "").split("/").pop() || "");
        if (last) name = last;
      } catch (e) {}
    }
    if (!name) name = fallbackBase || "supplementary";
    name = name.replace(/\.[a-z0-9]{1,8}$/i, "");
    return sanitizeName(name, 100) || sanitizeName(fallbackBase || "supplementary", 100);
  }

  function makeTempPath(item, ext) {
    const key = sanitizeName((item && (item.key || item.id)) || "item", 30);
    const rand = Math.random().toString(36).slice(2, 8);
    const filename = `si-${key}-${Date.now()}-${rand}.${ext}`;
    try {
      if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.makeTempFilePath === "function") {
        return InstPDF_Utils.makeTempFilePath(filename);
      }
    } catch (e) {}
    return `/tmp/${filename}`;
  }

  function isSupplementaryAttachment(att) {
    if (!att) return false;
    try {
      for (const tag of readTags(att)) {
        const lower = tag.toLowerCase();
        if (lower === SI_TAG || lower === "instpdf-supplementary") return true;
      }
    } catch (e) {}
    try {
      if (typeof att.getField === "function") {
        const extra = String(att.getField("extra") || "");
        if (extra.includes(SI_MARKER) || extra.toLowerCase().includes("instpdf-si")) return true;
        const title = String(att.getField("title") || "");
        if (title.startsWith(SI_TITLE_PREFIX) || title.toLowerCase().startsWith("[si]")) return true;
      }
    } catch (e) {}
    try {
      if (att.attachmentFilename && String(att.attachmentFilename).startsWith(SI_TITLE_PREFIX)) return true;
    } catch (e) {}
    return false;
  }

  async function hasSupplementaryAttachment(item) {
    if (!item) return false;
    try {
      const attachments = typeof item.getAttachments === "function" ? item.getAttachments() : [];
      for (const entry of attachments || []) {
        const att = resolveAttachmentEntry(entry);
        if (!att || att.deleted) continue;
        if (isSupplementaryAttachment(att)) return true;
      }
    } catch (e) {}
    return false;
  }

  async function needsSupplementaryCheck(item) {
    if (!item) return false;
    try {
      if (!(await hasSupplementaryAttachment(item))) return true;
      return getIncompleteSourceHashes(item).size > 0;
    } catch (e) {
      return true;
    }
  }

  async function markSupplementaryAttachment(attachment, sourceUrl, item) {
    if (!attachment) return;
    const identity = sourceUrl ? getSourceIdentity(sourceUrl) : "";
    const sourceHash = identity ? hashSourceIdentity(identity) : "";
    addTagQuiet(attachment, SI_TAG);
    if (sourceHash) addTagQuiet(attachment, SI_SOURCE_TAG_PREFIX + sourceHash);
    try {
      if (typeof attachment.getField === "function" && typeof attachment.setField === "function") {
        const existing = String(attachment.getField("extra") || "");
        let extra = existing;
        if (!extra.includes(SI_MARKER)) {
          if (extra && !/\n$/.test(extra)) extra += "\n";
          extra += SI_MARKER;
        }
        if (identity && !extra.includes(SI_SOURCE_PREFIX)) {
          if (extra && !/\n$/.test(extra)) extra += "\n";
          extra += SI_SOURCE_PREFIX + identity.slice(0, 500);
        }
        if (extra !== existing) attachment.setField("extra", extra);
      }
    } catch (e) {}
    await saveItemQuiet(attachment);
    if (item && sourceHash) await clearIncompleteSource(item, sourceHash);
  }

  async function openElsevierResponse(ctx, options, timeoutMs, signal) {
    const abort = createAbortControl(ctx, timeoutMs || 30000, signal);
    try {
      const response = await options.openElsevierObject(options.eid, ctx.fetchFn, abort.signal);
      return { response, abort, cleanup: abort.cleanup };
    } catch (e) {
      abort.cleanup();
      throw e;
    }
  }

  async function downloadSupplementaryFile(url, options = {}) {
    const ctx = options.ctx || getFetchContext(options);
    const maxBytes = options.maxBytes !== undefined ? Number(options.maxBytes) : getMaxBytes(options);
    const timeoutMs = options.timeoutMs;
    const signal = options.signal || null;
    const opened = options.eid && options.openElsevierObject
      ? await openElsevierResponse(ctx, options, timeoutMs, signal)
      : await openValidatedResponse(url, {
      ctx,
      timeoutMs,
      signal,
      redirectPolicy: "download",
      headers: {
        Accept: "application/pdf,application/zip,text/csv,text/plain,chemical/x-cif,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/octet-stream,*/*;q=0.1"
      }
    });
    try {
      const resp = opened.response;
      const status = Number(resp && resp.status) || 0;
      if (status < 200 || status >= 300) {
        await cancelResponseBody(resp);
        return { ok: false, code: "error", error: `HTTP ${status}` };
      }
      const contentType = getHeader(resp, "content-type");
      const contentDisposition = getHeader(resp, "content-disposition");
      const streamed = await streamResponseToBuffer(resp, maxBytes, signal, opened.abort);
      if (!streamed.ok) return streamed;
      const validated = validateSupplementaryPayload({
        bytes: streamed.bytes,
        contentType,
        url: opened.finalUrl || url,
        contentDisposition
      });
      if (!validated.ok) return validated;
      return {
        ok: true,
        bytes: streamed.bytes,
        size: streamed.bytes.length,
        ext: validated.ext,
        contentType: contentType || validated.contentType || "",
        contentDisposition,
        finalUrl: opened.finalUrl || url,
        filenameBase: getFilenameBase(opened.finalUrl || url, contentDisposition, "supplementary")
      };
    } finally {
      opened.cleanup();
    }
  }

  function makeSummary(partial = {}) {
    const downloaded = Number(partial.downloaded) || 0;
    const oversize = Number(partial.oversize) || 0;
    const skipped = Number(partial.skipped) || 0;
    const error = Number(partial.error) || 0;
    let status = partial.status || "";
    if (!status) {
      if (downloaded > 0) status = "downloaded";
      else if (error > 0) status = "error";
      else if (oversize > 0) status = "oversize";
      else status = "skipped";
    }
    return {
      status,
      downloaded,
      oversize,
      skipped,
      error,
      reason: String(partial.reason || "").slice(0, 300),
      files: Array.isArray(partial.files) ? partial.files.slice(0, 20) : [],
      maxBytes: partial.maxBytes !== undefined ? Number(partial.maxBytes) : undefined
    };
  }

  async function downloadForItem(item, options = {}) {
    if (!isEnabled(options)) return null;
    const maxMB = getMaxMB(options);
    const maxBytes = options.maxBytes !== undefined ? Number(options.maxBytes) : maxMB * 1024 * 1024;
    const timeoutMs = options.timeoutMs;
    const signal = options.signal || null;
    const ctx = { ...(options.ctx || getFetchContext(options)), verifiedOrigin: options.verifiedOrigin };

    if (isStopped(signal)) {
      return makeSummary({ skipped: 1, reason: "任务已取消", maxBytes });
    }

    try {
      if (!(await needsSupplementaryCheck(item))) {
        return makeSummary({ skipped: 1, reason: "已存在补充材料", maxBytes });
      }
    } catch (e) {}

    const doi = options.doi !== undefined
      ? String(options.doi || "").trim()
      : (() => {
          try {
            if (typeof InstPDF_Core !== "undefined" && InstPDF_Core && typeof InstPDF_Core.normalizeDoi === "function") {
              return InstPDF_Core.normalizeDoi(item && item.getField ? item.getField("DOI") : "") || "";
            }
          } catch (e) {}
          try { return String((item && item.getField ? item.getField("DOI") : "") || "").trim(); } catch (e) { return ""; }
        })();

    const articleUrls = options.articleUrls || [];
    let hasItemUrl = false;
    try {
      hasItemUrl = Boolean(item && typeof item.getField === "function" && (item.getField("url") || item.getField("URL")));
    } catch (e) {}
    if (!articleUrls.length && !doi && !hasItemUrl && !options.articleLinks?.length) {
      return makeSummary({ skipped: 1, reason: "无 DOI 或文章链接", maxBytes });
    }

    let discovery;
    try {
      discovery = await discoverSupplementaryLinks({
        item,
        doi,
        articleUrls,
        articleLinks: options.articleLinks,
        ctx,
        timeoutMs,
        signal,
        maxLinks: MAX_LINKS
      });
    } catch (e) {
      if (isStopped(signal)) return makeSummary({ skipped: 1, reason: "任务已取消", maxBytes });
      return makeSummary({ error: 1, reason: e && e.message ? e.message : String(e), maxBytes });
    }

    if (isStopped(signal)) {
      return makeSummary({ skipped: 1, reason: "任务已取消", maxBytes });
    }
    if (!discovery.links.length) {
      const inventory = options.inventory;
      const note = [inventory?.error || inventory?.note, discovery.archiveNote].filter(Boolean).join("；");
      if (inventory?.error) return makeSummary({ error: 1, reason: note, maxBytes });
      if (discovery.errors.length && (!discovery.succeeded || discovery.errors.some(msg => /403|验证/.test(msg)))) {
        const issue = discovery.errors.find(msg => /403|验证/.test(msg)) || discovery.errors[0];
        return makeSummary({ error: 1, reason: ["SI 文章页：" + issue, note].filter(Boolean).join("；"), maxBytes });
      }
      return makeSummary({ skipped: 1, reason: [inventory?.note || "文章页未列出明确的 SI 链接", discovery.archiveNote].filter(Boolean).join("；"), maxBytes });
    }

    let downloaded = 0;
    let oversize = 0;
    let skipped = 0;
    let error = 0;
    let lastReason = "";
    const files = [];
    const completeHashes = await getCompleteSourceHashes(item);
    const oldPendingHashes = getIncompleteSourceHashes(item);
    const currentPendingHashes = new Set();
    const attemptedIdentities = new Set();
    let stoppedEarly = false;

    // When a publisher lists files but refuses every transfer, try an independent
    // open-access archive once. Never duplicate an attachment already imported.
    if (!discovery.checkedArchive && !completeHashes.size && /^10\.\d{4,9}\/[^\s"<>]+$/i.test(doi)) {
      discovery.links.push({ archiveFallback: true });
    }
    for (const link of discovery.links) {
      if (isStopped(signal)) {
        stoppedEarly = true;
        skipped++;
        lastReason = "任务已取消";
        break;
      }
      if (link.archiveFallback) {
        if (downloaded || oversize || !error) continue;
        try {
          const alternate = (await publicPmcLinks(doi, {ctx, timeoutMs, signal})).slice(0, MAX_LINKS);
          if (alternate.length) {
            discovery.links.push(...alternate);
            error = 0;
            lastReason = "";
            currentPendingHashes.clear();
          }
        } catch (e) { debug("SI 公开存档未能读取: " + e.message); }
        continue;
      }
      const checked = validatePublicHttpsUrl(link.url);
      if (!checked.ok) {
        skipped++;
        lastReason = checked.error;
        continue;
      }
      const identity = getSourceIdentity(checked.url) || checked.url;
      const sourceHash = hashSourceIdentity(identity);
      if (attemptedIdentities.has(identity)) continue;
      attemptedIdentities.add(identity);

      if (completeHashes.has(sourceHash)) {
        skipped++;
        await clearIncompleteSource(item, sourceHash);
        continue;
      }

      if (link.source === "PMC" && link.size >= maxBytes) {
        oversize++;
        lastReason = "公开存档中的 SI 大小为 " + (link.size / 1048576).toFixed(2) + " MB，达到或超过上限";
        currentPendingHashes.add(sourceHash);
        await markIncompleteSource(item, sourceHash);
        continue;
      }
      let downloadedFile = null;
      try {
        const fileOptions = { ctx, maxBytes, timeoutMs, signal };
        if (link.source === "Elsevier XML" && link.eid && options.openElsevierObject) {
          try {
            downloadedFile = await downloadSupplementaryFile(checked.url, {
              ...fileOptions, eid: link.eid, openElsevierObject: options.openElsevierObject
            });
          } catch (e) { debug("Elsevier SI 对象请求未完成"); }
        }
        if (!downloadedFile || (!downloadedFile.ok && !["oversize", "cancelled"].includes(downloadedFile.code))) {
          if (isStopped(signal)) { stoppedEarly = true; break; }
          downloadedFile = await downloadSupplementaryFile(checked.url, fileOptions);
        }
      } catch (e) {
        if (isStopped(signal) || (e && e.code === "cancelled")) {
          stoppedEarly = true;
          skipped++;
          lastReason = "任务已取消";
          break;
        }
        error++;
        lastReason = e && e.message ? e.message : String(e);
        currentPendingHashes.add(sourceHash);
        await markIncompleteSource(item, sourceHash);
        continue;
      }

      if (!downloadedFile.ok) {
        if (downloadedFile.code === "oversize") {
          oversize++;
          lastReason = downloadedFile.error || "超过大小限制";
          currentPendingHashes.add(sourceHash);
          await markIncompleteSource(item, sourceHash);
        } else if (downloadedFile.code === "unsupported") {
          skipped++;
          lastReason = downloadedFile.error || "不支持的格式";
          await clearIncompleteSource(item, sourceHash);
        } else if (downloadedFile.code === "cancelled") {
          stoppedEarly = true;
          skipped++;
          lastReason = "任务已取消";
          break;
        } else {
          error++;
          lastReason = "已找到 SI，文件下载失败（" + checked.urlObj.hostname + "）：" + (downloadedFile.error || "未知错误");
          currentPendingHashes.add(sourceHash);
          await markIncompleteSource(item, sourceHash);
        }
        continue;
      }

      if (link.source === "PMC" && link.size && downloadedFile.size !== link.size) {
        error++;
        lastReason = "SI 实收字节数与公开存档记录不符";
        currentPendingHashes.add(sourceHash);
        await markIncompleteSource(item, sourceHash);
        continue;
      }
      const tmpPath = makeTempPath(item, downloadedFile.ext);
      try {
        if (typeof InstPDF_Utils === "undefined" || !InstPDF_Utils || typeof InstPDF_Utils.writeBinaryFile !== "function") {
          throw new Error("文件写入接口不可用");
        }
        await InstPDF_Utils.writeBinaryFile(tmpPath, downloadedFile.bytes);
        const base = downloadedFile.filenameBase || "supplementary";
        const attachmentTitle = `${SI_TITLE_PREFIX}${base}.${downloadedFile.ext}`;
        const attachment = await Zotero.Attachments.importFromFile({
          file: tmpPath,
          parentItemID: item.id,
          libraryID: item.libraryID,
          title: attachmentTitle
        });
        if (!attachment) throw new Error("导入返回空");
        await markSupplementaryAttachment(attachment, checked.url, item);
        completeHashes.add(sourceHash);
        await clearIncompleteSource(item, sourceHash);
        downloaded++;
        files.push(attachmentTitle);
      } catch (e) {
        error++;
        lastReason = e && e.message ? e.message : String(e);
        currentPendingHashes.add(sourceHash);
        await markIncompleteSource(item, sourceHash);
      } finally {
        try {
          if (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils && typeof InstPDF_Utils.removeFileQuietly === "function") {
            await InstPDF_Utils.removeFileQuietly(tmpPath);
          }
        } catch (e) {}
      }
    }

    if (!stoppedEarly && !isStopped(signal)) {
      for (const oldHash of oldPendingHashes) {
        if (!currentPendingHashes.has(oldHash)) {
          await clearIncompleteSource(item, oldHash);
        }
      }
      // Keep pending markers only for sources still discovered and incomplete.
      for (const oldHash of getIncompleteSourceHashes(item)) {
        if (!currentPendingHashes.has(oldHash)) {
          await clearIncompleteSource(item, oldHash);
        }
      }
    }

    return makeSummary({
      downloaded,
      oversize,
      skipped,
      error,
      reason: lastReason,
      files,
      maxBytes
    });
  }

  return {
    SI_TAG,
    SI_MARKER,
    SI_TITLE_PREFIX,
    ALLOWED_EXTENSIONS,
    isEnabled,
    getMaxMB,
    getMaxBytes,
    isPrivateHostname,
    validatePublicHttpsUrl,
    extractSupplementaryLinks,
    extractLandingDownloadLinks,
    validateSupplementaryPayload,
    getSourceIdentity,
    getSourceHash,
    publicPmcPdf,
    downloadSupplementaryFile,
    downloadForItem,
    isSupplementaryAttachment,
    hasSupplementaryAttachment,
    needsSupplementaryCheck,
    markSupplementaryAttachment,
    buildArticleUrls,
    makeSummary
  };
})();
