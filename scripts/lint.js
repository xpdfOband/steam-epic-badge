const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.join(__dirname, '..');

const JS_FILES = [
  'background.js',
  'content.js',
  'scripts/build.js',
  'scripts/lint.js',
  'scripts/version.js',
];

const NO_BOM_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'content.css',
  'data/epic_history.json',
  'package.json',
  'scripts/build.js',
  'scripts/lint.js',
  'scripts/auto_update_epic_history.py',
];

const errors = [];

// 1. UTF-8 BOM 检查
for (const relPath of NO_BOM_FILES) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing file: ${relPath}`);
    continue;
  }
  const buf = fs.readFileSync(fullPath);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`UTF-8 BOM detected in: ${relPath}`);
  }
}

// 2. JS 语法检查（node --check）
for (const relPath of JS_FILES) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) continue;
  try {
    execFileSync(process.execPath, ['--check', fullPath], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`Syntax error in ${relPath}: ${err.stderr ? err.stderr.toString().trim() : err.message}`);
  }
}

// 3. manifest.json 检查
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  if (manifest.manifest_version !== 3) {
    errors.push('manifest.json must use manifest_version 3');
  }
  if (manifest.version !== pkg.version) {
    errors.push(`Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`);
  }
  const matches = manifest.content_scripts?.[0]?.matches || [];
  if (matches.length !== 1 || matches[0] !== 'https://store.steampowered.com/app/*') {
    errors.push(`content_scripts.matches should only target /app/*, got: ${JSON.stringify(matches)}`);
  }
} catch (err) {
  errors.push(`manifest.json / package.json validation failed: ${err.message}`);
}

// 4. data/epic_history.json 基本结构与日期格式校验
try {
  const hist = JSON.parse(fs.readFileSync(path.join(rootDir, 'data/epic_history.json'), 'utf8'));
  if (!Array.isArray(hist.games) || hist.games.length === 0) {
    errors.push('data/epic_history.json must contain a non-empty games array');
  } else {
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    hist.games.forEach((g, idx) => {
      if (!g.title || typeof g.title !== 'string' || !g.title.trim()) {
        errors.push(`games[${idx}] has empty title`);
      }
      if (!Array.isArray(g.free_dates)) {
        errors.push(`games[${idx}] (${g.title}) missing free_dates array`);
        return;
      }
      g.free_dates.forEach((d, dIdx) => {
        if (!dateRe.test(d.start || '') || !dateRe.test(d.end || '')) {
          errors.push(`games[${idx}] (${g.title}) free_dates[${dIdx}] invalid date: ${d.start} - ${d.end}`);
        }
      });
    });
  }
} catch (err) {
  errors.push(`data/epic_history.json validation failed: ${err.message}`);
}

if (errors.length > 0) {
  console.error('Lint failed:');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log('Lint passed: no BOM, syntax OK, manifest & epic_history.json valid.');
