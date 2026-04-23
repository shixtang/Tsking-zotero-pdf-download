const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const srcDir = path.join(__dirname, 'zotero-pdf-downloader');

// Read version from manifest.json
let version = '1.0.0';
try {
  const manifestPath = path.join(srcDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  version = manifest.version || version;
} catch (e) {
  console.error('Failed to read manifest version:', e.message);
}

const outFile = path.join(__dirname, `tsking-pdf-download-v${version}.xpi`);

if (!fs.existsSync(srcDir)) {
  console.error('Source directory not found:', srcDir);
  process.exit(1);
}

// Remove old XPI if exists
if (fs.existsSync(outFile)) {
  fs.unlinkSync(outFile);
  console.log('Removed old:', outFile);
}

const zip = new AdmZip();

function addDir(dirPath, zipPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const relativePath = zipPath ? zipPath + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      addDir(fullPath, relativePath);
    } else {
      zip.addLocalFile(fullPath, zipPath);
    }
  }
}

addDir(srcDir, '');
zip.writeZip(outFile);
console.log('Packed:', outFile);
