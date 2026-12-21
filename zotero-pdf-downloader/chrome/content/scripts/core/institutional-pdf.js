"use strict";
var InstPDF_Core = (() => {
  const LOG_PREFIX = "[InstPDF] ";
  const DEFAULT_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const DEFAULT_RENAME_TEMPLATE = "{year}-{volume}-{issue}-{pages}-{title}";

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
    }
  };

  function debug(msg) {
    InstPDF_Utils.debug(LOG_PREFIX + msg);
  }

  function getUserAgent() {
    return InstPDF_Prefs.getString("userAgent", DEFAULT_USER_AGENT) || DEFAULT_USER_AGENT;
  }

  // ===== 反封禁 / 限速防护 =====
  let _consecutiveFailures = 0;
  let _cooldownUntil = 0;

  function jitterDelay(baseDelay) {
    const jitter = 0.3 + Math.random() * 0.7; // 30% ~ 100% 额外随机延迟
    return Math.round(baseDelay * jitter);
  }

  function isRateLimitError(error) {
    if (!error) return false;
    const msg = String(error.message || error);
    return (
      msg.includes("429") ||
      msg.includes("403") ||
      msg.includes("Forbidden") ||
      msg.includes("Too Many Requests")
    );
  }

  function getPublisherDelay(publisher, baseDelay) {
    if (!publisher) return baseDelay;
    const multiplier = { slow: 2.5, normal: 1.0, fast: 0.6 };
    return Math.round(baseDelay * (multiplier[publisher.rate] || 1.0));
  }

  function enterCooldown(seconds) {
    _cooldownUntil = Date.now() + seconds * 1000;
    debug(`进入冷却期 ${seconds}s，暂停下载`);
  }

  async function waitCooldown() {
    const now = Date.now();
    if (now < _cooldownUntil) {
      const waitMs = _cooldownUntil - now;
      debug(`冷却中，等待 ${Math.round(waitMs / 1000)}s`);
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

  // ===== 解析文章页 HTML，提取 PDF URL =====
  async function parsePdfUrlFromPage(url) {
    try {
      const resp = await Zotero.HTTP.request("GET", url, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text",
        headers: {
          "Accept": "text/html,application/xhtml+xml",
          "User-Agent": getUserAgent()
        }
      });
      if (resp.status !== 200) return null;

      const html = resp.responseText || "";
      const finalUrl = resp.responseURL || url;
      const baseUrl = finalUrl.match(/https?:\/\/[^\/]+/)?.[0] || "";

      // 规则1: citation_pdf_url meta 标签
      let m =
        html.match(/<meta[^>]*name=["']citation_pdf_url["'][^>]*content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']citation_pdf_url["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则2: Wiley pdfdirect
      m = html.match(/href\s*=\s*["']([^"']*\/doi\/pdfdirect\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则3: Wiley pdf
      m = html.match(/href\s*=\s*["']([^"']*\/doi\/pdf\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则4: data-pdf-url (Wiley / ScienceDirect)
      m = html.match(/data-pdf-url\s*=\s*["']([^"']+)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则5: download?filename (Elsevier, TandF)
      m = html.match(/href\s*=\s*["']([^"']*download\?filename[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则6: PDF 直链
      m = html.match(/href\s*=\s*["'](https?:\/\/[^"']+\.pdf[^"']*)["']/i);
      if (m) return m[1];

      // 规则7: Elsevier PII
      const piiMatch =
        html.match(/\/article\/pii\/([A-Z0-9]+)/i) ||
        html.match(/pii["']?\s*[:=]\s*["']?([A-Z0-9]+)/i);
      if (piiMatch) {
        const pii = piiMatch[1];
        return `https://www.sciencedirect.com/science/article/pii/${pii}`;
      }

      // 规则8: 任何包含 /pdf/ 的链接
      m = html.match(/href\s*=\s*["']([^"']*\/pdf\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则9: 任何包含 download 且 .pdf/.zip 的链接
      m = html.match(/href\s*=\s*["']([^"']*download[^"']*\.(?:pdf|zip)[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则10: 任何包含 articlepdf 的链接 (RSC, PNAS)
      m = html.match(/href\s*=\s*["']([^"']*articlepdf[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则11: pdfft 链接 (ScienceDirect PDF 下载)
      m = html.match(/href\s*=\s*["']([^"']*\/pdfft[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则12: download-pdf 类链接
      m =
        html.match(/class\s*=\s*["'][^"']*download-pdf[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i) ||
        html.match(/href\s*=\s*["']([^"']+)["'][^>]*class\s*=\s*["'][^"']*download-pdf[^"']*["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则13: 任何包含 .pdf 且包含 download 的链接
      m = html.match(/href\s*=\s*["']([^"']*download[^"']*\.pdf[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      return null;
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

  // ===== 验证直链是否可用 =====
  async function verifyPdfUrl(url) {
    if (!url) return null;
    try {
      const head = await Zotero.HTTP.request("HEAD", url, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        headers: {
          "User-Agent": getUserAgent(),
          "Accept": "application/pdf,*/*"
        }
      });
      if (head.status === 200) {
        const ct = (head.getResponseHeader("content-type") || "").toLowerCase();
        if (ct.includes("pdf") || ct.includes("octet-stream")) {
          return url;
        }
        if (/\.pdf(\?|$)/i.test(url)) {
          debug(`HEAD 200 但 Content-Type=${ct}，URL 以 .pdf 结尾，放行让 GET 验证: ${url}`);
          return url;
        }
      }
      // 某些出版商拒绝 HEAD 但 GET 可以正常下载 (Nature/ACS 等)
      if (head.status === 403 || head.status === 405) {
        debug(`HEAD ${head.status}，放行让 GET 下载: ${url}`);
        return url;
      }
    } catch (e) {}
    return null;
  }

  // ===== 未知 DOI 通用解析与缓存 =====
  function getDiscoveredPublishers() {
    try {
      const json = InstPDF_Prefs.getString("discoveredPublishers", "{}");
      if (json) {
        const parsed = JSON.parse(json);
        if (parsed && typeof parsed === "object") return parsed;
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
          "Accept": "text/html,application/xhtml+xml",
          "User-Agent": getUserAgent()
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

      if (pdfUrl.includes(doi) || pdfUrl.includes(encodeURIComponent(doi))) {
        const pattern = pdfUrl
          .replace(doi, "{doi}")
          .replace(encodeURIComponent(doi), "{doi}");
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
        discovered[prefix] = {
          mode: "parse",
          name: domain.split(".")[0] || prefix,
          domain,
          articleUrlPattern: (articleUrl || `https://doi.org/${doi}`).replace(doi, "{doi}"),
          source: "auto",
          discoveredAt: new Date().toISOString()
        };
        debug(`学习到 parse 模式: ${prefix} -> ${domain}`);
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

    const pdfUrl = await parsePdfUrlFromPage(articleUrl);
    if (!pdfUrl) {
      return { success: false, error: "通用解析：未找到 PDF 链接" };
    }

    const verified = await verifyPdfUrl(pdfUrl);
    const chosenUrl = verified || pdfUrl;
    learnPublisherPattern(doi, articleUrl, chosenUrl);
    return {
      success: true,
      url: chosenUrl,
      source: "通用解析",
      articleUrl,
      needsReferer: !verified
    };
  }

  function getDiscoveredPublisherConfig(prefix) {
    const discovered = getDiscoveredPublishers();
    const cfg = discovered[prefix];
    if (!cfg) return null;

    if (cfg.mode === "direct" && cfg.pdfUrlPattern) {
      return {
        name: cfg.name || prefix,
        mode: "direct",
        rate: "normal",
        pdfUrl: (doi) => cfg.pdfUrlPattern.replace("{doi}", doi)
      };
    }
    if (cfg.mode === "parse" && cfg.articleUrlPattern) {
      return {
        name: cfg.name || prefix,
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
      const pdfUrl = await parsePdfUrlFromPage(articleUrl);
      if (pdfUrl) {
        const verified = await verifyPdfUrl(pdfUrl);
        if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
        return { success: true, url: pdfUrl, source: publisher.name, articleUrl, needsReferer: true };
      }
      return { success: false, error: "无法从出版商页面获取 PDF 链接", source: publisher.name };
    }

    // 模式1: 直接构造 URL + 验证
    if (publisher.mode === "direct" && publisher.pdfUrl) {
      if (publisher.name === "RSC") {
        const candidates = buildRscCandidateUrls(doi);
        for (const testUrl of candidates) {
          const v = await verifyPdfUrl(testUrl);
          if (v) return { success: true, url: v, source: publisher.name };
        }
        // RSC 直链失败时回退到 doi.org 页面解析
        const articleUrl = `https://doi.org/${doi}`;
        const parsed = await parsePdfUrlFromPage(articleUrl);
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
      urlsToTry.push(`https://doi.org/${doi}`);

      for (const articleUrl of urlsToTry) {
        const pdfUrl = await parsePdfUrlFromPage(articleUrl);
        if (pdfUrl) {
          const verified = await verifyPdfUrl(pdfUrl);
          if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
          const secondParse = await parsePdfUrlFromPage(pdfUrl);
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
          "User-Agent": "Tsking-PDF-Download/1.1.0 (Zotero Plugin; https://github.com/shixtang/Tsking-zotero-pdf-download)"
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

  async function finalizeImportedPdfAttachment(item, doi, attachment, sourceLabel) {
    await fetchAndApplyMetadata(item);
    const { renameEnabled, safeFileName } = buildPdfFilename(item, doi);

    if (renameEnabled && attachment) {
      await renameSingleAttachment(attachment, safeFileName);
    }

    const storedPath = await InstPDF_Utils.getAttachmentFilePath(attachment);
    if (storedPath) {
      await saveToExternalDir(storedPath, "pdf", safeFileName);
    }

    return { success: true, item, source: sourceLabel, attachmentId: attachment?.id };
  }

  // ===== Elsevier 完整 PDF 下载（OA/授权 API → Zotero 站内 ScienceDirect 直下 → Zotero 原生查找，绝不跳转外部浏览器） =====
  async function downloadElsevierViaAPI(item, doi) {
    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "").trim();
    const articleInfo = await fetchElsevierArticleInfo(item, doi);
    const tmpPath = makeUniqueTempPath(`elsevier-${doi || item.id}`, ".pdf");

    try {
      // 1. 若配置了 API Key，先尝试 Elsevier API PDF（对 OA 或已开通 TDM-PDF 的机构极快）
      if (apiKey) {
        try {
          debug(`尝试 Elsevier API PDF: ${doi}`);
          const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=application/pdf`;
          const resp = await Zotero.HTTP.request("GET", apiUrl, {
            headers: getElsevierHeaders("application/pdf"),
            timeout: InstPDF_Prefs.getInt("timeout", 30000),
            responseType: "arraybuffer"
          });
          debug(`Elsevier API PDF 响应状态: ${resp.status}`);

          if (resp.status === 429 || resp.status === 403) {
            throw new Error(`HTTP ${resp.status}`);
          }
          if (resp.status === 200 && resp.response && resp.response.byteLength >= 1024) {
            await InstPDF_Utils.writeBinaryFile(tmpPath, resp.response);
            if (await InstPDF_Utils.isPdfFile(tmpPath)) {
              const sizeKB = (await InstPDF_Utils.getFileSize(tmpPath)) / 1024;
              const pageCount = await InstPDF_Utils.estimatePdfPageCount(tmpPath);
              debug(`Elsevier API PDF: ${sizeKB.toFixed(1)} KB, 估算页数=${pageCount}, OA=${articleInfo.isOpenAccess}`);

              // 仅在确认为完整 PDF（OA、>=300KB 或多页）时采纳；否则丢弃 1 页预览版并转入站内机构直下
              if (articleInfo.isOpenAccess || sizeKB >= 300 || pageCount >= 2) {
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
                debug(`Elsevier API 完整 PDF 下载成功: ${doi}`);
                return { success: true, item, source: "Elsevier API", attachmentId: attachment?.id };
              }

              debug("Elsevier API 仅返回 1 页预览版，丢弃并自动切换 Zotero 站内 ScienceDirect 完整 PDF 下载");
              await InstPDF_Utils.removeFileQuietly(tmpPath);
            } else {
              await InstPDF_Utils.removeFileQuietly(tmpPath);
            }
          }
        } catch (e) {
          debug(`Elsevier API PDF 尝试未成功: ${e.message || e}`);
          await InstPDF_Utils.removeFileQuietly(tmpPath);
          if (isRateLimitError(e)) {
            _consecutiveFailures++;
            const cooldownSeconds = Math.min(30 * Math.pow(2, _consecutiveFailures - 1), 300);
            enterCooldown(cooldownSeconds);
            return {
              success: false,
              item,
              error: `Elsevier API 被限流 (${e.message || e})，冷却 ${cooldownSeconds}s`,
              source: "Elsevier API",
              rateLimited: true
            };
          }
        }
      }

      // 2. Zotero 10+ 原生站内 BrowserRequest / downloadFile 直下 ScienceDirect 完整 PDF（利用机构版权 IP，不跳外部浏览器）
      if (articleInfo.pii) {
        const sdArticleUrl = articleInfo.scidirUrl || `https://www.sciencedirect.com/science/article/pii/${articleInfo.pii}`;
        const sdPdfUrl = `https://www.sciencedirect.com/science/article/pii/${articleInfo.pii}/pdfft?isDTMRedir=true&download=true`;
        debug(`尝试 Zotero 站内下载 ScienceDirect 完整 PDF: ${sdPdfUrl}`);

        let sdDownloaded = false;
        if (typeof Zotero !== "undefined" && Zotero.BrowserRequest && typeof Zotero.BrowserRequest.downloadPDF === "function") {
          try {
            await Zotero.BrowserRequest.downloadPDF(sdPdfUrl, tmpPath, { shouldDisplayCaptcha: true });
            sdDownloaded = await InstPDF_Utils.isPdfFile(tmpPath);
          } catch (e) {
            debug(`Zotero.BrowserRequest.downloadPDF 失败: ${e.message || e}`);
            await InstPDF_Utils.removeFileQuietly(tmpPath);
          }
        } else if (typeof Zotero !== "undefined" && Zotero.Attachments && typeof Zotero.Attachments.downloadFile === "function") {
          try {
            await Zotero.Attachments.downloadFile(sdPdfUrl, tmpPath, {
              enforceFileType: true,
              shouldDisplayCaptcha: true,
              referrer: sdArticleUrl
            });
            sdDownloaded = await InstPDF_Utils.isPdfFile(tmpPath);
          } catch (e) {
            debug(`Zotero.Attachments.downloadFile 失败: ${e.message || e}`);
            await InstPDF_Utils.removeFileQuietly(tmpPath);
          }
        }

        if (sdDownloaded) {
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
          debug(`ScienceDirect 站内完整 PDF 下载成功: ${doi}`);
          return { success: true, item, source: "ScienceDirect (Zotero 站内)", attachmentId: attachment?.id };
        }
      }

      // 3. 回退到 Zotero 7–10 原生「查找可用文件/PDF」（使用内置 ScienceDirect 翻译器 + 机构 IP + 站内验证码窗）
      const nativeFinder =
        typeof Zotero !== "undefined" && Zotero.Attachments
          ? Zotero.Attachments.addAvailableFile || Zotero.Attachments.addAvailablePDF
          : null;
      if (typeof nativeFinder === "function") {
        try {
          debug(`尝试 Zotero 内置查找可用 PDF: ${doi}`);
          const nativeAtt = await nativeFinder.call(Zotero.Attachments, item);
          if (nativeAtt && nativeAtt.attachmentContentType === "application/pdf") {
            debug(`Zotero 内置查找 PDF 成功: ${doi}`);
            return await finalizeImportedPdfAttachment(item, doi, nativeAtt, "ScienceDirect (Zotero 内置查找)");
          }
        } catch (e) {
          debug(`Zotero 内置查找 PDF 失败: ${e.message || e}`);
        }
      }

      return null;
    } finally {
      await InstPDF_Utils.removeFileQuietly(tmpPath);
    }
  }

  // ===== 用 Zotero.HTTP.download / request 下载（可带 referer + 完整 headers） =====
  async function downloadWithReferer(url, tmpPath, referer) {
    const headers = {
      "Accept": "application/pdf,*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": getUserAgent()
    };
    if (referer) headers.Referer = referer;

    // 尝试1: Zotero.HTTP.download（nsIChannel，cookie 处理更可靠）
    try {
      await Zotero.HTTP.download(url, tmpPath, {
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

  // ===== 单条 PDF 下载 =====
  async function downloadSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    const publisher = identifyPublisher(doi);

    await waitCooldown();

    // 优先使用 Elsevier API PDF
    if (publisher?.name === "Elsevier") {
      const apiResult = await downloadElsevierViaAPI(item, doi);
      if (apiResult) {
        if (apiResult.success) _consecutiveFailures = 0;
        if (apiResult.success || apiResult.needsManualDownload || apiResult.rateLimited) {
          return apiResult;
        }
      }
      debug("Elsevier API PDF 未成功，尝试文章页解析");
    }

    let resolved = await resolvePdfUrl(item);

    // 通用解析失败：询问用户手动输入 PDF 链接
    if (!resolved.success && resolved.error && resolved.error.includes("通用解析")) {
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
    }

    if (!resolved.success) {
      return { success: false, item, error: resolved.error, source: resolved.source };
    }

    const tmpPath = makeUniqueTempPath(doi || `item-${item.id}`, ".pdf");

    try {
      debug(`下载 ${resolved.source}: ${resolved.url}`);

      const userAgent = getUserAgent();
      const firstHeaders = {
        "User-Agent": userAgent,
        "Accept": "application/pdf,*/*"
      };
      if (resolved.needsReferer && resolved.articleUrl) {
        firstHeaders.Referer = resolved.articleUrl;
      }

      // 第一次尝试: 直接下载
      await Zotero.HTTP.download(resolved.url, tmpPath, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        headers: firstHeaders
      });

      let validPdf = await InstPDF_Utils.isPdfFile(tmpPath);

      // 验证是否是真正的 PDF；否则尝试带 Referer 重试
      if (!validPdf) {
        debug("首次下载的文件不是有效 PDF，尝试带 Referer 重新下载");
        await InstPDF_Utils.removeFileQuietly(tmpPath);

        const referer =
          resolved.articleUrl ||
          (publisher?.articleUrl ? publisher.articleUrl(doi) : null) ||
          (doi ? `https://doi.org/${doi}` : null);

        if (referer) {
          try {
            await downloadWithReferer(resolved.url, tmpPath, referer);
            validPdf = await InstPDF_Utils.isPdfFile(tmpPath);
            if (!validPdf) {
              return {
                success: false,
                item,
                error: "下载到的文件不是 PDF（可能需要机构登录/订阅）",
                source: resolved.source
              };
            }
            debug("Referer 重试成功");
          } catch (e) {
            if (isRateLimitError(e)) throw e;
            return {
              success: false,
              item,
              error: "下载失败: " + (e.message || e),
              source: resolved.source
            };
          }
        } else {
          return { success: false, item, error: "下载到的文件不是 PDF", source: resolved.source };
        }
      }

      // 仅调用一次 CrossRef 元数据补全，用于生成文件名和标题
      await fetchAndApplyMetadata(item);

      const { renameEnabled, safeFileName, attachmentTitle } = buildPdfFilename(item, doi);

      // 保存到外部输出目录（已净化文件名）
      await saveToExternalDir(tmpPath, "pdf", safeFileName);

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpPath,
        parentItemID: item.id,
        libraryID: item.libraryID,
        title: attachmentTitle
      });

      // 仅重命名本次新导入的 PDF 附件
      if (renameEnabled && attachment) {
        await renameSingleAttachment(attachment, safeFileName);
      }

      _consecutiveFailures = 0;

      if (attachment) {
        return { success: true, item, source: resolved.source, attachmentId: attachment.id };
      }
      return { success: false, item, error: "导入返回空", source: resolved.source };
    } catch (e) {
      debug(`下载失败: ${e}`);
      const errMsg = e.message || String(e);

      if (isRateLimitError(e)) {
        _consecutiveFailures++;
        const cooldownSeconds = Math.min(30 * Math.pow(2, _consecutiveFailures - 1), 300);
        enterCooldown(cooldownSeconds);
        return {
          success: false,
          item,
          error: `被限流/封禁 (${errMsg})，冷却 ${cooldownSeconds}s`,
          source: resolved.source,
          rateLimited: true
        };
      }

      return { success: false, item, error: errMsg, source: resolved.source };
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

    await waitCooldown();

    const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=text/xml&view=FULL`;
    const tmpPath = makeUniqueTempPath(`xml-${doi}`, ".xml");

    try {
      debug(`下载 XML (view=FULL): ${doi}`);
      const resp = await Zotero.HTTP.request("GET", apiUrl, {
        headers: getElsevierHeaders("text/xml"),
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text"
      });

      if (resp.status === 429 || resp.status === 403) {
        throw new Error(`HTTP ${resp.status}`);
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

      _consecutiveFailures = 0;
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
        _consecutiveFailures++;
        const cooldownSeconds = Math.min(30 * Math.pow(2, _consecutiveFailures - 1), 300);
        enterCooldown(cooldownSeconds);
        return {
          success: false,
          item,
          error: `Elsevier API 被限流 (${errMsg})，冷却 ${cooldownSeconds}s`,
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

  function resolveItemAction(item, batchMode) {
    if (batchMode === "pdf") return "pdf";
    if (isElsevierItem(item)) {
      if (batchMode === "xml" || batchMode === "xmlmd") return batchMode;
      return getElsevierAction(); // "xml" | "xmlmd" | "pdf"
    }
    return "pdf";
  }

  async function itemHasTargetAttachment(item, action) {
    if (action === "xml") return InstPDF_Utils.hasXML(item);
    if (action === "xmlmd") return InstPDF_Utils.hasMarkdown(item);
    return InstPDF_Utils.hasPDF(item);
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
    const concurrency = Math.max(1, Math.min(5, options.concurrency || InstPDF_Prefs.getInt("concurrency", 2)));
    const skipExisting = options.skipExisting !== false && InstPDF_Prefs.getBool("skipExisting", true);
    const retry = Math.max(0, options.retry !== undefined ? options.retry : InstPDF_Prefs.getInt("retry", 1));
    const baseDelay = Math.max(0, InstPDF_Prefs.getInt("delayBetweenRequests", 1500));

    const tasks = [];
    for (const item of items) {
      const action = resolveItemAction(item, batchMode);
      if (skipExisting && (await itemHasTargetAttachment(item, action))) {
        continue;
      }
      tasks.push({ item, action });
    }

    const headline =
      batchMode === "xml"
        ? "机构批量下载 (XML/PDF)"
        : batchMode === "xmlmd"
          ? "机构批量下载 (XML→MD/PDF)"
          : "机构批量下载";

    if (!tasks.length) {
      InstPDF_Utils.showProgressWindow(3000, headline, "所选条目均已有目标附件。");
      return { success: 0, failed: 0, skipped: items.length, results: [] };
    }

    const tracker = InstPDF_Utils.createProgressTracker(headline);
    tracker.update(
      `准备处理 ${tasks.length} 篇文献 (并发 ${concurrency}, 延迟 ${baseDelay}ms, 重试 ${retry})...`,
      0
    );

    const startTime = Date.now();
    const results = [];
    let dispatchIndex = 0;
    let completedCount = 0;
    let successCount = 0;
    let failCount = 0;

    async function executeTask(item, action) {
      if (action === "xml") return downloadElsevierXmlSingle(item);
      if (action === "xmlmd") return downloadElsevierXmlToMdSingle(item);
      return downloadSingle(item);
    }

    async function worker() {
      while (dispatchIndex < tasks.length) {
        const myIndex = dispatchIndex++;
        const { item, action } = tasks[myIndex];
        const title = (item.getField("title") || item.getField("DOI") || "未知").substring(0, 30);
        const doi = normalizeDoi(item.getField("DOI"));
        const publisher = identifyPublisher(doi);

        const pubDelay = getPublisherDelay(publisher, baseDelay);
        const actualDelay = jitterDelay(pubDelay);

        let attempt = 0;
        let result = null;

        while (attempt <= retry) {
          tracker.update(
            `[${completedCount + 1}/${tasks.length}] ${title}...`,
            Math.round((completedCount / tasks.length) * 100)
          );

          result = await executeTask(item, action);
          if (result.success || attempt >= retry) break;

          // 限流或需要手动下载时不再盲目重试
          if (result.rateLimited || result.needsManualDownload) break;

          attempt++;
          debug(`重试 ${attempt}/${retry}: ${title}`);
          const retryWait = jitterDelay(1000 * Math.pow(2, attempt) + pubDelay);
          await InstPDF_Utils.sleep(retryWait);
        }

        results.push(result);
        completedCount++;

        if (result.success) {
          successCount++;
        } else {
          failCount++;
          const errMsg = result.error || "未知错误";
          tracker.update(
            `[${completedCount}/${tasks.length}] ${title} ❌ ${errMsg}`,
            Math.round((completedCount / tasks.length) * 100)
          );
          await InstPDF_Utils.sleep(600);
        }

        tracker.update(
          `进度: ${completedCount}/${tasks.length} (成功 ${successCount}, 失败 ${failCount})`,
          Math.round((completedCount / tasks.length) * 100)
        );

        // 还有待处理任务时再执行随机延迟
        if (dispatchIndex < tasks.length && actualDelay > 0) {
          await InstPDF_Utils.sleep(actualDelay);
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, tasks.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const elapsed = Date.now() - startTime;
    const duration = formatDuration(elapsed);
    const skippedCount = items.length - tasks.length;

    let summary;
    if (failCount === 0 && successCount > 0) {
      summary = `🎉 全部完成！成功 ${successCount} 篇${skippedCount > 0 ? `，跳过 ${skippedCount} 篇` : ""}，耗时 ${duration}`;
    } else if (failCount > 0 && successCount > 0) {
      summary = `✅ 完成！成功 ${successCount} 篇，失败 ${failCount} 篇${skippedCount > 0 ? `，跳过 ${skippedCount} 篇` : ""}，耗时 ${duration}`;
    } else if (successCount === 0 && failCount > 0) {
      summary = `😢 全部失败 ${failCount} 篇，耗时 ${duration}`;
    } else {
      summary = `⏭️ 全部跳过（${skippedCount} 篇已有附件）`;
    }

    const failedItems = results.filter((r) => !r.success);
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

    tracker.done(summary, 10000);
    InstPDF_Utils.log(summary);

    return { success: successCount, failed: failCount, skipped: skippedCount, results };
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
    DEFAULT_PUBLISHERS
  };
})();
