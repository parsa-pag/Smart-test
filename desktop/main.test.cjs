'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('desktop package points to the Electron entry point', () => {
  assert.equal(packageJson.main, 'desktop/main.cjs');
  assert.ok(fs.existsSync(path.join(__dirname, 'offline.html')));
});

test('desktop package includes the PWA runtime files', () => {
  assert.ok(packageJson.build.files.includes('desktop/**/*'));
  assert.equal(packageJson.build.appId, 'com.smarttestsheet.desktop');
});

test('Electron renderer has no Node.js access and uses isolation and sandboxing', () => {
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /webSecurity:\s*true/);
});

test('external navigation is restricted to HTTP and HTTPS and opened externally', () => {
  assert.match(main, /url\.protocol === 'https:' \|\| url\.protocol === 'http:'/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /will-navigate/);
  assert.match(main, /https:\/\/parsa-pag\.github\.io\/Smart-test\//);
  assert.match(main, /target\.origin === APP_ORIGIN/);
});

test('Windows installer and portable targets are configured', () => {
  const targets = packageJson.build.win.target.map(item => item.target);
  assert.deepEqual(targets, ['nsis', 'portable']);
  assert.ok(packageJson.build.nsis.deleteAppDataOnUninstall === false);
});
