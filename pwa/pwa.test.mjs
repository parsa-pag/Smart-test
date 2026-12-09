import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const { E2EE_CRYPTO, SMART_MERGE } = require(path.join(rootDir, 'pwa', 'account_sync.js'));

test('PWA manifest, service worker, iOS meta tags, and icons are valid and complete', () => {
  const manifestPath = path.join(rootDir, 'pwa', 'manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.dir, 'rtl');
  assert.equal(manifest.lang, 'fa');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  manifest.icons.forEach(ic => {
    const icPath = path.join(rootDir, 'pwa', ic.src.replace(/^\.\//, ''));
    assert.ok(fs.existsSync(icPath), `Missing icon referenced in manifest: ${ic.src}`);
  });
  assert.ok(fs.existsSync(path.join(rootDir, 'pwa', 'icons', 'apple-touch-icon-180.png')));

  const swSrc = fs.readFileSync(path.join(rootDir, 'pwa', 'sw.js'), 'utf8');
  assert.match(swSrc, /APP_SHELL/);
  assert.match(swSrc, /pathname\.startsWith\('\/v1\/'\)/);
  assert.match(swSrc, /caches\.match\('\.\/index\.html'\)/);

  const pwaHtml = fs.readFileSync(path.join(rootDir, 'pwa', 'index.html'), 'utf8');
  assert.match(pwaHtml, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(pwaHtml, /rel="apple-touch-icon"/);
  assert.match(pwaHtml, /apple-mobile-web-app-status-bar-style/);
  assert.doesNotMatch(pwaHtml, /file:\/\/\/android_res\/font/);
  assert.match(pwaHtml, /src="account_sync\.js"/);

  // Extract inline script from both pwa/index.html and app/src/main/assets/index.html and syntax-check them
  for (const rel of ['pwa/index.html', 'app/src/main/assets/index.html']) {
    const html = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1])
      .filter(s => s.trim().length > 0);
    assert.ok(scripts.length >= 1, `Expected inline script in ${rel}`);
    scripts.forEach((code, idx) => {
      new vm.Script(code, { filename: `${rel}#script${idx}` });
    });
  }
});

test('E2EE_CRYPTO wraps/unwraps DEK cleanly across password change and rejects wrong key or AAD', async () => {
  const pass1 = 'StrongPass#2026';
  const pass2 = 'NewerPass#2026!';
  const encSalt1 = '0123456789abcdef0123456789abcdef';
  const encSalt2 = 'fedcba9876543210fedcba9876543210';

  const kek1 = await E2EE_CRYPTO.deriveKek(pass1, encSalt1, 50000);
  const dek = await E2EE_CRYPTO.generateMasterDek(true);
  const rawDek = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
  const wrapped1 = await E2EE_CRYPTO.wrapMasterDekWithKek(kek1, rawDek);

  // Unwrap with pass1 and re-wrap with pass2 (simulating password change keeping all cloud data readable)
  const unwrapped = await E2EE_CRYPTO.unwrapMasterDekBytesWithKek(kek1, wrapped1.wrappedDek, wrapped1.wrappedDekNonce);
  assert.deepEqual(unwrapped, rawDek);

  const kek2 = await E2EE_CRYPTO.deriveKek(pass2, encSalt2, 50000);
  const wrapped2 = await E2EE_CRYPTO.wrapMasterDekWithKek(kek2, unwrapped);
  const unwrapped2 = await E2EE_CRYPTO.unwrapMasterDekBytesWithKek(kek2, wrapped2.wrappedDek, wrapped2.wrappedDekNonce);
  assert.deepEqual(unwrapped2, rawDek);

  // Encrypt document at revision 3 and verify decryption + AAD tampering rejection
  const dekKey = await crypto.subtle.importKey('raw', unwrapped2, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const doc = { exams: [{ id: 'ex1', title: 'ریاضی', percent: 84 }], tasks: [] };
  const enc = await E2EE_CRYPTO.encryptDocument(dekKey, 'acc_test1', 'main', 3, doc);
  const dec = await E2EE_CRYPTO.decryptDocument(dekKey, 'acc_test1', 'main', 3, enc.ciphertext, enc.nonce);
  assert.deepEqual(dec, doc);

  await assert.rejects(
    E2EE_CRYPTO.decryptDocument(dekKey, 'acc_test1', 'main', 4, enc.ciphertext, enc.nonce)
  );
  await assert.rejects(
    E2EE_CRYPTO.decryptDocument(dekKey, 'acc_other', 'main', 3, enc.ciphertext, enc.nonce)
  );
});

test('SMART_MERGE merges Android and iOS PWA data deterministically without duplicates', () => {
  const androidDb = {
    version: 5,
    categories: [{ id: 1, name: 'فیزیک', color: '#38bdf8' }],
    tasks: [
      { id: 10, kind: 'day', date: '2026-04-01', title: 'مرور دینامیک', done: true, spent: 1800, updatedAt: 1000 },
      { id: 11, kind: 'day', date: '2026-04-02', title: 'تست نوسان', done: false, spent: 600, updatedAt: 1100 }
    ],
    sessions: [
      { id: 100, startTs: 10000, durationSec: 1800, catId: 1, taskId: 10, mode: 'free' }
    ],
    exams: [
      { id: 'ex1', ts: 50000, title: 'فیزیک جامع', percent: 75, hardMarks: [{ q: 5, reviewBox: 2, nextReviewTs: 90000, mastered: false }] }
    ],
    cards: [{ id: 200, front: 'F=ma', back: 'قانون دوم', box: 1, nextTs: 60000, updatedAt: 1000 }],
    legacyLog: { '2026-03-01': 3600 },
    meta: { rvDone: 3, fcDone: 5, drafts: { d1: 'a' }, updatedAt: 2000 }
  };

  const iosDb = {
    version: 5,
    categories: [
      { id: 1, name: 'فیزیک', color: '#38bdf8' },
      { id: 2, name: 'شیمی', color: '#22c55e' }
    ],
    tasks: [
      { id: 10, kind: 'day', date: '2026-04-01', title: 'مرور دینامیک', done: false, spent: 1200, updatedAt: 900 },
      { id: 12, kind: 'day', date: '2026-04-03', title: 'استوکیومتری', done: true, spent: 2400, updatedAt: 2200 }
    ],
    sessions: [
      { id: 100, startTs: 10000, durationSec: 1800, catId: 1, taskId: 10, mode: 'free' },
      { id: 101, startTs: 20000, durationSec: 2400, catId: 2, taskId: 12, mode: 'pom' }
    ],
    exams: [
      { id: 'ex1', ts: 50000, title: 'فیزیک جامع', percent: 75, hardMarks: [{ q: 5, reviewBox: 3, nextReviewTs: 120000, mastered: true }] }
    ],
    cards: [{ id: 200, front: 'F=ma', back: 'قانون دوم نیوتن', box: 2, nextTs: 80000, updatedAt: 2500 }],
    legacyLog: { '2026-03-01': 1800, '2026-03-02': 4200 },
    meta: { rvDone: 4, fcDone: 2, drafts: { d2: 'b' }, updatedAt: 2500 }
  };

  const merged = SMART_MERGE.mergeDb(androidDb, iosDb);
  assert.equal(merged.categories.length, 2);
  assert.equal(merged.tasks.length, 3);
  const t10 = merged.tasks.find(t => t.id === 10);
  assert.equal(t10.done, true);
  assert.equal(t10.spent, 1800);
  assert.equal(merged.sessions.length, 2);
  assert.equal(merged.exams.length, 1);
  assert.equal(merged.exams[0].hardMarks[0].mastered, true);
  assert.equal(merged.exams[0].hardMarks[0].reviewBox, 3);
  assert.equal(merged.cards.length, 1);
  assert.equal(merged.cards[0].box, 2);
  assert.equal(merged.legacyLog['2026-03-01'], 3600);
  assert.equal(merged.legacyLog['2026-03-02'], 4200);
  assert.equal(merged.meta.rvDone, 4);
  assert.equal(merged.meta.fcDone, 5);
  assert.deepEqual(merged.meta.drafts, { d1: 'a', d2: 'b' });
});

test('supports non-extractable WebCrypto pairing fallback, resume hook, safe data-* bindings, and GitHub Pages deployment workflow', async () => {
  const pass = 'IosPwaPass#2026';
  const encSalt = 'aa11bb22cc33dd44ee55ff6677889900';
  const kek = await E2EE_CRYPTO.deriveKek(pass, encSalt, 50000);
  const rawDek = crypto.getRandomValues(new Uint8Array(32));
  const wrapped = await E2EE_CRYPTO.wrapMasterDekWithKek(kek, rawDek);

  // Import non-extractable DEK just like IndexedDB stores on iOS PWA, confirming exportKey rejects
  const nonExtractableKey = await crypto.subtle.importKey(
    'raw',
    rawDek,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  await assert.rejects(crypto.subtle.exportKey('raw', nonExtractableKey));

  // Unwrap ephemerally with user password and build one-time pairing bundle for another device
  const recoveredBytes = await E2EE_CRYPTO.unwrapMasterDekBytesWithKek(kek, wrapped.wrappedDek, wrapped.wrappedDekNonce);
  assert.deepEqual(recoveredBytes, rawDek);

  const pairCode = 'K9M4P7R2X8';
  const bundle = await E2EE_CRYPTO.encryptPairingBundle('acc_pair_test', pairCode, recoveredBytes);
  const redeemedBytes = await E2EE_CRYPTO.decryptPairingBundle('acc_pair_test', pairCode, bundle.encryptedDekBundle, bundle.bundleNonce);
  assert.deepEqual(redeemedBytes, rawDek);

  // Confirm PWA and Android assets are in sync and free of raw inline onclick string interpolations
  const androidAcc = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'account_sync.js'), 'utf8');
  const pwaAcc = fs.readFileSync(path.join(rootDir, 'pwa', 'account_sync.js'), 'utf8');
  assert.equal(pwaAcc, androidAcc);
  assert.match(pwaAcc, /async function unlockWithPassword\(/);
  assert.match(pwaAcc, /needsPassword:\s*true/);
  assert.match(pwaAcc, /data-device-id=/);
  assert.match(pwaAcc, /data-account-id=/);
  assert.match(pwaAcc, /data-copy-text=/);
  assert.doesNotMatch(pwaAcc, /onclick="ACCOUNT_UI\.(revokeDevice|copyText|adminResetToken|adminRevokeDevices|adminDelete)\('\\''/);

  const pwaHtml = fs.readFileSync(path.join(rootDir, 'pwa', 'index.html'), 'utf8');
  assert.match(pwaHtml, /window\.ACCOUNT_SYNC\.onAppResume\(\)/);

  // Verify static PWA deployment uses GitHub Pages, without Cloudflare Pages credentials.
  const deployWorkflow = fs.readFileSync(path.join(rootDir, '.github', 'workflows', 'deploy-pwa.yml'), 'utf8');
  assert.match(deployWorkflow, /actions\/configure-pages@v5/);
  assert.match(deployWorkflow, /actions\/upload-pages-artifact@v3/);
  assert.match(deployWorkflow, /actions\/deploy-pages@v4/);
  assert.match(deployWorkflow, /pages:\s*write/);
  assert.match(deployWorkflow, /id-token:\s*write/);
  assert.doesNotMatch(deployWorkflow, /CLOUDFLARE_API_TOKEN|wrangler\s+pages\s+deploy/);

  const releaseWorkflow = fs.readFileSync(path.join(rootDir, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(releaseWorkflow, /'pwa\/\*\*'/);
});

test('PAG Smart Sheet official rebrand, logo assets, metadata.json, and adaptive icon config are intact', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'pwa', 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'PAG Smart Sheet');
  assert.equal(manifest.short_name, 'PAG Smart Sheet');

  const swSrc = fs.readFileSync(path.join(rootDir, 'pwa', 'sw.js'), 'utf8');
  assert.match(swSrc, /'\.\/logo\.png'/);

  const pwaHtml = fs.readFileSync(path.join(rootDir, 'pwa', 'index.html'), 'utf8');
  const appHtml = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');
  assert.match(pwaHtml, /<title>PAG Smart Sheet<\/title>/);
  assert.match(pwaHtml, /src="\.\/logo\.png"/);
  assert.match(appHtml, /src="\.\/logo\.png"/);

  // Verify PNG signature (89 50 4E 47) for brand logos and adaptive launcher foreground
  for (const rel of [
    'app/src/main/assets/logo.png',
    'pwa/logo.png',
    'pwa/icons/icon-192.png',
    'pwa/icons/icon-512.png',
    'pwa/icons/icon-maskable-512.png',
    'pwa/icons/apple-touch-icon-180.png',
    'app/src/main/res/drawable-nodpi/ic_launcher_foreground.png'
  ]) {
    const buf = fs.readFileSync(path.join(rootDir, rel));
    assert.ok(buf.length > 1000, `${rel} should be a non-empty PNG`);
    assert.equal(buf[0], 0x89, `${rel} invalid PNG header`);
    assert.equal(buf[1], 0x50);
    assert.equal(buf[2], 0x4E);
    assert.equal(buf[3], 0x47);
  }

  const stringsXml = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');
  assert.match(stringsXml, /<string name="app_name">PAG Smart Sheet<\/string>/);

  const metadata = JSON.parse(fs.readFileSync(path.join(rootDir, 'metadata.json'), 'utf8'));
  assert.equal(metadata.name, 'PAG Smart Sheet');
  assert.ok(Array.isArray(metadata.majorCapabilities));
  assert.ok(metadata.majorCapabilities.includes('MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API'));

  const gradle = fs.readFileSync(path.join(rootDir, 'app', 'build.gradle.kts'), 'utf8');
  assert.match(gradle, /namespace\s*=\s*"com\.smarttestsheet\.app"/);
  assert.match(gradle, /applicationId\s*=\s*"com\.smarttestsheet\.app2"/);
});

test('SMART_MERGE deterministically merges profile privacy (isPrivateUpdatedAt) and per-task statistical flags', () => {
  const localDb = {
    version: 5,
    profile: {
      userId: 'u_sync_1',
      displayName: 'پارسا',
      isPrivate: true,
      isPrivateUpdatedAt: 5000,
      updatedAt: 5000
    },
    tasks: [
      { id: 1, kind: 'day', date: '2026-12-09', title: 'ورزش', excludeFromStats: true, excludeFromStudyTime: true, updatedAt: 4000 },
      { id: 2, kind: 'day', date: '2026-12-09', title: 'فیلم', excludeFromStats: false, excludeFromStudyTime: true, updatedAt: 2000 }
    ],
    meta: { updatedAt: 5000 }
  };

  const remoteDb = {
    version: 5,
    profile: {
      userId: 'u_sync_1',
      displayName: 'پارسا',
      isPrivate: false,
      isPrivateUpdatedAt: 3000,
      updatedAt: 9000
    },
    tasks: [
      { id: 1, kind: 'day', date: '2026-12-09', title: 'ورزش', excludeFromStats: false, excludeFromStudyTime: false, updatedAt: 3000 },
      { id: 2, kind: 'day', date: '2026-12-09', title: 'فیلم جدید', excludeFromStats: true, excludeFromStudyTime: true, updatedAt: 6000 }
    ],
    meta: { updatedAt: 9000 }
  };

  const mergedForward = SMART_MERGE.mergeDb(localDb, remoteDb);
  const mergedReverse = SMART_MERGE.mergeDb(remoteDb, localDb);

  // Newer isPrivateUpdatedAt (5000 > 3000) wins even though remote profile had newer updatedAt (9000)
  assert.equal(mergedForward.profile.isPrivate, true);
  assert.equal(mergedForward.profile.isPrivateUpdatedAt, 5000);
  assert.equal(mergedReverse.profile.isPrivate, true);

  // Task flags follow newer task updatedAt deterministically
  const t1 = mergedForward.tasks.find(t => t.id === 1);
  const t2 = mergedForward.tasks.find(t => t.id === 2);
  assert.equal(t1.excludeFromStats, true);
  assert.equal(t1.excludeFromStudyTime, true);
  assert.equal(t2.title, 'فیلم جدید');
  assert.equal(t2.excludeFromStats, true);
  assert.equal(t2.excludeFromStudyTime, true);

  // Now toggle back to public on remote with newer isPrivateUpdatedAt (8000)
  const remotePublic = { ...remoteDb, profile: { ...remoteDb.profile, isPrivate: false, isPrivateUpdatedAt: 8000 } };
  const restored = SMART_MERGE.mergeDb(mergedForward, remotePublic);
  assert.equal(restored.profile.isPrivate, false);
  assert.equal(restored.profile.isPrivateUpdatedAt, 8000);
});


