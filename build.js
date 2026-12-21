const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const srcDir = path.join(__dirname, 'zotero-pdf-downloader');
const EXCLUDED_NAMES = new Set(['README.md', '.DS_Store', 'Thumbs.db']);

if (!fs.existsSync(srcDir)) {
  console.error('Source directory not found:', srcDir);
  process.exit(1);
}

// 1. Validate manifest.json
const manifestPath = path.join(srcDir, 'manifest.json');
let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.error('Invalid manifest.json:', e.message);
  process.exit(1);
}

const zoteroApp = manifest.applications && manifest.applications.zotero;
if (
  !manifest.version ||
  !zoteroApp ||
  !zoteroApp.id ||
  !zoteroApp.update_url ||
  !zoteroApp.strict_min_version ||
  !zoteroApp.strict_max_version
) {
  console.error(
    'manifest.json missing required Zotero compatibility fields (version, id, update_url, strict_min_version, strict_max_version)'
  );
  process.exit(1);
}

const version = manifest.version;
const releasesDir = path.join(__dirname, 'releases');
if (!fs.existsSync(releasesDir)) {
  fs.mkdirSync(releasesDir, { recursive: true });
}
const outFile = path.join(releasesDir, `tsking-pdf-download-v${version}.xpi`);

// 2. Collect directories and files, and run syntax / XML checks
const dirsToPack = [];
const filesToPack = [];

function walk(dirPath, relDir) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    const relPath = relDir ? relDir + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      // Explicit trailing-slash directory entries are required by Zotero 10's
      // aomStartup.enumerateJARSubtree() when discovering locale/<lang>/*.ftl
      dirsToPack.push(relPath + '/');
      walk(fullPath, relPath);
    } else {
      filesToPack.push({ fullPath, relDir, relPath });
    }
  }
}

walk(srcDir, '');

let syntaxErrors = 0;
for (const file of filesToPack) {
  if (file.relPath.endsWith('.js')) {
    try {
      const code = fs.readFileSync(file.fullPath, 'utf8');
      new vm.Script(code, { filename: file.relPath });
    } catch (e) {
      console.error(`JS syntax error in ${file.relPath}:`, e.message);
      syntaxErrors++;
    }
  }
}

if (syntaxErrors > 0) {
  console.error(`Aborting build due to ${syntaxErrors} JS syntax error(s).`);
  process.exit(1);
}

// Validate prefs.xhtml well-formedness if @xmldom/xmldom is installed
try {
  const { DOMParser } = require('@xmldom/xmldom');
  const xhtmlFiles = filesToPack.filter((f) => f.relPath.endsWith('.xhtml'));
  for (const file of xhtmlFiles) {
    const content = fs.readFileSync(file.fullPath, 'utf8');
    const errors = [];
    new DOMParser({
      errorHandler: {
        warning: () => {},
        error: (msg) => errors.push(msg),
        fatalError: (msg) => errors.push(msg)
      }
    }).parseFromString(content, 'application/xml');
    if (errors.length > 0) {
      console.error(`XHTML parse error in ${file.relPath}:`, errors.join('; '));
      process.exit(1);
    }
  }
} catch (e) {
  // Optional dependency; skip if unavailable
}

// 3. Pack XPI
if (fs.existsSync(outFile)) {
  fs.unlinkSync(outFile);
  console.log('Removed old:', path.basename(outFile));
}

const zip = new AdmZip();
for (const dirEntry of dirsToPack) {
  zip.addFile(dirEntry, Buffer.alloc(0));
}
for (const file of filesToPack) {
  zip.addLocalFile(file.fullPath, file.relDir);
}
zip.writeZip(outFile);

// 4. Sync update.json for Zotero auto-updates (AddonUpdateChecker schema)
const xpiBuf = fs.readFileSync(outFile);
const sha256 = crypto.createHash('sha256').update(xpiBuf).digest('hex');
const repoUrl = (manifest.homepage_url || 'https://github.com/shixtang/Tsking-zotero-pdf-download').replace(/\/+$/, '');
const xpiFileName = path.basename(outFile);
const updateManifest = {
  addons: {
    [zoteroApp.id]: {
      updates: [
        {
          version,
          update_link: `${repoUrl}/releases/download/v${version}/${xpiFileName}`,
          update_hash: `sha256:${sha256}`,
          applications: {
            zotero: {
              strict_min_version: zoteroApp.strict_min_version,
              strict_max_version: zoteroApp.strict_max_version
            }
          }
        }
      ]
    }
  }
};
const updateJsonPath = path.join(__dirname, 'update.json');
fs.writeFileSync(updateJsonPath, JSON.stringify(updateManifest, null, 2) + '\n', 'utf8');

const sizeKB = (xpiBuf.length / 1024).toFixed(1);
console.log(`Validated ${filesToPack.length} file(s) for Zotero ${zoteroApp.strict_min_version} – ${zoteroApp.strict_max_version}`);
console.log(`Packed: ${outFile} (${sizeKB} KB, sha256:${sha256})`);
console.log(`Updated: ${updateJsonPath}`);
