#!/usr/bin/env node
/**
 * Read-only version consistency checker for PAG Smart Sheet.
 *
 * Authoritative base app version: app/build.gradle.kts (defaultConfig.versionName fallback).
 * CI workflows (.github/workflows/release.yml and windows-release.yml) append the run number
 * or stamp package.json at build time.
 * pwa/sw.js uses an independent cache-busting key (currently pag-smart-sheet-pwa-v5.6.0),
 * which is asserted by pwa/theme_engine.test.mjs and must not be changed blindly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function matchOrFail(content, regex, label) {
  const m = content.match(regex);
  if (!m) {
    throw new Error(`Could not locate ${label}`);
  }
  return m[1];
}

const gradle = read('app/build.gradle.kts');
const baseVersion = matchOrFail(
  gradle,
  /versionName\s*=\s*System\.getenv\("APP_VERSION_NAME"\)\?\.takeIf\s*\{[^}]*\}\s*\?:\s*"([^"]+)"/,
  'app/build.gradle.kts default versionName'
);

const checks = [
  {
    file: 'app/src/main/assets/account_sync.js',
    label: 'Android default appVersion',
    actual: matchOrFail(
      read('app/src/main/assets/account_sync.js'),
      /appVersion:\s*cfg\.appVersion\s*\|\|\s*'([^']+)'/,
      'account_sync.js default appVersion'
    ),
    expected: baseVersion,
  },
  {
    file: 'app/src/main/assets/account_sync.js',
    label: 'PWA fallback appVersion',
    actual: matchOrFail(
      read('app/src/main/assets/account_sync.js'),
      /appVersion:\s*'([^']+-pwa)'/,
      'account_sync.js PWA appVersion'
    ),
    expected: `${baseVersion}-pwa`,
  },
  {
    file: 'app/src/main/assets/index.html',
    label: 'Settings badge fallback version',
    actual: matchOrFail(
      read('app/src/main/assets/index.html'),
      /COMMUNITY\.getConfig\(\)\.versionName\)\s*\|\|\s*'([^']+)'/,
      'index.html settings badge fallback version'
    ),
    expected: baseVersion,
  },
  {
    file: 'app/src/main/assets/index.html',
    label: 'Update checker fallback version',
    actual: matchOrFail(
      read('app/src/main/assets/index.html'),
      /String\(cfg\.versionName\s*\|\|\s*'([^']+)'\)/,
      'index.html update checker fallback version'
    ),
    expected: baseVersion,
  },
  {
    file: 'app/src/main/assets/index.html',
    label: 'HTML export filename version',
    actual: matchOrFail(
      read('app/src/main/assets/index.html'),
      /const fname = 'PAG-Smart-Sheet-v([^']+)\.html'/,
      'index.html export filename'
    ),
    expected: baseVersion,
  },
  {
    file: 'app/src/main/java/com/smarttestsheet/app/MainActivity.java',
    label: 'Android default export filename version',
    actual: matchOrFail(
      read('app/src/main/java/com/smarttestsheet/app/MainActivity.java'),
      /sanitizeFilename\(filename,\s*"PAG-Smart-Sheet-v([^"]+)\.html"\)/,
      'MainActivity.java default export filename'
    ),
    expected: baseVersion,
  },
];

let failed = false;
console.log(`[version-check] Authoritative base version (app/build.gradle.kts): ${baseVersion}`);
for (const c of checks) {
  const ok = c.actual === c.expected;
  if (!ok) failed = true;
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${c.file} (${c.label}): actual=${c.actual}, expected=${c.expected}`);
}

const pkgVersion = JSON.parse(read('package.json')).version;
const swCache = matchOrFail(read('pwa/sw.js'), /const CACHE_NAME\s*=\s*'([^']+)'/, 'pwa/sw.js CACHE_NAME');
console.log(`  INFO package.json version: ${pkgVersion} (stamped by windows-release.yml during CI build)`);
console.log(`  INFO pwa/sw.js CACHE_NAME: ${swCache} (cache-busting key, intentionally independent of APK base version)`);

if (failed) {
  process.exit(1);
}
console.log('[version-check] All base version references match.');
