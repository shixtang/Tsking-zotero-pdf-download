"use strict";
var InstPDF_Core = (() => {
  const LOG_PREFIX = "[InstPDF] ";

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
        const id = doi.split("/").pop();
        const yearCode = id.charCodeAt(0);
        const year = 2000 + (yearCode - 97 + 8);
        const journals = ["DT", "JM", "CC", "CE", "NR", "CY", "AN", "OB", "GC", "CS"];
        return `https://pubs.rsc.org/en/content/articlepdf/${year}/${journals[0]}/${id}`;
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

  // ===== 反封禁 / 限速防护 =====
  let _consecutiveFailures = 0;
  let _lastFailureTime = 0;
  let _cooldownUntil = 0;

  function jitterDelay(baseDelay) {
    const jitter = 0.3 + Math.random() * 0.7; // 30% ~ 100% 额外随机延迟
    return Math.round(baseDelay * jitter);
  }

  function isRateLimitError(error) {
    if (!error) return false;
    const msg = String(error.message || error);
    return msg.includes("429") || msg.includes("403") || msg.includes("Forbidden") || msg.includes("Too Many Requests");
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
      await Zotero.Promise.delay(waitMs);
    }
  }

  function getPublisherConfig() {
    try {
      const custom = InstPDF_Prefs.getString("publishers", "");
      if (custom) return { ...DEFAULT_PUBLISHERS, ...JSON.parse(custom) };
    } catch (e) {}
    return DEFAULT_PUBLISHERS;
  }

  function normalizeDoi(doi) {
    if (!doi) return null;
    var s = String(doi).trim();
    // Strip common prefixes
    if (s.indexOf("https://doi.org/") === 0) s = s.substring("https://doi.org/".length);
    else if (s.indexOf("http://doi.org/") === 0) s = s.substring("http://doi.org/".length);
    else if (s.indexOf("doi:") === 0) s = s.substring("doi:".length);
    return s;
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

  // ===== 解析文章页 HTML，提取 PDF URL =====
  async function parsePdfUrlFromPage(url) {
    try {
      const resp = await Zotero.HTTP.request("GET", url, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text"
      });
      if (resp.status !== 200) return null;

      const html = resp.responseText || "";
      const finalUrl = resp.responseURL || url;
      const baseUrl = finalUrl.match(/https?:\/\/[^\/]+/)?.[0] || "";

      // 规则1: citation_pdf_url meta 标签
      let m = html.match(/<meta[^>]*name=["']citation_pdf_url["'][^>]*content=["']([^"']+)["']/i)
        || html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']citation_pdf_url["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则2: Wiley pdfdirect
      m = html.match(/href\s*=\s*["']([^"']*\/doi\/pdfdirect\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则3: Wiley pdf
      m = html.match(/href\s*=\s*["']([^"']*\/doi\/pdf\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则4: data-pdf-url (Wiley)
      m = html.match(/data-pdf-url\s*=\s*["']([^"']+)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则5: download?filename (Elsevier, TandF)
      m = html.match(/href\s*=\s*["']([^"']*download\?filename[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则6: PDF 直链
      m = html.match(/href\s*=\s*["'](https?:\/\/[^"']+\.pdf[^"']*)["']/i);
      if (m) return m[1];

      // 规则7: Elsevier PII
      const piiMatch = html.match(/\/article\/pii\/([A-Z0-9]+)/i)
        || html.match(/pii["']?\s*[:=]\s*["']?([A-Z0-9]+)/i);
      if (piiMatch) {
        const pii = piiMatch[1];
        return `https://www.sciencedirect.com/science/article/pii/${pii}`;
      }

      // 规则8: 任何包含 pdf 的链接 (更宽松的匹配)
      m = html.match(/href\s*=\s*["']([^"']*\/pdf\/[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则9: 任何包含 download 的链接
      m = html.match(/href\s*=\s*["']([^"']*download[^"']*\.(?:pdf|zip)[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则10: 任何包含 articlepdf 的链接 (RSC, PNAS)
      m = html.match(/href\s*=\s*["']([^"']*articlepdf[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则11: data-pdf-url 属性 (ScienceDirect 按钮)
      m = html.match(/data-pdf-url\s*=\s*["']([^"']+)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则12: pdfft 链接 (ScienceDirect PDF 下载)
      m = html.match(/href\s*=\s*["']([^"']*\/pdfft[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则13: download-pdf 类链接
      m = html.match(/class\s*=\s*["'][^"']*download-pdf[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i)
        || html.match(/href\s*=\s*["']([^"']+)["'][^>]*class\s*=\s*["'][^"']*download-pdf[^"']*["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      // 规则14: 任何包含 .pdf 且包含 download 的链接
      m = html.match(/href\s*=\s*["']([^"']*download[^"']*\.pdf[^"']*)["']/i);
      if (m) return resolveUrl(m[1], baseUrl);

      return null;
    } catch (e) {
      debug("解析页面失败: " + e.message);
      return null;
    }
  }

  function resolveUrl(url, base) {
    if (!url) return null;
    if (url.startsWith("http")) return url;
    if (url.startsWith("//")) return "https:" + url;
    if (url.startsWith("/")) return base + url;
    return base + "/" + url;
  }

  // ===== 验证直链是否可用 =====
  async function verifyPdfUrl(url) {
    try {
      const head = await Zotero.HTTP.request("HEAD", url, { timeout: InstPDF_Prefs.getInt("timeout", 30000) });
      if (head.status === 200) {
        const ct = head.getResponseHeader("content-type") || "";
        if (ct.includes("pdf") || ct.includes("octet-stream")) {
          return url;
        }
        // HEAD 200 但 Content-Type 是 html — 可能是出版商的重定向/登录中间页
        // 如果 URL 以 .pdf 结尾，也放行让 GET 去实际下载验证
        if (url.endsWith(".pdf")) {
          debug(`HEAD 200 但 Content-Type=${ct}，URL以.pdf结尾，放行让 GET 下载: ${url}`);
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

  // ===== 未知 DOI 通用解析 =====

  function getDiscoveredPublishers() {
    try {
      const json = InstPDF_Prefs.getString("discoveredPublishers", "");
      if (json) return JSON.parse(json);
    } catch (e) {}
    return {};
  }

  function saveDiscoveredPublishers(data) {
    try {
      InstPDF_Prefs.setString("discoveredPublishers", JSON.stringify(data));
    } catch (e) {
      debug("保存发现的出版商失败: " + e.message);
    }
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
      debug(`DOI 解析失败: ${e.message}`);
    }
    return null;
  }

  function learnPublisherPattern(doi, articleUrl, pdfUrl) {
    const prefix = getDoiPrefix(doi);
    if (!prefix) return;

    try {
      const domain = articleUrl.match(/https?:\/\/([^\/]+)/)?.[1] || "";
      const discovered = getDiscoveredPublishers();

      if (pdfUrl.includes(doi) || pdfUrl.includes(doi.replace(/\//g, "%2F"))) {
        // direct 模式：URL 中包含 DOI，可以构造模式
        const pattern = pdfUrl.replace(doi, "{doi}").replace(encodeURIComponent(doi), "{doi}");
        discovered[prefix] = {
          mode: "direct",
          name: domain.split(".")[0] || prefix,
          pdfUrlPattern: pattern,
          domain: domain,
          source: "auto",
          discoveredAt: new Date().toISOString()
        };
        debug(`学习到 direct 模式: ${prefix} -> ${pattern}`);
      } else {
        // parse 模式：记录域名，下次解析页面
        discovered[prefix] = {
          mode: "parse",
          name: domain.split(".")[0] || prefix,
          domain: domain,
          articleUrlPattern: articleUrl.replace(doi, "{doi}"),
          source: "auto",
          discoveredAt: new Date().toISOString()
        };
        debug(`学习到 parse 模式: ${prefix} -> ${domain}`);
      }

      saveDiscoveredPublishers(discovered);
    } catch (e) {
      debug(`学习出版商模式失败: ${e.message}`);
    }
  }

  async function resolveUnknownPublisherPdfUrl(item, doi) {
    const genericEnabled = InstPDF_Prefs.getBool("genericResolver", true);
    if (!genericEnabled) {
      return { success: false, error: "未知出版商（通用解析已关闭）" };
    }

    debug(`尝试通用解析: ${doi}`);

    // 1. DOI -> 文章页
    const articleUrl = await resolveDoiToArticleUrl(doi);
    if (!articleUrl) {
      return { success: false, error: "DOI 解析失败" };
    }

    // 2. 从文章页提取 PDF URL
    const pdfUrl = await parsePdfUrlFromPage(articleUrl);
    if (!pdfUrl) {
      return { success: false, error: "通用解析：未找到 PDF 链接" };
    }

    // 3. 验证
    const verified = await verifyPdfUrl(pdfUrl);
    if (verified) {
      learnPublisherPattern(doi, articleUrl, pdfUrl);
      return { success: true, url: verified, source: "通用解析", articleUrl, needsReferer: true };
    }

    // 验证失败但解析出了URL，也放行让下载时尝试 referer
    learnPublisherPattern(doi, articleUrl, pdfUrl);
    return { success: true, url: pdfUrl, source: "通用解析", articleUrl, needsReferer: true };
  }

  function getDiscoveredPublisherConfig(prefix) {
    const discovered = getDiscoveredPublishers();
    const cfg = discovered[prefix];
    if (!cfg) return null;

    if (cfg.mode === "direct" && cfg.pdfUrlPattern) {
      return {
        name: cfg.name,
        mode: "direct",
        pdfUrl: (doi) => cfg.pdfUrlPattern.replace("{doi}", doi)
      };
    }
    if (cfg.mode === "parse" && cfg.articleUrlPattern) {
      return {
        name: cfg.name,
        mode: "parse",
        articleUrl: (doi) => cfg.articleUrlPattern.replace("{doi}", doi)
      };
    }
    return null;
  }

  async function promptUserForPdfUrl(item) {
    try {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const doi = item.getField("DOI") || "";
      const title = (item.getField("title") || doi).substring(0, 40);

      const input = { value: "" };
      const result = Services.prompt.prompt(
        win,
        "手动输入 PDF 链接",
        `无法自动解析《${title}》...\n\n请打开文章页面，右键"下载 PDF"复制链接地址，粘贴到下方：`,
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
      debug(`弹窗失败: ${e.message}`);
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

    // 模式0: API 优先 (Elsevier)
    if (publisher.mode === "api") {
      const apiUrl = await resolveElsevierApiUrl(doi);
      if (apiUrl) return { success: true, url: apiUrl, source: publisher.name + " API" };
      // API 失败（预览版/无权限），fallback 到 parse 模式
      debug(`${publisher.name} API 失败，fallback 到文章页解析`);
      const articleUrl = `https://doi.org/${doi}`;
      const pdfUrl = await parsePdfUrlFromPage(articleUrl);
      if (pdfUrl) {
        const verified = await verifyPdfUrl(pdfUrl);
        if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
        return { success: true, url: pdfUrl, source: publisher.name, articleUrl, needsReferer: true };
      }
    }

    // 模式1: 直接构造 URL + 验证
    if (publisher.mode === "direct" && publisher.pdfUrl) {
      const url = publisher.pdfUrl(doi);
      const verified = await verifyPdfUrl(url);
      if (verified) return { success: true, url: verified, source: publisher.name };

      // RSC 特殊处理：尝试多个期刊代码
      if (publisher.name === "RSC") {
        const id = doi.split("/").pop();
        const yearCode = id.charCodeAt(0);
        const year = 2000 + (yearCode - 97 + 8);
        const journals = ["DT", "JM", "CC", "CE", "NR", "CY", "AN", "OB", "GC", "CS", "TA"];
        for (const journal of journals) {
          const testUrl = `https://pubs.rsc.org/en/content/articlepdf/${year}/${journal}/${id}`;
          const v = await verifyPdfUrl(testUrl);
          if (v) return { success: true, url: v, source: publisher.name };
        }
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
          // 解析出的可能是文章页，需要再解析一次
          const verified = await verifyPdfUrl(pdfUrl);
          if (verified) return { success: true, url: verified, source: publisher.name, articleUrl };
          // 如果验证失败，可能还需要再次解析
          const secondParse = await parsePdfUrlFromPage(pdfUrl);
          if (secondParse) {
            const v2 = await verifyPdfUrl(secondParse);
            if (v2) return { success: true, url: v2, source: publisher.name, articleUrl };
          }
          // 验证失败但解析出了URL，带上 articleUrl 让下载时尝试用 referer
          return { success: true, url: pdfUrl, source: publisher.name, articleUrl, needsReferer: true };
        }
        debug(`${publisher.name} 文章页失败: ${articleUrl}`);
      }
    }

    // 模式3: 解析失败后尝试已知直链 (Wiley, TandF fallback)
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

    return { success: false, error: "无法获取PDF链接", source: publisher.name };
  }

  // ===== CrossRef 元数据获取 =====
  async function fetchCrossRefMetadata(doi) {
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    try {
      const resp = await InstPDF_Utils.fetchWithTimeout(url, {}, 15000);
      if (!resp.ok) {
        debug(`CrossRef HTTP ${resp.status}: ${doi}`);
        return null;
      }
      const data = await resp.json();
      return data.message || null;
    } catch (e) {
      debug(`CrossRef 请求失败: ${e.message}`);
      return null;
    }
  }

  // ===== 应用元数据到条目 =====
  async function applyMetadata(item, data) {
    let changed = false;

    if (data.title && data.title.length > 0 && data.title[0]) {
      item.setField("title", data.title[0]);
      changed = true;
    }

    if (data.author && data.author.length > 0) {
      const creators = data.author.map(a => ({
        firstName: a.given || "",
        lastName: a.family || a.name || "",
        creatorType: "author"
      })).filter(c => c.lastName);
      if (creators.length > 0) {
        item.setCreators(creators);
        changed = true;
      }
    }

    const year = data["published-print"]?.["date-parts"]?.[0]?.[0]
                || data["published-online"]?.["date-parts"]?.[0]?.[0]
                || data["published"]?.["date-parts"]?.[0]?.[0];
    if (year) {
      item.setField("date", String(year));
      changed = true;
    }

    if (data["container-title"] && data["container-title"].length > 0 && data["container-title"][0]) {
      item.setField("publicationTitle", data["container-title"][0]);
      changed = true;
    }

    if (data.abstract) {
      item.setField("abstractNote", data.abstract);
      changed = true;
    }

    if (changed) {
      await item.saveTx();
    }
  }

  // ===== 获取元数据并应用到条目（同步返回数据） =====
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
        debug(`元数据获取成功: ${doi}`);
      } else {
        debug(`CrossRef 未返回元数据: ${doi}`);
      }
      return data;
    } catch (e) {
      debug("元数据获取失败: " + e.message);
      return null;
    }
  }

  // ===== 异步获取元数据（后续清理用） =====
  async function fetchMetadataAsync(item) {
    await fetchAndApplyMetadata(item);
  }

  // ===== PDF 附件重命名 =====
  async function renamePdfAttachment(item, doi) {
    if (!doi) return;
    try {
      const renameEnabled = InstPDF_Prefs.getBool("renamePdf", true);
      if (!renameEnabled) return;

      const template = InstPDF_Prefs.getString("renamePdfTemplate", "{year}-{volume}-{issue}-{pages}-{title}");
      const attachments = item.getAttachments();
      for (const id of attachments) {
        const att = Zotero.Items.get(id);
        if (att && att.attachmentContentType === "application/pdf") {
          // 应用模板重命名
          const fileName = applyRenameTemplate(item, doi, template);
          const safeName = sanitizeFilename(fileName) + ".pdf";
          const displayTitle = safeName;

          if (typeof att.renameAttachmentFile === "function") {
            await att.renameAttachmentFile(safeName);
          } else {
            att.attachmentFilename = safeName;
          }

          att.setField("title", displayTitle);
          await att.saveTx();
          debug(`PDF 重命名成功: ${safeName}`);
        }
      }
    } catch (e) {
      debug(`PDF 重命名失败: ${e.message}`);
    }
  }

  function applyRenameTemplate(item, doi, template) {
    // 获取各字段
    const year = item.getField("date") || "";
    const matchYear = String(year).match(/\d{4}/);
    const safeYear = matchYear ? matchYear[0] : "";

    const volume = item.getField("volume") || "";
    const issue = item.getField("issue") || "";
    const pages = item.getField("pages") || "";
    const title = item.getField("title") || doi;
    const shortTitle = String(title);

    // 作者名（第一个作者姓氏）
    let authors = "";
    try {
      const creators = item.getCreators();
      if (creators && creators.length > 0) {
        const first = creators[0];
        authors = first.lastName || "";
      }
    } catch (e) {}

    // DOI 简化（去掉 10. 前缀）
    const doiShort = doi.replace(/^10\.\d+\//, "");

    let result = template;
    result = result.replace(/\{year\}/g, safeYear);
    result = result.replace(/\{volume\}/g, volume);
    result = result.replace(/\{issue\}/g, issue);
    result = result.replace(/\{pages\}/g, pages);
    result = result.replace(/\{title\}/g, shortTitle);
    result = result.replace(/\{doi\}/g, doiShort);
    result = result.replace(/\{authors\}/g, authors);

    return result;
  }

  function sanitizeFilename(name) {
    // 去除 Windows 不允许的字符
    return name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  }

  // ===== 保存到外部输出目录 =====
  function saveToExternalDir(tmpFile, subDir, filename) {
    try {
      const enabled = InstPDF_Prefs.getBool("outputDirEnabled", false);
      if (!enabled) return;

      const baseDir = InstPDF_Prefs.getString("outputDirPath", "");
      if (!baseDir) return;

      const targetDir = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      targetDir.initWithPath(baseDir);
      targetDir.append(subDir);
      if (!targetDir.exists()) {
        targetDir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
      }

      const destFile = targetDir.clone();
      destFile.append(filename);
      if (destFile.exists()) {
        destFile.remove(false);
      }
      tmpFile.copyTo(targetDir, filename);
      debug(`已保存到外部目录: ${subDir}/${filename}`);
    } catch (e) {
      debug(`外部目录保存失败: ${e.message}`);
    }
  }

  // ===== Elsevier API =====
  async function resolveElsevierApiUrl(doi) {
    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "");
    if (!apiKey) return null;
    return `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=application/pdf`;
  }

  async function downloadElsevierViaAPI(item, doi) {
    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "");
    debug(`Elsevier API Key 状态: ${apiKey ? "已配置 (长度" + apiKey.length + ")" : "未配置"}`);
    if (!apiKey) return null;

    try {
      debug(`尝试 Elsevier API: ${doi}`);
      const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=application/pdf`;

      const tmpFile = Zotero.getTempDirectory();
      const safeName = doi ? doi.replace(/\//g, "_") + ".pdf" : `instpdf-elsevier-${item.id}.pdf`;
      tmpFile.append(safeName);
      if (tmpFile.exists()) {
        try { tmpFile.remove(false); } catch (e) {}
      }

      const resp = await Zotero.HTTP.request("GET", apiUrl, {
        headers: {
          "X-ELS-APIKey": apiKey,
          "Accept": "application/pdf"
        },
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "arraybuffer"
      });
      debug(`Elsevier API 响应状态: ${resp.status}`);
      if (resp.status !== 200) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const buf = resp.response;
      if (!buf || buf.byteLength < 1024) {
        throw new Error("响应过小，可能不是PDF");
      }
      const os = Cc["@mozilla.org/network/file-output-stream;1"]
        .createInstance(Ci.nsIFileOutputStream);
      os.init(tmpFile, 0x02 | 0x08 | 0x20, 0o644, 0);
      const binStream = Cc["@mozilla.org/binaryoutputstream;1"]
        .createInstance(Ci.nsIBinaryOutputStream);
      binStream.setOutputStream(os);
      binStream.writeByteArray(new Uint8Array(buf), buf.byteLength);
      binStream.close();
      os.close();

      if (!tmpFile.exists() || tmpFile.fileSize === 0) {
        debug("Elsevier API: 临时文件为空");
        return null;
      }

      // 检测是否是预览版（只有前 1-2 页）
      const fileSizeKB = tmpFile.fileSize / 1024;
      debug(`Elsevier API: 文件大小 ${fileSizeKB.toFixed(1)} KB`);
      if (fileSizeKB < 300) {
        debug("⚠️ Elsevier API 返回的是预览版（文件过小）");
        try { tmpFile.remove(false); } catch (e) {}
        // Elsevier 有人机验证，无法自动下载完整版
        // 打开浏览器让用户手动下载
        const pii = doi.split("/").pop().replace(/\./g, "");
        const articleUrl = `https://www.sciencedirect.com/science/article/pii/${pii}`;
        try {
          Zotero.launchURL(articleUrl);
          debug(`已打开浏览器: ${articleUrl}`);
        } catch (e) {
          debug(`打开浏览器失败: ${e.message}`);
        }
        return {
          success: false,
          item,
          error: `Elsevier API 仅返回预览版。已打开浏览器访问文章页，请手动下载完整 PDF 后拖入 Zotero。`,
          source: "Elsevier API",
          needsManualDownload: true
        };
      }

      // 先获取元数据，用于生成文件名和标题
      await fetchAndApplyMetadata(item);

      const renameEnabled = InstPDF_Prefs.getBool("renamePdf", true);
      let finalFileName;
      let attachmentTitle;

      if (renameEnabled) {
        const template = InstPDF_Prefs.getString("renamePdfTemplate", "{year}-{volume}-{issue}-{pages}-{title}");
        finalFileName = applyRenameTemplate(item, doi, template);
        attachmentTitle = sanitizeFilename(finalFileName) + ".pdf";
      } else {
        finalFileName = doi ? doi.replace(/\//g, "_") : `instpdf-elsevier-${item.id}`;
        attachmentTitle = "Full Text PDF";
      }

      // 保存到外部输出目录（使用模板文件名）
      saveToExternalDir(tmpFile, "pdf", finalFileName + ".pdf");

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpFile,
        parentItemID: item.id,
        title: attachmentTitle
      });

      try { tmpFile.remove(false); } catch (e) {}

      // 重命名 PDF 附件
      if (renameEnabled) {
        await renamePdfAttachment(item, doi);
      }
      // 异步获取元数据
      fetchMetadataAsync(item);

      debug(`Elsevier API 下载成功: ${doi}`);
      return { success: true, item, source: "Elsevier API", attachmentId: attachment?.id };
    } catch (e) {
      debug(`Elsevier API 失败: ${e.message}`);
      return null;
    }
  }

  // ===== 验证文件是否为真正的 PDF =====
  function isRealPdfFile(file) {
    try {
      if (!file.exists() || file.fileSize === 0) return false;
      const stream = Cc["@mozilla.org/network/file-input-stream;1"]
        .createInstance(Ci.nsIFileInputStream);
      stream.init(file, 0x01, 0, 0);
      const binStream = Cc["@mozilla.org/binaryinputstream;1"]
        .createInstance(Ci.nsIBinaryInputStream);
      binStream.setInputStream(stream);
      const header = binStream.readBytes(5);
      binStream.close();
      stream.close();
      return header === "%PDF-";
    } catch (e) {
      return false;
    }
  }

  // ===== 用 Zotero.HTTP.request 下载（可带 referer + 完整 headers） =====
  async function downloadWithReferer(url, tmpFile, referer) {
    const userAgent = InstPDF_Prefs.getString("userAgent",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");

    const headers = {
      "Accept": "application/pdf",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": userAgent
    };
    if (referer) headers.Referer = referer;

    // 尝试1: Zotero.HTTP.download（使用 nsIChannel，cookie 处理更可靠）
    try {
      await Zotero.HTTP.download(url, tmpFile.path, {
        headers,
        timeout: InstPDF_Prefs.getInt("timeout", 30000)
      });
      if (tmpFile.exists() && tmpFile.fileSize > 0 && isRealPdfFile(tmpFile)) {
        debug("Zotero.HTTP.download + referer 成功");
        return;
      }
      debug("Zotero.HTTP.download 未返回 PDF，尝试 XHR");
      if (tmpFile.exists()) try { tmpFile.remove(false); } catch (e) {}
    } catch (e) {
      debug("Zotero.HTTP.download 失败: " + e.message);
      if (tmpFile.exists()) try { tmpFile.remove(false); } catch (e) {}
    }

    // 尝试2: Zotero.HTTP.request（XMLHttpRequest）
    const resp = await Zotero.HTTP.request("GET", url, {
      headers,
      timeout: InstPDF_Prefs.getInt("timeout", 30000),
      responseType: "arraybuffer"
    });

    if (resp.status !== 200) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const buf = resp.response;
    const os = Cc["@mozilla.org/network/file-output-stream;1"]
      .createInstance(Ci.nsIFileOutputStream);
    os.init(tmpFile, 0x02 | 0x08 | 0x20, 0o644, 0);
    const binStream = Cc["@mozilla.org/binaryoutputstream;1"]
      .createInstance(Ci.nsIBinaryOutputStream);
    binStream.setOutputStream(os);
    binStream.writeByteArray(new Uint8Array(buf), buf.byteLength);
    binStream.close();
    os.close();
  }

  // ===== 单条下载 =====
  async function downloadSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    const publisher = identifyPublisher(doi);

    // 检查是否处于冷却期
    await waitCooldown();

    // 优先使用出版商 API
    if (publisher?.name === "Elsevier") {
      const apiResult = await downloadElsevierViaAPI(item, doi);
      if (apiResult && apiResult.success) {
        _consecutiveFailures = 0;
        return apiResult;
      }
      // API 失败（预览版/未配置），继续尝试文章页解析
      debug("Elsevier API 失败，尝试文章页解析");
    }

    let resolved = await resolvePdfUrl(item);

    // 通用解析失败：询问用户手动输入 PDF 链接
    if (!resolved.success && resolved.error && resolved.error.includes("通用解析")) {
      const manualUrl = await promptUserForPdfUrl(item);
      if (manualUrl) {
        debug(`使用用户手动输入的 URL: ${manualUrl}`);
        resolved = { success: true, url: manualUrl, source: "手动输入", articleUrl: `https://doi.org/${doi}`, needsReferer: true };
        // 记录学习到的规则
        learnPublisherPattern(doi, `https://doi.org/${doi}`, manualUrl);
      }
    }

    if (!resolved.success) {
      return { success: false, item, error: resolved.error, source: resolved.source };
    }

    try {
      debug(`下载 ${resolved.source}: ${resolved.url}`);

      let tmpFile = Zotero.getTempDirectory();
      const safeName = doi ? doi.replace(/\//g, "_") + ".pdf" : `instpdf-${item.id}-${Date.now()}.pdf`;
      tmpFile.append(safeName);
      if (tmpFile.exists()) {
        try { tmpFile.remove(false); } catch (e) {}
      }

      // 第一次尝试: 直接下载（带 User-Agent）
      const userAgent = InstPDF_Prefs.getString("userAgent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
      await Zotero.HTTP.download(resolved.url, tmpFile.path, {
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        headers: {
          "User-Agent": userAgent,
          "Accept": "application/pdf"
        }
      });

      if (!tmpFile.exists() || tmpFile.fileSize === 0) {
        return { success: false, item, error: "下载文件为空", source: resolved.source };
      }

      // 验证是否是真正的 PDF
      if (!isRealPdfFile(tmpFile)) {
        debug(`文件不是 PDF，尝试用 referer 重新下载`);
        try { tmpFile.remove(false); } catch (e) {}

        // 第二次尝试: 用 XHR 带 referer
        const referer = resolved.articleUrl || (publisher?.articleUrl ? publisher.articleUrl(doi) : null);
        if (referer) {
          const retryFile = Zotero.getTempDirectory();
          const retryName = doi ? doi.replace(/\//g, "_") + ".pdf" : `instpdf-${item.id}-${Date.now()}-retry.pdf`;
          retryFile.append(retryName);
          if (retryFile.exists()) {
            try { retryFile.remove(false); } catch (e) {}
          }
          try {
            await downloadWithReferer(resolved.url, retryFile, referer);
            if (!isRealPdfFile(retryFile)) {
              debug(`referer 重试后仍不是 PDF`);
              try { retryFile.remove(false); } catch (e) {}
              return { success: false, item, error: "下载到的文件不是 PDF（可能需要登录/订阅）", source: resolved.source };
            }
            debug(`referer 重试成功`);
            tmpFile = retryFile;
          } catch (e) {
            debug(`referer 重试失败: ${e.message}`);
            try { retryFile.remove(false); } catch (e) {}
            return { success: false, item, error: "下载失败: " + e.message, source: resolved.source };
          }
        } else {
          try { tmpFile.remove(false); } catch (e) {}
          return { success: false, item, error: "下载到的文件不是 PDF", source: resolved.source };
        }
      }

      // 先获取元数据，用于生成文件名和标题
      await fetchAndApplyMetadata(item);

      const renameEnabled = InstPDF_Prefs.getBool("renamePdf", true);
      let finalFileName;
      let attachmentTitle;

      if (renameEnabled) {
        const template = InstPDF_Prefs.getString("renamePdfTemplate", "{year}-{volume}-{issue}-{pages}-{title}");
        finalFileName = applyRenameTemplate(item, doi, template);
        attachmentTitle = sanitizeFilename(finalFileName) + ".pdf";
      } else {
        finalFileName = doi ? doi.replace(/\//g, "_") : `instpdf-${item.id}`;
        attachmentTitle = "Full Text PDF";
      }

      // 保存到外部输出目录（使用模板文件名）
      saveToExternalDir(tmpFile, "pdf", finalFileName + ".pdf");

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpFile,
        parentItemID: item.id,
        title: attachmentTitle
      });

      try { tmpFile.remove(false); } catch (e) {}

      // 重命名 PDF 附件
      if (renameEnabled) {
        await renamePdfAttachment(item, doi);
      }
      // 异步获取元数据（兜底）
      fetchMetadataAsync(item);

      // 成功，重置失败计数
      _consecutiveFailures = 0;

      if (attachment) {
        return { success: true, item, source: resolved.source, attachmentId: attachment.id };
      }
      return { success: false, item, error: "导入返回空", source: resolved.source };
    } catch (e) {
      debug(`下载失败: ${e}`);
      const errMsg = e.message || String(e);

      // 检测限流/封禁
      if (isRateLimitError(e)) {
        _consecutiveFailures++;
        _lastFailureTime = Date.now();
        // 连续失败越多，冷却越久: 30s, 60s, 120s...
        const cooldownSeconds = Math.min(30 * Math.pow(2, _consecutiveFailures - 1), 300);
        enterCooldown(cooldownSeconds);
        return { success: false, item, error: `被限流/封禁 (${errMsg})，冷却 ${cooldownSeconds}s`, source: resolved.source, rateLimited: true };
      }

      return { success: false, item, error: errMsg, source: resolved.source };
    }
  }

  // ===== 异步批量下载 =====
  async function batchDownload(items, options = {}) {
    const concurrency = options.concurrency || InstPDF_Prefs.getInt("concurrency", 2);
    const skipExisting = options.skipExisting !== false && InstPDF_Prefs.getBool("skipExisting", true);
    const retry = options.retry !== undefined ? options.retry : InstPDF_Prefs.getInt("retry", 1);
    const baseDelay = InstPDF_Prefs.getInt("delayBetweenRequests", 1500);

    let targets = items;
    if (skipExisting) {
      targets = [];
      for (const item of items) {
        if (!await InstPDF_Utils.hasPDF(item)) targets.push(item);
      }
    }

    if (!targets.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载PDF", "所选条目均已有 PDF 附件。");
      return { success: 0, failed: 0, skipped: items.length, results: [] };
    }

    const tracker = InstPDF_Utils.createProgressTracker("机构批量下载PDF");
    tracker.update(`准备下载 ${targets.length} 篇文献 (并发 ${concurrency}, 基础延迟 ${baseDelay}ms)...`, 0);

    const startTime = Date.now();
    const results = [];
    let index = 0;
    let successCount = 0;
    let failCount = 0;

    async function worker() {
      while (index < targets.length) {
        const currentIndex = index++;
        const item = targets[currentIndex];
        const title = (item.getField("title") || "未知").substring(0, 30);
        const doi = normalizeDoi(item.getField("DOI"));
        const publisher = identifyPublisher(doi);

        // 根据出版商定制的延迟
        const pubDelay = getPublisherDelay(publisher, baseDelay);
        const actualDelay = jitterDelay(pubDelay);

        let attempt = 0;
        let result = null;

        while (attempt <= retry) {
          tracker.update(`[${currentIndex + 1}/${targets.length}] ${title}...`,
            Math.round(currentIndex / targets.length * 100));

          result = await downloadSingle(item);
          if (result.success || attempt >= retry) break;

          // 如果是限流导致的失败，直接退出重试（冷却期会处理）
          if (result.rateLimited) break;

          attempt++;
          debug(`重试 ${attempt}: ${title}`);
          // 重试等待: 指数退避 + 随机抖动
          const retryWait = jitterDelay(1000 * Math.pow(2, attempt) + pubDelay);
          await Zotero.Promise.delay(retryWait);
        }

        results.push(result);
        if (result.success) successCount++;
        else {
          failCount++;
          const errMsg = result.error || "未知错误";
          tracker.update(`[${currentIndex + 1}/${targets.length}] ${title} ❌ ${errMsg}`,
            Math.round((currentIndex + 1) / targets.length * 100));
          await Zotero.Promise.delay(800);
        }

        tracker.update(
          `进度: ${currentIndex + 1}/${targets.length} (成功 ${successCount}, 失败 ${failCount})`,
          Math.round((currentIndex + 1) / targets.length * 100)
        );

        // 每次下载后随机延迟，避免规律性请求
        if (actualDelay > 0) await Zotero.Promise.delay(actualDelay);
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, targets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const elapsed = Date.now() - startTime;
    const duration = formatDuration(elapsed);
    const skippedCount = items.length - targets.length;

    let summary;
    if (failCount === 0 && successCount > 0) {
      summary = `🎉 全部搞定！成功下载 ${successCount} 篇，耗时 ${duration}`;
    } else if (failCount > 0 && successCount > 0) {
      summary = `✅ 完成！成功 ${successCount} 篇，失败 ${failCount} 篇，耗时 ${duration}`;
    } else if (successCount === 0 && failCount > 0) {
      summary = `😢 全部失败 ${failCount} 篇，耗时 ${duration}`;
    } else {
      summary = `⏭️ 全部跳过（${skippedCount} 篇已有附件）`;
    }

    // 列出前3个失败原因
    const failedItems = results.filter(r => !r.success);
    if (failedItems.length > 0) {
      const failDetails = failedItems.slice(0, 3).map(r => {
        const title = (r.item?.getField("title") || "未知").substring(0, 20);
        return `  · ${title}: ${r.error || "失败"}`;
      }).join("\n");
      summary += "\n失败详情:\n" + failDetails;
      if (failedItems.length > 3) {
        summary += `\n  ...还有 ${failedItems.length - 3} 篇`;
      }
    }

    tracker.done(summary, 10000);
    InstPDF_Utils.log(summary);

    return { success: successCount, failed: failCount, skipped: skippedCount, results };
  }

  function hasElsevierItems(items) {
    return items.some(item => {
      const doi = normalizeDoi(item.getField("DOI"));
      return doi && getDoiPrefix(doi) === "10.1016";
    });
  }

  function getElsevierAction() {
    return InstPDF_Prefs.getString("elsevierAction", "xml");
  }

  function formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    if (hours > 0) return `${hours}小时${minutes % 60}分${seconds % 60}秒`;
    if (minutes > 0) return `${minutes}分${seconds % 60}秒`;
    return `${seconds}秒`;
  }

  // ===== 对集合下载 =====
  async function downloadCollection(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载PDF", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }

    const recursive = options.recursive || false;
    const items = InstPDF_Utils.getCollectionItems(collection, recursive);

    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载PDF", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }

    if (hasElsevierItems(items)) {
      const action = getElsevierAction();
      if (action === "xml") return batchDownloadXml(items, options);
      if (action === "xmlmd") return batchDownloadXmlToMd(items, options);
    }

    return batchDownload(items, options);
  }

  // ===== 对选中条目下载 =====
  async function downloadSelected(options = {}) {
    const items = InstPDF_Utils.getRegularItems();
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载PDF", "请先选择条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }

    if (hasElsevierItems(items)) {
      const action = getElsevierAction();
      if (action === "xml") return batchDownloadXml(items, options);
      if (action === "xmlmd") return batchDownloadXmlToMd(items, options);
    }

    return batchDownload(items, options);
  }

  // ===== Elsevier XML 下载 =====
  async function downloadElsevierXmlSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
    if (!doi) return { success: false, item, error: "无 DOI" };

    const prefix = getDoiPrefix(doi);
    if (prefix !== "10.1016") {
      return { success: false, item, error: "仅支持 Elsevier (10.1016) 文献" };
    }

    const apiKey = InstPDF_Prefs.getString("elsevierApiKey", "");
    if (!apiKey) {
      return { success: false, item, error: "未配置 Elsevier API Key" };
    }

    const apiUrl = `https://api.elsevier.com/content/article/doi/${encodeURIComponent(doi)}?httpAccept=text/xml`;

    try {
      debug(`下载 XML: ${doi}`);
      const resp = await Zotero.HTTP.request("GET", apiUrl, {
        headers: { "X-ELS-APIKey": apiKey },
        timeout: InstPDF_Prefs.getInt("timeout", 30000),
        responseType: "text"
      });

      if (resp.status !== 200) {
        return { success: false, item, error: `HTTP ${resp.status}`, source: "Elsevier XML" };
      }

      const xmlContent = resp.responseText;
      if (!xmlContent || xmlContent.length < 100) {
        return { success: false, item, error: "XML 内容过短", source: "Elsevier XML" };
      }

      // 写入临时文件
      const tmpFile = Zotero.getTempDirectory();
      const safeName = doi ? doi.replace(/\//g, "_") + ".xml" : `instpdf-xml-${item.id}.xml`;
      tmpFile.append(safeName);
      if (tmpFile.exists()) {
        try { tmpFile.remove(false); } catch (e) {}
      }

      const fos = Cc["@mozilla.org/network/file-output-stream;1"]
        .createInstance(Ci.nsIFileOutputStream);
      fos.init(tmpFile, 0x02 | 0x08 | 0x20, 0o644, 0);
      const cos = Cc["@mozilla.org/intl/converter-output-stream;1"]
        .createInstance(Ci.nsIConverterOutputStream);
      cos.init(fos, "UTF-8", 0, 0);
      cos.writeString(xmlContent);
      cos.close();
      fos.close();

      // 保存到外部输出目录
      saveToExternalDir(tmpFile, "xml", safeName);

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpFile,
        parentItemID: item.id,
        title: "Elsevier XML"
      });
      if (attachment && doi) {
        attachment.setField("title", doi + ".xml");
        await attachment.saveTx();
      }

      try { tmpFile.remove(false); } catch (e) {}

      debug(`XML 下载成功: ${doi}`);
      return { success: true, item, source: "Elsevier XML", attachmentId: attachment?.id, xmlContent };
    } catch (e) {
      debug(`XML 下载失败: ${e.message}`);
      return { success: false, item, error: e.message, source: "Elsevier XML" };
    }
  }

  // ===== Elsevier XML → Markdown =====
  async function downloadElsevierXmlToMdSingle(item) {
    const doi = normalizeDoi(item.getField("DOI"));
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

    try {
      debug(`转换 XML → Markdown: ${doi}`);
      const md = InstPDF_XmlToMd.elsevierToMarkdown(xmlContent);

      // 写入临时 .md 文件
      const mdDoi = item.getField("DOI");
      const tmpFile = Zotero.getTempDirectory();
      const safeName = mdDoi ? mdDoi.replace(/\//g, "_") + ".md" : `instpdf-md-${item.id}.md`;
      tmpFile.append(safeName);
      if (tmpFile.exists()) {
        try { tmpFile.remove(false); } catch (e) {}
      }

      const fos = Cc["@mozilla.org/network/file-output-stream;1"]
        .createInstance(Ci.nsIFileOutputStream);
      fos.init(tmpFile, 0x02 | 0x08 | 0x20, 0o644, 0);
      const cos = Cc["@mozilla.org/intl/converter-output-stream;1"]
        .createInstance(Ci.nsIConverterOutputStream);
      cos.init(fos, "UTF-8", 0, 0);
      cos.writeString(md);
      cos.close();
      fos.close();

      // 保存到外部输出目录
      saveToExternalDir(tmpFile, "md", safeName);

      const attachment = await Zotero.Attachments.importFromFile({
        file: tmpFile,
        parentItemID: item.id,
        title: "Elsevier Markdown"
      });
      if (attachment && mdDoi) {
        attachment.setField("title", mdDoi + ".md");
        await attachment.saveTx();
      }

      try { tmpFile.remove(false); } catch (e) {}

      debug(`XML→MD 成功: ${item.getField("DOI")}`);
      return { success: true, item, source: "Elsevier XML→MD", attachmentId: attachment?.id };
    } catch (e) {
      debug(`XML→MD 转换失败: ${e.message}`);
      return { success: false, item, error: "XML→MD 转换失败: " + e.message, source: "Elsevier XML→MD" };
    }
  }

  // ===== 批量 XML 下载 =====
  async function batchDownloadXml(items, options = {}) {
    const concurrency = options.concurrency || InstPDF_Prefs.getInt("concurrency", 2);
    const skipExisting = options.skipExisting !== false && InstPDF_Prefs.getBool("skipExisting", true);
    const baseDelay = InstPDF_Prefs.getInt("delayBetweenRequests", 1500);

    // 混合处理：非 Elsevier 下 PDF，Elsevier 下 XML
    let targets = items;
    if (skipExisting) {
      targets = [];
      for (const item of items) {
        const doi = normalizeDoi(item.getField("DOI"));
        const prefix = getDoiPrefix(doi);
        if (prefix === "10.1016") {
          if (!await InstPDF_Utils.hasXML(item)) targets.push(item);
        } else {
          if (!await InstPDF_Utils.hasPDF(item)) targets.push(item);
        }
      }
    }

    if (!targets.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载", "所选条目均已有附件。");
      return { success: 0, failed: 0, skipped: items.length, results: [] };
    }

    const tracker = InstPDF_Utils.createProgressTracker("机构批量下载");
    tracker.update(`准备下载 ${targets.length} 篇文献 (并发 ${concurrency})...`, 0);

    const startTime = Date.now();
    const results = [];
    let index = 0;
    let successCount = 0;
    let failCount = 0;

    async function worker() {
      while (index < targets.length) {
        const currentIndex = index++;
        const item = targets[currentIndex];
        const title = (item.getField("title") || "未知").substring(0, 30);
        const doi = normalizeDoi(item.getField("DOI"));
        const prefix = getDoiPrefix(doi);

        tracker.update(`[${currentIndex + 1}/${targets.length}] ${title}...`,
          Math.round(currentIndex / targets.length * 100));

        let result;
        if (prefix === "10.1016") {
          result = await downloadElsevierXmlSingle(item);
        } else {
          result = await downloadSingle(item);
        }
        results.push(result);
        if (result.success) successCount++;
        else {
          failCount++;
          const errMsg = result.error || "未知错误";
          tracker.update(`[${currentIndex + 1}/${targets.length}] ${title} ❌ ${errMsg}`,
            Math.round((currentIndex + 1) / targets.length * 100));
          await Zotero.Promise.delay(800);
        }

        tracker.update(
          `进度: ${currentIndex + 1}/${targets.length} (成功 ${successCount}, 失败 ${failCount})`,
          Math.round((currentIndex + 1) / targets.length * 100)
        );

        const delay = jitterDelay(baseDelay);
        if (delay > 0) await Zotero.Promise.delay(delay);
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, targets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const elapsed = Date.now() - startTime;
    const duration = formatDuration(elapsed);
    const skippedCount = items.length - targets.length;

    let summary;
    if (failCount === 0 && successCount > 0) {
      summary = `🎉 全部搞定！成功下载 ${successCount} 篇，耗时 ${duration}`;
    } else if (failCount > 0 && successCount > 0) {
      summary = `✅ 完成！成功 ${successCount} 篇，失败 ${failCount} 篇，耗时 ${duration}`;
    } else if (successCount === 0 && failCount > 0) {
      summary = `😢 全部失败 ${failCount} 篇，耗时 ${duration}`;
    } else {
      summary = `⏭️ 全部跳过（${skippedCount} 篇已有附件）`;
    }

    const failedItems = results.filter(r => !r.success);
    if (failedItems.length > 0) {
      const failDetails = failedItems.slice(0, 3).map(r => {
        const title = (r.item?.getField("title") || "未知").substring(0, 20);
        return `  · ${title}: ${r.error || "失败"}`;
      }).join("\n");
      summary += "\n失败详情:\n" + failDetails;
      if (failedItems.length > 3) {
        summary += `\n  ...还有 ${failedItems.length - 3} 篇`;
      }
    }

    tracker.done(summary, 10000);
    InstPDF_Utils.log(summary);

    return { success: successCount, failed: failCount, skipped: skippedCount, results };
  }

  // ===== 批量 XML → Markdown =====
  async function batchDownloadXmlToMd(items, options = {}) {
    const concurrency = options.concurrency || InstPDF_Prefs.getInt("concurrency", 2);
    const skipExisting = options.skipExisting !== false && InstPDF_Prefs.getBool("skipExisting", true);
    const baseDelay = InstPDF_Prefs.getInt("delayBetweenRequests", 1500);

    // 混合处理：非 Elsevier 下 PDF，Elsevier 下 XML→MD
    let targets = items;
    if (skipExisting) {
      targets = [];
      for (const item of items) {
        const doi = normalizeDoi(item.getField("DOI"));
        const prefix = getDoiPrefix(doi);
        if (prefix === "10.1016") {
          if (!await InstPDF_Utils.hasMarkdown(item)) targets.push(item);
        } else {
          if (!await InstPDF_Utils.hasPDF(item)) targets.push(item);
        }
      }
    }

    if (!targets.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载", "所选条目均已有附件。");
      return { success: 0, failed: 0, skipped: items.length, results: [] };
    }

    const tracker = InstPDF_Utils.createProgressTracker("机构批量下载");
    tracker.update(`准备下载 ${targets.length} 篇文献 (并发 ${concurrency})...`, 0);

    const startTime = Date.now();
    const results = [];
    let index = 0;
    let successCount = 0;
    let failCount = 0;

    async function worker() {
      while (index < targets.length) {
        const currentIndex = index++;
        const item = targets[currentIndex];
        const title = (item.getField("title") || "未知").substring(0, 30);
        const doi = normalizeDoi(item.getField("DOI"));
        const prefix = getDoiPrefix(doi);

        tracker.update(`[${currentIndex + 1}/${targets.length}] ${title}...`,
          Math.round(currentIndex / targets.length * 100));

        let result;
        if (prefix === "10.1016") {
          result = await downloadElsevierXmlToMdSingle(item);
        } else {
          result = await downloadSingle(item);
        }
        results.push(result);
        if (result.success) successCount++;
        else {
          failCount++;
          const errMsg = result.error || "未知错误";
          tracker.update(`[${currentIndex + 1}/${targets.length}] ${title} ❌ ${errMsg}`,
            Math.round((currentIndex + 1) / targets.length * 100));
          await Zotero.Promise.delay(800);
        }

        tracker.update(
          `进度: ${currentIndex + 1}/${targets.length} (成功 ${successCount}, 失败 ${failCount})`,
          Math.round((currentIndex + 1) / targets.length * 100)
        );

        const delay = jitterDelay(baseDelay);
        if (delay > 0) await Zotero.Promise.delay(delay);
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, targets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const elapsed = Date.now() - startTime;
    const duration = formatDuration(elapsed);
    const skippedCount = items.length - targets.length;

    let summary;
    if (failCount === 0 && successCount > 0) {
      summary = `🎉 全部搞定！成功下载 ${successCount} 篇，耗时 ${duration}`;
    } else if (failCount > 0 && successCount > 0) {
      summary = `✅ 完成！成功 ${successCount} 篇，失败 ${failCount} 篇，耗时 ${duration}`;
    } else if (successCount === 0 && failCount > 0) {
      summary = `😢 全部失败 ${failCount} 篇，耗时 ${duration}`;
    } else {
      summary = `⏭️ 全部跳过（${skippedCount} 篇已有附件）`;
    }

    const failedItems = results.filter(r => !r.success);
    if (failedItems.length > 0) {
      const failDetails = failedItems.slice(0, 3).map(r => {
        const title = (r.item?.getField("title") || "未知").substring(0, 20);
        return `  · ${title}: ${r.error || "失败"}`;
      }).join("\n");
      summary += "\n失败详情:\n" + failDetails;
      if (failedItems.length > 3) {
        summary += `\n  ...还有 ${failedItems.length - 3} 篇`;
      }
    }

    tracker.done(summary, 10000);
    InstPDF_Utils.log(summary);

    return { success: successCount, failed: failCount, skipped: skippedCount, results };
  }

  // ===== XML 下载入口 =====
  async function downloadSelectedXml(options = {}) {
    const items = InstPDF_Utils.getRegularItems();
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "请先选择条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }
    return batchDownloadXml(items, options);
  }

  async function downloadCollectionXml(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }
    const recursive = options.recursive || false;
    const items = InstPDF_Utils.getCollectionItems(collection, recursive);
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量下载 XML", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }
    return batchDownloadXml(items, options);
  }

  // ===== XML→MD 下载入口 =====
  async function downloadSelectedXmlToMd(options = {}) {
    const items = InstPDF_Utils.getRegularItems();
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "请先选择条目！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "未选择条目" };
    }
    return batchDownloadXmlToMd(items, options);
  }

  async function downloadCollectionXmlToMd(collection, options = {}) {
    if (!collection) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "请先选择一个集合！");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "无集合" };
    }
    const recursive = options.recursive || false;
    const items = InstPDF_Utils.getCollectionItems(collection, recursive);
    if (!items.length) {
      InstPDF_Utils.showProgressWindow(3000, "批量 XML→Markdown", "当前集合没有常规条目。");
      return { success: 0, failed: 0, skipped: 0, results: [], error: "集合为空" };
    }
    return batchDownloadXmlToMd(items, options);
  }

  return {
    downloadSingle,
    batchDownload,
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
    DEFAULT_PUBLISHERS
  };
})();
