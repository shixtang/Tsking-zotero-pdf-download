"use strict";
var InstPDF_Core = (() => {
  const LOG_PREFIX = "[InstPDF] ";
  const LEGACY_DEFAULT_UAS = new Set([
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  ]);
  const DEFAULT_RENAME_TEMPLATE = "{year}-{volume}-{issue}-{pages}-{title}";

  const PLAIN_UA_HOSTS = [
    "pubs.acs.org",
    "pubs.rsc.org",
    "onlinelibrary.wiley.com",
    "www.sciencedirect.com",
    "pdf.sciencedirectassets.com",
    "www.preprints.org",
    "curate.nd.edu",
    "www.tandfonline.com",
    "www.science.org",
    "iopscience.iop.org",
    "www.pnas.org",
    "challenges.cloudflare.com"
  ];

  const PLOS_JOURNAL_PATHS = {
    pbio: "plosbiology",
    pcbi: "ploscompbiol",
    pclm: "climate",
    pdig: "digitalhealth",
    pgen: "plosgenetics",
    pgph: "globalpublichealth",
    pmed: "plosmedicine",
    pntd: "plosntds",
    pone: "plosone",
    ppat: "plospathogens",
    pstr: "sustainabilitytransformation",
    pwat: "water"
  };

  function initPlainUAHosts() {
    for (const host of PLAIN_UA_HOSTS) {
      InstPDF_Utils.registerPlainUAHost(host);
    }
  }

  // ===== RSC DOI 年份/期刊代码推导 =====
  function buildRscCandidateUrls(doi) {
    const id = String(doi || "").split("/").pop() || "";
    const idLower = id.toLowerCase();
    const urls = [];

    // 现代 RSC DOI 格式: 如 D4CS00123A (2024, CS), C9CC01234A (2019, CC), B812345A (2008)
    const modernMatch = idLower.match(/^([a-z])(\d)([a-z]{2})/);
    if (modernMatch) {
      const decadeOffset = (modernMatch[1].charCodeAt(0) - 97) * 10; // a=0(1990), b=10(2000), c=20(2010), d=30(2020)
      const year = 1990 + decadeOffset + parseInt(modernMatch[2], 10);
      const journal = modernMatch[3];
      if (year >= 1990 && year <= 2099) {
        urls.push(`https://pubs.rsc.org/en/content/articlepdf/${year}/${journal}/${idLower}`);
      }
    }

    // 兼容较早格式（仅首字母+数字年份，猜测常见期刊代码）
    const legacyMatch = idLower.match(/^([a-z])(\d)/);
    if (legacyMatch) {
      const decadeOffset = (legacyMatch[1].charCodeAt(0) - 97) * 10;
      const year = 1990 + decadeOffset + parseInt(legacyMatch[2], 10);
      if (year >= 1990 && year <= 2099) {
        const journals = ["dt", "jm", "cc", "ce", "nr", "cy", "an", "ob", "gc", "cs", "ta", "sc", "ee", "mh"];
        for (const journal of journals) {
          const candidate = `https://pubs.rsc.org/en/content/articlepdf/${year}/${journal}/${idLower}`;
          if (!urls.includes(candidate)) urls.push(candidate);
        }
      }
    }

    return urls;
  }

  // ===== 默认出版商配置 =====
  // rate: 出版商限速等级 (slow=严格限速, normal=普通, fast=宽松)
  const DEFAULT_PUBLISHERS = {
    "10.1007": {
      name: "Springer",
      mode: "direct",
      rate: "normal",
      pdfUrl: (doi) => `https://link.springer.com/content/pdf/${doi}.pdf`
    },
    "10.1186": {
      name: "BMC",
      mode: "direct",
      rate: "normal",
      pdfUrl: (doi) => `https://link.springer.com/content/pdf/${doi}.pdf`
    },
    "10.1002": {
      name: "Wiley",
      mode: "direct",
      rate: "slow",
      pdfUrl: (doi) => `https://onlinelibrary.wiley.com/doi/pdfdirect/${doi}`
    },
    "10.1038": {
      name: "Nature",
      mode: "parse",
      rate: "slow",
      articleUrl: (doi) => {
        const id = doi.split("/").pop();
        return `https://www.nature.com/articles/${id}`;
      }
    },
    "10.1021": {
      name: "ACS",
      mode: "direct",
      rate: "slow",
      pdfUrl: (doi) => `https://pubs.acs.org/doi/pdf/${doi}`
    },
    "10.1126": {
      name: "AAAS",
      mode: "parse",
      rate: "slow",
      articleUrl: (doi) => `https://www.science.org/doi/${doi}`
    },
    "10.1039": {
      name: "RSC",
      mode: "direct",
      rate: "normal",
      pdfUrl: (doi) => {
        const candidates = buildRscCandidateUrls(doi);
        return candidates[0] || null;
      }
    },
    "10.1016": {
      name: "Elsevier",
      mode: "api",
      rate: "normal"
    },
    "10.1080": {
      name: "TaylorFrancis",
      mode: "parse",
      rate: "slow",
      articleUrl: (doi) => `https://doi.org/${doi}`
    },
    "10.5012": {
      name: "BKCS",
      mode: "direct",
      rate: "fast",
      pdfUrl: (doi) => {
        const id = doi.split("/").pop();
        return `https://www.kcsnet.or.kr/journal/downloadPdf?filename=${id}`;
      }
    },
    "10.1073": {
      name: "PNAS",
      mode: "direct",
      rate: "normal",
      pdfUrl: (doi) => `https://www.pnas.org/doi/pdf/${doi}`
    },
    "10.1088": {
      name: "IOP",
      mode: "direct",
      rate: "normal",
      pdfUrl: (doi) => `https://iopscience.iop.org/article/${doi}/pdf`
    },
    "10.1371": {
      name: "PLOS",
      mode: "direct",
      rate: "fast",
      pdfUrl: (doi) => {
        const m = String(doi || "").match(/^10\.1371\/journal\.([a-z0-9]+)\./i);
        const path = m ? PLOS_JOURNAL_PATHS[m[1].toLowerCase()] : null;
        return path ? `https://journals.plos.org/${path}/article/file?id=${encodeURIComponent(doi)}&type=printable` : null;
      }
    },
    "10.48550": {
      name: "arXiv",
      mode: "direct",
      rate: "fast",
      pdfUrl: (doi) => {
        const m = String(doi || "").match(/^10\.48550\/arxiv\.(.+)$/i);
        return m ? `https://arxiv.org/pdf/${m[1]}.pdf` : null;
      },
      articleUrl: (doi) => {
        const m = String(doi || "").match(/^10\.48550\/arxiv\.(.+)$/i);
        return m ? `https://arxiv.org/abs/${m[1]}` : `https://doi.org/${doi}`;
      }
    }
  };

  function debug(msg) {
    InstPDF_Utils.debug(msg);
  }

  function getUserAgent() {
    const configured = InstPDF_Prefs.getString("userAgent", "").trim();
    // 默认或历史 Chrome 伪装 UA 均改用 Zotero 原生纯 Firefox UA，确保与 Gecko TLS 指纹及可视会话 Cookie 一致
    if (!configured || LEGACY_DEFAULT_UAS.has(configured)) {
      return InstPDF_Utils.getPlainFirefoxUserAgent();
    }
    return configured;
  }

  // ===== 按域名隔离限流防护（仅 429 冷却，403 不拖累其他出版商） =====
  const _domainCooldowns = new Map(); // host -> { until, failures }
  let _viewerLock = Promise.resolve();
  const _activeViewerWindows = new Set();
  let _batchOaCache = new Map(); // doiLower -> string[]
  let _batchVerifiedViewerHosts = new Set();
  let _batchCancelledViewerHosts = new Set();

  function abortActiveViewers() {
    for (const w of Array.from(_activeViewerWindows)) {
      try {
        if (w && !w.closed) w.close();
      } catch (e) {}
    }
    _activeViewerWindows.clear();
  }

  function getHostFromUrl(url) {
    try {
      const m = String(url || "").match(/^https?:\/\/([^\/:?#]+)/i);
      return m ? m[1].toLowerCase() : "";
    } catch (e) {
      return "";
    }
  }

  function getPublisherHostHint(publisher, doi) {
    const map = {
      Springer: "link.springer.com",
      BMC: "link.springer.com",
      Wiley: "onlinelibrary.wiley.com",
      Nature: "www.nature.com",
      ACS: "pubs.acs.org",
      AAAS: "www.science.org",
      RSC: "pubs.rsc.org",
      Elsevier: "www.sciencedirect.com",
      TaylorFrancis: "www.tandfonline.com",
      BKCS: "www.kcsnet.or.kr",
      PNAS: "www.pnas.org",
      IOP: "iopscience.iop.org",
      PLOS: "journals.plos.org",
      arXiv: "arxiv.org"
    };
    if (publisher && map[publisher.name]) return map[publisher.name];
    if (publisher && publisher.domain) return String(publisher.domain).toLowerCase();
    return getDoiPrefix(doi) || "generic";
  }

  function jitterDelay(baseDelay) {
    const jitter = 0.3 + Math.random() * 0.7; // 30% ~ 100% 额外随机延迟
    return Math.round(baseDelay * jitter);
  }

  function isRateLimitError(error) {
    if (!error) return false;
    if (Number(error.status) === 429) return true;
    const msg = String(error.message || error);
    return msg.includes("429") || msg.includes("Too Many Requests");
  }

  function getPublisherDelay(publisher, baseDelay) {
    if (!publisher) return baseDelay;
    const multiplier = { slow: 2.5, normal: 1.0, fast: 0.6 };
    return Math.round(baseDelay * (multiplier[publisher.rate] || 1.0));
  }

  function recordDomainRateLimit(hostKey) {
    const key = hostKey || "default";
    const entry = _domainCooldowns.get(key) || { until: 0, failures: 0 };
    entry.failures += 1;
    const seconds = Math.min(30 * Math.pow(2, entry.failures - 1), 300);
    entry.until = Date.now() + seconds * 1000;
    _domainCooldowns.set(key, entry);
    debug(`域名 ${key} 触发 429 限流，独立冷却 ${seconds}s`);
    return seconds;
  }

  function resetDomainCooldown(hostKey) {
    if (hostKey && _domainCooldowns.has(hostKey)) {
      _domainCooldowns.delete(hostKey);
    }
  }

  async function waitDomainCooldown(hostKey) {
    const key = hostKey || "default";
    const entry = _domainCooldowns.get(key);
    if (!entry) return;
    const now = Date.now();
    if (now < entry.until) {
      const waitMs = entry.until - now;
      debug(`域名 ${key} 冷却中，等待 ${Math.round(waitMs / 1000)}s`);
      await InstPDF_Utils.sleep(waitMs);
    }
  }

  function getPublisherConfig() {
    try {
      const custom = InstPDF_Prefs.getString("publishers", "");
      if (custom && custom !== "{}") {
        const parsed = JSON.parse(custom);
        if (parsed && typeof parsed === "object") {
          return { ...DEFAULT_PUBLISHERS, ...parsed };
        }
      }
    } catch (e) {}
    return DEFAULT_PUBLISHERS;
  }

  function normalizeDoi(doi) {
    if (!doi) return null;
    let s = String(doi).trim();
    s = s.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
    s = s.replace(/^doi:\s*/i, "");
    return s.trim() || null;
  }

  function getDoiPrefix(doi) {
    if (!doi) return null;
    const m = String(doi).trim().match(/\b10\.\d+/);
    return m ? m[0] : null;
  }

  function identifyPublisher(doi) {
    const prefix = getDoiPrefix(doi);
    if (!prefix) return null;
    return getPublisherConfig()[prefix] || null;
  }

  // ===== 文件名净化与临时路径 =====
  function sanitizeFilename(name, maxLen = 140) {
    let clean = String(name || "")
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
      .replace(/\s+/g, " ")
      .replace(/^\.+/, "")
      .replace(/[. ]+$/, "")
      .trim();

    if (maxLen > 0 && clean.length > maxLen) {
      clean = clean.slice(0, maxLen).replace(/[. ]+$/, "").trim();
    }
    return clean || "untitled";
  }

  function makeUniqueTempPath(baseName, ext) {
    const safeBase = sanitizeFilename(baseName, 80);
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return InstPDF_Utils.makeTempFilePath(`${safeBase}-${uniq}${ext}`);
  }

  // ===== PDF 候选链接合理性过滤（排除期刊主页/补充材料/脚本链接） =====
  function isPlausiblePdfUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    const lower = url.toLowerCase();
    const rejectMarkers = [
      "/data-providers/",
      "/data-provider/",
      "/providers/",
      "/journals/",
      "/subjects/",
      "javascript:",
      "mailto:"
    ];
    if (rejectMarkers.some((marker) => lower.includes(marker))) return false;
    return true;
  }

  function isLikelySupplementaryPdfUrl(url) {
    const lower = String(url || "").toLowerCase();
    return /(?:\/mmc\d+|suppl|supporting|_si\d|moesm\d|esm\d)/i.test(lower);
  }

  function normalizePublisherPdfUrl(url) {
    if (!url) return null;
    let out = String(url);
    // Wiley: /doi/pdf/ 与 /doi/epdf/ 为 HTML 阅读器包装页，须按 Zotero 官方 Wiley 翻译器转为 /doi/pdfdirect/
    if (/^https?:\/\/onlinelibrary\.wiley\.com\/doi\/e?pdf\//i.test(out)) {
      out = out.replace(/\/doi\/e?pdf\//i, "/doi/pdfdirect/");
    }
    return out;
  }

  // ===== 解析文章页 HTML，提取 PDF URL =====
  function extractPdfUrlFromHtml(html, finalUrl) {
    if (!html) return null;
    const baseUrl = String(finalUrl || "").match(/https?:\/\/[^\/]+/)?.[0] || "";

    const accept = (raw) => {
      const resolved = normalizePublisherPdfUrl(resolveUrl(raw, baseUrl));
      return resolved && isPlausiblePdfUrl(resolved) ? resolved : null;
    };

    // 规则1: citation_pdf_url meta 标签（覆盖 Silverchair ACS/RSC、Wiley、Springer、Nature、arXiv 等）
    let m =
      html.match(/<meta[^>]*name=["']citation_pdf_url["'][^>]*content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']citation_pdf_url["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则2: ScienceDirect 页面 JSON 中的带签名 pdfDownload (含 md5 & pid，避免 CPE00001)
    if (html.includes("pdfDownload")) {
      const sdJsonRegex = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
      let sdJsonMatch;
      while ((sdJsonMatch = sdJsonRegex.exec(html)) !== null) {
        if (!sdJsonMatch[1] || !sdJsonMatch[1].includes("pdfDownload")) continue;
        try {
          const sdJson = JSON.parse(sdJsonMatch[1]);
          const um = sdJson?.article?.pdfDownload?.urlMetadata;
          if (um && um.path && um.pdfExtension && um.pii && um.queryParams?.md5 && um.queryParams?.pid) {
            const signedPath = `/${um.path}/${um.pii}${um.pdfExtension}?md5=${um.queryParams.md5}&pid=${um.queryParams.pid}&isDTMRedir=Y`;
            const u = resolveUrl(signedPath, baseUrl || "https://www.sciencedirect.com");
            if (u) return u;
          }
        } catch (e) {}
      }
    }

    // 规则3: Silverchair 链接（2026 ACS / RSC / Oxford: article-pdfLink, #pdf-link[data-article-url], /article-pdf/）
    m =
      html.match(/<a[^>]*class=["'][^"']*\barticle-pdfLink\b[^"']*["'][^>]*href=["']([^"']+)["']/i) ||
      html.match(/<a[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*\barticle-pdfLink\b[^"']*["']/i) ||
      html.match(/<a[^>]*id=["']pdf-link["'][^>]*data-article-url=["']([^"']+)["']/i) ||
      html.match(/<a[^>]*data-article-url=["']([^"']+)["'][^>]*id=["']pdf-link["']/i) ||
      html.match(/href\s*=\s*["']([^"']*\/article-pdf\/[^"']+)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则4: Wiley pdfdirect
    m = html.match(/href\s*=\s*["']([^"']*\/doi\/pdfdirect\/[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则5: Wiley / ACS / PNAS / AAAS doi/pdf 或 Wiley doi/epdf（自动归一化为 pdfdirect）
    m =
      html.match(/href\s*=\s*["']([^"']*\/doi\/pdf\/[^"']*)["']/i) ||
      html.match(/href\s*=\s*["']([^"']*\/doi\/epdf\/[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则6: Preprints.org 下载链接
    m =
      html.match(/href\s*=\s*["']([^"']*\/manuscript\/[^"']+\/download(?:_pub)?[^"']*)["']/i) ||
      html.match(/href\s*=\s*["']([^"']*\/frontend\/manuscript\/[^"']+\/download_pub[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则7: Figshare / CurateND 机构库 ndownloader/files 链接
    m = html.match(/["'](https?:\/\/[^"']*\/ndownloader\/files\/\d+[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则8: PDF.js 内嵌 defaultUrl
    m = html.match(/PDFViewerApplicationOptions\.set\(\s*["']defaultUrl["']\s*,\s*["']([^"']+)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则9: data-pdf-url (Wiley / ScienceDirect)
    m = html.match(/data-pdf-url\s*=\s*["']([^"']+)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则10: download?filename (Elsevier, TandF)
    m = html.match(/href\s*=\s*["']([^"']*download\?filename[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则11: PDF 直链（跳过明显的补充材料链接）
    const directPdfRegex = /href\s*=\s*["'](https?:\/\/[^"']+\.pdf(?:\?[^"']*)?)["']/gi;
    while ((m = directPdfRegex.exec(html)) !== null) {
      const candidate = accept(m[1]);
      if (candidate && !isLikelySupplementaryPdfUrl(candidate)) return candidate;
    }

    // 规则12: 任何包含 /pdf/ 的链接
    m = html.match(/href\s*=\s*["']([^"']*\/pdf\/[^"']*)["']/i);
    if (m && accept(m[1]) && !isLikelySupplementaryPdfUrl(m[1])) return accept(m[1]);

    // 规则13: 任何包含 download 且 .pdf 的链接
    m = html.match(/href\s*=\s*["']([^"']*download[^"']*\.pdf[^"']*)["']/i);
    if (m && accept(m[1]) && !isLikelySupplementaryPdfUrl(m[1])) return accept(m[1]);

    // 规则14: 任何包含 articlepdf 的链接 (RSC, PNAS)
    m = html.match(/href\s*=\s*["']([^"']*articlepdf[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则15: pdfft 链接 (ScienceDirect PDF 下载)
    m = html.match(/href\s*=\s*["']([^"']*\/pdfft[^"']*)["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    // 规则16: download-pdf 类链接
    m =
      html.match(/class\s*=\s*["'][^"']*download-pdf[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i) ||
      html.match(/href\s*=\s*["']([^"']+)["'][^>]*class\s*=\s*["'][^"']*download-pdf[^"']*["']/i);
    if (m && accept(m[1])) return accept(m[1]);

    return null;
  }

  async function parsePdfUrlFromPage(url, item) {
    try {
      const resp = await Zotero.HTTP.request("GET", url, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text"
      });
      if (resp.status !== 200) return null;

      const html = resp.responseText || "";
      const finalUrl = resp.responseURL || url;
      rememberSiLinks(item, html, finalUrl);
      return extractPdfUrlFromHtml(html, finalUrl);
    } catch (e) {
      debug("解析页面失败: " + (e.message || e));
      return null;
    }
  }

  function resolveUrl(url, base) {
    if (!url) return null;
    const clean = url.replace(/&amp;/g, "&").trim();
    if (clean.startsWith("http://") || clean.startsWith("https://")) return clean;
    if (clean.startsWith("//")) return "https:" + clean;
    if (clean.startsWith("/")) return base + clean;
    return base + "/" + clean;
  }

  // ===== 验证直链是否可用（保持原版 v1.0.5 请求头，不覆盖 Zotero 原生 UA/Accept，403/405 放行让 GET 尝试） =====
  async function verifyPdfUrl(url) {
    if (!url) return null;
    try {
      const head = await Zotero.HTTP.request("HEAD", url, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        successCodes: false
      });
      if (head.status === 200) {
        const ct = (head.getResponseHeader("content-type") || "").toLowerCase();
        if (ct.includes("pdf") || ct.includes("octet-stream")) {
          return url;
        }
        if (/\.pdf(\?|$)/i.test(url)) {
          debug(`HEAD 200 但 Content-Type=${ct}，URL 以 .pdf 结尾，放行让 GET 下载: ${url}`);
          return url;
        }
      }
      // 某些出版商拒绝 HEAD 但 GET 可以正常下载 (Nature/ACS/RSC 等)
      if (head.status === 403 || head.status === 405) {
        debug(`HEAD ${head.status}，放行让 GET 下载: ${url}`);
        return url;
      }
    } catch (e) {}
    return null;
  }

  // ===== 未知 DOI 通用解析与缓存 =====
  function isValidDiscoveredEntry(cfg) {
    if (!cfg || typeof cfg !== "object") return false;
    if (cfg.mode === "direct") {
      return typeof cfg.pdfUrlPattern === "string" && cfg.pdfUrlPattern.includes("{doi}");
    }
    if (cfg.mode === "parse") {
      return typeof cfg.articleUrlPattern === "string" && cfg.articleUrlPattern.includes("{doi}");
    }
    return false;
  }

  function getDiscoveredPublishers() {
    try {
      const json = InstPDF_Prefs.getString("discoveredPublishers", "{}");
      if (json) {
        const parsed = JSON.parse(json);
        if (parsed && typeof parsed === "object") {
          const valid = {};
          let hadInvalid = false;
          for (const [prefix, cfg] of Object.entries(parsed)) {
            // 自动过滤已内置前缀或不含 {doi} 占位符的损坏规则，防止同前缀文献全部下成第一篇
            if (!DEFAULT_PUBLISHERS[prefix] && isValidDiscoveredEntry(cfg)) {
              valid[prefix] = cfg;
            } else {
              hadInvalid = true;
            }
          }
          if (hadInvalid) {
            debug("自动清理无效或已内置的学习规则缓存");
            saveDiscoveredPublishers(valid);
          }
          return valid;
        }
      }
    } catch (e) {}
    return {};
  }

  function saveDiscoveredPublishers(data) {
    try {
      InstPDF_Prefs.setString("discoveredPublishers", JSON.stringify(data || {}));
      return true;
    } catch (e) {
      debug("保存发现的出版商失败: " + (e.message || e));
      return false;
    }
  }

  function clearDiscoveredPublishers() {
    return saveDiscoveredPublishers({});
  }

  function getDiscoveredPublishersCount() {
    return Object.keys(getDiscoveredPublishers()).length;
  }

  async function resolveDoiToArticleUrl(doi) {
    try {
      debug(`解析 DOI: ${doi}`);
      const resp = await Zotero.HTTP.request("GET", `https://doi.org/${doi}`, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text",
        headers: {
          "Accept": "text/html",
          "User-Agent": InstPDF_Prefs.getString("userAgent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        }
      });
      if (resp.status === 200 && resp.responseURL) {
        debug(`DOI 解析到文章页: ${resp.responseURL}`);
        return resp.responseURL;
      }
    } catch (e) {
      debug(`DOI 解析失败: ${e.message || e}`);
    }
    return null;
  }

  function learnPublisherPattern(doi, articleUrl, pdfUrl) {
    const prefix = getDoiPrefix(doi);
    if (!prefix || DEFAULT_PUBLISHERS[prefix]) return;
    if (!pdfUrl || !/^https?:\/\//i.test(pdfUrl)) return;

    try {
      const domain = (articleUrl || pdfUrl).match(/https?:\/\/([^\/]+)/)?.[1] || "";
      const discovered = getDiscoveredPublishers();
      const encodedDoi = encodeURIComponent(doi);

      if (pdfUrl.includes(doi) || pdfUrl.includes(encodedDoi)) {
        const pattern = pdfUrl
          .replace(doi, "{doi}")
          .replace(encodedDoi, "{doi}");
        if (!pattern.includes("{doi}")) return;
        discovered[prefix] = {
          mode: "direct",
          name: domain.split(".")[0] || prefix,
          pdfUrlPattern: pattern,
          domain,
          source: "auto",
          discoveredAt: new Date().toISOString()
        };
        debug(`学习到 direct 模式: ${prefix} -> ${pattern}`);
      } else {
        // 严禁缓存不含 {doi} 的固定单篇 URL，否则同前缀后续文献会全部下载第一篇
        let articlePattern = "https://doi.org/{doi}";
        if (articleUrl && (articleUrl.includes(doi) || articleUrl.includes(encodedDoi))) {
          const candidate = articleUrl
            .replace(doi, "{doi}")
            .replace(encodedDoi, "{doi}");
          if (candidate.includes("{doi}")) {
            articlePattern = candidate;
          }
        }
        discovered[prefix] = {
          mode: "parse",
          name: domain.split(".")[0] || prefix,
          domain,
          articleUrlPattern: articlePattern,
          source: "auto",
          discoveredAt: new Date().toISOString()
        };
        debug(`学习到 parse 模式: ${prefix} -> ${articlePattern}`);
      }

      saveDiscoveredPublishers(discovered);
    } catch (e) {
      debug(`学习出版商模式失败: ${e.message || e}`);
    }
  }

  async function resolveUnknownPublisherPdfUrl(item, doi) {
    const genericEnabled = InstPDF_Prefs.getBool("genericResolver", true);
    if (!genericEnabled) {
      return { success: false, error: "未知出版商（通用解析已关闭）" };
    }

    debug(`尝试通用解析: ${doi}`);

    const articleUrl = await resolveDoiToArticleUrl(doi);
    if (!articleUrl) {
      return { success: false, error: "通用解析：DOI 解析失败" };
    }

    const pdfUrl = await parsePdfUrlFromPage(articleUrl, item);
    if (!pdfUrl) {
      return { success: false, articleUrl, error: "通用解析：未找到 PDF 链接" };
    }

    const verified = await verifyPdfUrl(pdfUrl);
    const chosenUrl = verified || pdfUrl;
    learnPublisherPattern(doi, articleUrl, chosenUrl);
    return {
      success: true,
      url: chosenUrl,
      source: "通用解析",
      articleUrl,
      needsReferer: true
    };
  }

  function getDiscoveredPublisherConfig(prefix) {
    const discovered = getDiscoveredPublishers();
    const cfg = discovered[prefix];
    if (!cfg || !isValidDiscoveredEntry(cfg)) return null;

    if (cfg.mode === "direct" && cfg.pdfUrlPattern) {
      return {
        name: cfg.name || prefix,
        domain: cfg.domain || getHostFromUrl(cfg.pdfUrlPattern) || "",
        mode: "direct",
        rate: "normal",
        pdfUrl: (doi) => cfg.pdfUrlPattern.replace("{doi}", doi)
      };
    }
    if (cfg.mode === "parse" && cfg.articleUrlPattern) {
      return {
        name: cfg.name || prefix,
        domain: cfg.domain || getHostFromUrl(cfg.articleUrlPattern) || "",
        mode: "parse",
        rate: "normal",
        articleUrl: (doi) => cfg.articleUrlPattern.replace("{doi}", doi)
      };
    }
    return null;
  }

  async function promptUserForPdfUrl(item) {
    try {
      const win = InstPDF_Utils.getMainWindow();
      const doi = normalizeDoi(item.getField("DOI")) || "";
      const title = (item.getField("title") || doi).substring(0, 40);

      const input = { value: "" };
      const result = Services.prompt.prompt(
        win,
        "手动输入 PDF 链接",
        `无法自动解析《${title}》...\n\n请打开文章页面，右键“下载 PDF”复制链接地址，粘贴到下方：`,
        input,
        null,
        { value: false }
      );

      if (result && input.value) {
        const url = input.value.trim();
        debug(`用户手动输入 PDF URL: ${url}`);
        return url;
      }
    } catch (e) {
      debug(`弹窗失败: ${e.message || e}`);
    }
    return null;
  }

  // ===== 获取真实 PDF URL =====
  async function resolvePdfUrl(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    if (!doi) return { success: false, error: "无 DOI" };

    let publisher = identifyPublisher(doi);
    const prefix = getDoiPrefix(doi);

    // 未知出版商：先检查是否有学习到的缓存规则
    if (!publisher) {
      const discovered = getDiscoveredPublisherConfig(prefix);
      if (discovered) {
        debug(`使用学习到的规则: ${prefix} -> ${discovered.name} (${discovered.mode})`);
        publisher = discovered;
      }
    }

    // 仍未知，尝试通用解析
    if (!publisher) {
      return await resolveUnknownPublisherPdfUrl(item, doi);
    }

    // 模式0: API 出版商 (Elsevier) — 在 downloadSingle 已优先尝试带 API Key 的直下，此处直接走文章页解析回退
    if (publisher.mode === "api") {
      const articleUrl = `https://doi.org/${doi}`;
      const pdfUrl = await parsePdfUrlFromPage(articleUrl, item);
      if (pdfUrl) {
        const verified = await verifyPdfUrl(pdfUrl);
        if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
        return { success: true, url: pdfUrl, source: publisher.name, articleUrl, needsReferer: true };
      }
      return { success: false, error: "无法从出版商页面获取 PDF 链接", source: publisher.name };
    }

    // 模式1: 直接构造 URL + 验证（保持原版 v1.0.5 非 Elsevier 下载逻辑）
    if (publisher.mode === "direct" && publisher.pdfUrl) {
      if (publisher.name === "RSC") {
        const candidates = buildRscCandidateUrls(doi);
        for (const testUrl of candidates) {
          const v = await verifyPdfUrl(testUrl);
          if (v) return { success: true, url: v, source: publisher.name };
        }
        // RSC 直链失败时回退到 doi.org 页面解析
        const articleUrl = `https://doi.org/${doi}`;
        const parsed = await parsePdfUrlFromPage(articleUrl, item);
        if (parsed) {
          const verified = await verifyPdfUrl(parsed);
          return {
            success: true,
            url: verified || parsed,
            source: publisher.name,
            articleUrl,
            needsReferer: !verified
          };
        }
      } else {
        const url = publisher.pdfUrl(doi);
        const verified = await verifyPdfUrl(url);
        if (verified) return { success: true, url: verified, source: publisher.name };
      }
    }

    // 模式2: 解析文章页
    if (publisher.mode === "parse") {
      const urlsToTry = [];
      if (publisher.articleUrl) urlsToTry.push(publisher.articleUrl(doi));
      const doiUrl = `https://doi.org/${doi}`;
      if (!urlsToTry.includes(doiUrl)) urlsToTry.push(doiUrl);

      for (const articleUrl of urlsToTry) {
        const pdfUrl = await parsePdfUrlFromPage(articleUrl, item);
        if (pdfUrl) {
          const verified = await verifyPdfUrl(pdfUrl);
          if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
          const secondParse = await parsePdfUrlFromPage(pdfUrl, item);
          if (secondParse) {
            const v2 = await verifyPdfUrl(secondParse);
            if (v2) return { success: true, url: v2, source: publisher.name, articleUrl };
          }
          return { success: true, url: pdfUrl, source: publisher.name, articleUrl, needsReferer: true };
        }
        debug(`${publisher.name} 文章页失败: ${articleUrl}`);
      }
    }

    // 模式3: 解析失败后尝试已知直链 fallback
    if (publisher.name === "Wiley") {
      const directUrls = [
        `https://onlinelibrary.wiley.com/doi/pdfdirect/${doi}`,
        `https://onlinelibrary.wiley.com/doi/pdf/${doi}`
      ];
      for (const u of directUrls) {
        const v = await verifyPdfUrl(u);
        if (v) return { success: true, url: v, source: publisher.name };
      }
    }
    if (publisher.name === "TaylorFrancis") {
      const v = await verifyPdfUrl(`https://www.tandfonline.com/doi/pdf/${doi}`);
      if (v) return { success: true, url: v, source: publisher.name };
    }
    if (publisher.name === "AAAS") {
      const v = await verifyPdfUrl(`https://www.science.org/doi/pdf/${doi}`);
      if (v) return { success: true, url: v, source: publisher.name };
    }

    return { success: false, error: "无法获取 PDF 链接", source: publisher.name };
  }

  // ===== CrossRef 元数据获取与智能补全 =====
  function cleanJatsAbstract(raw) {
    if (!raw) return "";
    let text = String(raw);
    // 去掉开头的 <jats:title>Abstract</jats:title>
    text = text.replace(/<\s*(?:jats:)?title[^>]*>\s*abstract\s*<\s*\/\s*(?:jats:)?title\s*>/gi, "\n");
    // 块级标签转为换行，避免段落粘连
    text = text.replace(/<\s*\/?\s*(?:jats:)?(?:p|sec|title|list-item|br)\b[^>]*>/gi, "\n");
    // 移除其余内联 XML/HTML 标签（保留 CO<sub>2</sub> -> CO2，不插入多余空格）
    text = text.replace(/<[^>]+>/g, "");
    // 解码常见 XML 实体
    text = text
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        try { return String.fromCodePoint(parseInt(hex, 16)); } catch (e) { return ""; }
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        try { return String.fromCodePoint(parseInt(dec, 10)); } catch (e) { return ""; }
      });
    // 规范化空白
    text = text
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n\n");
    return text.trim();
  }

  function extractCrossRefDate(data) {
    const parts =
      data["published-print"]?.["date-parts"]?.[0] ||
      data["published-online"]?.["date-parts"]?.[0] ||
      data.issued?.["date-parts"]?.[0] ||
      data.published?.["date-parts"]?.[0] ||
      data.created?.["date-parts"]?.[0];
    if (!Array.isArray(parts) || !parts[0]) return "";
    const year = String(parts[0]);
    if (parts[1] && parts[2]) {
      return `${year}-${String(parts[1]).padStart(2, "0")}-${String(parts[2]).padStart(2, "0")}`;
    }
    if (parts[1]) {
      return `${year}-${String(parts[1]).padStart(2, "0")}`;
    }
    return year;
  }

  function safeSetMissingField(item, fieldName, value) {
    if (value === undefined || value === null) return false;
    const strVal = String(value).trim();
    if (!strVal) return false;
    try {
      const existing = item.getField(fieldName);
      if (existing && String(existing).trim() !== "") {
        return false; // 不覆盖已有非空字段
      }
      if (
        typeof Zotero !== "undefined" &&
        Zotero.ItemFields &&
        typeof Zotero.ItemFields.isValidForType === "function" &&
        item.itemTypeID
      ) {
        const fieldID = Zotero.ItemFields.getID(fieldName);
        if (fieldID && !Zotero.ItemFields.isValidForType(fieldID, item.itemTypeID)) {
          return false;
        }
      }
      item.setField(fieldName, strVal);
      return true;
    } catch (e) {
      return false;
    }
  }

  async function fetchCrossRefMetadata(doi) {
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    try {
      const data = await InstPDF_Utils.fetchJsonWithTimeout(
        url,
        {
          "User-Agent": "Tsking-PDF-Download/1.2.3 (Zotero Plugin; https://github.com/shixtang/Tsking-zotero-pdf-download)"
        },
        15000
      );
      return data?.message || null;
    } catch (e) {
      debug(`CrossRef 请求失败: ${e.message || e}`);
      return null;
    }
  }

  async function applyMetadata(item, data) {
    if (!item || !data) return false;
    let changed = false;

    if (data.title && data.title.length > 0 && data.title[0]) {
      const cleanTitle = String(data.title[0]).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (safeSetMissingField(item, "title", cleanTitle)) changed = true;
    }

    const existingCreators = typeof item.getCreators === "function" ? item.getCreators() : [];
    if ((!existingCreators || existingCreators.length === 0) && Array.isArray(data.author) && data.author.length > 0) {
      const creators = data.author
        .map((a) => ({
          firstName: (a.given || "").trim(),
          lastName: (a.family || a.name || "").trim(),
          creatorType: "author"
        }))
        .filter((c) => c.lastName);
      if (creators.length > 0) {
        item.setCreators(creators);
        changed = true;
      }
    }

    const dateStr = extractCrossRefDate(data);
    if (dateStr && safeSetMissingField(item, "date", dateStr)) {
      changed = true;
    }

    if (data["container-title"] && data["container-title"].length > 0 && data["container-title"][0]) {
      if (safeSetMissingField(item, "publicationTitle", data["container-title"][0])) {
        changed = true;
      }
    }

    if (data.volume && safeSetMissingField(item, "volume", data.volume)) {
      changed = true;
    }

    if (data.issue && safeSetMissingField(item, "issue", data.issue)) {
      changed = true;
    }

    if (data.page && safeSetMissingField(item, "pages", data.page)) {
      changed = true;
    }

    if (data.abstract) {
      const cleanedAbstract = cleanJatsAbstract(data.abstract);
      if (cleanedAbstract && safeSetMissingField(item, "abstractNote", cleanedAbstract)) {
        changed = true;
      }
    }

    if (changed) {
      await item.saveTx();
    }
    return changed;
  }

  async function fetchAndApplyMetadata(item) {
    try {
      const enabled = InstPDF_Prefs.getBool("fetchMetadata", true);
      if (!enabled) return null;

      const doi = normalizeDoi(item.getField("DOI"));
      if (!doi) return null;

      debug(`获取元数据 (CrossRef): ${doi}`);
      const data = await fetchCrossRefMetadata(doi);
      if (data) {
        await applyMetadata(item, data);
        debug(`元数据补全完成: ${doi}`);
      } else {
        debug(`CrossRef 未返回元数据: ${doi}`);
      }
      return data;
    } catch (e) {
      debug("元数据获取失败: " + (e.message || e));
      return null;
    }
  }

  // ===== PDF 附件重命名 =====
  function applyRenameTemplate(item, doi, template) {
    const year = item.getField("date") || "";
    const matchYear = String(year).match(/\d{4}/);
    const safeYear = matchYear ? matchYear[0] : "";

    let volume = "";
    let issue = "";
    let pages = "";
    try { volume = item.getField("volume") || ""; } catch (e) {}
    try { issue = item.getField("issue") || ""; } catch (e) {}
    try { pages = item.getField("pages") || ""; } catch (e) {}
    const title = item.getField("title") || doi || "";

    let authors = "";
    try {
      const creators = item.getCreators();
      if (creators && creators.length > 0) {
        authors = creators[0].lastName || "";
      }
    } catch (e) {}

    const doiShort = doi ? doi.replace(/^10\.\d+\//, "") : "";

    let result = String(template || DEFAULT_RENAME_TEMPLATE);
    result = result.replace(/\{year\}/g, safeYear);
    result = result.replace(/\{volume\}/g, volume);
    result = result.replace(/\{issue\}/g, issue);
    result = result.replace(/\{pages\}/g, pages);
    result = result.replace(/\{title\}/g, String(title));
    result = result.replace(/\{doi\}/g, doiShort);
    result = result.replace(/\{authors\}/g, authors);

    // 清理缺失字段造成的连续分隔符（如 "2024----Title" -> "2024-Title"）
    result = result
      .replace(/[-_]{2,}/g, "-")
      .replace(/\s*-\s*-\s*/g, "-")
      .replace(/^[\s\-_]+|[\s\-_]+$/g, "");

    return result || doi || "paper";
  }

  function buildPdfFilename(item, doi) {
    const renameEnabled = InstPDF_Prefs.getBool("renamePdf", true);
    if (renameEnabled) {
      const template = InstPDF_Prefs.getString("renamePdfTemplate", DEFAULT_RENAME_TEMPLATE);
      const rawName = applyRenameTemplate(item, doi, template);
      const safeBase = sanitizeFilename(rawName, 140);
      return {
        renameEnabled: true,
        safeFileName: safeBase + ".pdf",
        attachmentTitle: safeBase + ".pdf"
      };
    }
    const fallbackBase = sanitizeFilename(doi ? doi.replace(/\//g, "_") : `instpdf-${item.id}`, 120);
    return {
      renameEnabled: false,
      safeFileName: fallbackBase + ".pdf",
      attachmentTitle: "Full Text PDF"
    };
  }

  async function renameSingleAttachment(attachment, safePdfFileName) {
    if (!attachment || !safePdfFileName) return;
    try {
      if (typeof attachment.renameAttachmentFile === "function") {
        await attachment.renameAttachmentFile(safePdfFileName);
      } else {
        attachment.attachmentFilename = safePdfFileName;
      }
      attachment.setField("title", safePdfFileName);
      await attachment.saveTx();
      debug(`PDF 重命名成功: ${safePdfFileName}`);
    } catch (e) {
      debug(`PDF 重命名失败: ${e.message || e}`);
    }
  }

  // ===== 保存到外部输出目录 (异步 IOUtils) =====
  async function saveToExternalDir(srcPath, subDir, filename) {
    try {
      const enabled = InstPDF_Prefs.getBool("outputDirEnabled", false);
      if (!enabled) return;

      const baseDir = InstPDF_Prefs.getString("outputDirPath", "").trim();
      if (!baseDir) return;

      // 保留扩展名并净化文件名
      const extMatch = String(filename || "").match(/(\.[a-z0-9]{1,8})$/i);
      const ext = extMatch ? extMatch[1] : "";
      const base = ext ? filename.slice(0, -ext.length) : filename;
      const safeFilename = sanitizeFilename(base, 140) + ext;

      await InstPDF_Utils.copyFileToDir(srcPath, baseDir, subDir, safeFilename);
      debug(`已保存到外部目录: ${subDir}/${safeFilename}`);
    } catch (e) {
      debug(`外部目录保存失败: ${e.message || e}`);
    }
  }

  // ===== Elsevier 请求头与 PII 元信息 =====
  function getElsevierHeaders(acceptHeader) {
    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "").trim();
    const instToken = InstPDF_Prefs.getString("elsevierInstToken", "").trim();
    const headers = {
      "Accept": acceptHeader,
      "User-Agent": getUserAgent()
    };
    if (apiKey) headers["X-ELS-APIKey"] = apiKey;
    if (instToken) headers["X-ELS-Insttoken"] = instToken;
    return headers;
  }

  function extractPiiFromUrl(url) {
    if (!url) return null;
    const m = String(url).match(/\/pii\/([A-Za-z0-9]+)/i);
    return m ? m[1] : null;
  }

  async function fetchElsevierArticleInfo(item, doi) {
    const info = {
      pii: extractPiiFromUrl(item?.getField?.("url")),
      scidirUrl: null,
      isOpenAccess: false
    };
    if (info.pii) {
      info.scidirUrl = `https://www.sciencedirect.com/science/article/pii/${info.pii}`;
    }

    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "").trim();
    if (!apiKey || !doi) return info;

    try {
      const metaUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=application/json&view=META`;
      const resp = await Zotero.HTTP.request("GET", metaUrl, {
        headers: getElsevierHeaders("application/json"),
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text"
      });
      if (resp.status === 200 && resp.responseText) {
        const parsed = JSON.parse(resp.responseText);
        const core = parsed?.["full-text-retrieval-response"]?.coredata || {};
        if (core.openaccess === "1" || core.openaccess === 1 || core.openaccess === true) {
          info.isOpenAccess = true;
        }
        const links = Array.isArray(core.link) ? core.link : core.link ? [core.link] : [];
        for (const l of links) {
          const rel = l?.["@rel"] || l?.rel;
          const href = l?.["@href"] || l?.href;
          if (rel === "scidir" && href) {
            info.scidirUrl = href;
            const fromHref = extractPiiFromUrl(href);
            if (fromHref) info.pii = fromHref;
          }
        }
        if (!info.pii && core.pii) {
          info.pii = String(core.pii).replace(/[^A-Za-z0-9]/g, "");
          if (info.pii) {
            info.scidirUrl = `https://www.sciencedirect.com/science/article/pii/${info.pii}`;
          }
        }
      }
    } catch (e) {
      debug(`Elsevier 元信息/PII 获取失败: ${e.message || e}`);
    }

    return info;
  }

  // Race network operations only, never an attachment import. Late transfers
  // own a unique temporary file that must be removed when they eventually finish.
  async function boundedLookup(start, ms, onLate) {
    const win = InstPDF_Utils.getMainWindow();
    const later = win?.setTimeout?.bind(win) || setTimeout;
    const clear = win?.clearTimeout?.bind(win) || clearTimeout;
    let timer;
    const work = Promise.resolve().then(start);
    const timeout = new Promise((_, reject) => {
      timer = later(() => {
        if (onLate) work.then(onLate, onLate).catch(() => {});
        reject(new Error("公开全文请求超时"));
      }, ms);
    });
    try { return await Promise.race([work, timeout]); }
    finally { clear(timer); }
  }

  async function tryNativeZoteroPdfFallback(item, doi, sourceLabel, options) {
    const api = Zotero.Attachments;
    // addAvailableFile() could import after a timeout. Use only the resolver
    // and download steps and commit a verified PDF ourselves.
    if (!api?.getFileResolvers || !api.downloadFirstAvailableFile) return null;
    const stopped = () => options.signal?.aborted || options.signal?.skipPending;
    if (stopped()) return null;
    const tmp = makeUniqueTempPath("native-" + doi, ".pdf");
    const cleanup = () => InstPDF_Utils.removeFileQuietly(tmp);
    const deadline = Date.now() + 15000;
    options.onStage?.(item, "兜底检索 · Zotero 内置查找");
    try {
      const found = await boundedLookup(() => api.downloadFirstAvailableFile(
        api.getFileResolvers(item), tmp, {
          enforceFileType: true, shouldDisplayCaptcha: false,
          onBeforeRequest() {
            if (stopped() || Date.now() >= deadline) throw new Error("停止查找");
          },
          onRequestError: () => false
        }), 15000, cleanup);
      if (found?.url && await InstPDF_Utils.isPdfFile(tmp) && !stopped()) {
        return await importVerifiedPdfFile(item, doi, tmp, sourceLabel);
      }
    } catch (e) {
      debug("Zotero 内置查找未完成: " + e.message);
    } finally { await cleanup(); }
    return null;
  }

  // ===== Elsevier 官方 XML 解析主 PDF attachment-eid（参考 scansci-pdf 两步 Object API） =====
  function scoreElsevierPdfEid(eid, contextText) {
    const lowerEid = String(eid || "").toLowerCase();
    const lowerCtx = String(contextText || "").toLowerCase();
    if (!lowerEid || !lowerEid.includes(".pdf")) return -1000;
    // 排除补充材料 / 图片 / 缩略图
    if (/(?:mmc\d+|supp|supporting|gr\d|fx\d|thumb|cover|table|appendix)/.test(lowerEid)) return -500;
    if (/(?:supplementary|application\/zip|image\/)/.test(lowerCtx)) return -400;

    let score = 10;
    if (/-main\.pdf$/i.test(lowerEid)) score += 120;
    else if (/-mainext\.pdf$/i.test(lowerEid)) score += 110;
    else if (/main/i.test(lowerEid)) score += 60;
    if (/\b(?:pdf|application\/pdf|full[-_ ]?text|main)\b/.test(lowerCtx)) score += 30;
    return score;
  }

  // Keep a separate inventory. An mmc PDF must never become the main PDF.
  const elsevierSiInventory = new WeakMap();
  function readElsevierSiInventory(xml) {
    const text = String(xml || "");
    if (!/<(?:[\w-]+:)?(?:full-text-retrieval-response|article|attachment|attachment-eid)\b/i.test(text)) {
      return { links: [], note: "Elsevier 未返回有效的文章 XML" };
    }
    const pii = text.match(/<(?:[\w-]+:)?eid\b[^>]*>\s*1-s2\.0-([a-z0-9]+)\s*</i)?.[1] ||
      text.match(/<(?:[\w-]+:)?pii\b[^>]*>\s*([^<]+)</i)?.[1]?.replace(/[^a-z0-9]/gi, "");
    const links = new Map();
    const other = new Set();
    for (const m of text.matchAll(/\b(1-s2\.0-([a-z0-9]+)-(?:mmc|supp|esm)\d+\.([a-z0-9]{2,8}))(?=[\s<"'?#&]|$)/gi)) {
      if (pii && m[2].toLowerCase() !== pii.toLowerCase()) continue;
      const ext = m[3].toLowerCase();
      if (!InstPDF_Supplementary.ALLOWED_EXTENSIONS.has(ext)) { other.add(ext); continue; }
      const eid = m[1];
      links.set(eid, { source: "Elsevier XML", eid, url: "https://ars.els-cdn.com/content/image/" + eid });
    }
    const note = other.size ? "Elsevier 列出的其他附件格式暂不支持：" + [...other].join(", ") :
      "Elsevier XML 未列出可识别的 SI 文件";
    return { links: [...links.values()], note };
  }

  async function findElsevierSi(item, doi, signal) {
    const cached = elsevierSiInventory.get(item);
    elsevierSiInventory.delete(item);
    if (cached?.doi === doi) return cached.inventory;
    if (!/^10\.1016\//i.test(doi) || signal?.aborted || signal?.skipPending ||
        !InstPDF_Prefs.getString("elsevierApiKey", "").trim()) return null;
    // SI-only runs skip the PDF path and therefore have no XML to reuse.
    try {
      const url = "https://api.elsevier.com/content/article/doi/" + encodeURIComponent(doi) + "?httpAccept=text/xml&view=FULL";
      const response = await Zotero.HTTP.request("GET", url, {
        headers: getElsevierHeaders("text/xml"), responseType: "text",
        timeout: InstPDF_Prefs.getInt("timeout", 30000), successCodes: false
      });
      if (response.status !== 200) return { links: [], error: "Elsevier XML 查询失败：HTTP " + response.status };
      return readElsevierSiInventory(response.responseText);
    } catch (e) { return { links: [], error: "Elsevier XML 查询失败，请检查网络或接口权限" }; }
  }

  function extractElsevierPdfEidsFromXml(xmlText) {
    if (!xmlText || typeof xmlText !== "string") return [];
    const scored = new Map();
    const addCandidate = (rawEid, contextText = "") => {
      const clean = String(rawEid || "").replace(/^eid:/i, "").trim();
      if (!clean || !clean.toLowerCase().includes(".pdf")) return;
      const sc = scoreElsevierPdfEid(clean, contextText);
      if (sc <= 0) return;
      const prev = scored.get(clean);
      if (prev === undefined || sc > prev) scored.set(clean, sc);
    };

    // 1. 解析 <xocs:attachment> / <attachment> / <object> 块里的 PDF EID
    const blockRegex = /<(?:[a-z0-9_-]+:)?(?:attachment|object|web-pdf)\b[^>]*>([\s\S]{0,4096}?)<\/(?:[a-z0-9_-]+:)?(?:attachment|object|web-pdf)>/gi;
    let bm;
    while ((bm = blockRegex.exec(xmlText)) !== null) {
      const block = bm[1];
      const eidMatches = block.matchAll(/<(?:[a-z0-9_-]+:)?(?:attachment-eid|object-eid|eid)\b[^>]*>\s*([^<\s]+)\s*<\/(?:[a-z0-9_-]+:)?(?:attachment-eid|object-eid|eid)>/gi);
      for (const em of eidMatches) {
        addCandidate(em[1], block);
      }
      const refMatches = block.matchAll(/ref\s*=\s*["'](1-s2\.0-[^"']+\.pdf)["']/gi);
      for (const rm of refMatches) {
        addCandidate(rm[1], block);
      }
    }

    // 2. 直接扫描全局 attachment-eid / object-eid 标签
    const directEidRegex = /<(?:[a-z0-9_-]+:)?(?:attachment-eid|object-eid)\b[^>]*>\s*([^<\s]+)\s*<\/(?:[a-z0-9_-]+:)?(?:attachment-eid|object-eid)>/gi;
    let dm;
    while ((dm = directEidRegex.exec(xmlText)) !== null) {
      addCandidate(dm[1], "");
    }

    // 3. 依据文章主 <eid>1-s2.0-S...</eid> 推导官方默认主文 EID（1-s2.0-{PII}-main.pdf）作为兜底候选
    const articleEidMatch = xmlText.match(/<(?:[a-z0-9_-]+:)?eid\b[^>]*>\s*(1-s2\.0-[A-Za-z0-9]+)\s*<\/(?:[a-z0-9_-]+:)?eid>/i);
    if (articleEidMatch && articleEidMatch[1]) {
      const derived = `${articleEidMatch[1].trim()}-main.pdf`;
      if (!scored.has(derived)) {
        scored.set(derived, 50);
      }
    }

    return Array.from(scored.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([eid]) => eid);
  }

  async function importVerifiedPdfFile(item, doi, tmpPath, sourceLabel) {
    await fetchAndApplyMetadata(item);
    const { renameEnabled, safeFileName, attachmentTitle } = buildPdfFilename(item, doi);
    await saveToExternalDir(tmpPath, "pdf", safeFileName);
    const attachment = await Zotero.Attachments.importFromFile({
      file: tmpPath,
      parentItemID: item.id,
      libraryID: item.libraryID,
      title: attachmentTitle
    });
    if (renameEnabled && attachment) {
      await renameSingleAttachment(attachment, safeFileName);
    }
    if (attachment) {
      return { success: true, item, source: sourceLabel, attachmentId: attachment.id };
    }
    return { success: false, item, error: "导入返回空", source: sourceLabel };
  }

  // ===== 开放获取多源兜底（OpenAlex 批量预热 + Unpaywall + Europe PMC） =====
  async function prefetchOpenAlexOaUrls(dois) {
    const cache = new Map();
    if (!InstPDF_Prefs.getBool("oaFallback", true)) return cache;
    const unique = [...new Set((dois || []).filter(Boolean).map((d) => String(d).toLowerCase()))];
    // 单篇下载直接按需查询，避免开跑前额外等待；多篇批量时仅做 1 次快速预热（最多 40 篇，5s 超时）防止阻塞主流程
    if (unique.length < 2) return cache;

    const slice = unique.slice(0, 40);
    const filterVal = slice.map((d) => `https://doi.org/${d}`).join("|");
    const url = `https://api.openalex.org/works?filter=doi:${encodeURIComponent(filterVal)}&select=doi,open_access,best_oa_location,locations&per-page=50`;
    try {
      const data = await oaJson(
        url,
        { "User-Agent": "Tsking-PDF-Download/1.2.3 (Zotero Plugin)" },
        5000
      );
      for (const work of data?.results || []) {
        const wDoi = normalizeDoi(work?.doi);
        if (!wDoi) continue;
        const urls = [];
        const pushUrl = (u) => {
          if (u && !urls.includes(u)) urls.push(u);
        };
        // 优先非主出版商的第三方仓储 OA 副本（如 PMC / arXiv / 高校机构库）
        for (const loc of work?.locations || []) {
          if (loc?.pdf_url && loc?.source?.type === "repository") pushUrl(loc.pdf_url);
        }
        pushUrl(work?.best_oa_location?.pdf_url);
        for (const loc of work?.locations || []) {
          if (loc?.pdf_url) pushUrl(loc.pdf_url);
        }
        if (urls.length) cache.set(wDoi.toLowerCase(), urls);
      }
    } catch (e) {
      debug(`OpenAlex 批量 OA 预热跳过: ${e.message || e}`);
    }
    return cache;
  }

  const oaCooldown = new Map();
  async function oaJson(url, headers, timeoutMs) {
    const host = getHostFromUrl(url);
    if ((oaCooldown.get(host) || 0) > Date.now()) return null;
    try {
      return await boundedLookup(() => InstPDF_Utils.fetchJsonWithTimeout(url, headers, timeoutMs), timeoutMs);
    } catch (e) {
      if (isRateLimitError(e) || e.status === 503) {
        const retryAfter = e.xmlhttp?.getResponseHeader?.("Retry-After");
        const delay = Number(retryAfter) * 1000 || Date.parse(retryAfter) - Date.now();
        oaCooldown.set(host, Date.now() + Math.max(60000, delay || 0));
      }
      debug("公开全文查询未完成 " + host + ": " + e.message);
      return null;
    }
  }

  // Session-only scores. No DOI, signed link or credential is persisted.
  const oaScores = new Map();
  function oaProviders(doi, options, deep, deadline, stopped) {
    const lower = doi.toLowerCase();
    const encoded = encodeURIComponent(doi);
    const remaining = ms => Math.max(1, Math.min(ms, deadline - Date.now()));
    const lookup = url => oaJson(url, {}, remaining(8000));
    const array = v => Array.isArray(v) ? v : v ? [v] : [];
    const text = v => typeof v === "string" ? v : v?.$ || "";
    if (deep) return [
      { name: "出版商备选", find: () => Array.from(options.deferredOa?.keys() || []) },
      { name: "Semantic Scholar", find: async () => {
        const paper = await lookup("https://api.semanticscholar.org/graph/v1/paper/DOI:" + encoded + "?fields=openAccessPdf");
        return [paper?.openAccessPdf?.url];
      }}
    ];

    const providers = [
      { name: "PMC 公开存档", find: async () => {
        const report = {};
        const primary = await boundedLookup(() => InstPDF_Supplementary.publicPmcPdf(doi, {
          signal: { get aborted() { return stopped(); } }, report, timeoutMs: remaining(8000)
        }), remaining(16000));
        const links = [primary];
        if (report.pmcid) links.push("https://europepmc.org/articles/" + report.pmcid + "?pdf=render");
        return links;
      }},
      { name: "OpenAlex", find: async () => {
        if (_batchOaCache.has(lower)) return _batchOaCache.get(lower);
        const data = await lookup("https://api.openalex.org/works/https://doi.org/" + encoded);
        if (data?.doi && normalizeDoi(data.doi)?.toLowerCase() !== lower) return [];
        const locations = array(data?.locations);
        return [...locations.filter(l => l?.source?.type === "repository").map(l => l.pdf_url),
          data?.best_oa_location?.pdf_url, ...locations.map(l => l?.pdf_url)];
      }},
      { name: "Unpaywall", find: async () => {
        const data = await lookup("https://api.unpaywall.org/v2/" + encoded + "?email=tsking-zotero-plugin@users.noreply.github.com");
        if (data?.doi && normalizeDoi(data.doi)?.toLowerCase() !== lower) return [];
        return [data?.best_oa_location?.url_for_pdf, ...array(data?.oa_locations).map(l => l?.url_for_pdf)];
      }},
      { name: "Europe PMC", find: async () => {
        const data = await lookup("https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=" +
          encodeURIComponent('DOI:"' + doi + '"') + "&format=json&resultType=core&pageSize=5");
        const hit = array(data?.resultList?.result).find(r => r?.doi?.toLowerCase() === lower);
        const links = array(hit?.fullTextUrlList?.fullTextUrl)
          .filter(l => /^pdf$/i.test(l.documentStyle) && !/subscription/i.test(l.availability || ""))
          .map(l => l.url);
        if (/^PMC\d+$/.test(hit?.pmcid)) links.push("https://europepmc.org/articles/" + hit.pmcid + "?pdf=render");
        return links;
      }},
      { name: "OpenAIRE", find: async () => {
        const data = await lookup("https://api.openaire.eu/search/publications?doi=" + encoded + "&format=json");
        const links = [];
        for (const row of array(data?.response?.results?.result)) {
          const work = row?.metadata?.["oaf:entity"]?.["oaf:result"];
          if (!array(work?.pid).some(id => text(id).toLowerCase() === lower)) continue;
          // Restrict to open copies of this work, never related works or references.
          for (const copy of array(work.children?.instance)) {
            if (copy?.accessright?.["@classid"] !== "OPEN") continue;
            for (const resource of array(copy.webresource)) {
              const url = text(resource?.url);
              if (/\.pdf(?:[?#]|$)|\/(?:pdf|pdfdirect|bitstream|download)(?:[/?#]|$)/i.test(url)) links.push(url);
            }
          }
        }
        return links;
      }},
      { name: "Crossref", find: async () => {
        const work = (await lookup("https://api.crossref.org/works/" + encoded))?.message;
        if (work?.DOI?.toLowerCase() !== lower) return [];
        return array(work.link).filter(l => l?.["content-type"] === "application/pdf" &&
          l["intended-application"] !== "text-mining").map(l => l.URL);
      }}
    ];
    const prefix = getDoiPrefix(doi);
    for (const p of providers) {
      p.key = prefix + ":" + p.name;
      p.rank = (oaScores.get(p.key) ?? 0.5) + (p.name === "OpenAlex" && _batchOaCache.has(lower) ? 0.2 : 0);
    }
    return providers.sort((a,b) => b.rank - a.rank);
  }

  async function tryOaFallbackDownload(item, doi, skipHost, options, deep = false) {
    const cancelled = () => options.signal?.aborted || options.signal?.skipPending;
    if (!doi || cancelled() || !InstPDF_Prefs.getBool("oaFallback", true)) return null;
    if (options.enterLane && !await options.enterLane("oa")) return null;
    options.onStage?.(item, "正在兜底检索");
    const deadline = Date.now() + (deep ? 20000 : 45000);
    const seen = options.oaSeen || (options.oaSeen = new Set());
    let won = false;
    const stopped = () => won || cancelled() || Date.now() >= deadline;
    const sources = oaProviders(doi, options, deep, deadline, stopped);
    const running = new Map();
    const transfers = new Map();
    function stopTransfer(provider) {
      const cancel = transfers.get(provider);
      transfers.delete(provider);
      try { cancel?.(); } catch (e) {}
    }
    function stage(provider, label) {
      if (stopped()) return;
      running.set(provider, label);
      options.onStage?.(item, "兜底检索 · " + [...running.values()].join(" / "));
    }
    async function probe(provider) {
      const start = Date.now();
      let hit = false;
      stage(provider, provider.name);
      try {
        const urls = await provider.find();
        for (const url of urls) {
          if (stopped()) break;
          if (!url || seen.has(url) || isLikelySupplementaryPdfUrl(url) ||
              !InstPDF_Supplementary.validatePublicHttpsUrl(url).ok) continue;
          if (skipHost && getHostFromUrl(url) === skipHost.toLowerCase()) {
            if (url !== options.attemptedUrl) options.deferredOa?.set(url, provider.name);
            continue;
          }
          seen.add(url);
          const timeout = Math.min(InstPDF_Prefs.getInt("timeout", 30000), deadline - Date.now());
          if (timeout <= 0) break;
          const tmp = makeUniqueTempPath("oa-" + doi, ".pdf");
          const cleanup = () => InstPDF_Utils.removeFileQuietly(tmp);
          stage(provider, provider.name + " 下载");
          try {
            await boundedLookup(() => Zotero.HTTP.download(url, tmp, {
              cancellerReceiver: cancel => {
                if (stopped()) cancel();
                else transfers.set(provider, cancel);
              },
              timeout, errorDelayMax: 0, noRetryOnThrottle: true,
              headers: { "User-Agent": getUserAgent(), Accept: "application/pdf,*/*" }
            }), timeout, cleanup);
            transfers.delete(provider);
            if (stopped() || !await InstPDF_Utils.isPdfFile(tmp)) continue;
            const pages = await InstPDF_Utils.estimatePdfPageCount(tmp);
            if (pages === 1 && (await InstPDF_Utils.getFileSize(tmp)) < 80 * 1024) continue;
            // No await between the final check and claim. Only the winner imports.
            if (stopped()) break;
            won = hit = true;
            for (const other of transfers.keys()) stopTransfer(other);
            return { tmp, label: options.deferredOa?.get(url) || provider.name };
          } catch (e) { debug(provider.name + " 下载未完成: " + e.message); }
          finally { stopTransfer(provider); if (!hit) await cleanup(); }
        }
      } catch (e) { debug(provider.name + " 检索未完成: " + e.message); }
      finally {
        running.delete(provider);
        if (!stopped() && running.size) options.onStage?.(item, "兜底检索 · " + [...running.values()].join(" / "));
        if (provider.key && (hit || !stopped())) {
          const score = hit ? 1 / (1 + (Date.now() - start) / 10000) : 0;
          oaScores.set(provider.key, 0.9 * (oaScores.get(provider.key) ?? 0.5) + 0.1 * score);
        }
      }
      return null;
    }

    // Start a second source only if the first is slow. Fast misses advance
    // immediately. Both workers share the URL set and a single winner.
    async function worker() {
      while (!stopped() && sources.length) {
        const winner = await probe(sources.shift());
        if (winner) return winner;
      }
      return null;
    }
    const win = InstPDF_Utils.getMainWindow();
    const later = win?.setTimeout?.bind(win) || setTimeout;
    const clear = win?.clearTimeout?.bind(win) || clearTimeout;
    let timer;
    const first = worker();
    const delay = new Promise(resolve => { timer = later(() => resolve("start"), 1500); });
    let winner;
    try {
      winner = await Promise.race([first, delay]);
      if (winner === "start") {
        const second = worker();
        winner = await Promise.race([first, second]);
        if (!winner) winner = (await first) || (await second);
      }
    } finally { clear(timer); }
    if (!winner) return null;
    try {
      if (cancelled()) return null;
      options.onStage?.(item, "正在导入 · " + winner.label);
      return await importVerifiedPdfFile(item, doi, winner.tmp, "兜底下载成功 · " + winner.label);
    } finally { await InstPDF_Utils.removeFileQuietly(winner.tmp); }
  }

  // Continue outside the viewer lock. Closing a prompt only ends that prompt.
  async function viewerWithFallback(item, doi, url, label, options) {
    const stopped = () => options.signal?.aborted || options.signal?.skipPending;
    if (stopped()) return { success: false, item, error: "任务已停止" };
    if (options.interactiveMode === "full" && InstPDF_Prefs.getBool("interactiveViewer", true)) {
      if (options.enterLane && !await options.enterLane("viewer")) return null;
      options.onStage?.(item, "等待验证");
    }
    const result = await downloadViaInteractiveViewer(item, doi, url, label, options);
    if (result?.success || stopped() || !doi || !InstPDF_Prefs.getBool("oaFallback", true)) return result;
    if (!options.oaSeen) {
      const early = await tryOaFallbackDownload(item, doi, "", options);
      if (early || stopped()) return early || result;
    }
    const extra = await tryOaFallbackDownload(item, doi, "", options, true);
    if (extra || stopped()) return extra || result;
    if (options.interactiveMode === "full" && !options.nativeTried) {
      const native = await tryNativeZoteroPdfFallback(item, doi, "兜底下载成功 · Zotero 内置查找", options);
      if (native) return native;
    }
    if (!result || result.needsVerification || stopped()) return result;
    return { ...result, source: "未找到公开全文", error: result.error + "；未找到可下载的公开全文" };
  }

  // ===== Wiley (10.1002) 官方 TDM API 下载 =====
  async function downloadWileyViaTDM(item, doi) {
    const token = InstPDF_Prefs.getString("wileyTdmToken", "").trim();
    if (!token || !doi) return null;

    const tmpPath = makeUniqueTempPath(`wiley-tdm-${doi}`, ".pdf");
    try {
      debug(`尝试 Wiley TDM API: ${doi}`);
      const url = `https://api.wiley.com/onlinelibrary/tdm/v1/articles/${encodeURIComponent(doi)}`;
      const resp = await Zotero.HTTP.request("GET", url, {
        headers: {
          "Wiley-TDM-Client-Token": token,
          "Accept": "application/pdf",
          "User-Agent": getUserAgent()
        },
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "arraybuffer",
        successCodes: false
      });
      if (resp.status === 429) {
        const err = new Error("HTTP 429");
        err.status = 429;
        throw err;
      }
      if (resp.status === 200 && resp.response && resp.response.byteLength >= 1024) {
        await InstPDF_Utils.writeBinaryFile(tmpPath, resp.response);
        if (await InstPDF_Utils.isPdfFile(tmpPath)) {
          resetDomainCooldown("api.wiley.com");
          return await importVerifiedPdfFile(item, doi, tmpPath, "Wiley TDM API");
        }
      }
    } catch (e) {
      if (isRateLimitError(e)) {
        const secs = recordDomainRateLimit("api.wiley.com");
        return { success: false, item, error: `Wiley TDM API 被限流，冷却 ${secs}s`, source: "Wiley TDM API", rateLimited: true };
      }
      debug(`Wiley TDM API 未成功: ${e.message || e}`);
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
    return null;
  }

  // ===== Zotero 10 官方可视窗口验证 + 同域会话 Cookie 批量复用 =====
  const REDIRECTOR_HOSTS = new Set(["doi.org", "dx.doi.org", "linkinghub.elsevier.com"]);

  function isChallengePageHtml(html, currentUrl) {
    const urlLower = String(currentUrl || "").toLowerCase();
    if (
      !urlLower ||
      urlLower === "about:blank" ||
      urlLower.startsWith("https://doi.org/") ||
      urlLower.startsWith("http://doi.org/") ||
      urlLower.startsWith("https://dx.doi.org/") ||
      urlLower.startsWith("http://dx.doi.org/") ||
      urlLower.includes("linkinghub.elsevier.com/retrieve") ||
      urlLower.includes("challenges.cloudflare.com")
    ) {
      return true;
    }
    const text = String(html || "");
    if (text.length < 400) return true;

    // 明确的验证页标题优先判为验证页
    const titleMatch = text.match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
    const titleText = titleMatch ? titleMatch[1].trim() : "";
    if (/^(?:Just a moment(?:\.\.\.|…)?|Attention Required!\s*\|\s*Cloudflare|请稍候(?:\.\.\.|…)?|稍等片刻)$/i.test(titleText)) {
      return true;
    }

    // 关键修复：Cloudflare 会在已放行的 Wiley / ACS / RSC 正常文章页中继续注入隐形监控脚本
    // `/cdn-cgi/challenge-platform/scripts/jsd/...`。若页面已包含明确学术文章元信息，
    // 绝不可被隐形脚本误判为仍在验证中！
    const hasArticleMeta =
      /<meta[^>]+(?:name|property)\s*=\s*["'](?:citation_pdf_url|citation_title|citation_doi|dc\.title)["']/i.test(text) ||
      (text.includes("pdfDownload") && text.includes("urlMetadata"));
    if (hasArticleMeta) {
      return false;
    }

    // 仅匹配真正的阻塞式人机验证 DOM / 变量（严禁裸匹配 `challenge-platform` 或 `challenge.js`）
    if (
      /\bwindow\._cf_chl_opt\b/i.test(text) ||
      /id\s*=\s*["'](?:challenge-running|challenge-form|cf-challenge-running|challenge-stage|cf-turnstile)["']/i.test(text) ||
      /class\s*=\s*["'][^"']*\bcf-browser-verification\b/i.test(text) ||
      /Powered and protected by[\s\S]{0,400}Akamai/i.test(text) ||
      /http-equiv\s*=\s*["']refresh["'][^>]*bm-verify=/i.test(text) ||
      /id\s*=\s*["']akam-logo["']/i.test(text) ||
      /\bAwsWafIntegration\b/i.test(text) ||
      /id\s*=\s*["']captcha-box["']/i.test(text)
    ) {
      return true;
    }
    return false;
  }

  function isBasicViewerReady(win) {
    try {
      if (!win || win.closed) return false;
      const doc = win.document;
      if (!doc || doc.readyState !== "complete") return false;
      // 关键：Gecko 新建 XUL 窗口在 basicViewer.xhtml 加载前处于瞬态 about:blank，其 readyState 也为 "complete"！
      // 必须同时校验 URL 包含 basicViewer.xhtml 且已存在 <browser>，防止把 about:blank 误判为就绪导致秒关。
      const href = String(win.location?.href || doc.documentURI || "");
      if (!href.includes("basicViewer.xhtml")) return false;
      return Boolean(doc.querySelector?.("browser"));
    } catch (e) {
      return false;
    }
  }

  async function readViewerHtml(browser) {
    // 优先尝试同进程直接读取（basicViewer.xhtml 默认 remote="false"，无 IPC 卡顿风险）
    try {
      if (!browser?.isRemoteBrowser) {
        const doc = browser?.contentDocument;
        const rs = doc?.readyState;
        const docEl = doc?.documentElement;
        if (docEl && (rs === "interactive" || rs === "complete") && typeof docEl.outerHTML === "string" && docEl.outerHTML.length > 0) {
          return docEl.outerHTML;
        }
      }
    } catch (e) {}

    // 跨进程或 contentDocument 不可用时，通过 PageData Actor 读取并施加 2.5s 超时防止 documentIsReady 永久挂起
    try {
      const actor = browser?.browsingContext?.currentWindowGlobal?.getActor?.("PageData");
      if (actor && typeof actor.sendQuery === "function") {
        const html = await Promise.race([
          actor.sendQuery("documentHTML").catch(() => ""),
          InstPDF_Utils.sleep(2500).then(() => "")
        ]);
        if (typeof html === "string" && html.length > 0) return html;
      }
    } catch (e) {}

    try {
      const docEl = browser?.contentDocument?.documentElement;
      if (docEl && typeof docEl.outerHTML === "string") return docEl.outerHTML;
    } catch (e) {}
    return "";
  }

  // Zotero 10 的 Zotero.HTTP.download() 底层改用不带 credentials: "include" 的 fetch()，
  // 导致跨域下载丢失 cf_clearance 与机构登录 Cookie；而 Zotero.HTTP.request(..., { responseType: "arraybuffer" })
  // 走 XHR 并启用 forceAllowThirdPartyCookie，可完整复用可视窗口刚建立的同域会话 Cookie。
  async function downloadBinaryWithCookies(url, tmpPath, headers = {}, timeoutMs) {
    const resp = await Zotero.HTTP.request("GET", url, {
      timeout: timeoutMs || InstPDF_Prefs.getInt("timeout", 30000),
      responseType: "arraybuffer",
      successCodes: false,
      headers
    });
    if (resp.status !== 200 || !resp.response || resp.response.byteLength < 1024) {
      const err = new Error(`HTTP GET ${url} failed with status code ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    await InstPDF_Utils.writeBinaryFile(tmpPath, resp.response);
  }

  // Only retain links, not article HTML or credentials.
  const articleSiLinks = new WeakMap();
  function rememberSiLinks(item, html, url) {
    if (!item || typeof InstPDF_Supplementary === "undefined" || !html || articleSiLinks.has(item)) return;
    try {
      const links = InstPDF_Supplementary.extractSupplementaryLinks(html, url);
      if (links.length) articleSiLinks.set(item, links);
    } catch (e) { debug("SI 链接解析失败: " + e.message); }
  }

  async function tryDownloadWithCurrentSession(articleUrl, tmpPath, plainUA, requireMultiPage = false, item) {
    try {
      const resp = await Zotero.HTTP.request("GET", articleUrl, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text",
        successCodes: false,
        headers: {
          "User-Agent": plainUA,
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
      });
      if (resp.status !== 200) return false;
      const finalUrl = resp.responseURL || articleUrl;
      const html = resp.responseText || "";
      if (isChallengePageHtml(html, finalUrl)) return false;

      const landedHost = getHostFromUrl(finalUrl);
      if (landedHost && !REDIRECTOR_HOSTS.has(landedHost)) {
        InstPDF_Utils.registerPlainUAHost(landedHost);
      }

      rememberSiLinks(item, html, finalUrl);
      const pdfUrl = extractPdfUrlFromHtml(html, finalUrl);
      if (!pdfUrl) return false;

      await downloadBinaryWithCookies(pdfUrl, tmpPath, {
        "User-Agent": plainUA,
        "Accept": "application/pdf,*/*",
        "Referer": finalUrl
      });
      if (!(await InstPDF_Utils.isPdfFile(tmpPath))) {
        await InstPDF_Utils.removeFileQuietly(tmpPath);
        return false;
      }
      if (requireMultiPage) {
        const pages = await InstPDF_Utils.estimatePdfPageCount(tmpPath);
        if (pages === 1) {
          await InstPDF_Utils.removeFileQuietly(tmpPath);
          return false;
        }
      }
      return true;
    } catch (e) {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
      return false;
    }
  }

  function runSerializedViewer(fn) {
    const next = _viewerLock.then(fn, fn);
    _viewerLock = next.catch(() => {});
    return next;
  }

  async function downloadViaInteractiveViewer(item, doi, startUrl, sourceLabel, options = {}) {
    const interactiveMode = options.interactiveMode || "full";
    const publisher = identifyPublisher(doi) || getDiscoveredPublisherConfig(getDoiPrefix(doi));
    const rawStartHost = getHostFromUrl(startUrl);
    const hostHint =
      (rawStartHost && !REDIRECTOR_HOSTS.has(rawStartHost) ? rawStartHost : "") ||
      getPublisherHostHint(publisher, doi);
    const requireMultiPage = Boolean(options.requireMultiPage);

    // 非交互/接力模式：不弹出可视窗口；若同域会话已验证则静默复用，否则返回待接力验证标记
    if (interactiveMode !== "full") {
      if (_batchVerifiedViewerHosts.has(hostHint) && startUrl) {
        const plainUA = InstPDF_Utils.getPlainFirefoxUserAgent();
        if (hostHint && hostHint.includes(".")) {
          InstPDF_Utils.registerPlainUAHost(hostHint);
        }
        const tmpPath = makeUniqueTempPath(`relay-reuse-${doi || item.id}`, ".pdf");
        try {
          debug(`接力模式复用已验证会话静默下载 (${hostHint}): ${startUrl}`);
          const reused = await tryDownloadWithCurrentSession(startUrl, tmpPath, plainUA, requireMultiPage, item);
          if (reused) {
            debug(`接力模式复用会话静默下载成功 (${hostHint}): ${doi}`);
            return await importVerifiedPdfFile(item, doi, tmpPath, `${sourceLabel} (会话复用)`);
          }
        } finally {
          await InstPDF_Utils.removeFileQuietly(tmpPath);
        }
      }

      if (interactiveMode === "relay") {
        debug(`接力模式静默延后验证 (${hostHint || "unknown"}): ${doi || item.id}`);
        return {
          success: false,
          item,
          needsVerification: true,
          needsManualDownload: true,
          verificationHost: hostHint || rawStartHost || "unknown",
          verificationUrl: startUrl || (doi ? `https://doi.org/${doi}` : ""),
          publisher: publisher?.name || hostHint || "未知出版商",
          source: sourceLabel,
          requireMultiPage,
          error: `需人工验证/登录 (${hostHint || "机构站点"})，已加入一键接力队列`
        };
      }
      return null;
    }

    if (!InstPDF_Prefs.getBool("interactiveViewer", true)) return null;
    if (typeof Zotero === "undefined" || typeof Zotero.openInViewer !== "function") return null;

    const failedHosts = options.failedHosts || _batchCancelledViewerHosts;
    const failure = error => ({ success: false, item, source: sourceLabel, error, needsManualDownload: true });
    return runSerializedViewer(async () => {
      if (options.signal?.aborted || options.signal?.skipPending) return failure("任务已停止");
      if (failedHosts.has(hostHint)) return failure("本站本批验证未通过，不再弹窗 (" + hostHint + ")");
      // Serialize the check and update so concurrent workers cannot open a second prompt.
      try {
        const result = await openViewerOnce();
        if (result?.success) return result;
        failedHosts.add(hostHint);
        return result || failure("验证窗口未能完成 (" + hostHint + ")");
      } catch (e) {
        failedHosts.add(hostHint);
        return failure("验证失败 (" + hostHint + "): " + (e.message || e));
      }
    });

    async function openViewerOnce() {
      const plainUA = InstPDF_Utils.getPlainFirefoxUserAgent();
      if (hostHint && hostHint.includes(".")) {
        InstPDF_Utils.registerPlainUAHost(hostHint);
      }

      const tmpPath = makeUniqueTempPath(`viewer-${doi || item.id}`, ".pdf");
      try {
        // 若同批次已有其他文献完成该域名的可视验证，先尝试直接复用 Zotero 共享会话静默下载！
        if (_batchVerifiedViewerHosts.has(hostHint)) {
          debug(`尝试复用已验证会话静默下载 (${hostHint}): ${startUrl}`);
          const reused = await tryDownloadWithCurrentSession(startUrl, tmpPath, plainUA, requireMultiPage, item);
          if (reused) {
            debug(`复用会话静默下载成功 (${hostHint}): ${doi}`);
            return await importVerifiedPdfFile(item, doi, tmpPath, `${sourceLabel} (会话复用)`);
          }
        }

        // 打开 Zotero 官方可视浏览窗口，由用户本人完成人机验证或机构登录
        debug(`打开 Zotero 可视窗口等待用户验证 (${hostHint}): ${startUrl}`);
        let win = null;
        let browser = null;
        let wmListener = null;
        let onWinUnload = null;
        let mimeHandler = null;
        let userClosed = false;
        let capturedBlob = null;
        let succeeded = false;
        const attemptedViewerPdfUrls = new Set();

        const timeoutMs = Math.max(30000, InstPDF_Prefs.getInt("interactiveViewerTimeout", 120000));

        try {
          // 仅对当前验证域名及 Turnstile 按需注册纯 Firefox UA（不污染全局启动）
          InstPDF_Utils.registerPlainUAHost("challenges.cloudflare.com");

          let openedXulWin = null;
          let resolveLoadWait = null;
          if (typeof Services !== "undefined" && Services.wm && typeof Services.wm.addListener === "function") {
            wmListener = {
              onOpenWindow(xulWindow) {
                if (!openedXulWin) openedXulWin = xulWindow;
              },
              onCloseWindow(xulWindow) {
                if (openedXulWin && openedXulWin === xulWindow) {
                  if (!succeeded) userClosed = true;
                  if (resolveLoadWait) resolveLoadWait();
                }
              },
              onWindowTitleChange() {}
            };
            try {
              Services.wm.addListener(wmListener);
            } catch (e) {
              wmListener = null;
            }
          }

          win = Zotero.openInViewer(startUrl, { customUserAgent: plainUA });
          if (!win) return null;
          _activeViewerWindows.add(win);

          // 严格等待 basicViewer.xhtml 完成加载（绝不把瞬态 about:blank 当成就绪，也不在其上挂 unload！）
          if (!isBasicViewerReady(win) && typeof win.addEventListener === "function") {
            await new Promise((resolve) => {
              let settled = false;
              let timerId = null;
              const mainWin = InstPDF_Utils.getMainWindow();
              const setTimerFn = mainWin?.setTimeout?.bind(mainWin) || (typeof setTimeout === "function" ? setTimeout : null);
              const clearTimerFn = mainWin?.clearTimeout?.bind(mainWin) || (typeof clearTimeout === "function" ? clearTimeout : null);
              const finish = () => {
                if (settled) return;
                settled = true;
                resolveLoadWait = null;
                if (timerId !== null && clearTimerFn) {
                  try { clearTimerFn(timerId); } catch (e) {}
                }
                try {
                  win.removeEventListener("load", onLoad);
                } catch (e) {}
                resolve();
              };
              const onLoad = () => finish();
              resolveLoadWait = finish;
              win.addEventListener("load", onLoad, { once: true });
              if (setTimerFn) {
                try {
                  timerId = setTimerFn(finish, 10000);
                } catch (e) {
                  finish();
                }
              } else {
                finish();
              }
            });

            // 留出 1 个事件循环让 basicViewer.js 自身的 load 回调完成 <browser> 替换与 loadURI 启动
            if (!userClosed && !win.closed) {
              await InstPDF_Utils.sleep(50);
            }
          }

          if (userClosed || win.closed) {
            failedHosts.add(hostHint);
            debug(`用户关闭了 ${hostHint} 可视窗口（加载阶段）`);
            return {
              success: false,
              item,
              error: `已取消可视窗口验证 (${hostHint})`,
              source: sourceLabel,
              needsManualDownload: true
            };
          }

          // 若 basicViewer.js 刚完成替换，短暂轮询获取 <browser>（最多 500ms）
          for (let attempt = 0; attempt < 10 && !browser && !userClosed && !win.closed; attempt++) {
            browser = win.document?.querySelector?.("browser") || null;
            if (!browser) await InstPDF_Utils.sleep(50);
          }

          if (!browser) {
            debug(`可视窗口未能初始化 <browser> 元素 (${hostHint}, href=${win.location?.href || "unknown"})`);
            return null;
          }

          // 此时 win 已确认为真实 basicViewer.xhtml，再挂载 unload 监听作为窗口关闭兜底
          onWinUnload = () => {
            if (!succeeded) userClosed = true;
          };
          try {
            if (typeof win.addEventListener === "function") {
              win.addEventListener("unload", onWinUnload, { once: true });
            }
          } catch (e) {}

          try {
            const shortTitle = (item.getField("title") || doi || "").substring(0, 40);
            win.document.title = `[InstPDF] 请完成验证或点击下载 PDF — ${shortTitle}`;
          } catch (e) {}
          try {
            Zotero.Utilities?.Internal?.activate?.(win);
          } catch (e) {}

          // 挂接 Zotero 官方 PDF MIME 捕获器（按 browser/channel 精确隔离，避免与 Zotero 其他 PDF 加载竞态）
          if (Zotero.MIMETypeHandler && typeof Zotero.MIMETypeHandler.addHandlers === "function") {
            const matchedChannels = new WeakSet();
            let lastMatchedName = null;
            let fallbackOurPDF = false;
            mimeHandler = {
              onStartRequest(name, _ct, channel) {
                let channelBrowser = null;
                try {
                  channelBrowser = channel?.notificationCallbacks?.getInterface?.(Ci.nsILoadContext)?.topFrameElement || null;
                } catch (e) {}
                if (!channelBrowser) {
                  try {
                    channelBrowser = channel?.loadGroup?.notificationCallbacks?.getInterface?.(Ci.nsILoadContext)?.topFrameElement || null;
                  } catch (e) {}
                }
                const isMine = channelBrowser ? channelBrowser === browser : true;
                if (isMine) {
                  if (channel && typeof channel === "object") {
                    matchedChannels.add(channel);
                  }
                  if (name) lastMatchedName = name;
                  fallbackOurPDF = true;
                } else {
                  fallbackOurPDF = false;
                }
              },
              async onContent(blob, name, _ct, channel) {
                const isMine =
                  (channel && typeof channel === "object" && matchedChannels.has(channel)) ||
                  (Boolean(name) && name === lastMatchedName && fallbackOurPDF) ||
                  (!channel && fallbackOurPDF);
                if (isMine && blob) {
                  capturedBlob = blob;
                  return true;
                }
                return false;
              }
            };
            Zotero.MIMETypeHandler.addHandlers("application/pdf", mimeHandler, true);
          }

          const recordVerifiedHost = (urlForHost) => {
            const landedHost = getHostFromUrl(urlForHost);
            if (landedHost && !REDIRECTOR_HOSTS.has(landedHost)) {
              InstPDF_Utils.registerPlainUAHost(landedHost);
              _batchVerifiedViewerHosts.add(landedHost);
            }
            if (hostHint && !REDIRECTOR_HOSTS.has(hostHint)) {
              _batchVerifiedViewerHosts.add(hostHint);
            }
          };

          const deadline = Date.now() + timeoutMs;
          let lastCheckedUrl = "";
          let lastHtmlReadAt = 0;
          while (Date.now() < deadline && !userClosed && !win.closed) {
            if (options.signal?.aborted || options.signal?.skipPending) return failure("任务已停止");
            // 情况1: 已直接捕获到 PDF Blob（用户手动点击下载或窗口内跳转 PDF）
            if (capturedBlob) {
              const blobToWrite = capturedBlob;
              capturedBlob = null;
              await InstPDF_Utils.writeBlobToFile(blobToWrite, tmpPath);
              if (await InstPDF_Utils.isPdfFile(tmpPath)) {
                const pages = requireMultiPage ? await InstPDF_Utils.estimatePdfPageCount(tmpPath) : 2;
                if (!requireMultiPage || pages >= 2) {
                  succeeded = true;
                  recordVerifiedHost(browser?.currentURI?.spec || "");
                  return await importVerifiedPdfFile(item, doi, tmpPath, sourceLabel);
                }
              }
              await InstPDF_Utils.removeFileQuietly(tmpPath);
            }

            // 情况2: 节流轮询页面是否已通过人机校验并渲染出正文页（避免高频全页 DOM 序列化阻塞主线程）
            const currentUrl = browser?.currentURI?.spec || "";
            const now = Date.now();
            const urlChanged = Boolean(currentUrl && currentUrl !== lastCheckedUrl);
            const shouldReadHtml =
              Boolean(currentUrl) &&
              currentUrl !== "about:blank" &&
              (urlChanged || now - lastHtmlReadAt >= 2000);

            if (shouldReadHtml) {
              lastCheckedUrl = currentUrl;
              lastHtmlReadAt = now;
              const html = await readViewerHtml(browser);
              if (html && !isChallengePageHtml(html, currentUrl)) {
                const landedHost = getHostFromUrl(currentUrl);
                if (landedHost && !REDIRECTOR_HOSTS.has(landedHost)) {
                  InstPDF_Utils.registerPlainUAHost(landedHost);
                }

                rememberSiLinks(item, html, currentUrl);
                const pdfUrl = extractPdfUrlFromHtml(html, currentUrl);
                if (pdfUrl && !attemptedViewerPdfUrls.has(pdfUrl)) {
                  attemptedViewerPdfUrls.add(pdfUrl);
                  debug(`可视窗口已提取真实 PDF 链接: ${pdfUrl}`);
                  // 2A: 先用共享 Cookie Jar 后台直下（必须走 Zotero.HTTP.request arraybuffer，因 Zotero 10 的 HTTP.download 基于 fetch 不携带跨域 Cookie）
                  try {
                    await downloadBinaryWithCookies(pdfUrl, tmpPath, {
                      "User-Agent": plainUA,
                      "Accept": "application/pdf,*/*",
                      "Referer": currentUrl
                    });
                    if (await InstPDF_Utils.isPdfFile(tmpPath)) {
                      const pages = requireMultiPage ? await InstPDF_Utils.estimatePdfPageCount(tmpPath) : 2;
                      if (!requireMultiPage || pages >= 2) {
                        succeeded = true;
                        recordVerifiedHost(currentUrl);
                        return await importVerifiedPdfFile(item, doi, tmpPath, sourceLabel);
                      }
                    }
                    await InstPDF_Utils.removeFileQuietly(tmpPath);
                  } catch (e) {
                    debug(`可视会话后台拉取 PDF 失败，转窗口内直载: ${e.message || e}`);
                    await InstPDF_Utils.removeFileQuietly(tmpPath);
                  }

                  // 2B: 若后台直下被拒，在当前已验证的同一窗口内加载 PDF 链接由 MIMETypeHandler 捕获
                  try {
                    if (typeof browser.loadURI === "function" && Services?.io?.newURI) {
                      browser.loadURI(Services.io.newURI(pdfUrl), {
                        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
                      });
                    }
                  } catch (e) {
                    debug(`窗口内加载 PDF 失败: ${e.message || e}`);
                  }
                }
              }
            }

            await InstPDF_Utils.sleep(500);
          }

          if (userClosed || win.closed) {
            failedHosts.add(hostHint);
            debug(`用户关闭了 ${hostHint} 可视窗口`);
            return {
              success: false,
              item,
              error: `已取消可视窗口验证 (${hostHint})`,
              source: sourceLabel,
              needsManualDownload: true
            };
          }

          debug(`${hostHint} 可视窗口等待验证超时 (${timeoutMs}ms)`);
          return {
            success: false,
            item,
            error: `可视窗口验证超时 (${hostHint})`,
            source: sourceLabel,
            needsManualDownload: true
          };
        } finally {
          if (mimeHandler && Zotero.MIMETypeHandler && typeof Zotero.MIMETypeHandler.removeHandlers === "function") {
            try {
              Zotero.MIMETypeHandler.removeHandlers("application/pdf", mimeHandler);
            } catch (e) {}
          }
          if (wmListener && typeof Services !== "undefined" && Services.wm && typeof Services.wm.removeListener === "function") {
            try {
              Services.wm.removeListener(wmListener);
            } catch (e) {}
          }
          if (win && onWinUnload && typeof win.removeEventListener === "function") {
            try {
              win.removeEventListener("unload", onWinUnload);
            } catch (e) {}
          }
          if (win) {
            _activeViewerWindows.delete(win);
            if (!win.closed) {
              try {
                win.close();
              } catch (e) {}
            }
          }
        }
      } finally {
        await InstPDF_Utils.removeFileQuietly(tmpPath);
      }
    }
  }

  // ===== Elsevier 完整 PDF 下载（官方 Object EID 两步 API → OA 直链 API → Zotero 内置查找 → 可视窗口） =====
  async function downloadElsevierViaAPI(item, doi, runtimeOptions = {}) {
    const interactiveMode = runtimeOptions.interactiveMode || "full";
    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "").trim();
    const articleInfo = await fetchElsevierArticleInfo(item, doi);
    const tmpPath = makeUniqueTempPath(`elsevier-${doi || item.id}`, ".pdf");

    try {
      if (apiKey) {
        await waitDomainCooldown("api.elsevier.com");

        // 1A. 优先尝试 Elsevier 官方两步 Object EID API：
        //     GET /article/doi/{doi}?view=FULL (XML) → 解析 main.pdf attachment-eid → GET /object/eid/{eid}
        try {
          debug(`尝试 Elsevier Object EID API (view=FULL): ${doi}`);
          const xmlUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=text/xml&view=FULL`;
          const xmlResp = await Zotero.HTTP.request("GET", xmlUrl, {
            headers: getElsevierHeaders("text/xml"),
            timeout: InstPDF_Prefs.getInt("timeout", 30000),
            responseType: "text",
            successCodes: false
          });
          if (xmlResp.status === 429) {
            const err = new Error("HTTP 429");
            err.status = 429;
            throw err;
          }
          if (xmlResp.status === 200 && xmlResp.responseText) {
            if (runtimeOptions.collectSi) {
              elsevierSiInventory.set(item, { doi, inventory: readElsevierSiInventory(xmlResp.responseText) });
            }
            const eids = extractElsevierPdfEidsFromXml(xmlResp.responseText);
            debug(`Elsevier XML 解析到 ${eids.length} 个候选 PDF EID: ${eids.slice(0, 3).join(", ")}`);
            for (const eid of eids.slice(0, 4)) {
              const objUrl = `https://api.elsevier.com/content/object/eid/${encodeURIComponent(eid)}`;
              const objResp = await Zotero.HTTP.request("GET", objUrl, {
                headers: getElsevierHeaders("application/pdf"),
                timeout: InstPDF_Prefs.getInt("timeout", 30000),
                responseType: "arraybuffer",
                successCodes: false
              });
              if (objResp.status === 429) {
                const err = new Error("HTTP 429");
                err.status = 429;
                throw err;
              }
              if (objResp.status === 200 && objResp.response && objResp.response.byteLength >= 1024) {
                await InstPDF_Utils.writeBinaryFile(tmpPath, objResp.response);
                if (await InstPDF_Utils.isPdfFile(tmpPath)) {
                  const pageCount = await InstPDF_Utils.estimatePdfPageCount(tmpPath);
                  if (pageCount >= 2 || articleInfo.isOpenAccess) {
                    resetDomainCooldown("api.elsevier.com");
                    debug(`Elsevier Object EID 完整 PDF 下载成功 (${eid}, ${pageCount} 页): ${doi}`);
                    return await importVerifiedPdfFile(item, doi, tmpPath, "Elsevier Object API");
                  }
                  debug(`Elsevier Object EID (${eid}) 仅 ${pageCount} 页，继续尝试下一候选`);
                }
                await InstPDF_Utils.removeFileQuietly(tmpPath);
              }
            }
          }
        } catch (e) {
          debug(`Elsevier Object EID 尝试未成功: ${e.message || e}`);
          await InstPDF_Utils.removeFileQuietly(tmpPath);
          if (isRateLimitError(e)) {
            const cooldownSeconds = recordDomainRateLimit("api.elsevier.com");
            return {
              success: false,
              item,
              error: `Elsevier API 被限流 (429)，冷却 ${cooldownSeconds}s`,
              source: "Elsevier API",
              rateLimited: true
            };
          }
        }

        // 1B. 尝试 Elsevier Article Direct PDF API（对 OA 或已开通 TDM-PDF 的机构极快）
        try {
          debug(`尝试 Elsevier Article PDF API: ${doi}`);
          const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=application/pdf`;
          const resp = await Zotero.HTTP.request("GET", apiUrl, {
            headers: getElsevierHeaders("application/pdf"),
            timeout: InstPDF_Prefs.getInt("timeout", 30000),
            responseType: "arraybuffer",
            successCodes: false
          });
          debug(`Elsevier Article PDF API 状态: ${resp.status}`);

          if (resp.status === 429) {
            const err = new Error("HTTP 429");
            err.status = 429;
            throw err;
          }
          if (resp.status === 200 && resp.response && resp.response.byteLength >= 1024) {
            await InstPDF_Utils.writeBinaryFile(tmpPath, resp.response);
            if (await InstPDF_Utils.isPdfFile(tmpPath)) {
              const sizeKB = (await InstPDF_Utils.getFileSize(tmpPath)) / 1024;
              const pageCount = await InstPDF_Utils.estimatePdfPageCount(tmpPath);
              debug(`Elsevier Article PDF: ${sizeKB.toFixed(1)} KB, 可见页数=${pageCount}, OA=${articleInfo.isOpenAccess}`);

              // 严禁仅凭体积 (>=300KB) 放行！仅在可见页数 >= 2 或明确为 OA 时采纳
              if (pageCount >= 2 || articleInfo.isOpenAccess) {
                resetDomainCooldown("api.elsevier.com");
                debug(`Elsevier API 完整 PDF 下载成功: ${doi}`);
                return await importVerifiedPdfFile(item, doi, tmpPath, "Elsevier API");
              }

              debug(`Elsevier API 返回 1 页预览版 (${sizeKB.toFixed(1)} KB)，丢弃并转入下一通道`);
              await InstPDF_Utils.removeFileQuietly(tmpPath);
            } else {
              await InstPDF_Utils.removeFileQuietly(tmpPath);
            }
          }
        } catch (e) {
          debug(`Elsevier Article PDF 尝试未成功: ${e.message || e}`);
          await InstPDF_Utils.removeFileQuietly(tmpPath);
          if (isRateLimitError(e)) {
            const cooldownSeconds = recordDomainRateLimit("api.elsevier.com");
            return {
              success: false,
              item,
              error: `Elsevier API 被限流 (429)，冷却 ${cooldownSeconds}s`,
              source: "Elsevier API",
              rateLimited: true
            };
          }
        }
      }

      // 2. 尝试第三方 OA 仓储兜底
      const oaResult = await tryOaFallbackDownload(item, doi, "www.sciencedirect.com", runtimeOptions);
      if (oaResult) {
        return oaResult;
      }

      // 3. 委托 Zotero 7–10 原生「查找可用文件/PDF」（官方 ScienceDirect.js 翻译器 + OA）
      if (runtimeOptions.enterLane && !await runtimeOptions.enterLane("oa")) return null;
      runtimeOptions.onStage?.(item, "正在兜底检索");
      runtimeOptions.nativeTried = true;
      const nativeResult = await tryNativeZoteroPdfFallback(item, doi, "ScienceDirect (Zotero 内置查找)", runtimeOptions);
      if (nativeResult) {
        return nativeResult;
      }

      // 4. 在 Zotero 可视窗口打开 ScienceDirect 文章页（用户人工通过一次校验后自动抓下完整 PDF 并同域复用会话）
      const scidirTarget = articleInfo.scidirUrl || `https://doi.org/${doi}`;
      const viewerResult = await viewerWithFallback(
        item,
        doi,
        scidirTarget,
        "ScienceDirect (可视会话)",
        { ...runtimeOptions, requireMultiPage: !articleInfo.isOpenAccess, interactiveMode }
      );
      if (viewerResult) {
        return viewerResult;
      }

      return {
        success: false,
        item,
        error: "未获取到完整 Elsevier PDF（API 仅返回预览且 ScienceDirect 网页未完成验证）。建议切换为 XML / XML→MD 模式，或在浏览器用 Zotero Connector 保存。",
        source: "Elsevier",
        needsManualDownload: true
      };
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
  }

  // ===== 用 Zotero.HTTP.download / request 下载（保持原版 v1.0.5 headers） =====
  async function downloadWithReferer(url, tmpPath, referer) {
    const headers = {
      "Accept": "application/pdf",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": getUserAgent()
    };
    if (referer) headers.Referer = referer;

    // 尝试1: Zotero.HTTP.download（nsIChannel，cookie 处理更可靠）
    try {
      await Zotero.HTTP.download(url, tmpPath, {
        errorDelayMax: 0, noRetryOnThrottle: true,
        headers,
        timeout: InstPDF_Prefs.getInt("timeout", 30000)
      });
      if (await InstPDF_Utils.isPdfFile(tmpPath)) {
        debug("Zotero.HTTP.download + referer 成功");
        return;
      }
      debug("Zotero.HTTP.download 未返回 PDF，尝试 XHR");
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    } catch (e) {
      debug("Zotero.HTTP.download 失败: " + (e.message || e));
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }

    // 尝试2: Zotero.HTTP.request (arraybuffer)
    const resp = await Zotero.HTTP.request("GET", url, {
      headers,
      timeout: InstPDF_Prefs.getInt("timeout", 30000),
      responseType: "arraybuffer"
    });

    if (resp.status !== 200) {
      throw new Error(`HTTP ${resp.status}`);
    }

    await InstPDF_Utils.writeBinaryFile(tmpPath, resp.response);
  }

  // ===== 单条 PDF 下载（官方 API → 原版直连/解析 → OA 多源兜底 → Zotero 可视窗口会话复用） =====
  async function downloadSingle(item, runtimeOptions = {}) {
    runtimeOptions = { ...runtimeOptions, oaSeen: new Set(), deferredOa: new Map() };
    const interactiveMode = runtimeOptions.interactiveMode || "full";
    const doi = normalizeDoi(item.getField("DOI"));
    const publisher = identifyPublisher(doi) || getDiscoveredPublisherConfig(getDoiPrefix(doi));
    const hostHint = getPublisherHostHint(publisher, doi);

    await waitDomainCooldown(hostHint);

    // 1. Elsevier 优先走官方 Object EID / Article API + ScienceDirect 链路
    if (publisher?.name === "Elsevier") {
      const apiResult = await downloadElsevierViaAPI(item, doi, runtimeOptions);
      if (apiResult) {
        if (apiResult.success || apiResult.needsManualDownload || apiResult.rateLimited || apiResult.needsVerification) {
          return apiResult;
        }
      }
      if (runtimeOptions.enterLane && !await runtimeOptions.enterLane("main")) return null;
      debug("Elsevier 专项通道未成功，尝试文章页解析");
    }

    // 2. Wiley 若配置了官方 TDM Token，优先直下官方 API（免 Cloudflare）
    if (publisher?.name === "Wiley") {
      const wileyResult = await downloadWileyViaTDM(item, doi);
      if (wileyResult && (wileyResult.success || wileyResult.rateLimited)) {
        return wileyResult;
      }
    }

    const articleEntryUrl =
      (publisher?.articleUrl ? publisher.articleUrl(doi) : null) ||
      (doi ? `https://doi.org/${doi}` : null);

    // 3. 若本批次已通过 Zotero 可视窗口完成该出版商域名验证，优先复用会话拉取最新 Silverchair/官网 PDF
    if (doi && _batchVerifiedViewerHosts.has(hostHint) && articleEntryUrl) {
      const reusedPath = makeUniqueTempPath(`session-${doi}`, ".pdf");
      try {
        const reused = await tryDownloadWithCurrentSession(
          articleEntryUrl,
          reusedPath,
          InstPDF_Utils.getPlainFirefoxUserAgent(),
          false, item
        );
        if (reused) {
          resetDomainCooldown(hostHint);
          return await importVerifiedPdfFile(item, doi, reusedPath, `${publisher?.name || hostHint} (会话复用)`);
        }
      } finally {
        await InstPDF_Utils.removeFileQuietly(reusedPath);
      }
    }

    let resolved = await resolvePdfUrl(item);
    const verificationEntry = resolved.articleUrl || articleEntryUrl;

    // 4. 解析失败时：依次尝试 OA 多源兜底 → Zotero 可视窗口验证下载 → 通用解析手动输入
    if (!resolved.success && doi) {
      const oaRes = await tryOaFallbackDownload(item, doi, hostHint, runtimeOptions);
      if (oaRes) return oaRes;

      if (verificationEntry) {
        const viewerRes = await viewerWithFallback(
          item,
          doi,
          verificationEntry,
          `${publisher?.name || "机构页面"} (可视会话)`,
          { ...runtimeOptions, interactiveMode }
        );
        if (viewerRes) return viewerRes;
      }
    }

    if (!resolved.success && resolved.error && resolved.error.includes("通用解析") && !InstPDF_Prefs.getBool("interactiveViewer", true)) {
      if (interactiveMode === "full") {
        const manualUrl = await promptUserForPdfUrl(item);
        if (manualUrl) {
          debug(`使用用户手动输入的 URL: ${manualUrl}`);
          resolved = {
            success: true,
            url: manualUrl,
            source: "手动输入",
            articleUrl: `https://doi.org/${doi}`,
            needsReferer: true
          };
          learnPublisherPattern(doi, `https://doi.org/${doi}`, manualUrl);
        }
      } else if (interactiveMode === "relay") {
        return {
          success: false,
          item,
          needsVerification: true,
          needsManualDownload: true,
          verificationHost: hostHint || "unknown",
          verificationUrl: articleEntryUrl || (doi ? `https://doi.org/${doi}` : ""),
          publisher: publisher?.name || hostHint || "未知出版商",
          source: resolved.source || "通用解析",
          error: resolved.error || "通用解析失败，已加入一键接力队列"
        };
      }
    }

    if (!resolved.success) {
      return { success: false, item, error: resolved.error, source: resolved.source };
    }

    const tmpPath = makeUniqueTempPath(doi || `item-${item.id}`, ".pdf");
    runtimeOptions.attemptedUrl = resolved.url;
    const targetHost = getHostFromUrl(resolved.url) || hostHint;

    try {
      debug(`下载 ${resolved.source}: ${resolved.url}`);

      const userAgent = getUserAgent();
      await Zotero.HTTP.download(resolved.url, tmpPath, {
        errorDelayMax: 0, noRetryOnThrottle: true,
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        headers: {
          "User-Agent": userAgent,
          "Accept": "application/pdf"
        }
      });

      let validPdf = await InstPDF_Utils.isPdfFile(tmpPath);

      // 验证是否是真正的 PDF；否则带 Referer 重试
      if (!validPdf) {
        debug("首次下载的文件不是有效 PDF，尝试带 Referer 重新下载");
        await InstPDF_Utils.removeFileQuietly(tmpPath);

        const referer =
          resolved.articleUrl ||
          (publisher?.articleUrl ? publisher.articleUrl(doi) : null);

        if (referer) {
          try {
            await downloadWithReferer(resolved.url, tmpPath, referer);
            validPdf = await InstPDF_Utils.isPdfFile(tmpPath);
          } catch (e) {
            if (isRateLimitError(e)) throw e;
            debug(`Referer 重试失败: ${e.message || e}`);
            validPdf = false;
          }
        }
      }

      if (!validPdf) {
        await InstPDF_Utils.removeFileQuietly(tmpPath);
        if (doi) {
          const oaRes = await tryOaFallbackDownload(item, doi, targetHost, runtimeOptions);
          if (oaRes) return oaRes;
          if (verificationEntry) {
            const viewerRes = await viewerWithFallback(
              item,
              doi,
              verificationEntry,
              `${resolved.source || publisher?.name || "机构页面"} (可视会话)`,
              { ...runtimeOptions, interactiveMode }
            );
            if (viewerRes) return viewerRes;
          }
        }
        return {
          success: false,
          item,
          error: "下载到的文件不是 PDF（可能需要机构验证/登录）",
          source: resolved.source
        };
      }

      resetDomainCooldown(targetHost);
      return await importVerifiedPdfFile(item, doi, tmpPath, resolved.source);
    } catch (e) {
      debug(`下载失败: ${e}`);
      const errMsg = e.message || String(e);
      await InstPDF_Utils.removeFileQuietly(tmpPath);

      if (isRateLimitError(e)) {
        const cooldownSeconds = recordDomainRateLimit(targetHost);
        return {
          success: false,
          item,
          error: `${targetHost} 被限流 (429)，冷却 ${cooldownSeconds}s`,
          source: resolved.source,
          rateLimited: true
        };
      }

      // 403 等人机验证 / 权限错误：绝不触发全局冷却！转 OA 兜底 → Zotero 可视窗口验证下载
      if (doi) {
        const oaRes = await tryOaFallbackDownload(item, doi, targetHost, runtimeOptions);
        if (oaRes) return oaRes;

        if (verificationEntry) {
          const viewerRes = await viewerWithFallback(
            item,
            doi,
            verificationEntry,
            `${resolved.source || publisher?.name || "机构页面"} (可视会话)`,
            { ...runtimeOptions, interactiveMode }
          );
          if (viewerRes) return viewerRes;
        }
      }

      return {
        success: false,
        item,
        error: errMsg,
        source: resolved.source,
        needsManualDownload: /403|Forbidden/i.test(errMsg)
      };
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
  }

  // ===== Elsevier XML 下载 =====
  async function downloadElsevierXmlSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    if (!doi) return { success: false, item, error: "无 DOI" };

    const prefix = getDoiPrefix(doi);
    if (prefix !== "10.1016") {
      return { success: false, item, error: "仅支持 Elsevier (10.1016) 文献" };
    }

    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "").trim();
    if (!apiKey) {
      return { success: false, item, error: "未配置 Elsevier API Key" };
    }

    await waitDomainCooldown("api.elsevier.com");

    const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=text/xml&view=FULL`;
    const tmpPath = makeUniqueTempPath(`xml-${doi}`, ".xml");

    try {
      debug(`下载 XML (view=FULL): ${doi}`);
      const resp = await Zotero.HTTP.request("GET", apiUrl, {
        headers: getElsevierHeaders("text/xml"),
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text",
        successCodes: false
      });

      if (resp.status === 429) {
        const err = new Error("HTTP 429");
        err.status = 429;
        throw err;
      }
      if (resp.status !== 200) {
        return { success: false, item, error: `HTTP ${resp.status}`, source: "Elsevier XML" };
      }

      const xmlContent = resp.responseText;
      if (!xmlContent || xmlContent.length < 100) {
        return { success: false, item, error: "XML 内容过短", source: "Elsevier XML" };
      }
      if (!/<(?:ce:)?sections\b|<body\b/i.test(xmlContent)) {
        debug(`警告: Elsevier XML 可能仅含元数据/摘要（未检测到正文 sections），请确认校园网 IP 或 InstToken 权限: ${doi}`);
      }

      await fetchAndApplyMetadata(item);

      const safeFileName = sanitizeFilename(doi.replace(/\//g, "_"), 140) + ".xml";
      await InstPDF_Utils.writeTextFile(tmpPath, xmlContent);

      // 保存到外部输出目录
      await saveToExternalDir(tmpPath, "xml", safeFileName);

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpPath,
        parentItemID: item.id,
        libraryID: item.libraryID,
        title: doi + ".xml"
      });

      resetDomainCooldown("api.elsevier.com");
      debug(`XML 下载成功: ${doi}`);
      return {
        success: true,
        item,
        source: "Elsevier XML",
        attachmentId: attachment?.id,
        xmlContent
      };
    } catch (e) {
      const errMsg = e.message || String(e);
      debug(`XML 下载失败: ${errMsg}`);
      if (isRateLimitError(e)) {
        const cooldownSeconds = recordDomainRateLimit("api.elsevier.com");
        return {
          success: false,
          item,
          error: `Elsevier API 被限流 (429)，冷却 ${cooldownSeconds}s`,
          source: "Elsevier XML",
          rateLimited: true
        };
      }
      return { success: false, item, error: errMsg, source: "Elsevier XML" };
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
  }

  // ===== Elsevier XML → Markdown =====
  async function downloadElsevierXmlToMdSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    if (!doi) return { success: false, item, error: "无 DOI" };

    let xmlContent = null;

    // 优先复用已有的 XML 附件，避免重复下载
    const existingXml = await InstPDF_Utils.getExistingXmlContent(item);
    if (existingXml) {
      debug(`复用已有 XML 附件: ${doi}`);
      xmlContent = existingXml;
    } else {
      const xmlResult = await downloadElsevierXmlSingle(item);
      if (!xmlResult.success) return xmlResult;
      xmlContent = xmlResult.xmlContent;
    }

    const tmpPath = makeUniqueTempPath(`md-${doi}`, ".md");

    try {
      debug(`转换 XML → Markdown: ${doi}`);
      const md = InstPDF_XmlToMd.elsevierToMarkdown(xmlContent);

      const safeFileName = sanitizeFilename(doi.replace(/\//g, "_"), 140) + ".md";
      await InstPDF_Utils.writeTextFile(tmpPath, md);

      // 保存到外部输出目录
      await saveToExternalDir(tmpPath, "md", safeFileName);

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpPath,
        parentItemID: item.id,
        libraryID: item.libraryID,
        title: doi + ".md"
      });

      debug(`XML→MD 成功: ${doi}`);
      return {
        success: true,
        item,
        source: "Elsevier XML→MD",
        attachmentId: attachment?.id
      };
    } catch (e) {
      debug(`XML→MD 转换失败: ${e.message || e}`);
      return {
        success: false,
        item,
        error: "XML→MD 转换失败: " + (e.message || e),
        source: "Elsevier XML→MD"
      };
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
  }

  // ===== 一键接力验证单条（打开可视窗口完成同域 Cookie 验证并下载） =====
  async function verifyHostAndDownloadItem(item, options = {}) {
    const doi = normalizeDoi(item?.getField?.("DOI"));
    const publisher = identifyPublisher(doi) || getDiscoveredPublisherConfig(getDoiPrefix(doi));
    const startUrl =
      options.verificationUrl ||
      (publisher?.articleUrl ? publisher.articleUrl(doi) : null) ||
      (doi ? `https://doi.org/${doi}` : null);
    const rawStartHost = getHostFromUrl(startUrl);
    const hostHint =
      options.host ||
      (rawStartHost && !REDIRECTOR_HOSTS.has(rawStartHost) ? rawStartHost : "") ||
      getPublisherHostHint(publisher, doi);

    if (hostHint) {
      _batchCancelledViewerHosts.delete(hostHint);
    }

    if (!startUrl) {
      return {
        success: false,
        item,
        needsVerification: true,
        verificationHost: hostHint || "unknown",
        error: "缺少可打开的文章链接或 DOI"
      };
    }

    const res = await viewerWithFallback(
      item,
      doi,
      startUrl,
      options.sourceLabel || `${publisher?.name || hostHint || "机构页面"} (接力验证)`,
      {
        signal: options.signal, onStage: options.onStage,
        requireMultiPage: Boolean(options.requireMultiPage),
        interactiveMode: "full"
      }
    );

    if (res) {
      if (res.success) {
        const settings = getSupplementarySettings(options);
        if (settings.enabled) {
          res.siSummary = await maybeRunSupplementary(item, settings, options.signal || null);
        }
      }
      return res;
    }

    return {
      success: false,
      item,
      needsVerification: true,
      needsManualDownload: true,
      verificationHost: hostHint || "unknown",
      verificationUrl: startUrl,
      publisher: publisher?.name || hostHint || "未知出版商",
      error: "可视窗口未启用或未完成验证"
    };
  }

  // ===== 统一动作路由与批量下载引擎 =====
  function getElsevierAction() {
    const val = InstPDF_Prefs.getString("elsevierAction", "xml");
    if (val === "xml" || val === "xmlmd" || val === "pdf") return val;
    return "xml";
  }

  function isElsevierItem(item) {
    const doi = normalizeDoi(item?.getField?.("DOI"));
    return Boolean(doi && getDoiPrefix(doi) === "10.1016");
  }

  function resolveItemAction(item, batchMode, elsevierActionOverride) {
    if (batchMode === "pdf") return "pdf";
    if (isElsevierItem(item)) {
      if (batchMode === "xml" || batchMode === "xmlmd") return batchMode;
      if (elsevierActionOverride === "xml" || elsevierActionOverride === "xmlmd" || elsevierActionOverride === "pdf") {
        return elsevierActionOverride;
      }
      return getElsevierAction(); // "xml" | "xmlmd" | "pdf"
    }
    return "pdf";
  }

  function matchesPublisherFilter(item, publisherFilter) {
    if (!Array.isArray(publisherFilter) || publisherFilter.length === 0) return true;
    const doi = normalizeDoi(item?.getField?.("DOI"));
    const prefix = getDoiPrefix(doi) || "";
    const pub = identifyPublisher(doi) || getDiscoveredPublisherConfig(prefix);
    const pubName = (pub?.name || "").toLowerCase();
    return publisherFilter.some((f) => {
      const needle = String(f || "").trim().toLowerCase();
      if (!needle) return false;
      return (pubName && (pubName === needle || pubName.includes(needle))) || (prefix && prefix.toLowerCase() === needle);
    });
  }

  function buildVerificationGroups(results) {
    const groupMap = new Map();
    for (const r of results) {
      if (!r || r.success || !r.needsVerification) continue;
      const host = r.verificationHost || "unknown";
      if (!groupMap.has(host)) {
        groupMap.set(host, {
          host,
          publisher: r.publisher || host,
          sampleUrl: r.verificationUrl || "",
          count: 0,
          items: []
        });
      }
      const g = groupMap.get(host);
      const doi = normalizeDoi(r.item?.getField?.("DOI")) || "";
      const title = (r.item?.getField?.("title") || doi || "未知文献").toString();
      g.items.push({
        itemID: r.item?.id ?? null,
        itemKey: r.item?.key || "",
        doi,
        title,
        action: r.action || "pdf",
        url: r.verificationUrl || (doi ? `https://doi.org/${doi}` : ""),
        requireMultiPage: Boolean(r.requireMultiPage),
        error: r.error || "需人工验证"
      });
      g.count = g.items.length;
      if (!g.sampleUrl && r.verificationUrl) g.sampleUrl = r.verificationUrl;
    }
    return Array.from(groupMap.values());
  }

  async function itemHasTargetAttachment(item, action) {
    if (action === "xml") return InstPDF_Utils.hasXML(item);
    if (action === "xmlmd") return InstPDF_Utils.hasMarkdown(item);
    return InstPDF_Utils.hasPDF(item);
  }

  function getSupplementarySettings(options = {}) {
    const enabled = options && options.supplementaryEnabled !== undefined
      ? Boolean(options.supplementaryEnabled)
      : InstPDF_Prefs.getBool("supplementaryEnabled", false);
    let maxMB = options && options.supplementaryMaxMB !== undefined
      ? Number(options.supplementaryMaxMB)
      : InstPDF_Prefs.getInt("supplementaryMaxMB", 20);
    if (!Number.isFinite(maxMB)) maxMB = 20;
    maxMB = Math.min(200, Math.max(1, Math.trunc(maxMB)));
    return { enabled, maxMB };
  }

  function buildSupplementaryArticleUrls(item, doi) {
    const urls = [];
    const seen = new Set();
    const add = (u) => {
      if (!u || typeof u !== "string") return;
      const s = u.trim();
      if (!s || !/^https:\/\//i.test(s) || seen.has(s)) return;
      seen.add(s);
      urls.push(s);
    };
    try {
      const itemUrl = item && typeof item.getField === "function"
        ? (item.getField("url") || item.getField("URL") || "")
        : "";
      if (itemUrl) add(itemUrl);
    } catch (e) {}
    let publisher = null;
    try {
      publisher = identifyPublisher(doi) || getDiscoveredPublisherConfig(getDoiPrefix(doi));
    } catch (e) {}
    try {
      if (publisher && typeof publisher.articleUrl === "function") add(publisher.articleUrl(doi));
    } catch (e) {}
    const prefix = getDoiPrefix(doi);
    if (prefix === "10.1371") {
      const journal = doi.match(/^10\.1371\/journal\.([a-z0-9]+)\.\d+$/i)?.[1];
      const path = journal && PLOS_JOURNAL_PATHS[journal.toLowerCase()];
      if (path) add('https://journals.plos.org/' + path + '/article?id=' + encodeURIComponent(doi));
    }
    if (prefix === "10.1021" && doi) add(`https://pubs.acs.org/doi/${doi}`);
    if (prefix === "10.1002" && doi) add(`https://onlinelibrary.wiley.com/doi/${doi}`);
    if ((prefix === "10.1007" || prefix === "10.1186") && doi) add(`https://link.springer.com/article/${doi}`);
    if (doi) add(`https://doi.org/${doi}`);
    return urls;
  }

  function verifiedSupplementaryOrigin(doi) {
    const publisher = DEFAULT_PUBLISHERS[getDoiPrefix(doi)];
    const host = getPublisherHostHint(publisher, doi);
    if (!publisher || !host || host === "doi.org" || !_batchVerifiedViewerHosts.has(host)) return "";
    return "https://" + host;
  }

  async function maybeRunSupplementary(item, options, signal) {
    if (typeof InstPDF_Supplementary === "undefined" || !InstPDF_Supplementary) return null;
    let settings;
    if (options && options.enabled !== undefined && options.supplementaryEnabled === undefined) {
      let maxMB = options.maxMB !== undefined ? Number(options.maxMB) : InstPDF_Prefs.getInt("supplementaryMaxMB", 20);
      if (!Number.isFinite(maxMB)) maxMB = 20;
      settings = { enabled: Boolean(options.enabled), maxMB: Math.min(200, Math.max(1, Math.trunc(maxMB))) };
    } else {
      settings = getSupplementarySettings(options || {});
    }
    if (!settings.enabled) return null;
    const doi = normalizeDoi(item?.getField?.("DOI"));
    const articleLinks = articleSiLinks.get(item) || [];
    articleSiLinks.delete(item);
    try {
      const inventory = await findElsevierSi(item, doi, signal);
      const objectIds = new Set((inventory?.links || []).map(link => link.eid));
      return await InstPDF_Supplementary.downloadForItem(item, {
        enabled: true,
        maxMB: settings.maxMB,
        timeoutMs: InstPDF_Prefs.getInt("timeout", 30000),
        signal: signal || null,
        doi,
        articleLinks: [...(inventory?.links || []), ...articleLinks],
        verifiedOrigin: verifiedSupplementaryOrigin(doi),
        inventory,
        // Use the existing Elsevier configuration only for the exact objects
        // listed by the publisher. Never pass these headers to CDN requests.
        openElsevierObject: (eid, fetchFn, abortSignal) => {
          if (!objectIds.has(eid)) throw new Error("未列出的 Elsevier 附件");
          const headers = getElsevierHeaders("*/*");
          delete headers["User-Agent"];
          return fetchFn("https://api.elsevier.com/content/object/eid/" + encodeURIComponent(eid), {
            headers, credentials: "omit", redirect: "error", signal: abortSignal
          });
        },
        articleUrls: buildSupplementaryArticleUrls(item, doi)
      });
    } catch (e) {
      try {
        return InstPDF_Supplementary.makeSummary({
          error: 1,
          reason: e && e.message ? e.message : String(e)
        });
      } catch (e2) {
        return null;
      }
    }
  }

  function formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    if (hours > 0) return `${hours}小时${minutes % 60}分${seconds % 60}秒`;
    if (minutes > 0) return `${minutes}分${seconds % 60}秒`;
    return `${seconds}秒`;
  }

  async function runBatch(items, batchMode = "auto", options = {}) {
    const concurrency = Math.max(1, Math.min(5, Math.trunc(Number(options.concurrency)) || InstPDF_Prefs.getInt("concurrency", 5)));
    const skipExisting = options.skipExisting ?? InstPDF_Prefs.getBool("skipExisting", true);
    const retry = Math.max(0, options.retry !== undefined ? options.retry : InstPDF_Prefs.getInt("retry", 1));
    const baseDelay = Math.max(0, options.delayBetweenRequests !== undefined ? options.delayBetweenRequests : InstPDF_Prefs.getInt("delayBetweenRequests", 1500));
    const interactiveMode = options.interactiveMode || "full";
    const silentProgress = Boolean(options.silentProgress);
    const signal = options.signal || null;
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
    const onItemStart = typeof options.onItemStart === "function" ? options.onItemStart : null;
    const elsevierActionOverride = options.elsevierAction || null;
    const publisherFilter = options.publisherFilter || null;
    const supplementarySettings = getSupplementarySettings(options);
    const failedHosts = new Set();

    // In-flight semantics:
    // - pause stops dispatching NEW tasks; already-running tasks finish and are recorded.
    // - cancel stops dispatching NEW tasks; already-running tasks finish (their attachments are kept),
    //   and the caller must keep the job cancelled (never overwrite with completed).
    // - skipPending stops dispatching NEW tasks and marks unprocessed tasks as skipped.
    const tasks = [];
    const skippedItems = [];
    let filteredSkipped = 0;
    for (const item of items) {
      const action = resolveItemAction(item, batchMode, elsevierActionOverride);
      if (!matchesPublisherFilter(item, publisherFilter)) {
        filteredSkipped++;
        skippedItems.push({ item, action, skipped: true, reason: "不在出版商筛选范围" });
        continue;
      }
      if (skipExisting) {
        const hasTarget = await itemHasTargetAttachment(item, action);
        if (hasTarget) {
          const siEligible = supplementarySettings.enabled && action === "pdf";
          if (siEligible) {
            let needsSi = true;
            try {
              needsSi = await InstPDF_Supplementary.needsSupplementaryCheck(item);
            } catch (e) {}
            if (needsSi) {
              // Already has main PDF: only attempt SI without re-downloading the main file.
              tasks.push({ item, action, siOnly: true });
              continue;
            }
          }
          skippedItems.push({ item, action, skipped: true, reason: "已有目标附件" });
          continue;
        }
      }
      tasks.push({ item, action, siOnly: false });
    }

    const headline =
      batchMode === "xml"
        ? "机构批量下载 (XML/PDF)"
        : batchMode === "xmlmd"
          ? "机构批量下载 (XML→MD/PDF)"
          : "机构批量下载";

    if (!tasks.length) {
      const skippedAll = skippedItems.length;
      if (!silentProgress) {
        InstPDF_Utils.showProgressWindow(3000, headline, "所选条目均已有目标附件。");
      }
      return {
        success: 0,
        failed: 0,
        skipped: skippedAll,
        needsVerificationCount: 0,
        cancelled: false,
        skipPending: false,
        verificationGroups: [],
        results: [],
        skippedItems
      };
    }

    const tracker = silentProgress
      ? { update() {}, done() {} }
      : InstPDF_Utils.createProgressTracker(headline);
    tracker.update(
      `准备处理 ${tasks.length} 篇文献 (并发 ${concurrency}, 延迟 ${baseDelay}ms, 重试 ${retry})...`,
      0
    );

    // 批次状态初始化：默认重置用户取消记录，并在多篇下载时快速预热 OpenAlex OA 缓存
    if (!options.preserveCancelledHosts) {
      _batchCancelledViewerHosts = new Set();
    }
    if (!options.skipOaPrefetch) {
      const pdfDois = tasks
        .filter((t) => t.action === "pdf" && !t.siOnly)
        .map((t) => normalizeDoi(t.item.getField("DOI")))
        .filter(Boolean);
      _batchOaCache = await prefetchOpenAlexOaUrls(pdfDois);
    }

    const startTime = Date.now();
    const results = [];
    let completedCount = 0;
    let successCount = 0;
    let failCount = 0;
    let needsVerificationCount = 0;
    let skippedCount = skippedItems.length;
    const completedIndexes = new Set();

    async function sleepCancellable(ms) {
      let remaining = Math.max(0, ms);
      while (remaining > 0) {
        if (signal && (signal.aborted || signal.skipPending)) break;
        const chunk = Math.min(200, remaining);
        await InstPDF_Utils.sleep(chunk);
        remaining -= chunk;
      }
    }

    // Each article holds at most one slot. FIFO handoff avoids deadlock when
    // a failed lookup needs a viewer and then returns to the OA queue.
    const stopped = () => signal?.aborted || signal?.skipPending;
    function createLane(limit) {
      const queue = [];
      let active = 0;
      return {
        async acquire() {
          if (active < limit) active++;
          else await new Promise(resolve => queue.push(resolve));
          while (signal?.paused && !stopped()) await InstPDF_Utils.sleep(200);
        },
        async release(delay = 0) {
          if (queue.length && delay && !stopped()) await sleepCancellable(delay);
          if (queue.length) queue.shift()();
          else active--;
        }
      };
    }
    const limits = { main: concurrency, si: 4, oa: 3, viewer: 1 };
    const lanes = {};
    const active = {};
    for (const key of Object.keys(limits)) {
      lanes[key] = createLane(limits[key]);
      active[key] = 0;
    }
    function changeUsage(key, delta) {
      active[key] += delta;
      try { options.onLaneCounts?.({ active: { ...active }, limits: { ...limits } }); } catch (e) {}
    }
    const waiting = { main: "等待正文下载", si: "等待补充材料", oa: "等待兜底检索", viewer: "等待验证" };

    async function executeTask(item, action, taskMeta, enterLane) {
      let result;
      if (taskMeta && taskMeta.siOnly) {
        result = { success: true, item, source: "已有PDF（仅补充材料）", action };
      } else if (action === "xml") {
        result = await downloadElsevierXmlSingle(item);
      } else if (action === "xmlmd") {
        result = await downloadElsevierXmlToMdSingle(item);
      } else {
        articleSiLinks.delete(item);
        elsevierSiInventory.delete(item);
        result = await downloadSingle(item, { interactiveMode, failedHosts, signal, enterLane, onStage: options.onStage, collectSi: supplementarySettings.enabled });
      }
      if (result && result.success && supplementarySettings.enabled && action === "pdf" && !result.siSummary) {
        if (await enterLane("si")) {
          options.onStage?.(item, "正在处理补充材料");
          result.siSummary = await maybeRunSupplementary(item, supplementarySettings, signal);
        } else if (taskMeta.siOnly) {
          return null;
        } else {
          result.siSummary = { skipped: 1, reason: "任务已停止，保留已下载的正文" };
        }
      }
      return result;
    }

    async function processArticle(taskMeta, myIndex) {
      const { item, action } = taskMeta;
      const title = (item.getField("title") || item.getField("DOI") || "未知").substring(0, 30);
      const doi = normalizeDoi(item.getField("DOI"));
      const pubDelay = getPublisherDelay(identifyPublisher(doi), baseDelay);
      const firstLane = taskMeta.siOnly ? "si" : "main";
      let current = null;
      let started = false;
      function releaseLane() {
        if (!current) return;
        const previous = current;
        current = null;
        changeUsage(previous, -1);
        // Keep the publisher delay on the original slot, not on the next stage.
        void lanes[previous].release(previous === "main" ? jitterDelay(pubDelay) : 0);
      }
      async function enterLane(next) {
        if (stopped()) return false;
        if (current === next) return true;
        if (current) {
          releaseLane();
          options.onStage?.(item, waiting[next]);
        }
        await lanes[next].acquire();
        current = next;
        changeUsage(next, 1);
        if (started && next === "main" && !stopped()) options.onStage?.(item, "正在处理正文");
        return !stopped();
      }

      try {
        if (!await enterLane(firstLane)) return;
        started = true;
        let attempt = 0;
        let result = null;

        if (onItemStart) {
          try {
            onItemStart({ item, action, index: myIndex, total: tasks.length, siOnly: taskMeta.siOnly });
          } catch (e) {}
        }

        while (attempt <= retry) {
          if (signal && (signal.aborted || signal.skipPending)) break;
          tracker.update(
            `[${completedCount + 1}/${tasks.length}] ${title}...`,
            Math.round((completedCount / tasks.length) * 100)
          );

          if (attempt && !await enterLane(firstLane)) return;
          try {
            result = await executeTask(item, action, taskMeta, enterLane);
          } catch (e) {
            result = { success: false, item, error: e.message || String(e) };
          }
          if (result) result.action = action;
          if (!result || result.success || attempt >= retry) break;

          // 限流、需人工验证或需要手动下载时不再盲目重试
          if (result.rateLimited || result.needsManualDownload || result.needsVerification) break;

          attempt++;
          debug(`重试 ${attempt}/${retry}: ${title}`);
          const retryWait = jitterDelay(1000 * Math.pow(2, attempt) + pubDelay);
          releaseLane();
          options.onStage?.(item, "等待重试");
          await sleepCancellable(retryWait);
        }

        if (stopped() && !result?.success) return;
        releaseLane();
        if (!result) {
          result = { success: false, item, action, error: "任务已取消" };
        }

        results.push(result);
        completedIndexes.add(myIndex);
        completedCount++;

        if (result.success) {
          successCount++;
        } else if (result.needsVerification) {
          needsVerificationCount++;
        } else {
          failCount++;
          const errMsg = result.error || "未知错误";
          tracker.update(
            `[${completedCount}/${tasks.length}] ${title} ❌ ${errMsg}`,
            Math.round((completedCount / tasks.length) * 100)
          );
          if (!silentProgress) await InstPDF_Utils.sleep(600);
        }

        if (onProgress) {
          try {
            onProgress({
              completed: completedCount,
              total: tasks.length,
              success: successCount,
              failed: failCount,
              skipped: skippedCount,
              needsVerification: needsVerificationCount,
              currentItem: {
                id: item.id,
                key: item.key || "",
                doi: doi || "",
                title
              },
              lastResult: result
            });
          } catch (e) {}
        }

        tracker.update(
          `进度: ${completedCount}/${tasks.length} (成功 ${successCount}, 失败 ${failCount})`,
          Math.round((completedCount / tasks.length) * 100)
        );

      } finally {
        releaseLane();
      }
    }

    // Keep the job alive until all article continuations (including SI) settle.
    await Promise.all(tasks.map(processArticle));

    const skipPending = Boolean(signal && signal.skipPending && !signal.aborted);
    if (skipPending) {
      for (let i = 0; i < tasks.length; i++) {
        if (completedIndexes.has(i)) continue;
        const t = tasks[i];
        skippedItems.push({ item: t.item, action: t.action, skipped: true, reason: "用户跳过待处理项" });
        skippedCount++;
      }
    }

    const elapsed = Date.now() - startTime;
    const duration = formatDuration(elapsed);
    const verificationGroups = buildVerificationGroups(results);
    const cancelled = Boolean(signal && signal.aborted);

    let summary;
    if (cancelled) {
      summary = `⏹️ 已取消：已完成 ${completedCount}/${tasks.length}（成功 ${successCount}，待验证 ${needsVerificationCount}，失败 ${failCount}），耗时 ${duration}`;
    } else if (skipPending) {
      summary = `⏭️ 已跳过待处理项：成功 ${successCount} 篇，待验证 ${needsVerificationCount} 篇，失败 ${failCount} 篇，跳过 ${skippedCount} 篇`;
    } else if (failCount === 0 && needsVerificationCount === 0 && successCount > 0) {
      summary = `🎉 全部完成！成功 ${successCount} 篇${skippedCount > 0 ? `，跳过 ${skippedCount} 篇` : ""}，耗时 ${duration}`;
    } else if (needsVerificationCount > 0) {
      summary = `🔐 批次完成：成功 ${successCount} 篇，${needsVerificationCount} 篇待一键接力验证（${verificationGroups.length} 个站点）${failCount > 0 ? `，失败 ${failCount} 篇` : ""}${skippedCount > 0 ? `，跳过 ${skippedCount} 篇` : ""}，耗时 ${duration}`;
    } else if (failCount > 0 && successCount > 0) {
      summary = `✅ 完成！成功 ${successCount} 篇，失败 ${failCount} 篇${skippedCount > 0 ? `，跳过 ${skippedCount} 篇` : ""}，耗时 ${duration}`;
    } else if (successCount === 0 && failCount > 0) {
      summary = `😢 全部失败 ${failCount} 篇，耗时 ${duration}`;
    } else {
      summary = `⏭️ 全部跳过（${skippedCount} 篇已有附件）`;
    }

    const failedItems = results.filter((r) => !r.success && !r.needsVerification);
    if (failedItems.length > 0) {
      const failDetails = failedItems
        .slice(0, 3)
        .map((r) => {
          const t = (r.item?.getField("title") || r.item?.getField("DOI") || "未知").substring(0, 22);
          return `· ${t}: ${r.error || "失败"}`;
        })
        .join("\n");
      summary += "\n失败详情:\n" + failDetails;
      if (failedItems.length > 3) {
        summary += `\n...还有 ${failedItems.length - 3} 篇`;
      }
    }
    if (supplementarySettings.enabled) {
      const siTotals = { downloaded: 0, oversize: 0, skipped: 0, error: 0 };
      let siPapers = 0;
      for (const r of results) {
        if (!r || !r.siSummary) continue;
        siPapers++;
        siTotals.downloaded += Number(r.siSummary.downloaded) || 0;
        siTotals.oversize += Number(r.siSummary.oversize) || 0;
        siTotals.skipped += Number(r.siSummary.skipped) || 0;
        siTotals.error += Number(r.siSummary.error) || 0;
      }
      if (siPapers > 0) {
        summary += `\n补充材料：已下载 ${siTotals.downloaded}，超限 ${siTotals.oversize}，跳过 ${siTotals.skipped}，错误 ${siTotals.error}`;
      }
    }

    tracker.done(summary, 10000);
    InstPDF_Utils.log(summary);

    return {
      success: successCount,
      failed: failCount,
      skipped: skippedCount,
      needsVerificationCount,
      cancelled,
      skipPending,
      verificationGroups,
      summary,
      results,
      skippedItems
    };
  }

  // ===== 对外批处理与菜单入口 =====
  async function batchDownload(items, options = {}) {
    return runBatch(items, options.mode || "pdf", options);
  }

  async function batchDownloadXml(items, options = {}) {
    return runBatch(items, "xml", options);
  }

  async function batchDownloadXmlToMd(items, options = {}) {
    return runBatch(items, "xmlmd", options);
  }

  async function downloadCollection(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "机构批量下载", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }

    const recursive = Boolean(options.recursive);
    const items = InstPDF_Utils.getCollectionItems(collection, recursive);

    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "机构批量下载", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }

    return runBatch(items, "auto", options);
  }

  async function downloadSelected(options = {}) {
    const items = InstPDF_Utils.getRegularItems(options.items);
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "机构批量下载", "请先选择文献条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }

    return runBatch(items, "auto", options);
  }

  async function downloadSelectedXml(options = {}) {
    const items = InstPDF_Utils.getRegularItems(options.items);
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "请先选择文献条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }
    return runBatch(items, "xml", options);
  }

  async function downloadCollectionXml(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }
    const items = InstPDF_Utils.getCollectionItems(collection, Boolean(options.recursive));
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }
    return runBatch(items, "xml", options);
  }

  async function downloadSelectedXmlToMd(options = {}) {
    const items = InstPDF_Utils.getRegularItems(options.items);
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "请先选择文献条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }
    return runBatch(items, "xmlmd", options);
  }

  async function downloadCollectionXmlToMd(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }
    const items = InstPDF_Utils.getCollectionItems(collection, Boolean(options.recursive));
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }
    return runBatch(items, "xmlmd", options);
  }

  return {
    downloadSingle,
    batchDownload,
    batchDownloadXml,
    batchDownloadXmlToMd,
    downloadCollection,
    downloadSelected,
    downloadElsevierXmlSingle,
    downloadElsevierXmlToMdSingle,
    downloadSelectedXml,
    downloadCollectionXml,
    downloadSelectedXmlToMd,
    downloadCollectionXmlToMd,
    runBatch,
    verifyHostAndDownloadItem,
    resolveItemAction,
    getVerifiedViewerHosts: () => Array.from(_batchVerifiedViewerHosts),
    resetViewerSessionState: () => {
      _batchVerifiedViewerHosts = new Set();
      _batchCancelledViewerHosts = new Set();
    },
    resolvePdfUrl,
    identifyPublisher,
    normalizeDoi,
    sanitizeFilename,
    applyRenameTemplate,
    cleanJatsAbstract,
    applyMetadata,
    buildRscCandidateUrls,
    getDiscoveredPublishers,
    clearDiscoveredPublishers,
    getDiscoveredPublishersCount,
    learnPublisherPattern,
    initPlainUAHosts,
    abortActiveViewers,
    isChallengePageHtml,
    extractElsevierPdfEidsFromXml,
    readElsevierSiInventory,
    extractPdfUrlFromHtml,
    isPlausiblePdfUrl,
    isRateLimitError,
    DEFAULT_PUBLISHERS
  };
})();
