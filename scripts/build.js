const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const RUNTIME_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'content.css',
  'data/epic_history.json',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'icons/epic-games.jpg',
];

function copyFile(src, dest) {
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  fs.copyFileSync(src, dest);
}

function createZip(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) {
    fs.unlinkSync(zipPath);
  }

  if (process.platform === 'win32') {
    const psCmd = `Compress-Archive -Path '${sourceDir}\\*' -DestinationPath '${zipPath}' -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-r', zipPath, '.'], {
      cwd: sourceDir,
      stdio: 'inherit',
    });
  }
}

function build() {
  console.log('Starting build...');

  const manifestPath = path.join(rootDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const version = manifest.version;

  if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
  fs.mkdirSync(distDir, { recursive: true });

  for (const relPath of RUNTIME_FILES) {
    const srcPath = path.join(rootDir, relPath);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Required runtime file missing: ${relPath}`);
    }
    copyFile(srcPath, path.join(distDir, relPath));
    console.log(`Copied: ${relPath}`);
  }

  const zipName = `steam-epic-badge-v${version}.zip`;
  const zipPath = path.join(rootDir, zipName);
  createZip(distDir, zipPath);

  const stat = fs.statSync(zipPath);
  console.log(`Created package: ${zipName} (${(stat.size / 1024).toFixed(1)} KB)`);
  console.log('Build completed successfully!');
}

build();
