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
const feedbackURL = process.env.TSKING_FEEDBACK_URL || '';
if (feedbackURL && !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/feedback$/.test(feedbackURL)) {
  throw new Error('Expected a public HTTPS feedback endpoint ending in /feedback');
}
const releasesDir = path.join(__dirname, 'releases');
if (!fs.existsSync(releasesDir)) {
  fs.mkdirSync(releasesDir, { recursive: true });
}
const outFile = path.join(releasesDir, `tsking-research-assistant-v${version}.xpi`);

// 2. Collect directories and files, and run syntax / XML checks
const dirsToPack = [];
const filesToPack = [];

function walk(dirPath, relDir) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_NAMES.has(entry.name)) continue;
    const fullPath = path.join(dirPath, entry.name);
    const relPath = relDir ? relDir + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Refusing symlink in plugin: ' + relPath);
    if (entry.isDirectory()) {
      if (!/^(?:chrome|chrome\/content(?:\/icons|\/scripts(?:\/core)?)?|locale(?:\/[\w-]+)?)$/.test(relPath)) {
        throw new Error('Unexpected plugin directory: ' + relPath);
      }
      // Explicit trailing-slash directory entries are required by Zotero 10's
      // aomStartup.enumerateJARSubtree() when discovering locale/<lang>/*.ftl
      dirsToPack.push(relPath + '/');
      walk(fullPath, relPath);
    } else {
      if (!/^(?:bootstrap\.js|manifest\.json|prefs\.js|chrome\/content\/(?:(?:ai-panel|download-center|prefs|prefs-ui)\.(?:js|css|xhtml)|icons\/icon\.png|scripts\/core\/[\w-]+\.js)|locale\/[\w-]+\/instpdf\.ftl)$/.test(relPath)) {
        throw new Error('Unexpected plugin resource: ' + relPath);
      }
      filesToPack.push({ fullPath, relDir, relPath });
    }
  }
}

walk(srcDir, '');

// Only public defaults belong in a distributable. Never read any user's profile.
const publicDefaults = {
  aiApiBaseUrl: 'https://api.openai.com/v1', aiModel: 'gpt-4o-mini',
  aiApiKey: '', elsevierApiKey: '', elsevierInstToken: '', wileyTdmToken: '',
  localApiToken: '', outputDirPath: '', aiSystemPromptExtra: '', userAgent: '',
  publishers: '{}', discoveredPublishers: '{}'
};
const required = new Set(Object.keys(publicDefaults));
for (const line of fs.readFileSync(path.join(srcDir, 'prefs.js'), 'utf8').split(/\r?\n/)) {
  if (!line.trim() || line.trim().startsWith('//')) continue;
  const m = line.match(/^pref\("extensions\.zotero\.instpdf\.(\w+)", (.+)\);$/);
  if (!m) throw new Error('Invalid plugin preference declaration');
  const key = m[1];
  let value;
  try { value = JSON.parse(m[2]); } catch { throw new Error('Invalid default for ' + key); }
  if (required.has(key)) {
    if (value !== publicDefaults[key]) throw new Error('Non-public default blocked: ' + key);
    required.delete(key);
  } else if (/key|token|secret|password/i.test(key)) {
    throw new Error('Unexpected credential preference: ' + key);
  }
}
if (required.size) throw new Error('Missing public defaults: ' + [...required].join(', '));
for (const file of filesToPack) {
  if (file.relPath.endsWith('.png')) continue;
  const text = fs.readFileSync(file.fullPath, 'utf8');
  if (/(?:\bsk-[\w-]{16,}|\binstpdf_[0-9a-f]{48}\b|https?:\/\/(?:192\.168\.|10\.\d+\.|172\.(?:1[6-9]|2\d|3[01])\.))/i.test(text)) {
    throw new Error('Possible personal configuration in ' + file.relPath);
  }
}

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

// Fail the build if the declared parser is missing or any XHTML is malformed.
{
  const { DOMParser } = require('@xmldom/xmldom');
  const xhtmlFiles = filesToPack.filter((f) => f.relPath.endsWith('.xhtml'));
  for (const file of xhtmlFiles) {
    const content = fs.readFileSync(file.fullPath, 'utf8');
    const errors = [];
    new DOMParser({
      errorHandler: {
        warning: (msg) => errors.push(msg),
        error: (msg) => errors.push(msg),
        fatalError: (msg) => errors.push(msg)
      }
    }).parseFromString(content, 'application/xml');
    if (errors.length > 0) {
      console.error(`XHTML parse error in ${file.relPath}:`, errors.join('; '));
      process.exit(1);
    }
  }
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
  if (feedbackURL && file.relPath === 'chrome/content/scripts/core/feedback.js') {
    const src = fs.readFileSync(file.fullPath, 'utf8');
    if (!src.includes('const endpoint = "";')) throw new Error('Feedback endpoint marker missing');
    zip.addFile(file.relPath, Buffer.from(src.replace('const endpoint = "";', 'const endpoint = ' + JSON.stringify(feedbackURL) + ';')));
    continue;
  }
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
