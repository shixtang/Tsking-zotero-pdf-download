"use strict";
var InstPDF_XmlToMd = (() => {
  const NS = {
    ce: "http://www.elsevier.com/xml/common/dtd",
    ns1: "http://www.elsevier.com/xml/common/cals/dtd",
    ja: "http://www.elsevier.com/xml/ja/dtd",
    sb: "http://www.elsevier.com/xml/common/struct-bib/dtd"
  };

  function extractText(element) {
    if (!element) return "";

    const tag = element.localName;

    // Skip empty anchors and elements handled separately
    if (tag === "float-anchor" || tag === "e-component" || tag === "link" || tag === "figure") {
      return "";
    }

    // Build inner text from children recursively
    let text = "";
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        text += extractText(node);
      }
    }

    // Normalize whitespace
    const inner = text.replace(/\s+/g, " ").trim();

    // Apply Markdown formatting for inline elements
    if (tag === "bold") return `**${inner}**`;
    if (tag === "italic") return `*${inner}*`;
    if (tag === "sup") return `<sup>${inner}</sup>`;
    if (tag === "inf") return `<sub>${inner}</sub>`;
    if (tag === "hsp") return " ";
    if (tag === "display") {
      return inner ? `\n\n${inner}\n\n` : "";
    }

    return inner;
  }

  function parseTable(table) {
    const rows = [];
    const headers = [];

    const captionElements = table.getElementsByTagNameNS(NS.ce, "caption");
    let caption = "Table";
    if (captionElements.length > 0) {
      const simpleParas = captionElements[0].getElementsByTagNameNS(NS.ce, "simple-para");
      if (simpleParas.length > 0) {
        caption = extractText(simpleParas[0]).trim();
      }
    }

    const tgroups = table.getElementsByTagNameNS(NS.ns1, "tgroup");
    if (tgroups.length === 0) {
      return `### ${caption}\n\n*No table data found*\n\n`;
    }

    const tgroup = tgroups[0];

    const theads = tgroup.getElementsByTagNameNS(NS.ns1, "thead");
    for (const thead of theads) {
      const rowNodes = thead.getElementsByTagNameNS(NS.ns1, "row");
      for (const row of rowNodes) {
        const cells = row.getElementsByTagNameNS(NS.ce, "entry");
        const headerCells = [];
        for (const cell of cells) {
          headerCells.push(extractText(cell).trim());
        }
        headers.push(headerCells);
      }
    }

    const tbodies = tgroup.getElementsByTagNameNS(NS.ns1, "tbody");
    for (const tbody of tbodies) {
      const rowNodes = tbody.getElementsByTagNameNS(NS.ns1, "row");
      for (const row of rowNodes) {
        const cells = row.getElementsByTagNameNS(NS.ce, "entry");
        const rowCells = [];
        for (const cell of cells) {
          rowCells.push(extractText(cell).trim());
        }
        rows.push(rowCells);
      }
    }

    let md = `### ${caption}\n\n`;
    if (headers.length > 0) {
      for (const headerRow of headers) {
        md += "| " + headerRow.join(" | ") + " |\n";
        md += "|" + headerRow.map(() => "---").join("|") + "|\n";
      }
    }
    for (const row of rows) {
      md += "| " + row.join(" | ") + " |\n";
    }
    return md + "\n\n";
  }

  function getAuthorAbstract(doc) {
    const paragraphs = [];
    const abstracts = doc.getElementsByTagNameNS(NS.ce, "abstract");
    for (const abstract of abstracts) {
      if (abstract.getAttribute("class") === "author") {
        const paras = abstract.getElementsByTagNameNS(NS.ce, "simple-para");
        for (const para of paras) {
          const text = extractText(para).trim();
          if (text) paragraphs.push(text);
        }
      }
    }
    return paragraphs;
  }

  function getKeywords(doc) {
    const keywords = [];
    const heads = doc.getElementsByTagNameNS(NS.ja, "head");
    for (const head of heads) {
      const keywordGroups = head.getElementsByTagNameNS(NS.ce, "keywords");
      for (const kg of keywordGroups) {
        const keywordEls = kg.getElementsByTagNameNS(NS.ce, "keyword");
        for (const kw of keywordEls) {
          const texts = kw.getElementsByTagNameNS(NS.ce, "text");
          for (const t of texts) {
            const text = extractText(t).trim();
            if (text) keywords.push(text);
          }
        }
      }
    }
    return keywords;
  }

  function processSection(section) {
    let md = "";
    const secTitles = section.getElementsByTagNameNS(NS.ce, "section-title");
    if (secTitles.length > 0) {
      md += `## ${extractText(secTitles[0]).trim()}\n\n`;
    }

    const paras = section.getElementsByTagNameNS(NS.ce, "para");
    for (const para of paras) {
      const text = extractText(para).trim();
      if (text) md += `${text}\n\n`;
    }

    const tables = section.getElementsByTagNameNS(NS.ce, "table");
    for (const table of tables) {
      md += parseTable(table);
    }

    return md;
  }

  function elsevierToMarkdown(xmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlString, "application/xml");

    const parserError = doc.querySelector("parsererror");
    if (parserError) {
      throw new Error("XML parse error: " + extractText(parserError));
    }

    let md = "";

    // Title: use the one inside <ja:head>
    let title = "Untitled";
    const heads = doc.getElementsByTagNameNS(NS.ja, "head");
    for (const head of heads) {
      const titles = head.getElementsByTagNameNS(NS.ce, "title");
      if (titles.length > 0) {
        title = extractText(titles[0]).trim();
        break;
      }
    }
    md += `# ${title}\n\n`;

    // Abstract (author abstract only)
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

    // Body sections only (exclude appendices and bibliography)
    const sectionsContainers = doc.getElementsByTagNameNS(NS.ce, "sections");
    for (const sectionsContainer of sectionsContainers) {
      const sections = sectionsContainer.getElementsByTagNameNS(NS.ce, "section");
      for (const section of sections) {
        md += processSection(section);
      }
    }

    // Tables outside of sections (e.g., in ce:floats) — avoid duplicates
    const sectionTables = new Set();
    for (const sectionsContainer of sectionsContainers) {
      const tables = sectionsContainer.getElementsByTagNameNS(NS.ce, "table");
      for (const table of tables) {
        sectionTables.add(table);
      }
    }
    const allTables = doc.getElementsByTagNameNS(NS.ce, "table");
    for (const table of allTables) {
      if (!sectionTables.has(table)) {
        md += parseTable(table);
      }
    }

    return md;
  }

  return {
    elsevierToMarkdown
  };
})();
