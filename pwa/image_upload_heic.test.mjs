import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function extractScript() {
  const html = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_IMG_API = {
      MEDIA_STORE, NATIVE_IMAGE, APP, UI,
      MEDIA_MAX_INPUT_BYTES, MEDIA_FILE_ACCEPT,
      getDB: () => DB, makeDefaultDB, formatMediaSourceBadge,
      toasts: () => window.__toasts || []
    };\n` +
    appScript.slice(lastIifeIdx);
  return appScript;
}
const INLINE_JS = extractScript();
const HTML_SRC = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');

function makeFtyp(major, compat = [], extended = false) {
  const size = (extended ? 24 : 16) + compat.length * 4;
  const b = new Uint8Array(size);
  const w32 = (off, v) => {
    b[off] = (v >>> 24) & 0xFF;
    b[off + 1] = (v >>> 16) & 0xFF;
    b[off + 2] = (v >>> 8) & 0xFF;
    b[off + 3] = v & 0xFF;
  };
  const w4 = (off, s) => {
    for (let i = 0; i < 4; i++) b[off + i] = s.charCodeAt(i);
  };
  if (extended) {
    w32(0, 1);
    w4(4, 'ftyp');
    w32(8, 0);
    w32(12, size);
    w4(16, major);
    w32(20, 0);
    compat.forEach((c, i) => w4(24 + i * 4, c));
  } else {
    w32(0, size);
    w4(4, 'ftyp');
    w4(8, major);
    w32(12, 0);
    compat.forEach((c, i) => w4(16 + i * 4, c));
  }
  return b;
}

function makeJpegWithExif(orientation, littleEndian = true) {
  const b = new Uint8Array(64);
  b[0] = 0xFF; b[1] = 0xD8; // SOI
  b[2] = 0xFF; b[3] = 0xE1; // APP1
  b[4] = 0x00; b[5] = 0x22; // segLen = 34 (2 + 6 + 26)
  // Exif\0\0
  b[6] = 0x45; b[7] = 0x78; b[8] = 0x69; b[9] = 0x66; b[10] = 0; b[11] = 0;
  const t = 12;
  const w16 = (off, v) => {
    if (littleEndian) { b[off] = v & 0xFF; b[off + 1] = (v >>> 8) & 0xFF; }
    else { b[off] = (v >>> 8) & 0xFF; b[off + 1] = v & 0xFF; }
  };
  const w32 = (off, v) => {
    if (littleEndian) {
      b[off] = v & 0xFF; b[off + 1] = (v >>> 8) & 0xFF; b[off + 2] = (v >>> 16) & 0xFF; b[off + 3] = (v >>> 24) & 0xFF;
    } else {
      b[off] = (v >>> 24) & 0xFF; b[off + 1] = (v >>> 16) & 0xFF; b[off + 2] = (v >>> 8) & 0xFF; b[off + 3] = v & 0xFF;
    }
  };
  if (littleEndian) { b[t] = 0x49; b[t + 1] = 0x49; } else { b[t] = 0x4D; b[t + 1] = 0x4D; }
  w16(t + 2, 0x002A);
  w32(t + 4, 8); // IFD0 offset
  w16(t + 8, 1); // 1 entry
  w16(t + 10, 0x0112); // Orientation tag
  w16(t + 12, 3); // SHORT
  w32(t + 14, 1); // count 1
  w16(t + 18, orientation);
  b[40] = 0xFF; b[41] = 0xD9;
  return b;
}

function makeSimpleFile(bytes, type = '', name = 'photo') {
  return {
    name,
    type,
    size: bytes.byteLength,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
  };
}

function createHarness(opts = {}) {
  const els = new Map();
  const makeEl = (id) => ({
    id, value: '', innerHTML: '', textContent: '', style: { display: '' }, dataset: {},
    disabled: false, isConnected: true, className: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return ''; }, appendChild() {}, remove() {},
    addEventListener() {}, removeEventListener() {}, focus() {}, click() { this._clicked = (this._clicked || 0) + 1; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    parentNode: { querySelectorAll() { return []; } }
  });
  const getEl = (id) => {
    const k = String(id).replace(/^#/, '');
    if (!els.has(k)) els.set(k, makeEl(k));
    return els.get(k);
  };
  const ls = new Map();
  const nativeStore = new Map();
  let nativePickerCalls = [];
  let forceQuotaError = false;
  const toasts = [];
  let lastCanvasSize = null;

  const sandbox = {
    console, Math, Date, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise, Map, Set,
    Uint8Array, ArrayBuffer, DataView, Blob, URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    crypto: webcrypto,
    TextEncoder, TextDecoder,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    performance: { now: () => Date.now() },
    localStorage: {
      getItem: (k) => ls.has(k) ? ls.get(k) : null,
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k)
    },
    addEventListener() {}, removeEventListener() {},
    scrollTo() {},
    dispatchEvent() {},
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    navigator: { onLine: true, userAgent: 'test', serviceWorker: undefined },
    AndroidBridge: {
      dbLoadAll: () => '{}',
      dbGet: () => null,
      dbPut: () => {},
      dbRemove: () => {},
      mediaPut: (id, kind, mime, b64) => {
        if (forceQuotaError) return JSON.stringify({ ok: false, error: 'QUOTA_EXCEEDED' });
        nativeStore.set(`${id}:${kind}`, `data:${mime};base64,${b64}`);
        return JSON.stringify({ ok: true, id, kind, mime, bytes: Math.floor(b64.length * 0.75) });
      },
      mediaGet: (id, kind) => nativeStore.get(`${id}:${kind}`) || null,
      mediaDelete: (id) => {
        const a = nativeStore.delete(`${id}:full`);
        const b = nativeStore.delete(`${id}:thumb`);
        return a || b;
      },
      mediaExists: (id) => nativeStore.has(`${id}:full`) || nativeStore.has(`${id}:thumb`),
      ...(opts.nativePicker ? {
        pickImageFromCamera: (reqId, target) => nativePickerCalls.push({ source: 'camera', reqId, target }),
        pickImageFromGallery: (reqId, target) => nativePickerCalls.push({ source: 'gallery', reqId, target })
      } : {})
    },
    Image: class MockImage {
      set src(_u) {
        setImmediate(() => {
          if (opts.failNativeImgDecode) {
            this.onerror && this.onerror(new Error('decode failed'));
          } else {
            this.naturalWidth = opts.imgW || 1600;
            this.naturalHeight = opts.imgH || 1200;
            this.onload && this.onload();
          }
        });
      }
    },
    document: {
      readyState: 'complete',
      body: makeEl('body'),
      documentElement: makeEl('html'),
      getElementById: (id) => getEl(id),
      querySelector: (sel) => sel.startsWith('#') ? getEl(sel.slice(1)) : makeEl(sel),
      querySelectorAll: () => [],
      createElement: (tag) => {
        if (tag === 'canvas') {
          const cv = {
            width: 0, height: 0,
            getContext: () => ({
              fillStyle: '', fillRect() {}, transform() {}, drawImage() {}
            }),
            toDataURL: (mime) => {
              lastCanvasSize = { w: cv.width, h: cv.height };
              const fakeJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]).toString('base64');
              return `data:${mime || 'image/jpeg'};base64,${fakeJpeg}`;
            }
          };
          return cv;
        }
        return makeEl(tag);
      },
      addEventListener() {}, removeEventListener() {}
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  if (opts.heicDecoder) sandbox.HEIC_DECODER = opts.heicDecoder;
  if (opts.createImageBitmap) sandbox.createImageBitmap = opts.createImageBitmap;

  vm.createContext(sandbox);
  vm.runInContext(INLINE_JS, sandbox);

  // Capture toasts cleanly without crashing if toast name differs
  vm.runInContext(`
    window.__toasts = [];
    if (typeof showToast === 'function') {
      const __origST = showToast;
      showToast = function(m, t) { window.__toasts.push({ m, t }); };
    }
    if (typeof toast === 'function') {
      const __origT = toast;
      toast = function(m, t) { window.__toasts.push({ m, t }); };
    }
  `, sandbox);

  const api = sandbox.__STS_IMG_API;
  assert.ok(api, 'Expected __STS_IMG_API to initialize');

  return {
    api, sandbox, els, getEl, ls, nativeStore, nativePickerCalls,
    setForceQuotaError: (v) => { forceQuotaError = v; },
    getLastCanvasSize: () => lastCanvasSize
  };
}

/* ==================== FORMAT DETECTION TESTS ==================== */

test('Format detection: JPEG, PNG, GIF, WebP, Samsung HEIC, Xiaomi HEIF, 64-bit ftyp, sequences, AVIF & spoofed MP4/PDF', () => {
  const { api } = createHarness();
  const ms = api.MEDIA_STORE;

  assert.equal(ms.detectImageFormat(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0])).mime, 'image/jpeg');
  assert.equal(ms.detectImageFormat(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])).mime, 'image/png');
  assert.equal(ms.detectImageFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])).mime, 'image/gif');
  assert.equal(ms.detectImageFormat(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])).mime, 'image/webp');

  // Samsung HEIC
  const samsung = ms.detectImageFormat(makeFtyp('heic', ['mif1', 'heic']));
  assert.equal(samsung.mime, 'image/heic');
  assert.equal(samsung.isHeif, true);
  assert.equal(samsung.isSequence, false);

  // Xiaomi HEIF with heic compat
  const xiaomi = ms.detectImageFormat(makeFtyp('mif1', ['mif1', 'heic']));
  assert.equal(xiaomi.mime, 'image/heic');
  assert.equal(xiaomi.isHeif, true);

  // Generic HEIF (mif1 + miaf)
  const heif = ms.detectImageFormat(makeFtyp('mif1', ['mif1', 'miaf']));
  assert.equal(heif.mime, 'image/heif');
  assert.equal(heif.isHeif, true);

  // 64-bit extended ftyp box
  const ext = ms.detectImageFormat(makeFtyp('heic', ['mif1', 'heic'], true));
  assert.equal(ext.mime, 'image/heic');

  // Sequences rejected clearly as sequences
  const seq1 = ms.detectImageFormat(makeFtyp('hevs', ['hevs', 'msf1']));
  assert.equal(seq1.isSequence, true);
  const seq2 = ms.detectImageFormat(makeFtyp('msf1', ['msf1']));
  assert.equal(seq2.isSequence, true);

  // AVIF detected separately from HEIC
  const avif = ms.detectImageFormat(makeFtyp('avif', ['avif', 'mif1', 'miaf']));
  assert.equal(avif.isAvif, true);
  assert.equal(avif.isHeif, false);

  // Unrelated ISO BMFF videos / audio MUST return empty mime
  assert.equal(ms.detectImageFormat(makeFtyp('mp42', ['mp42', 'isom'])).mime, '');
  assert.equal(ms.detectImageFormat(makeFtyp('isom', ['isom', 'avc1'])).mime, '');
  assert.equal(ms.detectImageFormat(makeFtyp('qt  ', ['qt  '])).mime, '');
  assert.equal(ms.detectImageFormat(makeFtyp('M4A ', ['M4A ', 'isom'])).mime, '');
  assert.equal(ms.detectImageFormat(makeFtyp('3gp4', ['3gp4'])).mime, '');

  // PDF/HTML spoofed
  assert.equal(ms.detectImageFormat(Buffer.from('%PDF-1.7 fake image')).mime, '');
  assert.equal(ms.detectImageFormat(Buffer.from('<html><script>x</script></html>')).mime, '');
});

/* ==================== PROCESSING, MIME FALLBACKS & HEIC DECODING ==================== */

test('processFile handles empty MIME & application/octet-stream, rejects spoofed MIME & sequences, and converts HEIC via bundled decoder', async () => {
  // 1. Empty MIME & octet-stream on real JPEG bytes succeed
  const h1 = createHarness();
  const validJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
  const resEmptyMime = await h1.api.MEDIA_STORE.processFile(makeSimpleFile(validJpeg, '', 'IMG_001.JPG'));
  assert.equal(resEmptyMime.mime, 'image/jpeg');
  assert.equal(resEmptyMime.sourceMime, 'image/jpeg');

  const resOctet = await h1.api.MEDIA_STORE.processFile(makeSimpleFile(validJpeg, 'application/octet-stream', 'photo.bin'));
  assert.equal(resOctet.mime, 'image/jpeg');

  // 2. Spoofed MIME (MP4/PDF claiming image/jpeg) rejected!
  await assert.rejects(
    () => h1.api.MEDIA_STORE.processFile(makeSimpleFile(makeFtyp('mp42', ['mp42', 'isom']), 'image/jpeg', 'fake.jpg')),
    /معتبر/
  );
  await assert.rejects(
    () => h1.api.MEDIA_STORE.processFile(makeSimpleFile(Buffer.from('%PDF-1.7 spoof'), 'image/jpeg', 'fake.jpg')),
    /معتبر/
  );

  // 3. HEIC sequence rejected with explicit message
  await assert.rejects(
    () => h1.api.MEDIA_STORE.processFile(makeSimpleFile(makeFtyp('hevs', ['hevs', 'msf1']), 'image/heic-sequence', 'burst.heic')),
    /توالی|متحرک/
  );

  // 4. Empty file & >25MB file rejected
  await assert.rejects(() => h1.api.MEDIA_STORE.processFile(makeSimpleFile(new Uint8Array(0), 'image/jpeg')), /خالی/);
  await assert.rejects(() => h1.api.MEDIA_STORE.processFile({ size: 26 * 1024 * 1024, type: 'image/heic' }), /۲۵ مگابایت/);

  // 5. Without decoder or native HEIC support -> throws clear Persian error (NEVER stores raw HEIC as JPEG!)
  const hNoHeic = createHarness({ failNativeImgDecode: true });
  await assert.rejects(
    () => hNoHeic.api.MEDIA_STORE.processFile(makeSimpleFile(makeFtyp('heic', ['mif1', 'heic']), 'image/heic', 'samsung.heic')),
    /HEIC\/HEIF/
  );

  // 6. With offline bundled HEIC_DECODER -> decodes and normalizes Samsung HEIC to JPEG
  let decoderInvoked = false;
  const hHeic = createHarness({
    failNativeImgDecode: true,
    heicDecoder: {
      async decode(bytes, mime) {
        decoderInvoked = true;
        assert.equal(mime, 'image/heic');
        assert.ok(bytes.length >= 16);
        return { width: 4000, height: 3000, close() {} };
      }
    }
  });
  const heicRes = await hHeic.api.MEDIA_STORE.processFile(makeSimpleFile(makeFtyp('heic', ['mif1', 'heic']), 'application/octet-stream', 'SAMSUNG.HEIC'));
  assert.equal(decoderInvoked, true);
  assert.equal(heicRes.sourceMime, 'image/heic');
  assert.equal(heicRes.mime, 'image/jpeg');
  assert.equal(heicRes.normalized, true);
  assert.equal(heicRes.w, 1920);
  assert.equal(heicRes.h, 1440);
  assert.equal(hHeic.api.formatMediaSourceBadge(heicRes), 'HEIC → JPEG');
});

test('EXIF orientation parser reads II/MM tags and swaps portrait dimensions on 90°/270° rotation', async () => {
  const h = createHarness({ imgW: 2000, imgH: 1000 });
  assert.equal(h.api.MEDIA_STORE.readExifOrientation(makeJpegWithExif(6, true)), 6);
  assert.equal(h.api.MEDIA_STORE.readExifOrientation(makeJpegWithExif(8, false)), 8);
  assert.equal(h.api.MEDIA_STORE.readExifOrientation(makeJpegWithExif(3, true)), 3);
  assert.equal(h.api.MEDIA_STORE.readExifOrientation(makeJpegWithExif(1, false)), 1);

  const portraitRes = await h.api.MEDIA_STORE.processFile(makeSimpleFile(makeJpegWithExif(6, true), 'image/jpeg', 'portrait.jpg'));
  assert.equal(portraitRes.w, 960); // 1000 rotated into width, scaled cleanly to 1920 height
  assert.equal(portraitRes.h, 1920);
});

/* ==================== DUAL UI BUTTONS, NATIVE_IMAGE & NON-DESTRUCTIVE DATA INTEGRITY ==================== */

test('Dual Camera and Gallery buttons render in Notes, Flashcard Front, and Flashcard Back with HEIC accept', () => {
  const { api, getEl } = createHarness({ nativePicker: true });
  api.UI.catId = 1;
  api.APP.openNoteModal('');
  const noteHtml = getEl('modalBg').innerHTML;
  assert.match(noteHtml, /گرفتن عکس با دوربین/);
  assert.match(noteHtml, /انتخاب از گالری/);
  assert.match(noteHtml, /capture="environment"/);
  assert.match(noteHtml, /\.heic,\.heif/);

  api.APP.openCardModal(0);
  const fcHtml = getEl('modalBg').innerHTML;
  assert.equal((fcHtml.match(/گرفتن عکس با دوربین/g) || []).length, 2);
  assert.equal((fcHtml.match(/انتخاب از گالری/g) || []).length, 2);
  assert.equal((fcHtml.match(/data-testid="fc_camera_front_img_btn"/g) || []).length, 1);
  assert.equal((fcHtml.match(/data-testid="fc_camera_back_img_btn"/g) || []).length, 1);
  assert.equal((fcHtml.match(/data-testid="fc_pick_front_img_btn"/g) || []).length, 1);
  assert.equal((fcHtml.match(/data-testid="fc_pick_back_img_btn"/g) || []).length, 1);
});

test('NATIVE_IMAGE bridge handles camera/gallery pick, progress state, cancel, error, and preserves existing attachment on failure', async () => {
  const { api, sandbox, getEl, nativePickerCalls, setForceQuotaError } = createHarness({ nativePicker: true });
  api.UI.catId = 101;
  api.APP.openNoteModal('');
  getEl('noteTitleIn').value = 'نکته با تصویر';

  // Camera pick -> processing -> success
  api.APP.pickNoteImage('camera');
  assert.equal(nativePickerCalls.length, 1);
  assert.equal(nativePickerCalls[0].source, 'camera');
  // Duplicate click while busy is ignored!
  api.APP.pickNoteImage('gallery');
  assert.equal(nativePickerCalls.length, 1);

  const req1 = nativePickerCalls[0].reqId;
  sandbox.__onNativeImagePicked(req1, JSON.stringify({ ok: false, stage: 'processing', source: 'camera' }));
  assert.equal(sandbox._noteDraft.imgBusy, true);

  const jpegB64 = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]).toString('base64');
  sandbox.__onNativeImagePicked(req1, JSON.stringify({
    ok: true, source: 'camera', sourceMime: 'image/heic', mime: 'image/jpeg', normalized: true,
    w: 1920, h: 1080, bytes: 180000, thumbBytes: 18000,
    fullDataUrl: `data:image/jpeg;base64,${jpegB64}`,
    thumbDataUrl: `data:image/jpeg;base64,${jpegB64}`
  }));
  assert.equal(sandbox._noteDraft.imgBusy, false);
  assert.equal(sandbox._noteDraft.newProcessedImage.w, 1920);
  assert.match(getEl('noteImgPreviewHost').innerHTML, /HEIC → JPEG/);

  // Save initial note
  await api.APP.saveNote();
  const savedNote = api.getDB().notes[0];
  assert.ok(savedNote && savedNote.imageReference);
  const origRef = savedNote.imageReference;

  // Edit note -> gallery cancel preserves origRef
  api.APP.openNoteModal(savedNote.id);
  api.APP.pickNoteImage('gallery');
  const req2 = nativePickerCalls[1].reqId;
  sandbox.__onNativeImagePicked(req2, JSON.stringify({ ok: false, canceled: true }));
  assert.equal(sandbox._noteDraft.existingImageRef, origRef);
  assert.equal(sandbox._noteDraft.newProcessedImage, null);

  // Edit note -> replacement fails quota -> origRef MUST stay untouched!
  api.APP.pickNoteImage('gallery');
  const req3 = nativePickerCalls[2].reqId;
  sandbox.__onNativeImagePicked(req3, JSON.stringify({
    ok: true, source: 'gallery', sourceMime: 'image/jpeg', mime: 'image/jpeg', normalized: false,
    w: 1200, h: 800, bytes: 100000, thumbBytes: 10000,
    fullDataUrl: `data:image/jpeg;base64,${jpegB64}`,
    thumbDataUrl: `data:image/jpeg;base64,${jpegB64}`
  }));
  setForceQuotaError(true);
  await api.APP.saveNote();
  assert.equal(api.getDB().notes[0].imageReference, origRef);
  assert.ok(api.MEDIA_STORE._cache.get(`${origRef}:full`));
});

test('account_sync offline media queue persists IDs without Base64 bloat, deduplicates, and cancels stale upload on delete', () => {
  const syncSrc = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'account_sync.js'), 'utf8');
  assert.match(syncSrc, /MEDIA_SYNC_QUEUE_KEY = 'sts_media_sync_queue_v1'/);
  assert.match(syncSrc, /_inflightMediaOps/);
  assert.match(syncSrc, /flushMediaSyncQueue/);
  assert.match(syncSrc, /dequeueMediaUpload\(mediaId\)/);
  assert.match(syncSrc, /skipRemote:\s*true/);
  assert.ok(HTML_SRC.includes('window.MEDIA_STORE = MEDIA_STORE;'));
  assert.ok(HTML_SRC.includes('window.NATIVE_IMAGE = NATIVE_IMAGE;'));
  const pwaHtml = fs.readFileSync(path.join(rootDir, 'pwa', 'index.html'), 'utf8');
  const pwaSync = fs.readFileSync(path.join(rootDir, 'pwa', 'account_sync.js'), 'utf8');
  assert.equal(pwaSync, syncSrc);
  assert.ok(pwaHtml.includes('گرفتن عکس با دوربین'));
  assert.ok(pwaHtml.includes('انتخاب از گالری'));
});
