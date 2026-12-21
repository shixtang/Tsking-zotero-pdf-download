"use strict";
var InstPDF_XmlToMd = (() => {
  const NS = {
    ce: "http://www.elsevier.com/xml/common/dtd",
    ns1: "http://www.elsevier.com/xml/common/cals/dtd",
    ja: "http://www.elsevier.com/xml/ja/dtd",
    sb: "http://www.elsevier.com/xml/common/struct-bib/dtd"
  };

  // Use numeric DOM nodeType constants so this works in bootstrap sandboxes without global `Node`
  const ELEMENT_NODE = 1;
  const TEXT_NODE = 3;

  function createDOMParser() {
    if (typeof DOMParser === "function") {
      return new DOMParser();
    }
    const win =
      (typeof InstPDF_Utils !== "undefined" && InstPDF_Utils.getMainWindow()) ||
      (typeof Zotero !== "undefined" && Zotero.getMainWindow && Zotero.getMainWindow());
    if (win && typeof win.DOMParser === "function") {
      return new win.DOMParser();
    }
    throw new Error("DOMParser is not available in current scope");
  }

  function extractText(element) {
    if (!element) return "";

    const tag = element.localName;

    // Skip empty anchors and elements handled separately
    if (
      tag === "float-anchor" ||
      tag === "e-component" ||
      tag === "link" ||
      tag === "figure"
    ) {
      return "";
    }

    // Build inner text from children recursively
    let text = "";
    const children = element.childNodes || [];
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.nodeType === TEXT_NODE) {
        text += node.textContent;
      } else if (node.nodeType === ELEMENT_NODE) {
        text += extractText(node);
      }
    }

    const inner = text.replace(/\s+/g, " ").trim();

    if (tag === "bold") return inner ? `**${inner}**` : "";
    if (tag === "italic") return inner ? `*${inner}*` : "";
    if (tag === "sup") return inner ? `<sup>${inner}</sup>` : "";
    if (tag === "inf") return inner ? `<sub>${inner}</sub>` : "";
    if (tag === "hsp") return " ";
    if (tag === "display") {
      return inner ? `\n\n${inner}\n\n` : "";
    }

    return inner;
  }

  function escapeTableCell(str) {
    return String(str || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
  }

  function parseTable(table) {
    const rows = [];
    const headers = [];

    const captionElements = table.getElementsByTagNameNS(NS.ce, "caption");
    let caption = "Table";
    if (captionElements.length > 0) {
      const simpleParas = captionElements[0].getElementsByTagNameNS(NS.ce, "simple-para");
      if (simpleParas.length > 0) {
        caption = extractText(simpleParas[0]).trim() || "Table";
      } else {
        const rawCaption = extractText(captionElements[0]).trim();
        if (rawCaption) caption = rawCaption;
      }
    }

    const tgroups = table.getElementsByTagNameNS(NS.ns1, "tgroup");
    if (tgroups.length === 0) {
      return `### ${caption}\n\n*No table data found*\n\n`;
    }

    const tgroup = tgroups[0];

    const theads = tgroup.getElementsByTagNameNS(NS.ns1, "thead");
    for (let i = 0; i < theads.length; i++) {
      const rowNodes = theads[i].getElementsByTagNameNS(NS.ns1, "row");
      for (let j = 0; j < rowNodes.length; j++) {
        const cells = rowNodes[j].getElementsByTagNameNS(NS.ce, "entry");
        const headerCells = [];
        for (let k = 0; k < cells.length; k++) {
          headerCells.push(escapeTableCell(extractText(cells[k])));
        }
        if (headerCells.length > 0) headers.push(headerCells);
      }
    }

    const tbodies = tgroup.getElementsByTagNameNS(NS.ns1, "tbody");
    for (let i = 0; i < tbodies.length; i++) {
      const rowNodes = tbodies[i].getElementsByTagNameNS(NS.ns1, "row");
      for (let j = 0; j < rowNodes.length; j++) {
        const cells = rowNodes[j].getElementsByTagNameNS(NS.ce, "entry");
        const rowCells = [];
        for (let k = 0; k < cells.length; k++) {
          rowCells.push(escapeTableCell(extractText(cells[k])));
        }
        if (rowCells.length > 0) rows.push(rowCells);
      }
    }

    let md = `### ${caption}\n\n`;
    if (headers.length > 0) {
      md += "| " + headers[0].join(" | ") + " |\n";
      md += "|" + headers[0].map(() => "---").join("|") + "|\n";
      for (let i = 1; i < headers.length; i++) {
        md += "| " + headers[i].join(" | ") + " |\n";
      }
    } else if (rows.length > 0) {
      // Ensure valid GFM table even if thead is absent
      const colCount = rows[0].length;
      md += "| " + new Array(colCount).fill("").join(" | ") + " |\n";
      md += "|" + new Array(colCount).fill("---").join("|") + "|\n";
    }
    for (const row of rows) {
      md += "| " + row.join(" | ") + " |\n";
    }
    return md + "\n\n";
  }

  function getAuthorAbstract(doc) {
    const paragraphs = [];
    const abstracts = doc.getElementsByTagNameNS(NS.ce, "abstract");
    for (let i = 0; i < abstracts.length; i++) {
      const abstract = abstracts[i];
      const cls = abstract.getAttribute("class");
      if (cls === "author" || !cls) {
        const paras = abstract.getElementsByTagNameNS(NS.ce, "simple-para");
        for (let j = 0; j < paras.length; j++) {
          const text = extractText(paras[j]).trim();
          if (text) paragraphs.push(text);
        }
        if (cls === "author" && paragraphs.length > 0) break;
      }
    }
    return paragraphs;
  }

  function getKeywords(doc) {
    const keywords = [];
    const heads = doc.getElementsByTagNameNS(NS.ja, "head");
    for (let i = 0; i < heads.length; i++) {
      const keywordGroups = heads[i].getElementsByTagNameNS(NS.ce, "keywords");
      for (let j = 0; j < keywordGroups.length; j++) {
        const keywordEls = keywordGroups[j].getElementsByTagNameNS(NS.ce, "keyword");
        for (let k = 0; k < keywordEls.length; k++) {
          const texts = keywordEls[k].getElementsByTagNameNS(NS.ce, "text");
          for (let m = 0; m < texts.length; m++) {
            const text = extractText(texts[m]).trim();
            if (text) keywords.push(text);
          }
        }
      }
    }
    return keywords;
  }

  // Recursively walk direct children of a <ce:section> to prevent duplicating nested subsections
  function processSection(section, depth, renderedTables) {
    let md = "";
    const level = Math.min(6, Math.max(2, depth));
    const headingPrefix = "#".repeat(level);
    const children = section.childNodes || [];

    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType !== ELEMENT_NODE) continue;
      if (child.namespaceURI !== NS.ce) continue;

      const local = child.localName;
      if (local === "section-title") {
        const titleText = extractText(child).trim();
        if (titleText) md += `${headingPrefix} ${titleText}\n\n`;
      } else if (local === "para" || local === "simple-para") {
        const text = extractText(child).trim();
        if (text) md += `${text}\n\n`;
      } else if (local === "table") {
        if (!renderedTables.has(child)) {
          renderedTables.add(child);
          md += parseTable(child);
        }
      } else if (local === "section") {
        md += processSection(child, depth + 1, renderedTables);
      }
    }

    return md;
  }

  function elsevierToMarkdown(xmlString) {
    const parser = createDOMParser();
    const doc = parser.parseFromString(xmlString, "application/xml");

    const parserError = doc.getElementsByTagName("parsererror")[0];
    if (parserError) {
      throw new Error("XML parse error: " + extractText(parserError));
    }

    let md = "";

    // Title: prefer the one inside <ja:head>
    let title = "Untitled";
    const heads = doc.getElementsByTagNameNS(NS.ja, "head");
    for (let i = 0; i < heads.length; i++) {
      const titles = heads[i].getElementsByTagNameNS(NS.ce, "title");
      if (titles.length > 0) {
        const t = extractText(titles[0]).trim();
        if (t) {
          title = t;
          break;
        }
      }
    }
    if (title === "Untitled") {
      const fallbackTitles = doc.getElementsByTagNameNS(NS.ce, "title");
      if (fallbackTitles.length > 0) {
        const t = extractText(fallbackTitles[0]).trim();
        if (t) title = t;
      }
    }
    md += `# ${title}\n\n`;

    // Abstract (author abstract)
    const abstractParagraphs = getAuthorAbstract(doc);
    if (abstractParagraphs.length > 0) {
      md += "## Abstract\n\n";
      md += abstractParagraphs.join("\n\n") + "\n\n";
    }

    // Keywords
    const keywords = getKeywords(doc);
    if (keywords.length > 0) {
      md += `**Keywords:** ${keywords.join(", ")}\n\n`;
    }

    // Body sections (direct top-level <ce:section> children of <ce:sections>, recursing cleanly)
    const renderedTables = new Set();
    const sectionsContainers = doc.getElementsByTagNameNS(NS.ce, "sections");
    for (let i = 0; i < sectionsContainers.length; i++) {
      const container = sectionsContainers[i];
      const children = container.childNodes || [];
      for (let j = 0; j < children.length; j++) {
        const child = children[j];
        if (child.nodeType !== ELEMENT_NODE || child.namespaceURI !== NS.ce) continue;
        if (child.localName === "section") {
          md += processSection(child, 2, renderedTables);
        } else if (child.localName === "para" || child.localName === "simple-para") {
          const text = extractText(child).trim();
          if (text) md += `${text}\n\n`;
        } else if (child.localName === "table" && !renderedTables.has(child)) {
          renderedTables.add(child);
          md += parseTable(child);
        }
      }
    }

    // Tables outside of sections (e.g., in ce:floats) — avoid duplicates
    const allTables = doc.getElementsByTagNameNS(NS.ce, "table");
    for (let i = 0; i < allTables.length; i++) {
      const table = allTables[i];
      if (!renderedTables.has(table)) {
        renderedTables.add(table);
        md += parseTable(table);
      }
    }

    return md;
  }

  return {
    elsevierToMarkdown
  };
})();
