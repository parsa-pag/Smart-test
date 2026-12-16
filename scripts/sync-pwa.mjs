#!/usr/bin/env node
/**
 * Builds/updates /pwa/index.html, /pwa/account_sync.js, and /pwa/logo.png from
 * the canonical Android WebView assets so Android and iPhone PWA share 100% identical logic & UI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const assetsDir = path.join(rootDir, 'app', 'src', 'main', 'assets');
const pwaDir = path.join(rootDir, 'pwa');

fs.mkdirSync(pwaDir, { recursive: true });

const srcHtml = fs.readFileSync(path.join(assetsDir, 'index.html'), 'utf8');
const srcAccountJs = fs.readFileSync(path.join(assetsDir, 'account_sync.js'), 'utf8');
const srcAssistantJs = fs.readFileSync(path.join(assetsDir, 'assistant.js'), 'utf8');

// Inject PWA manifest + apple-touch-icon links cleanly and strip Android-only file:///android_res/font rule
let pwaHtml = srcHtml.replace(
  '<title>PAG Smart Sheet</title>',
  '<link rel="manifest" href="./manifest.webmanifest" />\n  <link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon-180.png" />\n  <link rel="icon" type="image/png" sizes="192x192" href="./icons/icon-192.png" />\n  <title>PAG Smart Sheet</title>'
);

pwaHtml = pwaHtml.replace(
  /@font-face\s*\{[\s\S]*?file:\/\/\/android_res\/font\/vazirmatn\.ttf[\s\S]*?\}\s*/g,
  ''
);

fs.writeFileSync(path.join(pwaDir, 'index.html'), pwaHtml, 'utf8');
fs.writeFileSync(path.join(pwaDir, 'account_sync.js'), srcAccountJs, 'utf8');
fs.writeFileSync(path.join(pwaDir, 'assistant.js'), srcAssistantJs, 'utf8');
const srcStudiousLauncher = fs.readFileSync(path.join(assetsDir, 'studious-launcher.js'), 'utf8');
fs.writeFileSync(path.join(pwaDir, 'studious-launcher.js'), srcStudiousLauncher, 'utf8');
const studiousPwaDir = path.join(pwaDir, 'studious');
fs.mkdirSync(studiousPwaDir, { recursive: true });
fs.copyFileSync(path.join(assetsDir, 'studious', 'index.html'), path.join(studiousPwaDir, 'index.html'));

const logoSrc = path.join(assetsDir, 'logo.png');
if (fs.existsSync(logoSrc)) {
  fs.copyFileSync(logoSrc, path.join(pwaDir, 'logo.png'));
}

console.log('[sync-pwa] Synced pwa/index.html, pwa/account_sync.js, pwa/assistant.js, and pwa/logo.png from app/src/main/assets/');
