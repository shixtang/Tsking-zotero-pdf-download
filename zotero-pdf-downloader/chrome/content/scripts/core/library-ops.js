"use strict";
var InstPDF_LibraryOps = (() => {
  const MAX_UNDO_STACK = 50;
  const MAX_SCAN_ITEMS = 3000;
  const YIELD_EVERY = 20;
  const _undoStack = [];

  async function yieldMainThread() {
    try {
      await InstPDF_Utils.sleep(0);
    } catch (e) {}
  }

  function log(msg) {
    try {
      InstPDF_Utils.log("[LibraryOps] " + msg);
    } catch (e) {}
  }

  function getDefaultLibraryID(libraryID) {
    if (libraryID !== undefined && libraryID !== null && libraryID !== "") {
      return Number(libraryID);
    }
    try {
      if (typeof Zotero !== "undefined" && Zotero.Libraries && Zotero.Libraries.userLibraryID) {
        return Zotero.Libraries.userLibraryID;
      }
    } catch (e) {}
    return 1;
  }

  function normalizeDoi(raw) {
    if (typeof InstPDF_Core !== "undefined" && InstPDF_Core && typeof InstPDF_Core.normalizeDoi === "function") {
      return InstPDF_Core.normalizeDoi(raw) || "";
    }
    if (!raw) return "";
    let d = String(raw).trim();
    d = d.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
    d = d.replace(/^doi:\s*/i, "");
    return d.trim();
  }

  function identifyPublisherName(doi) {
    if (!doi) return "无 DOI";
    try {
      if (typeof InstPDF_Core !== "undefined" && InstPDF_Core && typeof InstPDF_Core.identifyPublisher === "function") {
        const pub = InstPDF_Core.identifyPublisher(doi);
        if (pub && pub.name) return pub.name;
      }
    } catch (e) {}
    const m = String(doi).match(/^(10\.\d{4,9})\//);
    return m ? `其他 (${m[1]})` : "未知";
  }

  function getItemYear(item) {
    try {
      const dateStr = item.getField("year") || item.getField("date") || "";
      const m = String(dateStr).match(/\b(19|20)\d{2}\b/);
      return m ? m[0] : "";
    } catch (e) {
      return "";
    }
  }

  function getItemAuthors(item) {
    try {
      const creators = typeof item.getCreators === "function" ? item.getCreators() : [];
      return (creators || [])
        .map((c) => {
          if (!c) return "";
          if (c.name) return c.name;
          return [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
        })
        .filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  function getItemTags(item) {
    try {
      const tags = typeof item.getTags === "function" ? item.getTags() : [];
      return (tags || []).map((t) => (typeof t === "string" ? t : t.tag)).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  function getItemCollectionKeys(item, colIdToKey) {
    try {
      const ids = typeof item.getCollections === "function" ? item.getCollections() : [];
      return (ids || []).map((id) => (colIdToKey && colIdToKey.get(id)) || String(id));
    } catch (e) {
      return [];
    }
  }

  async function serializeItem(item, opts = {}) {
    const doi = normalizeDoi(item.getField("DOI"));
    const includeAttachments = opts.includeAttachments !== false;
    let hasPdf = false;
    let hasXml = false;
    let hasMd = false;
    if (includeAttachments) {
      try {
        hasPdf = await InstPDF_Utils.hasPDF(item);
        hasXml = await InstPDF_Utils.hasXML(item);
        hasMd = await InstPDF_Utils.hasMarkdown(item);
      } catch (e) {}
    }
    return {
      id: item.id,
      key: item.key || "",
      itemType: typeof item.itemType === "string" ? item.itemType : "",
      title: String(item.getField("title") || ""),
      doi,
      year: getItemYear(item),
      journal: String(item.getField("publicationTitle") || ""),
      authors: getItemAuthors(item).slice(0, 8),
      tags: getItemTags(item),
      collections: getItemCollectionKeys(item, opts.colIdToKey),
      publisher: identifyPublisherName(doi),
      hasPdf,
      hasXml,
      hasMd
    };
  }

  function getAllLibraryCollections(libraryID) {
    const libID = getDefaultLibraryID(libraryID);
    try {
      if (typeof Zotero !== "undefined" && Zotero.Collections && typeof Zotero.Collections.getByLibrary === "function") {
        return Zotero.Collections.getByLibrary(libID, true) || [];
      }
    } catch (e) {
      log("getByLibrary error: " + e);
    }
    return [];
  }

  function buildCollectionMetadata(libraryID, includeCounts = true) {
    const libID = getDefaultLibraryID(libraryID);
    const rawCols = getAllLibraryCollections(libID);
    const byId = new Map();
    const byKey = new Map();

    for (const col of rawCols) {
      if (!col || col.deleted) continue;
      byId.set(col.id, col);
      if (col.key) byKey.set(col.key, col);
    }

    function computePath(col) {
      const parts = [];
      const seen = new Set();
      let cur = col;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        parts.unshift(cur.name || "");
        cur = cur.parentID ? byId.get(cur.parentID) : null;
      }
      return parts.join("/");
    }

    const flat = [];
    const nodeById = new Map();
    for (const col of byId.values()) {
      const parent = col.parentID ? byId.get(col.parentID) : null;
      let directItemCount = 0;
      if (includeCounts) {
        try {
          // Prefer ID-only query (`getChildItems(true)`) to avoid hydrating thousands of Zotero.Item objects on main thread
          const ids = typeof col.getChildItems === "function" ? col.getChildItems(true) : [];
          directItemCount = Array.isArray(ids) ? ids.length : 0;
        } catch (e) {
          try {
            const items = typeof col.getChildItems === "function" ? col.getChildItems(false, false) : [];
            directItemCount = (items || []).filter((it) => it && typeof it.isRegularItem === "function" && it.isRegularItem()).length;
          } catch (e2) {}
        }
      }
      const info = {
        id: col.id,
        key: col.key || String(col.id),
        name: col.name || "",
        libraryID: col.libraryID !== undefined && col.libraryID !== null ? Number(col.libraryID) : libID,
        parentID: col.parentID || null,
        parentKey: parent ? (parent.key || String(parent.id)) : null,
        path: computePath(col),
        directItemCount,
        childCount: 0
      };
      flat.push(info);
      nodeById.set(col.id, { ...info, children: [] });
    }

    const tree = [];
    for (const node of nodeById.values()) {
      if (node.parentID && nodeById.has(node.parentID)) {
        const p = nodeById.get(node.parentID);
        p.children.push(node);
        p.childCount = p.children.length;
      } else {
        tree.push(node);
      }
    }

    const sortRec = (arr) => {
      arr.sort((a, b) => a.name.localeCompare(b.name));
      for (const n of arr) sortRec(n.children);
    };
    sortRec(tree);
    for (const f of flat) {
      const node = nodeById.get(f.id);
      if (node) f.childCount = node.children.length;
    }
    flat.sort((a, b) => a.path.localeCompare(b.path));

    return { libraryID: libID, rawById: byId, rawByKey: byKey, flat, tree };
  }

  function listCollections({ libraryID, includeCounts = true } = {}) {
    const meta = buildCollectionMetadata(libraryID, includeCounts);
    return {
      ok: true,
      libraryID: meta.libraryID,
      totalCollections: meta.flat.length,
      tree: meta.tree,
      flat: meta.flat
    };
  }

  function findCollection({ collectionKey, collectionName, path, libraryID } = {}) {
    const meta = buildCollectionMetadata(libraryID, false);

    if (collectionKey) {
      const raw = meta.rawByKey.get(collectionKey) || meta.rawById.get(Number(collectionKey));
      if (raw) {
        const info = meta.flat.find((f) => f.id === raw.id);
        return { found: true, collection: raw, info };
      }
      return { found: false, error: `未找到 key 为 "${collectionKey}" 的集合` };
    }

    const targetPath = String(path || "").trim();
    if (targetPath) {
      const lower = targetPath.toLowerCase();
      const exactPath = meta.flat.filter((f) => f.path.toLowerCase() === lower);
      if (exactPath.length === 1) {
        return { found: true, collection: meta.rawById.get(exactPath[0].id), info: exactPath[0] };
      }
    }

    const targetName = String(collectionName || targetPath || "").trim();
    if (!targetName) {
      return { found: false, error: "未提供集合 key、名称或路径" };
    }

    const needle = targetName.toLowerCase();
    const exact = meta.flat.filter((f) => f.name.toLowerCase() === needle || f.path.toLowerCase() === needle);
    if (exact.length === 1) {
      return { found: true, collection: meta.rawById.get(exact[0].id), info: exact[0] };
    }
    if (exact.length > 1) {
      return {
        found: false,
        ambiguous: true,
        error: `存在 ${exact.length} 个同名集合 "${targetName}"，请使用 collectionKey 或完整路径区分`,
        candidates: exact
      };
    }

    const partial = meta.flat.filter((f) => f.name.toLowerCase().includes(needle) || f.path.toLowerCase().includes(needle));
    if (partial.length === 1) {
      return { found: true, collection: meta.rawById.get(partial[0].id), info: partial[0] };
    }
    if (partial.length > 1) {
      return {
        found: false,
        ambiguous: true,
        error: `名称 "${targetName}" 匹配到多个集合，请指定具体路径或 key`,
        candidates: partial.slice(0, 10)
      };
    }

    return { found: false, error: `未找到名称匹配 "${targetName}" 的集合` };
  }

  async function resolveItemsByKeys(itemKeys = [], libraryID) {
    const libID = getDefaultLibraryID(libraryID);
    const resolved = [];
    const seen = new Set();
    for (const keyOrId of itemKeys || []) {
      if (!keyOrId) continue;
      let item = null;
      try {
        if (typeof Zotero.Items.getByLibraryAndKeyAsync === "function") {
          item = await Zotero.Items.getByLibraryAndKeyAsync(libID, String(keyOrId));
        } else if (typeof Zotero.Items.getByLibraryAndKey === "function") {
          item = Zotero.Items.getByLibraryAndKey(libID, String(keyOrId));
        }
        if (!item && /^\d+$/.test(String(keyOrId)) && typeof Zotero.Items.getAsync === "function") {
          item = await Zotero.Items.getAsync(Number(keyOrId));
        }
      } catch (e) {}
      if (item && typeof item.isRegularItem === "function" && item.isRegularItem() && !seen.has(item.id)) {
        seen.add(item.id);
        resolved.push(item);
      }
    }
    return resolved;
  }

  async function auditCollection({
    collectionKey,
    collectionName,
    path,
    itemKeys,
    recursive = false,
    targetMode = "auto",
    elsevierAction,
    libraryID
  } = {}) {
    let collection = null;
    let info = null;
    let allItems = null;
    let scope = "collection";

    if (Array.isArray(itemKeys) && itemKeys.length > 0) {
      scope = "items";
      allItems = await resolveItemsByKeys(itemKeys, libraryID);
      info = {
        id: null,
        key: "",
        name: "所选文献",
        path: "所选文献",
        libraryID: getDefaultLibraryID(libraryID)
      };
    } else if (collectionKey || collectionName || path) {
      const found = findCollection({ collectionKey, collectionName, path, libraryID });
      if (!found.found) {
        return { ok: false, error: found.error, ambiguous: Boolean(found.ambiguous), candidates: found.candidates || [] };
      }
      collection = found.collection;
      info = found.info;
      allItems = InstPDF_Utils.getCollectionItems(collection, Boolean(recursive));
    } else {
      const selectedCols = typeof InstPDF_Utils.getSelectedCollections === "function"
        ? InstPDF_Utils.getSelectedCollections()
        : [];
      if (selectedCols.length > 1) {
        return {
          ok: false,
          ambiguous: true,
          error: "当前选中了多个集合，请先指定其中一个集合名称或 key"
        };
      }
      collection = selectedCols.length === 1
        ? selectedCols[0]
        : (typeof InstPDF_Utils.getSelectedCollection === "function" ? InstPDF_Utils.getSelectedCollection() : null);
      if (!collection) {
        return { ok: false, error: "未指定集合，且当前 Zotero 未选中任何集合" };
      }
      const meta = buildCollectionMetadata(collection.libraryID, true);
      info = meta.flat.find((f) => f.id === collection.id) || {
        id: collection.id,
        key: collection.key || String(collection.id),
        name: collection.name || "",
        libraryID: collection.libraryID,
        path: collection.name || ""
      };
      allItems = InstPDF_Utils.getCollectionItems(collection, Boolean(recursive));
    }

    const items = (allItems || []).slice(0, MAX_SCAN_ITEMS);
    const scanTruncated = (allItems || []).length > items.length;
    const publisherBreakdown = {};
    const missingItems = [];
    const missingDoiItems = [];

    let hasTargetAttachment = 0;
    let missingTargetAttachment = 0;
    let missingDoi = 0;
    let hasPdfCount = 0;
    let hasXmlCount = 0;
    let hasMdCount = 0;
    let hasSupplementaryCount = 0;
    let missingSupplementaryCount = 0;
    let needsSupplementaryCheckCount = 0;
    let siOnlyCandidates = 0;

    for (let idx = 0; idx < items.length; idx++) {
      if (idx > 0 && idx % YIELD_EVERY === 0) {
        await yieldMainThread();
      }
      const item = items[idx];
      const doi = normalizeDoi(item.getField("DOI"));
      const pubName = identifyPublisherName(doi);
      const action =
        typeof InstPDF_Core !== "undefined" && InstPDF_Core && typeof InstPDF_Core.resolveItemAction === "function"
          ? InstPDF_Core.resolveItemAction(item, targetMode, elsevierAction)
          : "pdf";

      const hasPdf = await InstPDF_Utils.hasPDF(item);
      const hasXml = await InstPDF_Utils.hasXML(item);
      const hasMd = await InstPDF_Utils.hasMarkdown(item);
      let hasSupplementary = false;
      let needsSupplementaryCheck = false;
      try {
        if (typeof InstPDF_Supplementary !== "undefined" && InstPDF_Supplementary && typeof InstPDF_Supplementary.hasSupplementaryAttachment === "function") {
          hasSupplementary = await InstPDF_Supplementary.hasSupplementaryAttachment(item);
        }
      } catch (e) {}
      try {
        if (typeof InstPDF_Supplementary !== "undefined" && InstPDF_Supplementary && typeof InstPDF_Supplementary.needsSupplementaryCheck === "function") {
          needsSupplementaryCheck = await InstPDF_Supplementary.needsSupplementaryCheck(item);
        } else {
          needsSupplementaryCheck = !hasSupplementary;
        }
      } catch (e) {
        needsSupplementaryCheck = !hasSupplementary;
      }
      if (hasPdf) hasPdfCount++;
      if (hasXml) hasXmlCount++;
      if (hasMd) hasMdCount++;
      if (hasSupplementary) hasSupplementaryCount++;
      else missingSupplementaryCount++;
      if (needsSupplementaryCheck) needsSupplementaryCheckCount++;

      const hasTarget = action === "xml" ? hasXml : action === "xmlmd" ? hasMd : hasPdf;

      if (!publisherBreakdown[pubName]) {
        publisherBreakdown[pubName] = { total: 0, missing: 0 };
      }
      publisherBreakdown[pubName].total++;

      if (!doi) {
        missingDoi++;
        missingDoiItems.push({
          id: item.id,
          key: item.key || "",
          title: String(item.getField("title") || ""),
          year: getItemYear(item)
        });
      }

      if (hasTarget) {
        hasTargetAttachment++;
        if (action === "pdf" && needsSupplementaryCheck) siOnlyCandidates++;
      } else {
        missingTargetAttachment++;
        publisherBreakdown[pubName].missing++;
        if (missingItems.length < 200) {
          missingItems.push({
            id: item.id,
            key: item.key || "",
            title: String(item.getField("title") || doi || "未知文献"),
            doi,
            year: getItemYear(item),
            publisher: pubName,
            targetAction: action,
            hasPdf,
            hasXml,
            hasMd,
            tags: getItemTags(item)
          });
        }
      }
    }

    return {
      ok: true,
      collection: info,
      scope,
      recursive: Boolean(recursive),
      targetMode,
      summary: {
        totalItems: items.length,
        hasTargetAttachment,
        missingTargetAttachment,
        missingDoi,
        hasPdf: hasPdfCount,
        hasXml: hasXmlCount,
        hasMd: hasMdCount,
        hasSupplementary: hasSupplementaryCount,
        missingSupplementary: missingSupplementaryCount,
        needsSupplementaryCheck: needsSupplementaryCheckCount,
        siOnlyCandidates
      },
      publisherBreakdown,
      missingItems,
      truncated: missingTargetAttachment > missingItems.length || scanTruncated,
      scanTruncated,
      totalInCollection: allItems.length,
      missingDoiItems: missingDoiItems.slice(0, 50)
    };
  }

  async function searchItems({
    query = "",
    collectionKey,
    collectionName,
    recursive = false,
    tag = "",
    hasAttachment = "",
    publisher = "",
    yearFrom,
    yearTo,
    limit = 50,
    libraryID
  } = {}) {
    const libID = getDefaultLibraryID(libraryID);
    const meta = buildCollectionMetadata(libID, false);
    const colIdToKey = new Map();
    for (const f of meta.flat) colIdToKey.set(f.id, f.key);

    let candidates = [];
    if (collectionKey || collectionName) {
      const found = findCollection({ collectionKey, collectionName, libraryID: libID });
      if (!found.found) {
        return { ok: false, error: found.error, candidates: found.candidates || [] };
      }
      candidates = InstPDF_Utils.getCollectionItems(found.collection, Boolean(recursive));
    } else {
      try {
        if (typeof Zotero.Items.getAll === "function") {
          const all = await Zotero.Items.getAll(libID, true, false);
          candidates = (all || []).filter((it) => it && typeof it.isRegularItem === "function" && it.isRegularItem());
        }
      } catch (e) {
        log("Zotero.Items.getAll error: " + e);
      }
    }

    const q = String(query || "").trim().toLowerCase();
    const tagLower = String(tag || "").trim().toLowerCase();
    const pubLower = String(publisher || "").trim().toLowerCase();
    const yFrom = yearFrom ? Number(yearFrom) : null;
    const yTo = yearTo ? Number(yearTo) : null;
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));

    const matched = [];
    let totalMatched = 0;
    const scanList = candidates.slice(0, MAX_SCAN_ITEMS);

    for (let idx = 0; idx < scanList.length; idx++) {
      if (idx > 0 && idx % YIELD_EVERY === 0) {
        await yieldMainThread();
      }
      const item = scanList[idx];
      const title = String(item.getField("title") || "");
      const doi = normalizeDoi(item.getField("DOI"));
      const journal = String(item.getField("publicationTitle") || "");
      const abstract = String(item.getField("abstractNote") || "");
      const authors = getItemAuthors(item);
      const tags = getItemTags(item);
      const yearStr = getItemYear(item);
      const yearNum = yearStr ? Number(yearStr) : null;
      const pubName = identifyPublisherName(doi);

      if (q) {
        const hay = `${title} ${doi} ${journal} ${authors.join(" ")} ${tags.join(" ")} ${abstract.substring(0, 400)}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (tagLower && !tags.some((t) => t.toLowerCase() === tagLower || t.toLowerCase().includes(tagLower))) {
        continue;
      }
      if (pubLower && !pubName.toLowerCase().includes(pubLower) && !doi.toLowerCase().startsWith(pubLower)) {
        continue;
      }
      if (yFrom && (!yearNum || yearNum < yFrom)) continue;
      if (yTo && (!yearNum || yearNum > yTo)) continue;

      let hasPdf = false;
      let hasXml = false;
      let hasMd = false;
      if (hasAttachment || matched.length < cap) {
        hasPdf = await InstPDF_Utils.hasPDF(item);
        hasXml = await InstPDF_Utils.hasXML(item);
        hasMd = await InstPDF_Utils.hasMarkdown(item);
      }

      if (hasAttachment === "pdf" && !hasPdf) continue;
      if (hasAttachment === "xml" && !hasXml) continue;
      if (hasAttachment === "md" && !hasMd) continue;
      if (hasAttachment === "none" && (hasPdf || hasXml || hasMd)) continue;
      if (hasAttachment === "any" && !(hasPdf || hasXml || hasMd)) continue;

      totalMatched++;
      if (matched.length < cap) {
        matched.push({
          id: item.id,
          key: item.key || "",
          title,
          doi,
          year: yearStr,
          journal,
          authors: authors.slice(0, 6),
          tags,
          collections: getItemCollectionKeys(item, colIdToKey),
          publisher: pubName,
          hasPdf,
          hasXml,
          hasMd
        });
      }
    }

    return {
      ok: true,
      totalMatched,
      returned: matched.length,
      items: matched
    };
  }

  function reconstructOpenAlexAbstract(invertedIndex) {
    if (!invertedIndex || typeof invertedIndex !== "object") return "";
    const positions = [];
    for (const [word, idxs] of Object.entries(invertedIndex)) {
      if (!Array.isArray(idxs)) continue;
      for (const pos of idxs) {
        if (pos < 80) positions[pos] = word;
      }
    }
    const text = positions.filter(Boolean).join(" ").trim();
    return text.length > 280 ? text.substring(0, 277) + "..." : text;
  }

  async function buildExistingDoiMap(libraryID) {
    const libID = getDefaultLibraryID(libraryID);
    const doiMap = new Map();
    try {
      if (typeof Zotero.Items.getAll === "function") {
        const all = await Zotero.Items.getAll(libID, true, false);
        const list = Array.isArray(all) ? all : [];
        for (let idx = 0; idx < list.length; idx++) {
          if (idx > 0 && idx % 50 === 0) {
            await yieldMainThread();
          }
          const it = list[idx];
          if (!it || typeof it.isRegularItem !== "function" || !it.isRegularItem()) continue;
          const d = normalizeDoi(it.getField("DOI")).toLowerCase();
          if (d && !doiMap.has(d)) doiMap.set(d, it);
        }
      }
    } catch (e) {}
    return doiMap;
  }

  async function searchScholarly({
    query,
    source = "openalex",
    limit = 10,
    yearFrom,
    yearTo,
    openAccessOnly = false,
    sort = "cited_by_count:desc",
    libraryID
  } = {}) {
    const q = String(query || "").trim();
    if (!q) return { ok: false, error: "检索关键词不能为空" };

    const cap = Math.max(1, Math.min(30, Number(limit) || 10));
    const existingDoiMap = await buildExistingDoiMap(libraryID);

    // Primary: OpenAlex Works API
    if (source !== "crossref") {
      try {
        const filters = ["type:article|review|preprint"];
        if (yearFrom && yearTo) {
          filters.push(`publication_year:${Number(yearFrom)}-${Number(yearTo)}`);
        } else if (yearFrom) {
          filters.push(`from_publication_date:${Number(yearFrom)}-01-01`);
        } else if (yearTo) {
          filters.push(`to_publication_date:${Number(yearTo)}-12-31`);
        }
        if (openAccessOnly) filters.push("is_oa:true");

        const params = [
          `search=${encodeURIComponent(q)}`,
          `per-page=${cap}`,
          `filter=${encodeURIComponent(filters.join(","))}`,
          `sort=${encodeURIComponent(sort || "cited_by_count:desc")}`
        ].join("&");
        const url = `https://api.openalex.org/works?${params}`;
        const resp = await Zotero.HTTP.request("GET", url, {
          headers: { Accept: "application/json", "User-Agent": "Tsking-PDF-Downloader/1.3.0 (mailto:zotero-instpdf@example.org)" },
          timeout: 15000,
          responseType: "text",
          successCodes: false
        });

        if (resp.status === 200 && resp.responseText) {
          const data = JSON.parse(resp.responseText);
          const results = Array.isArray(data.results) ? data.results : [];
          const candidates = results.map((w) => {
            const doi = normalizeDoi(w.doi || "");
            const authors = (w.authorships || [])
              .map((a) => a?.author?.display_name || "")
              .filter(Boolean)
              .slice(0, 6);
            const journal = w?.primary_location?.source?.display_name || "";
            const oaUrl = w?.open_access?.oa_url || w?.best_oa_location?.pdf_url || "";
            return {
              title: String(w.display_name || w.title || ""),
              authors,
              year: w.publication_year ? String(w.publication_year) : "",
              journal,
              doi,
              citedByCount: Number(w.cited_by_count || 0),
              isOa: Boolean(w?.open_access?.is_oa),
              oaUrl,
              abstractSnippet: reconstructOpenAlexAbstract(w.abstract_inverted_index),
              inLibrary: Boolean(doi && existingDoiMap.has(doi.toLowerCase()))
            };
          });
          return {
            ok: true,
            source: "openalex",
            query: q,
            totalFound: Number(data?.meta?.count || candidates.length),
            candidates
          };
        }
      } catch (e) {
        log("OpenAlex search failed, falling back to CrossRef: " + e);
      }
    }

    // Fallback: CrossRef Works API
    try {
      const url = `https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=${cap}`;
      const resp = await Zotero.HTTP.request("GET", url, {
        headers: { Accept: "application/json", "User-Agent": "Tsking-PDF-Downloader/1.3.0" },
        timeout: 15000,
        responseType: "text",
        successCodes: false
      });
      if (resp.status === 200 && resp.responseText) {
        const data = JSON.parse(resp.responseText);
        const items = data?.message?.items || [];
        const candidates = items.map((w) => {
          const doi = normalizeDoi(w.DOI || "");
          const authors = (w.author || [])
            .map((a) => [a.given, a.family].filter(Boolean).join(" ").trim())
            .filter(Boolean)
            .slice(0, 6);
          const year = w?.published?.["date-parts"]?.[0]?.[0] || w?.issued?.["date-parts"]?.[0]?.[0] || "";
          return {
            title: Array.isArray(w.title) ? String(w.title[0] || "") : String(w.title || ""),
            authors,
            year: year ? String(year) : "",
            journal: Array.isArray(w["container-title"]) ? String(w["container-title"][0] || "") : "",
            doi,
            citedByCount: Number(w["is-referenced-by-count"] || 0),
            isOa: false,
            oaUrl: "",
            abstractSnippet: "",
            inLibrary: Boolean(doi && existingDoiMap.has(doi.toLowerCase()))
          };
        });
        return {
          ok: true,
          source: "crossref",
          query: q,
          totalFound: Number(data?.message?.["total-results"] || candidates.length),
          candidates
        };
      }
      return { ok: false, error: `文献检索失败 (HTTP ${resp.status})` };
    } catch (e) {
      return { ok: false, error: "文献检索请求异常: " + (e.message || e) };
    }
  }

  function pushUndoRecord(record) {
    const entry = {
      undoId: "undo-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      timestamp: new Date().toISOString(),
      ...record
    };
    _undoStack.push(entry);
    if (_undoStack.length > MAX_UNDO_STACK) {
      _undoStack.shift();
    }
    return entry.undoId;
  }

  async function createCollection({ name, parentKey, parentName, libraryID, allowDuplicate = false, dryRun = false } = {}) {
    const trimmed = String(name || "").trim();
    if (!trimmed) return { ok: false, error: "集合名称不能为空" };

    const libID = getDefaultLibraryID(libraryID);
    const meta = buildCollectionMetadata(libID, false);
    let parentCol = null;
    if (parentKey || parentName) {
      const pf = findCollection({ collectionKey: parentKey, collectionName: parentName, libraryID: libID });
      if (!pf.found) return { ok: false, error: "父集合未找到: " + pf.error };
      parentCol = pf.collection;
    }

    const parentID = parentCol ? parentCol.id : null;
    if (!allowDuplicate) {
      const existing = meta.flat.find(
        (f) => f.name.toLowerCase() === trimmed.toLowerCase() && (f.parentID || null) === parentID
      );
      if (existing) {
        return {
          ok: true,
          existed: true,
          dryRun: Boolean(dryRun),
          collection: existing
        };
      }
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        existed: false,
        preview: {
          action: "create_collection",
          name: trimmed,
          parentKey: parentCol ? parentCol.key : null,
          parentName: parentCol ? parentCol.name : null
        }
      };
    }

    const col = new Zotero.Collection();
    col.libraryID = libID;
    col.name = trimmed;
    if (parentID) col.parentID = parentID;
    await col.saveTx();

    const undoId = pushUndoRecord({
      description: `创建集合「${trimmed}」`,
      steps: [{ type: "delete_collection", collectionID: col.id, collectionKey: col.key, name: trimmed }]
    });

    const refreshed = buildCollectionMetadata(libID, false);
    const info = refreshed.flat.find((f) => f.id === col.id) || {
      id: col.id,
      key: col.key || String(col.id),
      name: col.name,
      parentID: col.parentID || null,
      parentKey: parentCol ? parentCol.key : null,
      path: parentCol ? `${parentCol.name}/${col.name}` : col.name
    };

    return { ok: true, existed: false, undoId, collection: info };
  }

  async function organizeItems({
    itemKeys = [],
    collectionKey,
    collectionName,
    targetCollectionKey,
    targetCollectionName,
    createSubcollectionName,
    action = "add_tags",
    tags = [],
    dryRun = false,
    libraryID
  } = {}) {
    const libID = getDefaultLibraryID(libraryID);
    const allowedActions = new Set(["add_tags", "remove_tags", "copy", "move", "remove_from_collection"]);
    if (!allowedActions.has(action)) {
      return { ok: false, error: `不支持的整理动作: ${action}` };
    }

    let sourceCol = null;
    if (collectionKey || collectionName) {
      const sf = findCollection({ collectionKey, collectionName, libraryID: libID });
      if (!sf.found) return { ok: false, error: sf.error };
      sourceCol = sf.collection;
    }

    let items = [];
    if (Array.isArray(itemKeys) && itemKeys.length > 0) {
      items = await resolveItemsByKeys(itemKeys, libID);
    } else if (sourceCol) {
      items = InstPDF_Utils.getCollectionItems(sourceCol, false);
    }

    if (!items.length) {
      return { ok: false, error: "未找到需要整理的有效常规条目" };
    }

    const normalizedTags = (Array.isArray(tags) ? tags : [tags]).map((t) => String(t || "").trim()).filter(Boolean);
    if ((action === "add_tags" || action === "remove_tags") && normalizedTags.length === 0) {
      return { ok: false, error: "标签操作需要至少提供一个标签名" };
    }

    let targetCol = null;
    let targetInfo = null;
    let createdTargetColId = null;

    if (action === "copy" || action === "move") {
      if (targetCollectionKey || targetCollectionName) {
        const tf = findCollection({ collectionKey: targetCollectionKey, collectionName: targetCollectionName, libraryID: libID });
        if (tf.found) {
          targetCol = tf.collection;
          targetInfo = tf.info;
        } else if (!createSubcollectionName && targetCollectionName) {
          createSubcollectionName = targetCollectionName;
        } else if (!tf.found) {
          return { ok: false, error: tf.error };
        }
      }
      if (!targetCol && createSubcollectionName) {
        if (dryRun) {
          targetInfo = {
            name: createSubcollectionName,
            parentKey: sourceCol ? sourceCol.key : null,
            willCreate: true
          };
        } else {
          const created = await createCollection({
            name: createSubcollectionName,
            parentKey: sourceCol ? sourceCol.key : undefined,
            libraryID: libID,
            dryRun: false
          });
          if (!created.ok) return created;
          const found = findCollection({ collectionKey: created.collection.key, libraryID: libID });
          targetCol = found.collection;
          targetInfo = created.collection;
          if (!created.existed) createdTargetColId = targetCol.id;
        }
      }
      if (!targetCol && !dryRun) {
        return { ok: false, error: "移动/复制操作需要指定目标集合或 createSubcollectionName" };
      }
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        action,
        itemCount: items.length,
        sourceCollection: sourceCol ? { key: sourceCol.key, name: sourceCol.name } : null,
        targetCollection: targetInfo,
        tags: normalizedTags,
        sampleTitles: items.slice(0, 5).map((it) => String(it.getField("title") || it.getField("DOI") || it.key))
      };
    }

    const undoSteps = [];
    let affectedCount = 0;

    for (let idx = 0; idx < items.length; idx++) {
      if (idx > 0 && idx % YIELD_EVERY === 0) {
        await yieldMainThread();
      }
      const item = items[idx];
      let modified = false;
      if (action === "add_tags") {
        const existing = new Set(getItemTags(item));
        const added = [];
        for (const t of normalizedTags) {
          if (!existing.has(t)) {
            item.addTag(t);
            added.push(t);
            modified = true;
          }
        }
        if (added.length > 0) {
          undoSteps.push({ type: "remove_tags", itemID: item.id, tags: added });
        }
      } else if (action === "remove_tags") {
        const existing = new Set(getItemTags(item));
        const removed = [];
        for (const t of normalizedTags) {
          if (existing.has(t)) {
            item.removeTag(t);
            removed.push(t);
            modified = true;
          }
        }
        if (removed.length > 0) {
          undoSteps.push({ type: "add_tags", itemID: item.id, tags: removed });
        }
      } else if (action === "copy" || action === "move") {
        const existingCols = new Set(typeof item.getCollections === "function" ? item.getCollections() : []);
        if (!existingCols.has(targetCol.id)) {
          item.addToCollection(targetCol.id);
          undoSteps.push({ type: "remove_from_collection", itemID: item.id, collectionID: targetCol.id });
          modified = true;
        }
        if (action === "move" && sourceCol && sourceCol.id !== targetCol.id && existingCols.has(sourceCol.id)) {
          item.removeFromCollection(sourceCol.id);
          undoSteps.push({ type: "add_to_collection", itemID: item.id, collectionID: sourceCol.id });
          modified = true;
        }
      } else if (action === "remove_from_collection") {
        if (!sourceCol) return { ok: false, error: "移出集合操作需要提供 collectionKey 或 collectionName" };
        const existingCols = new Set(typeof item.getCollections === "function" ? item.getCollections() : []);
        if (existingCols.has(sourceCol.id)) {
          item.removeFromCollection(sourceCol.id);
          undoSteps.push({ type: "add_to_collection", itemID: item.id, collectionID: sourceCol.id });
          modified = true;
        }
      }

      if (modified) {
        await item.saveTx();
        affectedCount++;
      }
    }

    if (createdTargetColId) {
      undoSteps.push({ type: "delete_collection", collectionID: createdTargetColId });
    }

    const undoId =
      undoSteps.length > 0
        ? pushUndoRecord({
            description: `批量整理 ${affectedCount} 篇文献 (${action})`,
            steps: undoSteps
          })
        : null;

    return {
      ok: true,
      undoId,
      action,
      affectedCount,
      totalRequested: items.length,
      targetCollection: targetInfo,
      tags: normalizedTags
    };
  }

  function extractDoisFromText(text) {
    if (!text) return [];
    const regex = /\b(10\.\d{4,9}\/[^\s"'<>\]\)]+)/gi;
    const seen = new Set();
    const out = [];
    let m;
    while ((m = regex.exec(String(text))) !== null) {
      let doi = m[1].replace(/[.,;:\)\]]+$/, "").trim();
      const lower = doi.toLowerCase();
      if (doi && !seen.has(lower)) {
        seen.add(lower);
        out.push(doi);
      }
    }
    return out;
  }

  function parseRisText(risText) {
    if (!risText || typeof risText !== "string") return [];
    const lines = risText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const records = [];
    let current = null;

    function flushRecord() {
      if (!current) return;
      const pages =
        current.sp && current.ep
          ? `${current.sp}-${current.ep}`
          : current.sp || current.ep || "";
      if (current.title || current.doi) {
        records.push({
          itemType: current.itemType || "journalArticle",
          title: current.title || "",
          authors: current.authors,
          year: current.year || "",
          journal: current.journal || "",
          volume: current.volume || "",
          issue: current.issue || "",
          pages,
          doi: normalizeDoi(current.doi || ""),
          url: current.url || "",
          abstract: current.abstract || "",
          tags: current.tags
        });
      }
      current = null;
    }

    for (const rawLine of lines) {
      const m = rawLine.match(/^([A-Z0-9]{2})\s{1,2}-\s?(.*)$/);
      if (!m) continue;
      const tag = m[1];
      const val = m[2].trim();

      if (tag === "TY") {
        flushRecord();
        const typeMap = {
          JOUR: "journalArticle",
          EJOUR: "journalArticle",
          CONF: "conferencePaper",
          CPAPER: "conferencePaper",
          BOOK: "book",
          CHAP: "bookSection",
          THES: "thesis",
          RPRT: "report"
        };
        current = {
          itemType: typeMap[val.toUpperCase()] || "journalArticle",
          title: "",
          authors: [],
          year: "",
          journal: "",
          volume: "",
          issue: "",
          sp: "",
          ep: "",
          doi: "",
          url: "",
          abstract: "",
          tags: []
        };
        continue;
      }

      if (tag === "ER") {
        flushRecord();
        continue;
      }

      if (!current) continue;
      if ((tag === "TI" || tag === "T1") && !current.title) current.title = val;
      else if (tag === "AU" || tag === "A1") {
        if (val) current.authors.push(val);
      } else if ((tag === "PY" || tag === "Y1") && !current.year) {
        const ym = val.match(/\b(19|20)\d{2}\b/);
        current.year = ym ? ym[0] : val;
      } else if ((tag === "JO" || tag === "JF" || tag === "T2") && !current.journal) {
        current.journal = val;
      } else if (tag === "VL" && !current.volume) current.volume = val;
      else if (tag === "IS" && !current.issue) current.issue = val;
      else if (tag === "SP" && !current.sp) current.sp = val;
      else if (tag === "EP" && !current.ep) current.ep = val;
      else if (tag === "DO" && !current.doi) current.doi = val;
      else if (tag === "UR" && !current.url) current.url = val;
      else if ((tag === "AB" || tag === "N2") && !current.abstract) current.abstract = val;
      else if (tag === "KW" && val) current.tags.push(val);
    }

    flushRecord();
    return records;
  }

  function parseAuthorName(nameStr) {
    const s = String(nameStr || "").trim();
    if (!s) return null;
    if (s.includes(",")) {
      const parts = s.split(",").map((p) => p.trim());
      return { lastName: parts[0], firstName: parts.slice(1).join(" "), creatorType: "author" };
    }
    const parts = s.split(/\s+/);
    if (parts.length === 1) return { name: parts[0], creatorType: "author" };
    return {
      firstName: parts.slice(0, -1).join(" "),
      lastName: parts[parts.length - 1],
      creatorType: "author"
    };
  }

  async function fetchCrossRefMetadata(doi) {
    try {
      const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
      const resp = await Zotero.HTTP.request("GET", url, {
        headers: { Accept: "application/json", "User-Agent": "Tsking-PDF-Downloader/1.3.0" },
        timeout: 10000,
        responseType: "text",
        successCodes: false
      });
      if (resp.status !== 200 || !resp.responseText) return null;
      const msg = JSON.parse(resp.responseText)?.message;
      if (!msg) return null;
      const year = msg?.published?.["date-parts"]?.[0]?.[0] || msg?.issued?.["date-parts"]?.[0]?.[0] || "";
      const authors = (msg.author || []).map((a) => ({
        firstName: a.given || "",
        lastName: a.family || a.name || "",
        creatorType: "author"
      })).filter((c) => c.lastName || c.firstName);
      let abstract = msg.abstract || "";
      if (abstract && typeof InstPDF_Core?.cleanJatsAbstract === "function") {
        abstract = InstPDF_Core.cleanJatsAbstract(abstract);
      } else if (abstract) {
        abstract = abstract.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      }
      return {
        title: Array.isArray(msg.title) ? String(msg.title[0] || "") : String(msg.title || ""),
        authors,
        year: year ? String(year) : "",
        journal: Array.isArray(msg["container-title"]) ? String(msg["container-title"][0] || "") : "",
        volume: msg.volume || "",
        issue: msg.issue || "",
        pages: msg.page || "",
        abstract
      };
    } catch (e) {
      return null;
    }
  }

  async function importEntries({
    entries = [],
    collectionKey,
    collectionName,
    createCollectionName,
    skipDuplicates = true,
    fetchCrossRef = true,
    dryRun = false,
    libraryID
  } = {}) {
    const libID = getDefaultLibraryID(libraryID);
    const existingDoiMap = await buildExistingDoiMap(libID);

    let targetCol = null;
    let targetInfo = null;
    let createdColId = null;

    if (collectionKey || collectionName) {
      const found = findCollection({ collectionKey, collectionName, libraryID: libID });
      if (found.found) {
        targetCol = found.collection;
        targetInfo = found.info;
      } else if (createCollectionName) {
        // will create below
      } else if (collectionName) {
        createCollectionName = collectionName;
      } else {
        return { ok: false, error: found.error };
      }
    }

    if (!targetCol && createCollectionName) {
      if (dryRun) {
        targetInfo = { name: createCollectionName, willCreate: true };
      } else {
        const c = await createCollection({ name: createCollectionName, libraryID: libID, dryRun: false });
        if (!c.ok) return c;
        const f = findCollection({ collectionKey: c.collection.key, libraryID: libID });
        targetCol = f.collection;
        targetInfo = c.collection;
        if (!c.existed) createdColId = targetCol.id;
      }
    }

    const toCreate = [];
    const duplicates = [];
    const seenInputDois = new Set();

    for (const rawEntry of entries) {
      const doi = normalizeDoi(rawEntry.doi || "");
      const lower = doi.toLowerCase();
      if (lower) {
        if (seenInputDois.has(lower)) continue;
        seenInputDois.add(lower);
        if (skipDuplicates && existingDoiMap.has(lower)) {
          duplicates.push({ doi, existingItem: existingDoiMap.get(lower) });
          continue;
        }
      }
      toCreate.push({ ...rawEntry, doi });
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        totalInput: entries.length,
        willCreate: toCreate.length,
        duplicates: duplicates.length,
        targetCollection: targetInfo,
        sampleEntries: toCreate.slice(0, 8).map((e) => ({ doi: e.doi, title: e.title || e.doi }))
      };
    }

    const undoSteps = [];
    const createdItemKeys = [];
    const linkedItemKeys = [];
    const failed = [];

    // Link existing duplicate items to target collection if requested
    if (targetCol) {
      for (const dup of duplicates) {
        try {
          const item = dup.existingItem;
          const cols = new Set(typeof item.getCollections === "function" ? item.getCollections() : []);
          if (!cols.has(targetCol.id)) {
            item.addToCollection(targetCol.id);
            await item.saveTx();
            undoSteps.push({ type: "remove_from_collection", itemID: item.id, collectionID: targetCol.id });
            linkedItemKeys.push(item.key || String(item.id));
          }
        } catch (e) {}
      }
    }

    // Create new items with bounded CrossRef enrichment concurrency = 3
    let idx = 0;
    const workerCount = Math.min(3, Math.max(1, toCreate.length));
    const workers = [];

    async function importWorker() {
      while (idx < toCreate.length) {
        const entry = toCreate[idx++];
        try {
          let meta = { ...entry };
          if (fetchCrossRef && meta.doi && !meta.title) {
            const cr = await fetchCrossRefMetadata(meta.doi);
            if (cr) {
              meta = {
                ...cr,
                ...meta,
                title: meta.title || cr.title,
                authors: (meta.authors && meta.authors.length > 0) ? meta.authors : cr.authors,
                year: meta.year || cr.year,
                journal: meta.journal || cr.journal,
                volume: meta.volume || cr.volume,
                issue: meta.issue || cr.issue,
                pages: meta.pages || cr.pages,
                abstract: meta.abstract || cr.abstract
              };
            }
          }

          const item = new Zotero.Item(meta.itemType || "journalArticle");
          item.libraryID = libID;
          if (meta.title) item.setField("title", meta.title);
          else if (meta.doi) item.setField("title", meta.doi);
          if (meta.doi) item.setField("DOI", meta.doi);
          if (meta.year) item.setField("date", String(meta.year));
          if (meta.journal) item.setField("publicationTitle", meta.journal);
          if (meta.volume) item.setField("volume", String(meta.volume));
          if (meta.issue) item.setField("issue", String(meta.issue));
          if (meta.pages) item.setField("pages", String(meta.pages));
          if (meta.url) item.setField("url", String(meta.url));
          if (meta.abstract) item.setField("abstractNote", String(meta.abstract));

          if (Array.isArray(meta.authors) && meta.authors.length > 0) {
            const creators = meta.authors
              .map((a) => (typeof a === "string" ? parseAuthorName(a) : a))
              .filter(Boolean);
            if (creators.length > 0 && typeof item.setCreators === "function") {
              item.setCreators(creators);
            }
          }

          if (Array.isArray(meta.tags)) {
            for (const t of meta.tags) {
              if (t) item.addTag(String(t));
            }
          }

          if (targetCol) {
            item.addToCollection(targetCol.id);
          }

          await item.saveTx();
          createdItemKeys.push(item.key || String(item.id));
          undoSteps.push({ type: "delete_item", itemID: item.id, itemKey: item.key });
        } catch (e) {
          failed.push({ doi: entry.doi || "", title: entry.title || "", error: e.message || String(e) });
        }
      }
    }

    for (let i = 0; i < workerCount; i++) workers.push(importWorker());
    await Promise.all(workers);

    if (createdColId) {
      undoSteps.push({ type: "delete_collection", collectionID: createdColId });
    }

    const undoId =
      undoSteps.length > 0
        ? pushUndoRecord({
            description: `导入 ${createdItemKeys.length} 篇文献${targetInfo ? ` 到「${targetInfo.name}」` : ""}`,
            steps: undoSteps
          })
        : null;

    return {
      ok: true,
      undoId,
      createdCount: createdItemKeys.length,
      linkedExistingCount: linkedItemKeys.length,
      skippedDuplicateCount: duplicates.length - linkedItemKeys.length,
      failedCount: failed.length,
      createdItemKeys,
      linkedItemKeys,
      failed,
      targetCollection: targetInfo
    };
  }

  async function importDois({
    dois = [],
    rawText = "",
    itemsMetadata = [],
    collectionKey,
    collectionName,
    createCollectionName,
    skipDuplicates = true,
    fetchCrossRef = true,
    dryRun = false,
    libraryID
  } = {}) {
    const entries = [];
    for (const m of itemsMetadata || []) {
      if (m && (m.doi || m.title)) entries.push(m);
    }
    const doiList = [
      ...(Array.isArray(dois) ? dois : []),
      ...extractDoisFromText(rawText)
    ];
    for (const d of doiList) {
      const clean = normalizeDoi(d);
      if (clean) entries.push({ doi: clean });
    }
    if (!entries.length) {
      return { ok: false, error: "未解析到任何有效 DOI 或文献条目" };
    }
    return importEntries({
      entries,
      collectionKey,
      collectionName,
      createCollectionName,
      skipDuplicates,
      fetchCrossRef,
      dryRun,
      libraryID
    });
  }

  async function importRisText({
    risText = "",
    collectionKey,
    collectionName,
    createCollectionName,
    skipDuplicates = true,
    dryRun = false,
    libraryID
  } = {}) {
    const entries = parseRisText(risText);
    if (!entries.length) {
      return { ok: false, error: "未能从 RIS 文本中解析出有效文献条目" };
    }
    return importEntries({
      entries,
      collectionKey,
      collectionName,
      createCollectionName,
      skipDuplicates,
      fetchCrossRef: false,
      dryRun,
      libraryID
    });
  }

  async function undoLastAction({ undoId, count = 1 } = {}) {
    if (_undoStack.length === 0) {
      return { ok: false, error: "没有可撤销的操作记录" };
    }

    const targets = [];
    if (undoId) {
      const idx = _undoStack.findIndex((u) => u.undoId === undoId);
      if (idx === -1) return { ok: false, error: `未找到撤销记录 ${undoId}` };
      targets.push(_undoStack.splice(idx, 1)[0]);
    } else {
      const n = Math.max(1, Math.min(10, Number(count) || 1));
      for (let i = 0; i < n && _undoStack.length > 0; i++) {
        targets.push(_undoStack.pop());
      }
    }

    const undone = [];
    const errors = [];

    for (const rec of targets) {
      let stepErrors = 0;
      const steps = [...(rec.steps || [])].reverse();
      for (const step of steps) {
        try {
          if (step.type === "remove_tags" || step.type === "add_tags" || step.type === "add_to_collection" || step.type === "remove_from_collection" || step.type === "delete_item") {
            const item = typeof Zotero.Items.getAsync === "function"
              ? await Zotero.Items.getAsync(step.itemID)
              : Zotero.Items.get(step.itemID);
            if (!item) continue;
            if (step.type === "remove_tags") {
              for (const t of step.tags || []) item.removeTag(t);
            } else if (step.type === "add_tags") {
              for (const t of step.tags || []) item.addTag(t);
            } else if (step.type === "add_to_collection") {
              item.addToCollection(step.collectionID);
            } else if (step.type === "remove_from_collection") {
              item.removeFromCollection(step.collectionID);
            } else if (step.type === "delete_item") {
              item.deleted = true;
            }
            await item.saveTx();
          } else if (step.type === "delete_collection") {
            const col = typeof Zotero.Collections.get === "function" ? Zotero.Collections.get(step.collectionID) : null;
            if (col && typeof col.eraseTx === "function") {
              await col.eraseTx();
            }
          }
        } catch (e) {
          stepErrors++;
          errors.push(e.message || String(e));
        }
      }
      undone.push({ undoId: rec.undoId, description: rec.description, stepErrors });
    }

    return {
      ok: errors.length === 0,
      undone,
      remainingUndoCount: _undoStack.length,
      errors
    };
  }

  function getUndoHistory() {
    return _undoStack
      .slice()
      .reverse()
      .map((u) => ({
        undoId: u.undoId,
        timestamp: u.timestamp,
        description: u.description,
        stepCount: (u.steps || []).length
      }));
  }

  return {
    listCollections,
    findCollection,
    resolveItemsByKeys,
    auditCollection,
    searchItems,
    searchScholarly,
    createCollection,
    organizeItems,
    importDois,
    importRisText,
    extractDoisFromText,
    parseRisText,
    undoLastAction,
    getUndoHistory,
    serializeItem
  };
})();
