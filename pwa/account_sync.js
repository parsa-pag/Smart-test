(function (global) {
  'use strict';

  var DEFAULT_BACKEND_URL = 'https://smart-test-sync-proxy.parsagharib0.workers.dev';
  var MASTER_DEK_AAD = 'sts-master-dek-v1';
  var LOCAL_BACKUP_KEY = 'sts_pre_migration_backup';
  var LOCAL_META_KEY = 'sts_account_meta_v1';
  var LOCAL_PWA_DEV_KEY = 'sts_web_device_id_v1';
  var LOCAL_IOS_HINT_DISMISSED = 'sts_ios_a2hs_dismissed_v1';
  var IDB_NAME = 'sts_e2ee_keystore';
  var IDB_VERSION = 1;
  var SAFE_USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
  var DEFAULT_KDF_ITER = 120000;

  var te = new TextEncoder();
  var td = new TextDecoder();

  function getSubtle() {
    var c = global.crypto;
    if (!c || !c.subtle) {
      throw new Error('مرورگر یا سیستم فعلی از رمزنگاری WebCrypto پشتیبانی نمی‌کند');
    }
    return c.subtle;
  }

  function bytesToB64(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof Buffer !== 'undefined' && typeof global.btoa !== 'function') {
      return Buffer.from(arr).toString('base64');
    }
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < arr.length; i += chunk) {
      bin += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
    }
    return global.btoa(bin);
  }

  function b64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    if (typeof Buffer !== 'undefined' && typeof global.atob !== 'function') {
      return new Uint8Array(Buffer.from(String(b64), 'base64'));
    }
    var bin = global.atob(String(b64));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function randomHex(numBytes) {
    var arr = new Uint8Array(numBytes || 16);
    global.crypto.getRandomValues(arr);
    var s = '';
    for (var i = 0; i < arr.length; i++) {
      s += arr[i].toString(16).padStart(2, '0');
    }
    return s;
  }

  function randomIv() {
    var iv = new Uint8Array(12);
    global.crypto.getRandomValues(iv);
    return iv;
  }

  async function sha256Hex(text) {
    var buf = await getSubtle().digest('SHA-256', te.encode(String(text || '')));
    var arr = new Uint8Array(buf);
    var out = '';
    for (var i = 0; i < arr.length; i++) {
      out += arr[i].toString(16).padStart(2, '0');
    }
    return out;
  }

  async function derivePbkdf2Bits(password, saltLabel, iterations) {
    var subtle = getSubtle();
    var baseKey = await subtle.importKey(
      'raw',
      te.encode(String(password || '')),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    var bits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: te.encode(String(saltLabel)),
        iterations: Number(iterations || DEFAULT_KDF_ITER),
        hash: 'SHA-256'
      },
      baseKey,
      256
    );
    return new Uint8Array(bits);
  }

  async function deriveAuthProof(password, authSalt, iterations) {
    var bytes = await derivePbkdf2Bits(password, 'sts-auth:' + authSalt, iterations);
    return bytesToB64(bytes);
  }

  async function deriveKek(password, encSalt, iterations) {
    var subtle = getSubtle();
    var baseKey = await subtle.importKey(
      'raw',
      te.encode(String(password || '')),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: te.encode('sts-enc:' + encSalt),
        iterations: Number(iterations || DEFAULT_KDF_ITER),
        hash: 'SHA-256'
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function generateMasterDek(extractable) {
    return getSubtle().generateKey(
      { name: 'AES-GCM', length: 256 },
      extractable !== false,
      ['encrypt', 'decrypt']
    );
  }

  async function exportRawKeyB64(cryptoKey) {
    var raw = await getSubtle().exportKey('raw', cryptoKey);
    return bytesToB64(new Uint8Array(raw));
  }

  async function importMasterDekFromB64(rawB64, extractable) {
    return getSubtle().importKey(
      'raw',
      b64ToBytes(rawB64),
      { name: 'AES-GCM', length: 256 },
      Boolean(extractable),
      ['encrypt', 'decrypt']
    );
  }

  async function wrapMasterDekWithKek(kek, rawDekBytes) {
    var iv = randomIv();
    var ct = await getSubtle().encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: te.encode(MASTER_DEK_AAD) },
      kek,
      rawDekBytes
    );
    return {
      wrappedDek: bytesToB64(new Uint8Array(ct)),
      wrappedDekNonce: bytesToB64(iv)
    };
  }

  async function unwrapMasterDekBytesWithKek(kek, wrappedDekB64, wrappedNonceB64) {
    var pt = await getSubtle().decrypt(
      {
        name: 'AES-GCM',
        iv: b64ToBytes(wrappedNonceB64),
        additionalData: te.encode(MASTER_DEK_AAD)
      },
      kek,
      b64ToBytes(wrappedDekB64)
    );
    return new Uint8Array(pt);
  }

  async function encryptDocument(dekKey, accountId, docId, revision, plainObj) {
    var jsonStr = JSON.stringify(plainObj);
    var payloadHash = await sha256Hex(jsonStr);
    var iv = randomIv();
    var aad = accountId + ':' + docId + ':' + Number(revision);
    var ct = await getSubtle().encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: te.encode(aad) },
      dekKey,
      te.encode(jsonStr)
    );
    return {
      ciphertext: bytesToB64(new Uint8Array(ct)),
      nonce: bytesToB64(iv),
      payloadHash: payloadHash
    };
  }

  async function decryptDocument(dekKey, accountId, docId, revision, ciphertextB64, nonceB64) {
    var aad = accountId + ':' + docId + ':' + Number(revision);
    var pt = await getSubtle().decrypt(
      {
        name: 'AES-GCM',
        iv: b64ToBytes(nonceB64),
        additionalData: te.encode(aad)
      },
      dekKey,
      b64ToBytes(ciphertextB64)
    );
    return JSON.parse(td.decode(pt));
  }

  async function encryptPairingBundle(accountId, pairCode, rawDekBytes) {
    var bits = await derivePbkdf2Bits(
      String(pairCode || '').trim().toUpperCase(),
      'sts-pair:' + accountId,
      100000
    );
    var pKey = await getSubtle().importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    var iv = randomIv();
    var ct = await getSubtle().encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: te.encode('pair:' + accountId) },
      pKey,
      rawDekBytes
    );
    return {
      encryptedDekBundle: bytesToB64(new Uint8Array(ct)),
      bundleNonce: bytesToB64(iv)
    };
  }

  async function decryptPairingBundle(accountId, pairCode, bundleB64, nonceB64) {
    var bits = await derivePbkdf2Bits(
      String(pairCode || '').trim().toUpperCase(),
      'sts-pair:' + accountId,
      100000
    );
    var pKey = await getSubtle().importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    var pt = await getSubtle().decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(nonceB64), additionalData: te.encode('pair:' + accountId) },
      pKey,
      b64ToBytes(bundleB64)
    );
    return new Uint8Array(pt);
  }

  function validatePassword(pw) {
    var s = String(pw || '');
    if (s.length < 8) return 'رمز عبور باید حداقل ۸ کاراکتر باشد';
    if (s.length > 128) return 'طول رمز عبور بیش از حد مجاز است';
    var lower = s.toLowerCase();
    var weak = ['12345678', '123456789', '1234567890', 'password', 'password1', 'admin123', 'admin1234', 'qwerty123', '00000000', '11111111'];
    if (weak.indexOf(lower) >= 0) return 'این رمز عبور خیلی ساده است؛ رمز قوی‌تری انتخاب کن';
    var classes = 0;
    if (/[a-z]/.test(s)) classes++;
    if (/[A-Z]/.test(s)) classes++;
    if (/[0-9]/.test(s)) classes++;
    if (/[^A-Za-z0-9]/.test(s)) classes++;
    if (classes < 2) return 'رمز عبور باید ترکیبی از حروف و اعداد یا نمادها باشد';
    return '';
  }

  function validateUsername(u) {
    var s = String(u || '').trim();
    if (!SAFE_USERNAME_RE.test(s)) {
      return 'نام کاربری باید ۳ تا ۳۲ کاراکتر (حروف انگلیسی، اعداد، _ یا - یا .) باشد';
    }
    return '';
  }

  /* ==================== DETERMINISTIC SMART MERGE ==================== */
  function itemEpoch(item) {
    if (!item || typeof item !== 'object') return 0;
    return Number(item.updatedAt || item.ts || item.createdTs || item.startTs || 0) || 0;
  }

  var TASK_DELETIONS_MAX = 500;
  var TASK_SERIES_STOPS_MAX = 300;
  function normTaskDateKey(val) {
    if (typeof val !== 'string') return '';
    var m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? (m[1] + '-' + m[2] + '-' + m[3]) : '';
  }
  function taskWeekdayIdx(dateStr) {
    var d = normTaskDateKey(dateStr);
    if (!d) return -1;
    var p = d.split('-');
    var y = Number(p[0]), mo = Number(p[1]), da = Number(p[2]);
    if (!y || !mo || !da) return -1;
    return new Date(Date.UTC(y, mo - 1, da, 12, 0, 0)).getUTCDay();
  }
  function taskSeriesStopKey(t) {
    if (!t || t.kind !== 'day') return '';
    var src = (t.srcId !== undefined && t.srcId !== null && t.srcId !== '')
      ? String(t.srcId)
      : ((t.id !== undefined && t.id !== null && t.id !== '') ? String(t.id) : '');
    var wd = taskWeekdayIdx(t.date);
    if (!src || wd < 0) return '';
    return src + '|' + wd;
  }

  function mergeArrayById(localArr, remoteArr, resolveConflict) {
    var map = new Map();
    var order = [];
    function upsert(item, source) {
      if (!item || typeof item !== 'object') return;
      var key = item.id !== undefined && item.id !== null && item.id !== ''
        ? 'id:' + String(item.id)
        : 'sig:' + JSON.stringify([item.name || item.title || '', item.date || '', item.ts || item.startTs || 0, item.front || '']);
      if (!map.has(key)) {
        map.set(key, JSON.parse(JSON.stringify(item)));
        order.push(key);
      } else {
        var existing = map.get(key);
        var merged = resolveConflict ? resolveConflict(existing, item, source) : (itemEpoch(item) > itemEpoch(existing) ? item : existing);
        map.set(key, JSON.parse(JSON.stringify(merged)));
      }
    }
    (Array.isArray(remoteArr) ? remoteArr : []).forEach(function (x) { upsert(x, 'remote'); });
    (Array.isArray(localArr) ? localArr : []).forEach(function (x) { upsert(x, 'local'); });
    return order.map(function (k) { return map.get(k); });
  }

  function mergeTasks(a, b) {
    var tA = itemEpoch(a);
    var tB = itemEpoch(b);
    var base = tB > tA ? Object.assign({}, a, b) : Object.assign({}, b, a);
    base.done = Boolean(a.done || b.done);
    var mergedTaskDate = normTaskDateKey(base.date);
    base.doneDay = base.done
      ? ((base.kind === 'day' && mergedTaskDate) ? mergedTaskDate : (b.doneDay || a.doneDay || mergedTaskDate || ''))
      : null;
    var suA = Number(a.spentUpdatedAt || 0);
    var suB = Number(b.spentUpdatedAt || 0);
    if (suA || suB) {
      if (suB > suA) {
        base.spent = Number(b.spent || 0);
        base.spentUpdatedAt = suB;
      } else if (suA > suB) {
        base.spent = Number(a.spent || 0);
        base.spentUpdatedAt = suA;
      } else {
        base.spent = Math.max(Number(a.spent || 0), Number(b.spent || 0));
        base.spentUpdatedAt = suA;
      }
    } else {
      base.spent = Math.max(Number(a.spent || 0), Number(b.spent || 0));
    }
    base.excludeFromStats = Boolean(base.excludeFromStats);
    base.excludeFromStudyTime = Boolean(base.excludeFromStudyTime);
    if (base.srcId === undefined) {
      base.srcId = a.srcId !== undefined ? a.srcId : (b.srcId !== undefined ? b.srcId : null);
    }
    base.updatedAt = Math.max(tA, tB);
    return base;
  }

  function mergeHardMarks(hA, hB) {
    var list = mergeArrayById(
      (Array.isArray(hA) ? hA : []).map(function (x) { return Object.assign({}, x, { id: 'q_' + x.q }); }),
      (Array.isArray(hB) ? hB : []).map(function (x) { return Object.assign({}, x, { id: 'q_' + x.q }); }),
      function (x, y) {
        var boxX = Number(x.reviewBox || 0);
        var boxY = Number(y.reviewBox || 0);
        var win = boxY > boxX ? Object.assign({}, x, y) : Object.assign({}, y, x);
        win.mastered = Boolean(x.mastered || y.mastered);
        win.reviewBox = Math.max(boxX, boxY);
        win.nextReviewTs = Math.max(Number(x.nextReviewTs || 0), Number(y.nextReviewTs || 0));
        return win;
      }
    );
    return list.map(function (item) {
      var cp = Object.assign({}, item);
      delete cp.id;
      return cp;
    });
  }

  function mergeExams(a, b) {
    var base = itemEpoch(b) > itemEpoch(a) ? Object.assign({}, a, b) : Object.assign({}, b, a);
    if (Array.isArray(a.hardMarks) || Array.isArray(b.hardMarks)) {
      base.hardMarks = mergeHardMarks(a.hardMarks, b.hardMarks);
    }
    return base;
  }

  function mergeCards(a, b) {
    var boxA = Number(a.box || 0);
    var boxB = Number(b.box || 0);
    var epA = itemEpoch(a);
    var epB = itemEpoch(b);
    var base = epB > epA ? Object.assign({}, a, b) : Object.assign({}, b, a);
    if (boxB > boxA || boxA > boxB) {
      base.box = Math.max(boxA, boxB);
      base.nextTs = Math.max(Number(a.nextTs || 0), Number(b.nextTs || 0));
    }
    var newer = epB > epA ? b : a;
    var older = epB > epA ? a : b;
    base.frontImageReference = (newer.frontImageReference !== undefined) ? String(newer.frontImageReference || '') : String(older.frontImageReference || '');
    base.backImageReference = (newer.backImageReference !== undefined) ? String(newer.backImageReference || '') : String(older.backImageReference || '');
    base.updatedAt = Math.max(epA, epB);
    return base;
  }

  function mergeNotes(a, b) {
    var epA = Number(a.updatedAt || a.createdAt || 0);
    var epB = Number(b.updatedAt || b.createdAt || 0);
    var base = epB > epA ? Object.assign({}, a, b) : Object.assign({}, b, a);
    var createdA = Number(a.createdAt || 0);
    var createdB = Number(b.createdAt || 0);
    if (createdA > 0 && createdB > 0) base.createdAt = Math.min(createdA, createdB);
    else base.createdAt = Math.max(createdA, createdB);
    base.updatedAt = Math.max(epA, epB);
    base.isPinned = Boolean(base.isPinned);
    base.subjectId = Number.isFinite(Number(base.subjectId)) ? Number(base.subjectId) : 0;
    base.imageReference = String(base.imageReference || '').trim();
    return base;
  }

  function hasMeaningfulLocalData(db) {
    if (!db || typeof db !== 'object') return false;
    if (Array.isArray(db.categories) && db.categories.length > 0) return true;
    if (Array.isArray(db.tasks) && db.tasks.length > 0) return true;
    if (Array.isArray(db.sessions) && db.sessions.length > 0) return true;
    if (Array.isArray(db.exams) && db.exams.length > 0) return true;
    if (Array.isArray(db.cards) && db.cards.length > 0) return true;
    if (Array.isArray(db.notes) && db.notes.length > 0) return true;
    if (db.legacyLog && Object.keys(db.legacyLog).some(function (k) { return Number(db.legacyLog[k] || 0) > 0; })) return true;
    if (db.profile && db.profile.registered && String(db.profile.displayName || '').trim()) return true;
    return false;
  }

  function summarizeDbCounts(db) {
    var d = db || {};
    return {
      categories: Array.isArray(d.categories) ? d.categories.length : 0,
      tasks: Array.isArray(d.tasks) ? d.tasks.length : 0,
      sessions: Array.isArray(d.sessions) ? d.sessions.length : 0,
      exams: Array.isArray(d.exams) ? d.exams.length : 0,
      cards: Array.isArray(d.cards) ? d.cards.length : 0,
      notes: Array.isArray(d.notes) ? d.notes.length : 0
    };
  }

  function mergeDb(localDb, remoteDb) {
    var a = localDb && typeof localDb === 'object' ? JSON.parse(JSON.stringify(localDb)) : {};
    var b = remoteDb && typeof remoteDb === 'object' ? JSON.parse(JSON.stringify(remoteDb)) : {};

    var categories = mergeArrayById(a.categories, b.categories, function (x, y) {
      return Number(y.updatedAt || 0) > Number(x.updatedAt || 0) ? y : x;
    });
    var mergedDeletions = {};
    [b.meta && b.meta.sessionDeletions, a.meta && a.meta.sessionDeletions].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var ts = Number(src[k] || 0);
        if (ts > Number(mergedDeletions[k] || 0)) mergedDeletions[k] = ts;
      });
    });

    var mergedCompletedFocus = {};
    [b.meta && b.meta.completedFocusSessions, a.meta && a.meta.completedFocusSessions].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var ts = Number(src[k] || 0);
        if (k && ts > Number(mergedCompletedFocus[k] || 0)) mergedCompletedFocus[k] = ts;
      });
    });
    var cfKeys = Object.keys(mergedCompletedFocus);
    if (cfKeys.length > 500) {
      cfKeys.sort(function (x, y) { return mergedCompletedFocus[x] - mergedCompletedFocus[y]; });
      cfKeys.slice(0, cfKeys.length - 500).forEach(function (k) { delete mergedCompletedFocus[k]; });
    }

    var mergedTaskDeletions = {};
    [b.meta && b.meta.taskDeletions, a.meta && a.meta.taskDeletions].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var ts = Number(src[k] || 0);
        if (k && Number.isFinite(ts) && ts > Number(mergedTaskDeletions[k] || 0)) {
          mergedTaskDeletions[k] = ts;
        }
      });
    });
    var tdKeys = Object.keys(mergedTaskDeletions);
    if (tdKeys.length > TASK_DELETIONS_MAX) {
      tdKeys.sort(function (x, y) { return mergedTaskDeletions[x] - mergedTaskDeletions[y]; });
      tdKeys.slice(0, tdKeys.length - TASK_DELETIONS_MAX).forEach(function (k) { delete mergedTaskDeletions[k]; });
    }

    var mergedTaskSeriesStops = {};
    [b.meta && b.meta.taskSeriesStops, a.meta && a.meta.taskSeriesStops].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var item = src[k];
        if (!k || !item || typeof item !== 'object') return;
        var cutoff = normTaskDateKey(item.cutoffDate);
        var delTs = Number(item.deletedAt || 0);
        if (!cutoff || !Number.isFinite(delTs) || delTs <= 0) return;
        var prev = mergedTaskSeriesStops[k];
        if (!prev) {
          mergedTaskSeriesStops[k] = { cutoffDate: cutoff, deletedAt: delTs };
        } else {
          mergedTaskSeriesStops[k] = {
            cutoffDate: cutoff < prev.cutoffDate ? cutoff : prev.cutoffDate,
            deletedAt: Math.max(delTs, prev.deletedAt)
          };
        }
      });
    });
    var tssKeys = Object.keys(mergedTaskSeriesStops);
    if (tssKeys.length > TASK_SERIES_STOPS_MAX) {
      tssKeys.sort(function (x, y) { return mergedTaskSeriesStops[x].deletedAt - mergedTaskSeriesStops[y].deletedAt; });
      tssKeys.slice(0, tssKeys.length - TASK_SERIES_STOPS_MAX).forEach(function (k) { delete mergedTaskSeriesStops[k]; });
    }

    var tasks = mergeArrayById(a.tasks, b.tasks, mergeTasks).filter(function (t) {
      if (!t || typeof t !== 'object') return false;
      var tid = (t.id !== undefined && t.id !== null && t.id !== '') ? String(t.id) : '';
      var tEpoch = itemEpoch(t);
      if (tid) {
        var tDelTs = Number(mergedTaskDeletions[tid] || 0);
        if (tDelTs > 0 && tEpoch <= tDelTs) return false;
      }
      var sKey = taskSeriesStopKey(t);
      if (sKey && mergedTaskSeriesStops[sKey]) {
        var stop = mergedTaskSeriesStops[sKey];
        var tDate = normTaskDateKey(t.date);
        if (tDate && tDate >= stop.cutoffDate && tEpoch <= stop.deletedAt) {
          return false;
        }
      }
      return true;
    });
    var rawSessions = mergeArrayById(a.sessions, b.sessions, function (x, y) {
      var uX = Number(x.updatedAt || 0);
      var uY = Number(y.updatedAt || 0);
      if (uX !== uY) return uY > uX ? y : x;
      return Number(y.durationSec || 0) > Number(x.durationSec || 0) ? y : x;
    });
    var survivingRaw = [];
    rawSessions.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var sid = (s.id !== undefined && s.id !== null && s.id !== '') ? String(s.id) : '';
      var fid = (s.focusSessionId !== undefined && s.focusSessionId !== null && s.focusSessionId !== '') ? String(s.focusSessionId) : '';
      var delTs = Math.max(Number(sid ? mergedDeletions[sid] : 0) || 0, Number(fid ? mergedDeletions[fid] : 0) || 0);
      if (delTs > 0) {
        var sEpoch = Math.max(Number(s.updatedAt || 0), Number(s.startTs || 0));
        if (sEpoch <= delTs) return;
      }
      survivingRaw.push(s);
    });
    var seenFocusIds = {};
    var sessions = [];
    if (survivingRaw.length > 0) {
      var sLen = survivingRaw.length;
      var sParent = new Array(sLen);
      for (var pi = 0; pi < sLen; pi++) sParent[pi] = pi;
      var sFind = function (x) {
        while (sParent[x] !== x) { sParent[x] = sParent[sParent[x]]; x = sParent[x]; }
        return x;
      };
      var sUnion = function (x, y) {
        var rx = sFind(x), ry = sFind(y);
        if (rx !== ry) sParent[ry] = rx;
      };
      var firstByKey = {};
      for (var si = 0; si < sLen; si++) {
        var sr = survivingRaw[si];
        var ssid = (sr.id !== undefined && sr.id !== null && sr.id !== '') ? String(sr.id) : '';
        var sfid = (sr.focusSessionId !== undefined && sr.focusSessionId !== null && sr.focusSessionId !== '') ? String(sr.focusSessionId) : '';
        if (ssid) {
          if (firstByKey[ssid] !== undefined) sUnion(firstByKey[ssid], si);
          else firstByKey[ssid] = si;
        }
        if (sfid) {
          if (firstByKey[sfid] !== undefined) sUnion(firstByKey[sfid], si);
          else firstByKey[sfid] = si;
        }
      }
      var rootToOutIdx = {};
      for (var ri = 0; ri < sLen; ri++) {
        var root = sFind(ri);
        var cand = survivingRaw[ri];
        var cSid = (cand.id !== undefined && cand.id !== null && cand.id !== '') ? String(cand.id) : '';
        var cFid = (cand.focusSessionId !== undefined && cand.focusSessionId !== null && cand.focusSessionId !== '') ? String(cand.focusSessionId) : '';
        if (rootToOutIdx[root] === undefined) {
          rootToOutIdx[root] = sessions.length;
          sessions.push(cand);
        } else {
          var pIdx = rootToOutIdx[root];
          var prevS = sessions[pIdx];
          if (Number(cand.updatedAt || 0) > Number(prevS.updatedAt || 0) ||
              (Number(cand.updatedAt || 0) === Number(prevS.updatedAt || 0) && Number(cand.durationSec || 0) > Number(prevS.durationSec || 0))) {
            sessions[pIdx] = cand;
          }
        }
        var mappedIdx = rootToOutIdx[root];
        if (cSid) seenFocusIds[cSid] = mappedIdx;
        if (cFid) seenFocusIds[cFid] = mappedIdx;
      }
    }
    sessions.sort(function (x, y) { return Number(x.startTs || 0) - Number(y.startTs || 0); });

    // Merge manual study-time adjustment ledger uniquely by adjustment ID (never double-apply)
    var adjMap = {};
    (Array.isArray(b.studyAdjustments) ? b.studyAdjustments : []).concat(Array.isArray(a.studyAdjustments) ? a.studyAdjustments : []).forEach(function (item) {
      if (!item || typeof item !== 'object' || !item.id) return;
      var aid = String(item.id).trim().slice(0, 80);
      var sec = Math.round(Number(item.deductedSec || 0));
      if (!aid || !Number.isFinite(sec) || sec <= 0 || sec > 50000 * 3600) return;
      if (item.scope === 'day') {
        var adjDay = normTaskDateKey(item.dateKey);
        if (!adjDay) return;
        if (!adjMap[aid]) {
          adjMap[aid] = Object.assign({}, item, { id: aid, scope: 'day', dateKey: adjDay, deductedSec: sec });
        }
      } else if (!adjMap[aid]) {
        adjMap[aid] = Object.assign({}, item, { id: aid, deductedSec: sec });
      }
    });
    var studyAdjustments = Object.keys(adjMap).map(function (k) { return adjMap[k]; })
      .sort(function (x, y) { return Number(x.ts || x.createdAt || 0) - Number(y.ts || y.createdAt || 0); });

    // Reconcile merged task.spent against surviving sessions whenever duration was explicitly managed
    var sumByTask = {};
    sessions.forEach(function (s) {
      if (!s || !s.taskId) return;
      sumByTask[s.taskId] = (sumByTask[s.taskId] || 0) + Math.max(0, Number(s.durationSec || 0));
    });
    tasks.forEach(function (t) {
      if (!t || !t.id) return;
      if (Number(t.spentUpdatedAt || 0) > 0) {
        t.spent = sumByTask[t.id] || 0;
      }
    });

    var mergedNoteDeletions = {};
    [b.meta && b.meta.noteDeletions, a.meta && a.meta.noteDeletions].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var ts = Number(src[k] || 0);
        if (k && ts > Number(mergedNoteDeletions[k] || 0)) mergedNoteDeletions[k] = ts;
      });
    });

    var mergedCardDeletions = {};
    [b.meta && b.meta.cardDeletions, a.meta && a.meta.cardDeletions].forEach(function (src) {
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) {
        var ts = Number(src[k] || 0);
        if (k && ts > Number(mergedCardDeletions[k] || 0)) mergedCardDeletions[k] = ts;
      });
    });

    var exams = mergeArrayById(a.exams, b.exams, mergeExams).sort(function (x, y) { return Number(y.ts || 0) - Number(x.ts || 0); });
    var cards = mergeArrayById(a.cards, b.cards, mergeCards).filter(function (c) {
      if (!c || c.id === undefined || c.id === null) return false;
      var delTs = Number(mergedCardDeletions[String(c.id)] || 0);
      if (delTs > 0 && Math.max(Number(c.updatedAt || 0), Number(c.createdTs || 0)) <= delTs) return false;
      return true;
    });
    var notes = mergeArrayById(a.notes, b.notes, mergeNotes).filter(function (n) {
      if (!n || !n.id) return false;
      var delTs = Number(mergedNoteDeletions[String(n.id)] || 0);
      if (delTs > 0 && Math.max(Number(n.updatedAt || 0), Number(n.createdAt || 0)) <= delTs) return false;
      return true;
    }).sort(function (x, y) {
      var pinDiff = (y.isPinned ? 1 : 0) - (x.isPinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      return Number(y.createdAt || 0) - Number(x.createdAt || 0);
    });

    var legacyLog = Object.assign({}, b.legacyLog || {});
    Object.keys(a.legacyLog || {}).forEach(function (k) {
      legacyLog[k] = Math.max(Number(legacyLog[k] || 0), Number(a.legacyLog[k] || 0));
    });

    var sA = a.settings || {};
    var sB = b.settings || {};
    var locUpdated = Number((a.meta && a.meta.updatedAt) || 0);
    var remUpdated = Number((b.meta && b.meta.updatedAt) || 0);
    var newerSettings = locUpdated >= remUpdated
      ? Object.assign({}, sB, sA)
      : Object.assign({}, sA, sB);

    var appTsA = Number(sA.appearanceUpdatedAt || 0);
    var appTsB = Number(sB.appearanceUpdatedAt || 0);
    var appEffA = appTsA || (sA.theme && sA.theme !== 'midnight' ? locUpdated : 0);
    var appEffB = appTsB || (sB.theme && sB.theme !== 'midnight' ? remUpdated : 0);
    if (appTsA || appTsB || appEffA || appEffB) {
      var appWinner = appEffA >= appEffB ? sA : sB;
      if (appWinner.theme !== undefined) newerSettings.theme = appWinner.theme;
      if (appWinner.custom !== undefined) newerSettings.custom = Object.assign({}, appWinner.custom);
      if (appWinner.appearance !== undefined) newerSettings.appearance = Object.assign({}, appWinner.appearance);
      newerSettings.appearanceUpdatedAt = Math.max(appTsA, appTsB);
    }
    var ctMap = {};
    (Array.isArray(sB.customThemes) ? sB.customThemes : []).concat(Array.isArray(sA.customThemes) ? sA.customThemes : []).forEach(function (ct) {
      if (!ct || typeof ct !== 'object' || !ct.id) return;
      var prev = ctMap[ct.id];
      var ctTs = Number(ct.updatedAt || ct.createdAt || 0);
      var prevTs = prev ? Number(prev.updatedAt || prev.createdAt || 0) : -1;
      if (!prev || ctTs >= prevTs) ctMap[ct.id] = Object.assign({}, ct);
    });
    var mergedCustomThemes = Object.keys(ctMap).map(function (k) { return ctMap[k]; })
      .sort(function (x, y) { return Number(y.createdAt || 0) - Number(x.createdAt || 0); })
      .slice(0, 20);
    if (mergedCustomThemes.length || Array.isArray(sA.customThemes) || Array.isArray(sB.customThemes)) {
      newerSettings.customThemes = mergedCustomThemes;
    }
    if (Array.isArray(sA.recentThemes) || Array.isArray(sB.recentThemes)) {
      var recentWinner = appEffA >= appEffB ? sA : sB;
      var recentOther = appEffA >= appEffB ? sB : sA;
      var mergedRecent = [];
      var recentSeen = {};
      (Array.isArray(recentWinner.recentThemes) ? recentWinner.recentThemes : [])
        .concat(Array.isArray(recentOther.recentThemes) ? recentOther.recentThemes : [])
        .forEach(function (rid) {
          var key = String(rid || '').trim();
          if (!key || recentSeen[key]) return;
          recentSeen[key] = true;
          mergedRecent.push(key);
        });
      newerSettings.recentThemes = mergedRecent.slice(0, 6);
    }

    var pA = a.profile || {};
    var pB = b.profile || {};
    var pWinner = (Number(pA.lastSyncedAt || 0) >= Number(pB.lastSyncedAt || 0) && pA.displayName) ? pA : (pB.displayName ? pB : pA);
    var privTsA = Number(pA.isPrivateUpdatedAt || 0);
    var privTsB = Number(pB.isPrivateUpdatedAt || 0);
    var privUpdatedAt = Math.max(privTsA, privTsB);
    var resolvedPrivate = false;
    if (privTsA || privTsB) {
      resolvedPrivate = privTsA >= privTsB ? Boolean(pA.isPrivate) : Boolean(pB.isPrivate);
    } else if (pWinner && pWinner.isPrivate !== undefined) {
      resolvedPrivate = Boolean(pWinner.isPrivate);
    } else {
      resolvedPrivate = Boolean(pA.isPrivate || pB.isPrivate);
    }
    var profile = Object.assign({}, pB, pA, pWinner, {
      registered: Boolean(pA.registered || pB.registered),
      userId: pA.userId || pB.userId || '',
      registeredAt: Math.min(Number(pA.registeredAt || Infinity), Number(pB.registeredAt || Infinity)),
      isPrivate: resolvedPrivate,
      isPrivateUpdatedAt: privUpdatedAt
    });
    if (!Number.isFinite(profile.registeredAt)) profile.registeredAt = 0;

    // Never resurrect a focus timer that has already been completed or recorded in sessions
    function isFocusAlive(f, otherDb) {
      if (!f || typeof f !== 'object') return false;
      if (f.phase === 'work' && f.sessionId) {
        var fSid = String(f.sessionId);
        if (mergedCompletedFocus[fSid]) return false;
        if (seenFocusIds[fSid] !== undefined) return false;
      } else if ((f.phase === 'break' || f.phase === 'breakDone') && otherDb && !otherDb.focus) {
        var otherMetaTs = Number((otherDb.meta && otherDb.meta.updatedAt) || 0);
        var brkTs = Number(f.updatedAt || f.startedAt || 0);
        if (otherMetaTs > brkTs) return false;
      }
      return true;
    }
    var fA = isFocusAlive(a.focus, b) ? a.focus : null;
    var fB = isFocusAlive(b.focus, a) ? b.focus : null;
    var focus = null;
    if (fA && fB) {
      var fuA = Number(fA.updatedAt || 0);
      var fuB = Number(fB.updatedAt || 0);
      if (fuA !== fuB) focus = fuA > fuB ? fA : fB;
      else focus = Number(fA.startedAt || 0) >= Number(fB.startedAt || 0) ? fA : fB;
    } else focus = fA || fB;

    var exA = a.activeExam || {};
    var exB = b.activeExam || {};
    var activeExam = Object.keys(exA.answers || {}).length >= Object.keys(exB.answers || {}).length ? exA : exB;

    var metaOut = {
      rvDone: Math.max(Number((a.meta && a.meta.rvDone) || 0), Number((b.meta && b.meta.rvDone) || 0)),
      fcDone: Math.max(Number((a.meta && a.meta.fcDone) || 0), Number((b.meta && b.meta.fcDone) || 0)),
      drafts: Object.assign({}, (b.meta && b.meta.drafts) || {}, (a.meta && a.meta.drafts) || {}),
      updatedAt: Math.max(locUpdated, remUpdated, Date.now())
    };
    if (Object.keys(mergedDeletions).length > 0) {
      metaOut.sessionDeletions = mergedDeletions;
    }
    if (Object.keys(mergedCompletedFocus).length > 0) {
      metaOut.completedFocusSessions = mergedCompletedFocus;
    }
    if (Object.keys(mergedNoteDeletions).length > 0) {
      metaOut.noteDeletions = mergedNoteDeletions;
    }
    if (Object.keys(mergedCardDeletions).length > 0) {
      metaOut.cardDeletions = mergedCardDeletions;
    }
    if (Object.keys(mergedTaskDeletions).length > 0) {
      metaOut.taskDeletions = mergedTaskDeletions;
    }
    if (Object.keys(mergedTaskSeriesStops).length > 0) {
      metaOut.taskSeriesStops = mergedTaskSeriesStops;
    }

    return {
      version: Math.max(Number(a.version || 5), Number(b.version || 5)),
      settings: newerSettings,
      categories: categories,
      tasks: tasks,
      sessions: sessions,
      studyAdjustments: studyAdjustments,
      legacyLog: legacyLog,
      focus: focus,
      exams: exams,
      activeExam: activeExam,
      cards: cards,
      notes: notes,
      profile: profile,
      communityCache: (a.communityCache && a.communityCache.updatedAt >= ((b.communityCache && b.communityCache.updatedAt) || 0))
        ? a.communityCache
        : (b.communityCache || { updatedAt: 0, users: [] }),
      ui: Object.assign({ collapsed: {} }, b.ui || {}, a.ui || {}),
      meta: metaOut
    };
  }

  /* ==================== INDEXEDDB + ANDROID KEYSTORE STORAGE ==================== */
  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('IDB_UNAVAILABLE'));
        return;
      }
      var req = global.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = function () {
        var idb = req.result;
        if (!idb.objectStoreNames.contains('keys')) idb.createObjectStore('keys');
        if (!idb.objectStoreNames.contains('kv')) idb.createObjectStore('kv');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IDB_OPEN_FAILED')); };
    });
  }

  async function idbGet(storeName, key) {
    try {
      var idb = await openIdb();
      return await new Promise(function (resolve) {
        var tx = idb.transaction(storeName, 'readonly');
        var req = tx.objectStore(storeName).get(key);
        req.onsuccess = function () { resolve(req.result !== undefined ? req.result : null); };
        req.onerror = function () { resolve(null); };
      });
    } catch (e) {
      return null;
    }
  }

  async function idbPut(storeName, key, val) {
    try {
      var idb = await openIdb();
      return await new Promise(function (resolve) {
        var tx = idb.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(val, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      });
    } catch (e) {
      return false;
    }
  }

  async function idbRemove(storeName, key) {
    try {
      var idb = await openIdb();
      return await new Promise(function (resolve) {
        var tx = idb.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      });
    } catch (e) {
      return false;
    }
  }

  function getBridge() {
    return global.AndroidBridge || null;
  }

  function hasAndroidBridge() {
    var ab = getBridge();
    return Boolean(ab && typeof ab.accountGetConfig === 'function');
  }

  function getRuntimeConfig() {
    if (hasAndroidBridge()) {
      try {
        var cfg = JSON.parse(getBridge().accountGetConfig() || '{}');
        return {
          backendUrl: (cfg.backendUrl || DEFAULT_BACKEND_URL).replace(/\/+$/, ''),
          deviceId: cfg.deviceId || 'dev_and_fallback',
          platform: 'android',
          deviceName: cfg.deviceName || 'دستگاه اندروید',
          appVersion: cfg.appVersion || '5.3'
        };
      } catch (e) {}
    }

    var devId = '';
    try { devId = global.localStorage ? (global.localStorage.getItem(LOCAL_PWA_DEV_KEY) || '') : ''; } catch (e) {}
    if (!devId || devId.length < 12) {
      var ua = (global.navigator && global.navigator.userAgent) || '';
      var isIos = /iPad|iPhone|iPod/i.test(ua) || (global.navigator && global.navigator.platform === 'MacIntel' && global.navigator.maxTouchPoints > 1);
      devId = (isIos ? 'dev_ios_' : 'dev_web_') + randomHex(10);
      try { if (global.localStorage) global.localStorage.setItem(LOCAL_PWA_DEV_KEY, devId); } catch (e) {}
    }
    var uaStr = (global.navigator && global.navigator.userAgent) || '';
    var isApple = /iPad|iPhone|iPod/i.test(uaStr) || (global.navigator && global.navigator.platform === 'MacIntel' && global.navigator.maxTouchPoints > 1);
    var standalone = isStandalonePwa();
    var devName = isApple
      ? (standalone ? 'iPhone / iPad PWA' : 'Safari آیفون')
      : (/Android/i.test(uaStr) ? 'مرورگر وب موبایل' : 'مرورگر وب');
    return {
      backendUrl: DEFAULT_BACKEND_URL,
      deviceId: devId,
      platform: isApple ? 'ios' : 'web',
      deviceName: devName,
      appVersion: '5.3-pwa'
    };
  }

  function isIosSafariBrowser() {
    if (hasAndroidBridge()) return false;
    var ua = (global.navigator && global.navigator.userAgent) || '';
    var isIos = /iPad|iPhone|iPod/i.test(ua) || (global.navigator && global.navigator.platform === 'MacIntel' && global.navigator.maxTouchPoints > 1);
    return Boolean(isIos && !isStandalonePwa());
  }

  function isStandalonePwa() {
    if (hasAndroidBridge()) return false;
    try {
      return Boolean(
        (global.navigator && global.navigator.standalone) ||
        (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches)
      );
    } catch (e) {
      return false;
    }
  }

  /* ==================== ACCOUNT & E2EE SYNC ENGINE ==================== */
  var state = {
    initialized: false,
    sessionToken: '',
    expiresAt: 0,
    account: null,
    dekKey: null,
    rawDekB64: '',
    serverRevision: 0,
    lastCloudSyncAt: 0,
    syncStatus: 'signed_out', // signed_out | locked | syncing | synced | offline_queued | error | conflict
    lastError: '',
    devices: [],
    adminAccounts: [],
    adminLoading: false,
    adminQuery: '',
    adminIssuedReset: null,
    authMode: 'login', // login | register | recovery | admin_bootstrap
    busy: false,
    pairingModalInfo: null
  };

  var _hooks = null;
  var _syncDebounceTimer = null;
  var _isApplyingRemote = false;
  var _lastResumeSyncAt = 0;

  function loadMeta() {
    try {
      var raw = global.localStorage ? global.localStorage.getItem(LOCAL_META_KEY) : '';
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function saveMeta(partial) {
    try {
      if (!global.localStorage) return;
      var cur = loadMeta();
      Object.assign(cur, partial || {});
      global.localStorage.setItem(LOCAL_META_KEY, JSON.stringify(cur));
    } catch (e) {}
  }

  function clearMeta() {
    try {
      if (global.localStorage) global.localStorage.removeItem(LOCAL_META_KEY);
    } catch (e) {}
  }

  async function persistSession(sessionToken, expiresAt, account, rawDekBytes) {
    state.sessionToken = sessionToken;
    state.expiresAt = Number(expiresAt || 0);
    state.account = account;

    if (rawDekBytes) {
      var rawB64 = bytesToB64(rawDekBytes);
      state.rawDekB64 = hasAndroidBridge() ? rawB64 : '';
      state.dekKey = await importMasterDekFromB64(rawB64, hasAndroidBridge());
    }

    if (hasAndroidBridge()) {
      getBridge().accountStoreSession(JSON.stringify({
        sessionToken: state.sessionToken,
        expiresAt: state.expiresAt,
        account: state.account,
        rawDekB64: state.rawDekB64 || (state.dekKey ? await exportRawKeyB64(state.dekKey) : '')
      }));
    } else {
      // Non-extractable CryptoKey stored safely in IndexedDB (never accessible as raw string in localStorage)
      if (rawDekBytes) {
        var nonExtractableKey = await importMasterDekFromB64(bytesToB64(rawDekBytes), false);
        state.dekKey = nonExtractableKey;
        await idbPut('keys', 'master_dek', nonExtractableKey);
      }
      await idbPut('kv', 'session_v1', {
        sessionToken: state.sessionToken,
        expiresAt: state.expiresAt,
        account: state.account
      });
    }

    saveMeta({
      serverRevision: state.serverRevision,
      lastCloudSyncAt: state.lastCloudSyncAt
    });
  }

  async function restoreSessionFromStorage() {
    var meta = loadMeta();
    state.serverRevision = Number(meta.serverRevision || 0);
    state.lastCloudSyncAt = Number(meta.lastCloudSyncAt || 0);

    if (hasAndroidBridge()) {
      try {
        var raw = getBridge().accountLoadSession();
        if (raw) {
          var s = JSON.parse(raw);
          if (s && s.sessionToken && s.account) {
            state.sessionToken = s.sessionToken;
            state.expiresAt = Number(s.expiresAt || 0);
            state.account = s.account;
            if (s.rawDekB64) {
              state.rawDekB64 = s.rawDekB64;
              state.dekKey = await importMasterDekFromB64(s.rawDekB64, true);
              state.syncStatus = 'synced';
            } else {
              state.syncStatus = 'locked';
            }
            return true;
          }
        }
      } catch (e) {}
    } else {
      var idbSess = await idbGet('kv', 'session_v1');
      if (idbSess && idbSess.sessionToken && idbSess.account) {
        state.sessionToken = idbSess.sessionToken;
        state.expiresAt = Number(idbSess.expiresAt || 0);
        state.account = idbSess.account;
        var storedKey = await idbGet('keys', 'master_dek');
        if (storedKey) {
          state.dekKey = storedKey;
          state.syncStatus = 'synced';
        } else {
          state.syncStatus = 'locked';
        }
        return true;
      }
    }
    return false;
  }

  async function clearLocalSessionOnly() {
    state.sessionToken = '';
    state.expiresAt = 0;
    state.account = null;
    state.dekKey = null;
    state.rawDekB64 = '';
    state.serverRevision = 0;
    state.lastCloudSyncAt = 0;
    state.syncStatus = 'signed_out';
    state.lastError = '';
    state.devices = [];
    state.adminAccounts = [];
    state.adminIssuedReset = null;
    if (hasAndroidBridge()) {
      try { getBridge().accountClearSession(); } catch (e) {}
    }
    await idbRemove('keys', 'master_dek');
    await idbRemove('kv', 'session_v1');
    clearMeta();
  }

  function savePreMigrationBackup(reason) {
    if (!_hooks || typeof _hooks.getDB !== 'function') return '';
    var snap = JSON.stringify({
      app: 'SmartTestSheet',
      type: 'pre_migration_backup',
      reason: reason || 'account_link',
      savedAt: Date.now(),
      db: _hooks.getDB()
    });
    if (hasAndroidBridge()) {
      try { getBridge().accountSavePreMigrationBackup(snap); } catch (e) {}
    }
    try {
      if (global.localStorage) global.localStorage.setItem(LOCAL_BACKUP_KEY, snap);
    } catch (e) {}
    idbPut('kv', LOCAL_BACKUP_KEY, snap);
    return snap;
  }

  function loadPreMigrationBackupSync() {
    if (hasAndroidBridge()) {
      try {
        var b = getBridge().accountLoadPreMigrationBackup();
        if (b) return b;
      } catch (e) {}
    }
    try {
      return global.localStorage ? (global.localStorage.getItem(LOCAL_BACKUP_KEY) || '') : '';
    } catch (e) {
      return '';
    }
  }

  async function enqueuePendingEnvelope(envObj) {
    var json = JSON.stringify(envObj);
    if (hasAndroidBridge()) {
      try { getBridge().accountEnqueueSync(json); } catch (e) {}
    }
    await idbPut('kv', 'pending_cloud_sync_v1', json);
  }

  async function peekPendingEnvelope() {
    if (hasAndroidBridge()) {
      try {
        var j = getBridge().accountPeekSync();
        if (j) return JSON.parse(j);
      } catch (e) {}
    }
    try {
      var raw = await idbGet('kv', 'pending_cloud_sync_v1');
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  async function clearPendingEnvelope() {
    if (hasAndroidBridge()) {
      try { getBridge().accountClearSync(); } catch (e) {}
    }
    await idbRemove('kv', 'pending_cloud_sync_v1');
  }

  async function apiCall(method, path, bodyObj, useAuth) {
    var cfg = getRuntimeConfig();
    var headers = {
      'Accept': 'application/json',
      'X-Device-Id': cfg.deviceId
    };
    if (useAuth !== false && state.sessionToken) {
      headers['Authorization'] = 'Bearer ' + state.sessionToken;
    }
    var opts = { method: method, headers: headers, cache: 'no-store' };
    if (bodyObj !== undefined && bodyObj !== null) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      opts.body = JSON.stringify(bodyObj);
    }
    var res = await global.fetch(cfg.backendUrl + path, opts);
    var data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (res.status === 401 && useAuth !== false && state.sessionToken && path !== '/v1/auth/login') {
      // Session revoked on another device or expired: keep all local data untouched, mark signed out cleanly
      await clearLocalSessionOnly();
      if (_hooks && _hooks.toast) {
        _hooks.toast(data.error || 'نشست حساب شما روی این دستگاه باطل شده است؛ داده‌های محلی حفظ شد.', 'warn');
      }
      if (_hooks && _hooks.render) _hooks.render(true);
    }
    return { status: res.status, ok: res.ok, data: data };
  }

  function uiNotify() {
    if (_hooks && _hooks.render) _hooks.render(true);
  }

  async function applyDecryptedDbSafely(remoteDb, newRevision) {
    if (!_hooks || typeof _hooks.replaceDB !== 'function') return;
    _isApplyingRemote = true;
    try {
      _hooks.replaceDB(remoteDb);
      state.serverRevision = Number(newRevision || state.serverRevision);
      state.lastCloudSyncAt = Date.now();
      state.syncStatus = 'synced';
      state.lastError = '';
      saveMeta({
        serverRevision: state.serverRevision,
        lastCloudSyncAt: state.lastCloudSyncAt
      });
    } finally {
      _isApplyingRemote = false;
    }
    uiNotify();
  }

  async function uploadEncryptedMainDoc(plainDb, baseRev, allowConflictMerge) {
    if (!state.sessionToken || !state.account || !state.dekKey) {
      return { ok: false, code: 'LOCKED' };
    }
    var targetRev = Number(baseRev || 0) + 1;
    var enc = await encryptDocument(state.dekKey, state.account.accountId, 'main', targetRev, plainDb);

    try {
      var putRes = await apiCall('PUT', '/v1/sync/documents/main', {
        ciphertext: enc.ciphertext,
        nonce: enc.nonce,
        payloadHash: enc.payloadHash,
        baseRevision: Number(baseRev || 0)
      });

      if (putRes.ok && putRes.data && putRes.data.ok) {
        await clearPendingEnvelope();
        state.serverRevision = Number(putRes.data.revision || targetRev);
        state.lastCloudSyncAt = Number(putRes.data.updatedAt || Date.now());
        state.syncStatus = 'synced';
        state.lastError = '';
        saveMeta({
          serverRevision: state.serverRevision,
          lastCloudSyncAt: state.lastCloudSyncAt
        });
        uiNotify();
        return { ok: true, revision: state.serverRevision };
      }

      if (putRes.status === 409 && allowConflictMerge !== false && putRes.data) {
        var srvRev = Number(putRes.data.serverRevision || 0);
        if (srvRev > 0 && putRes.data.ciphertext && putRes.data.nonce) {
          var remoteDb = await decryptDocument(
            state.dekKey,
            state.account.accountId,
            'main',
            srvRev,
            putRes.data.ciphertext,
            putRes.data.nonce
          );
          var freshLocal = (_hooks && typeof _hooks.getDB === 'function') ? _hooks.getDB() : plainDb;
          var merged = mergeDb(freshLocal || plainDb, remoteDb);
          await applyDecryptedDbSafely(merged, srvRev);
          return await uploadEncryptedMainDoc(merged, srvRev, false);
        }
        return { ok: false, code: 'CONFLICT', error: putRes.data.error || 'تداخل هم‌زمان رخ داد' };
      }

      state.syncStatus = 'error';
      state.lastError = (putRes.data && putRes.data.error) || ('خطای سرور (' + putRes.status + ')');
      uiNotify();
      return { ok: false, code: (putRes.data && putRes.data.code) || 'SYNC_FAILED', error: state.lastError };
    } catch (netErr) {
      await enqueuePendingEnvelope({ savedAt: Date.now(), baseRevision: Number(baseRev || 0) });
      state.syncStatus = 'offline_queued';
      state.lastError = 'اتصال اینترنت برقرار نیست؛ تغییرات در صف امن همگام‌سازی ذخیره شد';
      uiNotify();
      return { ok: false, queued: true, code: 'NETWORK_ERROR', error: state.lastError };
    }
  }

  async function saveBackupPreMergeSnapshot(plainObj, sourceRevision) {
    if (!state.dekKey || !state.account) return true;
    var enc = await encryptDocument(state.dekKey, state.account.accountId, 'backup_pre_merge', Number(sourceRevision || 0), plainObj);
    var res = await apiCall('PUT', '/v1/sync/documents/backup_pre_merge', {
      ciphertext: enc.ciphertext,
      nonce: enc.nonce,
      payloadHash: enc.payloadHash,
      baseRevision: Number(sourceRevision || 0)
    });
    return Boolean(res.ok && res.data && res.data.ok);
  }

  async function runInitialMigrationAfterAuth() {
    if (!state.sessionToken || !state.account || !state.dekKey || !_hooks) return;
    var localDb = _hooks.getDB();
    var hasLocal = hasMeaningfulLocalData(localDb);
    savePreMigrationBackup('before_first_account_sync');

    var getRes;
    try {
      getRes = await apiCall('GET', '/v1/sync/documents/main');
    } catch (e) {
      state.syncStatus = 'offline_queued';
      await enqueuePendingEnvelope({ savedAt: Date.now(), baseRevision: 0 });
      uiNotify();
      return;
    }

    if (!getRes.ok || !getRes.data || !getRes.data.ok) {
      state.syncStatus = 'error';
      state.lastError = (getRes.data && getRes.data.error) || 'خواندن داده ابری انجام نشد';
      uiNotify();
      return;
    }

    if (!getRes.data.exists) {
      if (hasLocal) {
        await uploadEncryptedMainDoc(localDb, 0, true);
        if (_hooks.toast) _hooks.toast('داده‌های این دستگاه رمزنگاری و در ابر ذخیره شد ✓', 'ok');
      } else {
        state.serverRevision = 0;
        state.syncStatus = 'synced';
        saveMeta({ serverRevision: 0, lastCloudSyncAt: Date.now() });
        uiNotify();
      }
      return;
    }

    // Remote exists
    var remoteRev = Number(getRes.data.revision || 1);
    var remoteDb;
    try {
      remoteDb = await decryptDocument(
        state.dekKey,
        state.account.accountId,
        'main',
        remoteRev,
        getRes.data.ciphertext,
        getRes.data.nonce
      );
    } catch (decErr) {
      state.syncStatus = 'error';
      state.lastError = 'رمزگشایی داده‌های ابری موفق نبود (کلید رمزنگاری تطابق ندارد). داده‌های محلی دست‌نخورده باقی ماندند.';
      uiNotify();
      if (_hooks.toast) _hooks.toast(state.lastError, 'err');
      return;
    }

    if (!hasLocal) {
      await applyDecryptedDbSafely(remoteDb, remoteRev);
      if (_hooks.toast) _hooks.toast('داده‌های رمزنگاری‌شده شما از ابر بازیابی شد ✓', 'ok');
      return;
    }

    // Both local and remote have meaningful data: prompt explicitly with guaranteed backups!
    var locC = summarizeDbCounts(localDb);
    var remC = summarizeDbCounts(remoteDb);
    state._pendingMigration = { localDb: localDb, remoteDb: remoteDb, remoteRev: remoteRev };

    if (_hooks.openModal) {
      var escFn = _hooks.esc || function (x) { return String(x); };
      var faFn = _hooks.fa || function (x) { return String(x); };
      _hooks.openModal(
        '<h3>☁️ همگام‌سازی داده‌های موجود</h3>' +
        '<p class="xs sec-text" style="margin-bottom:10px;line-height:1.8">هم در این دستگاه و هم در حساب ابری شما اطلاعات مطالعه ثبت شده است. یک نسخه پشتیبان امن از داده‌های این دستگاه ذخیره شد. کدام روش را انتخاب می‌کنید؟</p>' +
        '<div class="grid-2" style="margin-bottom:12px">' +
          '<div class="stat-box" style="text-align:right;padding:10px">' +
            '<b class="xs">📱 این دستگاه</b>' +
            '<div class="xs muted num" style="margin-top:4px">آزمون: ' + faFn(locC.exams) + ' • کارها: ' + faFn(locC.tasks) + '<br>جلسات: ' + faFn(locC.sessions) + ' • کارت: ' + faFn(locC.cards) + '</div>' +
          '</div>' +
          '<div class="stat-box" style="text-align:right;padding:10px">' +
            '<b class="xs">☁️ حساب ابری</b>' +
            '<div class="xs muted num" style="margin-top:4px">آزمون: ' + faFn(remC.exams) + ' • کارها: ' + faFn(remC.tasks) + '<br>جلسات: ' + faFn(remC.sessions) + ' • کارت: ' + faFn(remC.cards) + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
          '<button class="btn btn-primary btn-full" data-testid="migrate_merge_btn" onclick="ACCOUNT_UI.resolveMigration(\'merge\')">✨ ادغام هوشمند هر دو (بدون تکرار • پیشنهادی)</button>' +
          '<button class="btn btn-soft btn-full" data-testid="migrate_cloud_btn" onclick="ACCOUNT_UI.resolveMigration(\'cloud\')">☁️ استفاده از نسخه ابری (حفظ بکاپ محلی)</button>' +
          '<button class="btn btn-danger btn-full" data-testid="migrate_local_btn" onclick="ACCOUNT_UI.resolveMigration(\'local\')">📱 جایگزینی ابر با نسخه این دستگاه</button>' +
        '</div>'
      );
    }
  }

  async function resolveMigration(choice) {
    var item = state._pendingMigration;
    if (!item) return;
    if (_hooks && _hooks.closeModal) _hooks.closeModal();

    if (choice === 'cloud') {
      savePreMigrationBackup('replaced_by_cloud_choice');
      await applyDecryptedDbSafely(item.remoteDb, item.remoteRev);
      state._pendingMigration = null;
      if (_hooks && _hooks.toast) _hooks.toast('نسخه ابری اعمال شد (بکاپ محلی محفوظ است) ✓', 'ok');
      return;
    }

    if (choice === 'local') {
      savePreMigrationBackup('before_replace_cloud');
      var okBkp = await saveBackupPreMergeSnapshot(item.remoteDb, item.remoteRev);
      if (!okBkp) {
        if (_hooks && _hooks.toast) _hooks.toast('ذخیره پشتیبان ابری ناموفق بود؛ تغییری اعمال نشد', 'err');
        return;
      }
      var resL = await uploadEncryptedMainDoc(item.localDb, item.remoteRev, false);
      if (resL.ok) {
        state._pendingMigration = null;
        if (_hooks && _hooks.toast) _hooks.toast('نسخه این دستگاه روی ابر ثبت شد ✓', 'ok');
      }
      return;
    }

    // Default: smart merge with cloud + local backups
    savePreMigrationBackup('before_smart_merge');
    var bkpSaved = await saveBackupPreMergeSnapshot(item.remoteDb, item.remoteRev);
    if (!bkpSaved) {
      if (_hooks && _hooks.toast) _hooks.toast('ذخیره نسخه پشتیبان پیش از ادغام ناموفق بود؛ عملیات متوقف شد', 'err');
      return;
    }
    var merged = mergeDb(item.localDb, item.remoteDb);
    var resM = await uploadEncryptedMainDoc(merged, item.remoteRev, true);
    if (resM.ok) {
      await applyDecryptedDbSafely(merged, resM.revision);
      state._pendingMigration = null;
      if (_hooks && _hooks.toast) _hooks.toast('اطلاعات هر دو دستگاه بدون تکرار ادغام و همگام شد ✓', 'ok');
    }
  }

  async function syncNow(silent) {
    if (!state.sessionToken || !state.account) return { ok: false, code: 'SIGNED_OUT' };
    if (!state.dekKey) {
      state.syncStatus = 'locked';
      uiNotify();
      return { ok: false, code: 'LOCKED' };
    }
    if (state.syncStatus === 'syncing') return { ok: false, code: 'BUSY' };

    state.syncStatus = 'syncing';
    uiNotify();

    try {
      var pending = await peekPendingEnvelope();
      var getRes = await apiCall('GET', '/v1/sync/documents/main');
      if (!getRes.ok || !getRes.data || !getRes.data.ok) {
        state.syncStatus = 'error';
        state.lastError = (getRes.data && getRes.data.error) || 'خطا در بررسی نسخه ابری';
        uiNotify();
        return { ok: false, error: state.lastError };
      }

      var localDb = _hooks ? _hooks.getDB() : {};
      var remoteExists = Boolean(getRes.data.exists);
      var remoteRev = Number(getRes.data.revision || 0);

      if (!remoteExists) {
        var rCreate = await uploadEncryptedMainDoc(localDb, 0, true);
        if (rCreate.ok && !silent && _hooks && _hooks.toast) {
          _hooks.toast('همگام‌سازی ابری کامل شد ✓', 'ok');
        }
        return rCreate;
      }

      // Remote exists: check if remote advanced ahead of our known revision or if we have local pending edits
      var localChanged = Boolean(pending) || state.serverRevision === 0 || (localDb.meta && Number(localDb.meta.updatedAt || 0) > state.lastCloudSyncAt);
      if (remoteRev > state.serverRevision) {
        var remoteDb = await decryptDocument(
          state.dekKey,
          state.account.accountId,
          'main',
          remoteRev,
          getRes.data.ciphertext,
          getRes.data.nonce
        );
        var latestLocal = (_hooks && typeof _hooks.getDB === 'function') ? _hooks.getDB() : localDb;
        var latestChanged = Boolean(latestLocal && latestLocal.meta && Number(latestLocal.meta.updatedAt || 0) > Math.max(Number(state.lastCloudSyncAt || 0), Number((localDb && localDb.meta && localDb.meta.updatedAt) || 0)));
        if ((localChanged || latestChanged) && hasMeaningfulLocalData(latestLocal || localDb)) {
          var merged = mergeDb(latestLocal || localDb, remoteDb);
          var upMerged = await uploadEncryptedMainDoc(merged, remoteRev, true);
          if (upMerged.ok) {
            await applyDecryptedDbSafely(merged, upMerged.revision);
            if (!silent && _hooks && _hooks.toast) _hooks.toast('تغییرات جدید با نسخه ابری ادغام شد ✓', 'ok');
          }
          return upMerged;
        } else {
          await applyDecryptedDbSafely(remoteDb, remoteRev);
          await clearPendingEnvelope();
          if (!silent && _hooks && _hooks.toast) _hooks.toast('آخرین نسخه ابری دریافت شد ✓', 'ok');
          return { ok: true, revision: remoteRev };
        }
      }

      if (localChanged) {
        var upLocal = await uploadEncryptedMainDoc(localDb, remoteRev, true);
        if (upLocal.ok && !silent && _hooks && _hooks.toast) {
          _hooks.toast('اطلاعات در ابر بروزرسانی شد ✓', 'ok');
        }
        return upLocal;
      }

      state.syncStatus = 'synced';
      state.lastCloudSyncAt = Date.now();
      saveMeta({ serverRevision: remoteRev, lastCloudSyncAt: state.lastCloudSyncAt });
      uiNotify();
      if (!silent && _hooks && _hooks.toast) _hooks.toast('اطلاعات شما کاملاً به‌روز است ✓', 'ok');
      return { ok: true, revision: remoteRev };
    } catch (err) {
      await enqueuePendingEnvelope({ savedAt: Date.now(), baseRevision: state.serverRevision });
      state.syncStatus = 'offline_queued';
      state.lastError = 'همگام‌سازی در صف آفلاین قرار گرفت';
      uiNotify();
      return { ok: false, queued: true };
    }
  }

  /* ==================== AUTHENTICATION ACTIONS ==================== */
  async function register(username, password, publicUserId) {
    var uErr = validateUsername(username);
    if (uErr) return { ok: false, error: uErr };
    var pErr = validatePassword(password);
    if (pErr) return { ok: false, error: pErr };

    var cfg = getRuntimeConfig();
    var authSalt = randomHex(16);
    var encryptionSalt = randomHex(16);
    var kdfIterations = DEFAULT_KDF_ITER;

    var authProof = await deriveAuthProof(password, authSalt, kdfIterations);
    var kek = await deriveKek(password, encryptionSalt, kdfIterations);
    var dek = await generateMasterDek(true);
    var rawDek = new Uint8Array(await getSubtle().exportKey('raw', dek));
    var wrapped = await wrapMasterDekWithKek(kek, rawDek);

    var res = await apiCall('POST', '/v1/auth/register', {
      username: username.trim(),
      authSalt: authSalt,
      encryptionSalt: encryptionSalt,
      kdfIterations: kdfIterations,
      authProof: authProof,
      wrappedDek: wrapped.wrappedDek,
      wrappedDekNonce: wrapped.wrappedDekNonce,
      publicUserId: publicUserId || '',
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      platform: cfg.platform,
      appVersion: cfg.appVersion
    }, false);

    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'خطا در ثبت نام' };
    }

    await persistSession(res.data.sessionToken, res.data.expiresAt, res.data.account, rawDek);
    await runInitialMigrationAfterAuth();
    return { ok: true, account: res.data.account };
  }

  async function login(username, password) {
    var uErr = validateUsername(username);
    if (uErr) return { ok: false, error: uErr };
    if (!password || String(password).length < 6) {
      return { ok: false, error: 'رمز عبور معتبر وارد کن' };
    }

    var cfg = getRuntimeConfig();
    var pRes = await apiCall('POST', '/v1/auth/params', { username: username.trim() }, false);
    if (!pRes.ok || !pRes.data || !pRes.data.ok) {
      return { ok: false, error: (pRes.data && pRes.data.error) || 'خطا در دریافت پارامترهای ورود' };
    }

    var authProof = await deriveAuthProof(password, pRes.data.authSalt, pRes.data.kdfIterations);
    var res = await apiCall('POST', '/v1/auth/login', {
      username: username.trim(),
      authProof: authProof,
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      platform: cfg.platform,
      appVersion: cfg.appVersion
    }, false);

    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'نام کاربری یا رمز عبور نادرست است' };
    }

    var acc = res.data.account;
    var rawDek = null;
    if (acc.wrappedDek && acc.wrappedDekNonce) {
      try {
        var kek = await deriveKek(password, acc.encryptionSalt, acc.kdfIterations);
        rawDek = await unwrapMasterDekBytesWithKek(kek, acc.wrappedDek, acc.wrappedDekNonce);
      } catch (e) {
        return { ok: false, error: 'رمزگشایی کلید حساب ناموفق بود' };
      }
    }

    await persistSession(res.data.sessionToken, res.data.expiresAt, acc, rawDek);
    await runInitialMigrationAfterAuth();
    return { ok: true, account: acc };
  }

  async function adminBootstrap(bootstrapSecret, initialPassword, publicUserId) {
    if (!bootstrapSecret || String(bootstrapSecret).trim().length < 8) {
      return { ok: false, error: 'کد راه‌اندازی مدیر را وارد کن' };
    }
    var pErr = validatePassword(initialPassword);
    if (pErr) return { ok: false, error: pErr };

    var cfg = getRuntimeConfig();
    var authSalt = randomHex(16);
    var encryptionSalt = randomHex(16);
    var kdfIterations = DEFAULT_KDF_ITER;
    var authProof = await deriveAuthProof(initialPassword, authSalt, kdfIterations);
    var kek = await deriveKek(initialPassword, encryptionSalt, kdfIterations);
    var dek = await generateMasterDek(true);
    var rawDek = new Uint8Array(await getSubtle().exportKey('raw', dek));
    var wrapped = await wrapMasterDekWithKek(kek, rawDek);

    var res = await apiCall('POST', '/v1/admin/bootstrap', {
      bootstrapSecret: bootstrapSecret.trim(),
      authSalt: authSalt,
      encryptionSalt: encryptionSalt,
      kdfIterations: kdfIterations,
      authProof: authProof,
      wrappedDek: wrapped.wrappedDek,
      wrappedDekNonce: wrapped.wrappedDekNonce,
      publicUserId: publicUserId || '',
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      platform: cfg.platform,
      appVersion: cfg.appVersion
    }, false);

    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'خطا در راه‌اندازی مدیر' };
    }

    await persistSession(res.data.sessionToken, res.data.expiresAt, res.data.account, rawDek);
    await runInitialMigrationAfterAuth();
    return { ok: true, account: res.data.account };
  }

  async function redeemRecovery(username, recoveryCode, newPassword) {
    var uErr = validateUsername(username);
    if (uErr) return { ok: false, error: uErr };
    var code = String(recoveryCode || '').trim().toUpperCase();
    if (code.length < 8) return { ok: false, error: 'کد بازیابی معتبر نیست' };
    var pErr = validatePassword(newPassword);
    if (pErr) return { ok: false, error: pErr };

    var cfg = getRuntimeConfig();
    var authSalt = randomHex(16);
    var encryptionSalt = randomHex(16);
    var kdfIterations = DEFAULT_KDF_ITER;
    var authProof = await deriveAuthProof(newPassword, authSalt, kdfIterations);
    var kek = await deriveKek(newPassword, encryptionSalt, kdfIterations);
    var dek = await generateMasterDek(true);
    var rawDek = new Uint8Array(await getSubtle().exportKey('raw', dek));
    var wrapped = await wrapMasterDekWithKek(kek, rawDek);

    var res = await apiCall('POST', '/v1/auth/recovery/confirm', {
      username: username.trim(),
      recoveryCode: code,
      authSalt: authSalt,
      encryptionSalt: encryptionSalt,
      kdfIterations: kdfIterations,
      authProof: authProof,
      wrappedDek: wrapped.wrappedDek,
      wrappedDekNonce: wrapped.wrappedDekNonce,
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      platform: cfg.platform,
      appVersion: cfg.appVersion
    }, false);

    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'کد بازیابی نامعتبر یا منقضی است' };
    }

    await persistSession(res.data.sessionToken, res.data.expiresAt, res.data.account, rawDek);
    if (_hooks && hasMeaningfulLocalData(_hooks.getDB())) {
      await uploadEncryptedMainDoc(_hooks.getDB(), 0, true);
    }
    return { ok: true, account: res.data.account };
  }

  async function changeUsername(currentPassword, newUsername) {
    if (!state.account) return { ok: false, error: 'وارد حساب نشده‌اید' };
    var uErr = validateUsername(newUsername);
    if (uErr) return { ok: false, error: uErr };

    var pRes = await apiCall('POST', '/v1/auth/params', { username: state.account.username }, false);
    if (!pRes.ok || !pRes.data || !pRes.data.ok) {
      return { ok: false, error: 'خطا در تایید اطلاعات فعلی' };
    }
    var currentAuthProof = await deriveAuthProof(currentPassword, pRes.data.authSalt, pRes.data.kdfIterations);
    var res = await apiCall('POST', '/v1/auth/username', {
      currentAuthProof: currentAuthProof,
      newUsername: newUsername.trim()
    });
    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'تغییر نام کاربری انجام نشد' };
    }
    await persistSession(state.sessionToken, state.expiresAt, res.data.account, null);
    uiNotify();
    return { ok: true, account: res.data.account };
  }

  async function changePassword(currentPassword, newPassword, revokeOtherDevices) {
    if (!state.account) return { ok: false, error: 'وارد حساب نشده‌اید' };
    var pErr = validatePassword(newPassword);
    if (pErr) return { ok: false, error: pErr };

    var pRes = await apiCall('POST', '/v1/auth/params', { username: state.account.username }, false);
    if (!pRes.ok || !pRes.data || !pRes.data.ok) {
      return { ok: false, error: 'خطا در دریافت پارامترهای رمز فعلی' };
    }

    var currentAuthProof = await deriveAuthProof(currentPassword, pRes.data.authSalt, pRes.data.kdfIterations);
    var rawDekBytes = null;

    if (state.account.wrappedDek && state.account.wrappedDekNonce) {
      try {
        var oldKek = await deriveKek(currentPassword, state.account.encryptionSalt, state.account.kdfIterations);
        rawDekBytes = await unwrapMasterDekBytesWithKek(oldKek, state.account.wrappedDek, state.account.wrappedDekNonce);
      } catch (e) {
        return { ok: false, error: 'رمز عبور فعلی نادرست است' };
      }
    } else if (state.rawDekB64) {
      rawDekBytes = b64ToBytes(state.rawDekB64);
    } else {
      return { ok: false, error: 'امکان بازیابی کلید رمزگذاری با این رمز وجود ندارد' };
    }

    var newAuthSalt = randomHex(16);
    var newEncSalt = randomHex(16);
    var newIter = DEFAULT_KDF_ITER;
    var newAuthProof = await deriveAuthProof(newPassword, newAuthSalt, newIter);
    var newKek = await deriveKek(newPassword, newEncSalt, newIter);
    var wrapped = await wrapMasterDekWithKek(newKek, rawDekBytes);

    var res = await apiCall('POST', '/v1/auth/password', {
      currentAuthProof: currentAuthProof,
      authSalt: newAuthSalt,
      encryptionSalt: newEncSalt,
      kdfIterations: newIter,
      authProof: newAuthProof,
      wrappedDek: wrapped.wrappedDek,
      wrappedDekNonce: wrapped.wrappedDekNonce,
      revokeOtherDevices: revokeOtherDevices !== false
    });

    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'تغییر رمز عبور انجام نشد' };
    }

    await persistSession(state.sessionToken, state.expiresAt, res.data.account, rawDekBytes);
    uiNotify();
    return { ok: true, account: res.data.account };
  }

  async function logout() {
    try {
      if (state.sessionToken) await apiCall('POST', '/v1/auth/logout', {});
    } catch (e) {}
    await clearLocalSessionOnly();
    uiNotify();
  }

  async function logoutOtherDevices() {
    var res = await apiCall('POST', '/v1/auth/logout-other-devices', {});
    if (res.ok) await refreshDevices();
    return res;
  }

  async function refreshDevices() {
    if (!state.sessionToken) return [];
    var res = await apiCall('GET', '/v1/devices');
    if (res.ok && res.data && Array.isArray(res.data.devices)) {
      state.devices = res.data.devices;
      uiNotify();
    }
    return state.devices;
  }

  async function revokeDevice(deviceId) {
    var res = await apiCall('POST', '/v1/devices/' + encodeURIComponent(deviceId) + '/revoke', {});
    if (res.ok) await refreshDevices();
    return res;
  }

  async function unlockWithPassword(password) {
    if (!state.account) return { ok: false, error: 'ابتدا وارد حساب شوید' };
    if (!password || String(password).length < 6) {
      return { ok: false, error: 'رمز عبور معتبر وارد کن' };
    }
    if (!state.account.wrappedDek || !state.account.wrappedDekNonce) {
      return { ok: false, error: 'کلید بازیابی با رمز برای این حساب در دسترس نیست' };
    }
    try {
      var kek = await deriveKek(password, state.account.encryptionSalt, state.account.kdfIterations);
      var rawBytes = await unwrapMasterDekBytesWithKek(kek, state.account.wrappedDek, state.account.wrappedDekNonce);
      await persistSession(state.sessionToken, state.expiresAt, state.account, rawBytes);
      await runInitialMigrationAfterAuth();
      uiNotify();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'رمز عبور نادرست است' };
    }
  }

  async function createPairingCode(optionalPassword) {
    if (!state.account) return { ok: false, error: 'ابتدا وارد حساب شوید' };
    var rawBytes = state.rawDekB64 ? b64ToBytes(state.rawDekB64) : null;
    if (!rawBytes && state.dekKey) {
      try {
        rawBytes = new Uint8Array(await getSubtle().exportKey('raw', state.dekKey));
      } catch (e) {
        rawBytes = null;
      }
    }
    if (!rawBytes) {
      if (state.account.wrappedDek && state.account.wrappedDekNonce) {
        if (!optionalPassword || !String(optionalPassword).length) {
          return {
            ok: false,
            needsPassword: true,
            error: 'برای ساخت کد جفت‌سازی روی این مرورگر، رمز عبور حساب را وارد کنید'
          };
        }
        try {
          var kek = await deriveKek(optionalPassword, state.account.encryptionSalt, state.account.kdfIterations);
          rawBytes = await unwrapMasterDekBytesWithKek(kek, state.account.wrappedDek, state.account.wrappedDekNonce);
        } catch (e) {
          return { ok: false, error: 'رمز عبور نادرست است' };
        }
      } else {
        return { ok: false, error: 'کلید همگام‌سازی در این دستگاه در دسترس نیست' };
      }
    }
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var rnd = new Uint8Array(10);
    global.crypto.getRandomValues(rnd);
    var code = '';
    for (var i = 0; i < rnd.length; i++) code += alphabet[rnd[i] % alphabet.length];
    var formatted = code.slice(0, 5) + '-' + code.slice(5);
    var enc = await encryptPairingBundle(state.account.accountId, code, rawBytes);
    var res = await apiCall('POST', '/v1/devices/pair/create', {
      pairCode: code,
      encryptedDekBundle: enc.encryptedDekBundle,
      bundleNonce: enc.bundleNonce
    });
    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'ساخت کد جفت‌سازی ناموفق بود' };
    }
    state.pairingModalInfo = { code: formatted, expiresAt: res.data.expiresAt };
    uiNotify();
    return { ok: true, code: formatted, expiresAt: res.data.expiresAt };
  }

  async function redeemPairingCode(pairCode) {
    if (!state.account) return { ok: false, error: 'ابتدا وارد حساب شوید' };
    var cleanCode = String(pairCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    var res = await apiCall('POST', '/v1/devices/pair/redeem', { pairCode: cleanCode });
    if (!res.ok || !res.data || !res.data.ok) {
      return { ok: false, error: (res.data && res.data.error) || 'کد جفت‌سازی نامعتبر است' };
    }
    try {
      var rawBytes = await decryptPairingBundle(state.account.accountId, cleanCode, res.data.encryptedDekBundle, res.data.bundleNonce);
      await persistSession(state.sessionToken, state.expiresAt, state.account, rawBytes);
      await runInitialMigrationAfterAuth();
      uiNotify();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'کد جفت‌سازی با این حساب تطابق ندارد' };
    }
  }

  /* ==================== ADMIN PANEL ACTIONS (parsa_pag ONLY) ==================== */
  function isPrimaryAdmin() {
    return Boolean(
      state.account &&
      state.account.role === 'admin' &&
      String(state.account.username || '').toLowerCase() === 'parsa_pag'
    );
  }

  async function adminLoadAccounts(query) {
    if (!isPrimaryAdmin()) return { ok: false, error: 'دسترسی مجاز نیست' };
    state.adminLoading = true;
    state.adminQuery = String(query || '');
    uiNotify();
    var q = encodeURIComponent(state.adminQuery.trim());
    var res = await apiCall('GET', '/v1/admin/accounts' + (q ? '?q=' + q : ''));
    state.adminLoading = false;
    if (res.ok && res.data && Array.isArray(res.data.accounts)) {
      state.adminAccounts = res.data.accounts;
    }
    uiNotify();
    return res;
  }

  async function adminIssueResetToken(accountId) {
    if (!isPrimaryAdmin()) return { ok: false, error: 'دسترسی مجاز نیست' };
    var res = await apiCall('POST', '/v1/admin/accounts/' + encodeURIComponent(accountId) + '/reset-token', {});
    if (res.ok && res.data && res.data.ok) {
      state.adminIssuedReset = res.data;
      uiNotify();
    }
    return res;
  }

  async function adminRevokeDevices(accountId) {
    if (!isPrimaryAdmin()) return { ok: false, error: 'دسترسی مجاز نیست' };
    var res = await apiCall('POST', '/v1/admin/accounts/' + encodeURIComponent(accountId) + '/revoke-devices', {});
    if (res.ok) await adminLoadAccounts(state.adminQuery);
    return res;
  }

  async function adminDeleteAccount(accountId) {
    if (!isPrimaryAdmin()) return { ok: false, error: 'دسترسی مجاز نیست' };
    var res = await apiCall('DELETE', '/v1/admin/accounts/' + encodeURIComponent(accountId), null);
    if (res.ok) await adminLoadAccounts(state.adminQuery);
    return res;
  }

  /* ==================== LIFECYCLE HOOKS ==================== */
  async function init(hooks) {
    _hooks = hooks || {};
    state.initialized = true;
    await restoreSessionFromStorage();

    if (state.sessionToken) {
      try {
        var meRes = await apiCall('GET', '/v1/auth/me');
        if (meRes.ok && meRes.data && meRes.data.ok && meRes.data.account) {
          await persistSession(state.sessionToken, state.expiresAt, meRes.data.account, null);
          if (state.dekKey) {
            await syncNow(true);
          }
        }
      } catch (e) {
        if (state.sessionToken) state.syncStatus = 'offline_queued';
      }
    }

    if (typeof global.addEventListener === 'function') {
      global.addEventListener('online', function () {
        if (state.sessionToken && state.dekKey) syncNow(true);
      });
    }
    uiNotify();
  }

  function onLocalDbChanged() {
    if (_isApplyingRemote) return;
    if (!state.sessionToken || !state.dekKey) return;
    enqueuePendingEnvelope({ savedAt: Date.now(), baseRevision: state.serverRevision });
    if (_syncDebounceTimer) clearTimeout(_syncDebounceTimer);
    _syncDebounceTimer = setTimeout(function () {
      syncNow(true);
    }, 2800);
  }

  function onAppResume() {
    if (!state.sessionToken || !state.dekKey) return;
    var now = Date.now();
    if (now - _lastResumeSyncAt < 3000) return;
    _lastResumeSyncAt = now;
    syncNow(true);
    try { flushMediaSyncQueue(); } catch (e) {}
  }

  function exportPreMigrationBackup() {
    var raw = loadPreMigrationBackupSync();
    if (!raw) {
      if (_hooks && _hooks.toast) _hooks.toast('پشتیبان پیش از انتقال وجود ندارد', 'warn');
      return;
    }
    if (_hooks && _hooks.saveFile) {
      _hooks.saveFile('PAGSmartSheet-PreMigration-Backup.json', raw);
      if (_hooks.toast) _hooks.toast('فایل پشتیبان پیش از همگام‌سازی ذخیره شد ✓', 'ok');
    }
  }

  function restorePreMigrationBackup() {
    var raw = loadPreMigrationBackupSync();
    if (!raw) {
      if (_hooks && _hooks.toast) _hooks.toast('پشتیبان پیش از انتقال پیدا نشد', 'warn');
      return;
    }
    if (_hooks && _hooks.importBackupText) {
      _hooks.importBackupText(raw);
    }
  }

  /* ==================== PERSIAN RTL UI RENDERERS ==================== */
  function fmtDateShort(ts) {
    if (!ts) return '—';
    try {
      return new Intl.DateTimeFormat('fa-IR', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      }).format(new Date(ts));
    } catch (e) {
      return String(ts);
    }
  }

  function statusBadgeHtml() {
    if (!state.account) return '<span class="sync-pill">☁ وارد نشده</span>';
    if (state.syncStatus === 'syncing') return '<span class="sync-pill live">⏳ در حال همگام‌سازی...</span>';
    if (state.syncStatus === 'synced') return '<span class="sync-pill live">🔒 همگام و رمزنگاری‌شده</span>';
    if (state.syncStatus === 'offline_queued') return '<span class="sync-pill local">⏳ در صف ارسال آفلاین</span>';
    if (state.syncStatus === 'locked') return '<span class="sync-pill local">🔐 نیاز به بازگشایی کلید</span>';
    return '<span class="sync-pill local">⚠ خطا در همگام‌سازی</span>';
  }

  function renderAccountView(subHeader, esc, fa) {
    var cfg = getRuntimeConfig();
    var acc = state.account;
    var hasLocalBkp = Boolean(loadPreMigrationBackupSync());

    if (!acc) {
      var mode = state.authMode || 'login';
      return subHeader('☁️ حساب ابری و همگام‌سازی E2EE') +
        '<div class="card-hero">' +
          '<b style="font-size:16px">🔐 همگام‌سازی امن بین اندروید و آیفون (PWA)</b>' +
          '<p class="xs sec-text" style="margin-top:6px;line-height:1.85">تمامی آزمون‌ها، برنامه‌ها، جلسات مطالعه و فلش‌کارت‌های شما پیش از ارسال روی دستگاه با <b>AES-256-GCM</b> رمزنگاری می‌شوند و فقط خودتان با نام کاربری و رمز عبور به آن دسترسی دارید.</p>' +
        '</div>' +
        '<div class="card" style="padding:10px">' +
          '<div class="seg">' +
            '<button class="seg-btn ' + (mode === 'login' ? 'on' : '') + '" onclick="ACCOUNT_UI.setAuthMode(\'login\')">ورود</button>' +
            '<button class="seg-btn ' + (mode === 'register' ? 'on' : '') + '" onclick="ACCOUNT_UI.setAuthMode(\'register\')">ساخت حساب</button>' +
            '<button class="seg-btn ' + (mode === 'recovery' ? 'on' : '') + '" onclick="ACCOUNT_UI.setAuthMode(\'recovery\')">کد بازیابی</button>' +
          '</div>' +
        '</div>' +
        (mode === 'login' ? (
          '<div class="card">' +
            '<div class="field"><label>نام کاربری</label><input id="accLoginUser" class="input" dir="ltr" autocomplete="username" placeholder="مثلاً: ali_konkur" maxlength="32"></div>' +
            '<div class="field"><label>رمز عبور</label><input id="accLoginPass" type="password" class="input" dir="ltr" autocomplete="current-password" placeholder="حداقل ۸ کاراکتر"></div>' +
            '<button class="btn btn-primary btn-full" data-testid="account_login_btn" onclick="ACCOUNT_UI.submitLogin()" ' + (state.busy ? 'disabled' : '') + '>' + (state.busy ? '⏳ در حال ورود...' : '🔓 ورود و همگام‌سازی ابری') + '</button>' +
            '<div class="row-between" style="margin-top:12px">' +
              '<button class="btn btn-xs btn-soft" onclick="ACCOUNT_UI.setAuthMode(\'admin_bootstrap\')">🛡 راه‌اندازی مدیر اصلی (parsa_pag)</button>' +
              '<span class="xs muted">' + esc(cfg.platform.toUpperCase()) + '</span>' +
            '</div>' +
          '</div>'
        ) : mode === 'register' ? (
          '<div class="card">' +
            '<div class="field"><label>نام کاربری دلخواه (انگلیسی، ۳ تا ۳۲ کاراکتر)</label><input id="accRegUser" class="input" dir="ltr" autocomplete="username" placeholder="مثلاً: sara_1405" maxlength="32"></div>' +
            '<div class="field"><label>رمز عبور قوی (حداقل ۸ کاراکتر، ترکیب حرف و عدد)</label><input id="accRegPass" type="password" class="input" dir="ltr" autocomplete="new-password" placeholder="رمز عبور قوی"></div>' +
            '<div class="field"><label>تکرار رمز عبور</label><input id="accRegPass2" type="password" class="input" dir="ltr" autocomplete="new-password" placeholder="تکرار رمز عبور"></div>' +
            '<button class="btn btn-primary btn-full" data-testid="account_register_btn" onclick="ACCOUNT_UI.submitRegister()" ' + (state.busy ? 'disabled' : '') + '>' + (state.busy ? '⏳ در حال رمزنگاری و ثبت...' : '🚀 ساخت حساب و بکاپ رمزنگاری‌شده') + '</button>' +
          '</div>'
        ) : mode === 'recovery' ? (
          '<div class="card">' +
            '<p class="xs sec-text" style="margin-bottom:10px;line-height:1.8">اگر رمز عبور خود را فراموش کرده‌اید، کد بازیابی یک‌بارمصرف دریافتی از مدیر اصلی سیستم را همراه با رمز جدید وارد کنید. (اطلاعات فعلی این دستگاه با کلید جدید در ابر ذخیره می‌شوند.)</p>' +
            '<div class="field"><label>نام کاربری</label><input id="accRecUser" class="input" dir="ltr" maxlength="32"></div>' +
            '<div class="field"><label>کد بازیابی</label><input id="accRecCode" class="input" dir="ltr" placeholder="XXXX-XXXX-XXXX"></div>' +
            '<div class="field"><label>رمز عبور جدید</label><input id="accRecPass" type="password" class="input" dir="ltr"></div>' +
            '<button class="btn btn-primary btn-full" onclick="ACCOUNT_UI.submitRecovery()" ' + (state.busy ? 'disabled' : '') + '>' + (state.busy ? '⏳ در حال بازیابی...' : '🔑 تایید و تنظیم رمز جدید') + '</button>' +
          '</div>'
        ) : (
          '<div class="card">' +
            '<div class="card-title"><h3>🛡 فعال‌سازی یک‌بارمصرف مدیر اصلی (parsa_pag)</h3></div>' +
            '<p class="xs sec-text" style="margin-bottom:10px;line-height:1.8">برای فعال‌سازی حساب مدیر <code>parsa_pag</code>، کد راه‌اندازی تنظیم‌شده روی سرور (<code>ADMIN_BOOTSTRAP_SECRET</code>) و یک رمز عبور اولیه انتخابی وارد کنید.</p>' +
            '<div class="field"><label>کد راه‌اندازی سرور</label><input id="accBootSecret" type="password" class="input" dir="ltr" placeholder="ADMIN_BOOTSTRAP_SECRET"></div>' +
            '<div class="field"><label>رمز عبور اولیه مدیر</label><input id="accBootPass" type="password" class="input" dir="ltr" placeholder="حداقل ۸ کاراکتر ترکیبی"></div>' +
            '<button class="btn btn-primary btn-full" onclick="ACCOUNT_UI.submitAdminBootstrap()" ' + (state.busy ? 'disabled' : '') + '>' + (state.busy ? '⏳ ...' : '🛡 راه‌اندازی حساب parsa_pag') + '</button>' +
          '</div>'
        )) +
        (hasLocalBkp ? (
          '<div class="card">' +
            '<div class="card-title"><h3>🛟 پشتیبان محلی پیش از همگام‌سازی</h3></div>' +
            '<div class="grid-2">' +
              '<button class="btn btn-sm btn-soft" onclick="ACCOUNT_SYNC.exportPreMigrationBackup()">⬇️ خروجی JSON</button>' +
              '<button class="btn btn-sm btn-soft" onclick="ACCOUNT_SYNC.restorePreMigrationBackup()">↩️ بازیابی بکاپ</button>' +
            '</div>' +
          '</div>'
        ) : '');
    }

    var isAdmin = isPrimaryAdmin();
    return subHeader('☁️ حساب کاربری ابری') +
      (acc.mustChangePassword ? (
        '<div class="card" style="border-color:color-mix(in srgb,var(--warn) 48%,transparent);background:var(--warn-soft)">' +
          '<b>⚠ تغییر رمز عبور اجباری</b>' +
          '<p class="xs" style="margin-top:4px;line-height:1.7">حساب شما با کد راه‌اندازی ایجاد شده است. لطفاً همین الان رمز عبور دائمی جدیدی در پایین تنظیم کنید.</p>' +
        '</div>'
      ) : '') +
      '<div class="card-hero">' +
        '<div class="row-between" style="margin-bottom:8px">' +
          '<div>' +
            '<b style="font-size:17px">' + esc(acc.username) + '</b> ' +
            (isAdmin ? '<span class="pill-badge" style="background:var(--accent);color:var(--accent-text);border:0">مدیر اصلی</span>' : '<span class="pill-badge">کاربر عادی</span>') +
            '<div class="xs muted num" style="margin-top:3px">نسخه ابری: ' + fa(state.serverRevision) + ' • آخرین همگام‌سازی: ' + fmtDateShort(state.lastCloudSyncAt || acc.lastSyncAt) + '</div>' +
          '</div>' +
          statusBadgeHtml() +
        '</div>' +
        (state.lastError ? '<div class="xs" style="color:var(--bad-text);margin:6px 0">⚠ ' + esc(state.lastError) + '</div>' : '') +
        '<div class="grid-2" style="margin-top:10px">' +
          '<button class="btn btn-primary" data-testid="account_sync_now_btn" onclick="ACCOUNT_UI.syncNow()" ' + (state.syncStatus === 'syncing' ? 'disabled' : '') + '>' + (state.syncStatus === 'syncing' ? '⏳ ...' : '☁️ همگام‌سازی الان') + '</button>' +
          '<button class="btn btn-soft" onclick="ACCOUNT_UI.logout()">🚪 خروج از این دستگاه</button>' +
        '</div>' +
        (isAdmin ? '<button class="btn btn-soft btn-full" style="margin-top:8px" data-testid="open_admin_console_btn" onclick="ACCOUNT_UI.openAdminConsole()">🛡 ورود به پنل مدیریت کاربران (parsa_pag)</button>' : '') +
      '</div>' +
      (!state.dekKey ? (
        '<div class="card" style="border-color:color-mix(in srgb,var(--warn) 48%,transparent);background:var(--warn-soft)">' +
          '<div class="card-title"><h3>🔐 بازگشایی کلید همگام‌سازی E2EE</h3></div>' +
          '<p class="xs sec-text" style="margin-bottom:10px;line-height:1.8">نشست حساب شما فعال است اما کلید رمزنگاری روی این دستگاه قفل است. با رمز عبور حساب یا کد جفت‌سازی ۱۰ دقیقه‌ای کلید را بازگشایی کنید:</p>' +
          '<div class="field"><label>رمز عبور حساب</label><input id="accUnlockPass" type="password" class="input" dir="ltr" autocomplete="current-password" placeholder="رمز عبور حساب"></div>' +
          '<button class="btn btn-primary btn-full" style="margin-bottom:12px" data-testid="account_unlock_key_btn" onclick="ACCOUNT_UI.submitUnlockKey()" ' + (state.busy ? 'disabled' : '') + '>' + (state.busy ? '⏳ در حال بازگشایی...' : '🔓 بازگشایی با رمز عبور') + '</button>' +
          '<div style="border-top:1px solid var(--border-soft);padding-top:10px">' +
            '<div class="field"><label>یا وارد کردن کد جفت‌سازی از دستگاه دیگر</label><input id="accRedeemPairIn" class="input" dir="ltr" placeholder="XXXXX-XXXXX" maxlength="16"></div>' +
            '<button class="btn btn-soft btn-full" data-testid="account_redeem_pair_btn" onclick="ACCOUNT_UI.submitRedeemPair()" ' + (state.busy ? 'disabled' : '') + '>🔗 تایید کد جفت‌سازی</button>' +
          '</div>' +
        '</div>'
      ) : '') +
      '<div class="card">' +
        '<div class="card-title"><h3>📱 دستگاه‌های متصل</h3><button class="btn btn-xs btn-soft" onclick="ACCOUNT_SYNC.refreshDevices()">🔄 بروزرسانی</button></div>' +
        '<p class="xs muted" style="margin-bottom:8px">برای انتقال کلید یا جفت‌سازی سریع دستگاه دیگر می‌توانی کد ۱۰ دقیقه‌ای بسازی.</p>' +
        '<div class="grid-2" style="margin-bottom:10px">' +
          '<button class="btn btn-sm btn-soft" data-testid="account_create_pair_btn" onclick="ACCOUNT_UI.createPairCode()">🔗 ساخت کد جفت‌سازی</button>' +
          '<button class="btn btn-sm btn-danger" onclick="ACCOUNT_UI.logoutOthers()">🔒 خروج سایر دستگاه‌ها</button>' +
        '</div>' +
        (state.pairingModalInfo ? (
          '<div class="stat-box" style="margin-bottom:10px;padding:10px">' +
            '<div class="xs muted">کد جفت‌سازی ۱۰ دقیقه‌ای:</div>' +
            '<div dir="ltr" style="font-size:18px;font-weight:900;letter-spacing:2px;margin-top:4px">' + esc(state.pairingModalInfo.code) + '</div>' +
          '</div>'
        ) : '') +
        (state.devices.length ? state.devices.map(function (d) {
          return '<div class="row-between" style="padding:8px 0;border-top:1px solid var(--border-soft)">' +
            '<div>' +
              '<b class="small">' + esc(d.deviceName) + (d.isCurrent ? ' (این دستگاه)' : '') + '</b>' +
              '<div class="xs muted num">' + esc(d.platform) + ' • آخرین فعالیت: ' + fmtDateShort(d.lastSeenAt) + '</div>' +
            '</div>' +
            (d.revoked ? '<span class="xs" style="color:var(--bad-text)">لغو شده</span>' : (!d.isCurrent ? '<button class="btn btn-xs btn-danger" data-device-id="' + esc(d.deviceId) + '" onclick="ACCOUNT_UI.revokeDevice(this.dataset.deviceId)">لغو دسترسی</button>' : '<span class="xs" style="color:var(--ok-text)">فعال</span>')) +
          '</div>';
        }).join('') : '<button class="btn btn-sm btn-soft btn-full" onclick="ACCOUNT_SYNC.refreshDevices()">نمایش لیست دستگاه‌های متصل</button>') +
      '</div>' +
      '<div class="card">' +
        '<div class="card-title"><h3>🔑 امنیت، تغییر رمز و نام کاربری</h3></div>' +
        '<div class="field"><label>رمز عبور فعلی</label><input id="accCurPass" type="password" class="input" dir="ltr" placeholder="برای تایید هویت وارد کن"></div>' +
        '<div class="field"><label>رمز عبور جدید</label><input id="accNewPass" type="password" class="input" dir="ltr" placeholder="حداقل ۸ کاراکتر ترکیبی"></div>' +
        '<button class="btn btn-primary btn-full" style="margin-bottom:12px" onclick="ACCOUNT_UI.submitChangePassword()">🔄 تغییر رمز عبور (با حفظ داده‌های رمزنگاری‌شده)</button>' +
        (!isAdmin ? (
          '<div style="border-top:1px solid var(--border-soft);padding-top:12px">' +
            '<div class="field"><label>نام کاربری جدید</label><input id="accNewUser" class="input" dir="ltr" maxlength="32" value="' + esc(acc.username) + '"></div>' +
            '<button class="btn btn-soft btn-full" onclick="ACCOUNT_UI.submitChangeUsername()">✎ تغییر نام کاربری</button>' +
          '</div>'
        ) : '') +
      '</div>' +
      (hasLocalBkp ? (
        '<div class="card">' +
          '<div class="card-title"><h3>🛟 نسخه پشتیبان پیش از اولین همگام‌سازی</h3></div>' +
          '<div class="grid-2">' +
            '<button class="btn btn-sm btn-soft" onclick="ACCOUNT_SYNC.exportPreMigrationBackup()">⬇️ خروجی JSON</button>' +
            '<button class="btn btn-sm btn-soft" onclick="ACCOUNT_SYNC.restorePreMigrationBackup()">↩️ بازیابی بکاپ محلی</button>' +
          '</div>' +
        '</div>'
      ) : '');
  }

  function renderAdminView(subHeader, esc, fa) {
    if (!isPrimaryAdmin()) {
      return subHeader('🛡 پنل مدیریت', '', 'APP.openMore(\'account\')') +
        '<div class="card"><p class="small" style="color:var(--bad-text)">⛔ دسترسی به پنل مدیریت فقط برای حساب مدیر اصلی (<b>parsa_pag</b>) مجاز است.</p></div>';
    }
    return subHeader('🛡 پنل مدیریت سیستم (parsa_pag)', '<button class="btn btn-xs btn-soft" onclick="ACCOUNT_SYNC.adminLoadAccounts(ACCOUNT_SYNC.state.adminQuery)">🔄 بروزرسانی</button>', 'APP.openMore(\'account\')') +
      '<div class="card" style="padding:12px">' +
        '<div class="row">' +
          '<input id="adminSearchIn" class="input" placeholder="🔍 جستجو نام کاربری یا شناسه حساب..." value="' + esc(state.adminQuery) + '" oninput="ACCOUNT_UI.onAdminSearch(this.value)">' +
        '</div>' +
        '<div class="xs muted num" style="margin-top:8px">تعداد کل حساب‌های نمایشی: ' + fa(state.adminAccounts.length) + '</div>' +
      '</div>' +
      (state.adminIssuedReset ? (
        '<div class="card" style="border-color:color-mix(in srgb,var(--ok) 48%,transparent);background:var(--ok-soft)">' +
          '<b>🔑 کد بازیابی یک‌بارمصرف صادر شد برای: ' + esc(state.adminIssuedReset.username) + '</b>' +
          '<div dir="ltr" style="font-size:20px;font-weight:900;letter-spacing:2px;margin:8px 0">' + esc(state.adminIssuedReset.recoveryCode) + '</div>' +
          '<div class="xs sec-text">انقضا: ' + fmtDateShort(state.adminIssuedReset.expiresAt) + ' (فقط یک‌بار قابل استفاده است)</div>' +
          '<button class="btn btn-xs btn-soft" style="margin-top:8px" data-copy-text="' + esc(state.adminIssuedReset.recoveryCode) + '" onclick="ACCOUNT_UI.copyText(this.dataset.copyText)">📋 کپی کد</button>' +
        '</div>'
      ) : '') +
      (state.adminLoading ? '<div class="empty-box">⏳ در حال بارگذاری لیست حساب‌ها...</div>' :
        (state.adminAccounts.length ? state.adminAccounts.map(function (u) {
          var isSelf = String(u.username || '').toLowerCase() === 'parsa_pag';
          return '<div class="card">' +
            '<div class="row-between" style="margin-bottom:6px">' +
              '<div>' +
                '<b dir="ltr" style="font-size:15px">' + esc(u.username) + '</b> ' +
                (u.role === 'admin' ? '<span class="pill-badge" style="background:var(--accent);color:var(--accent-text);border:0">Admin</span>' : '') +
                '<div class="xs muted num">' + esc(u.accountId) + '</div>' +
              '</div>' +
              '<span class="badge num">' + fa(u.deviceCount) + ' دستگاه • ' + fa(u.activeSessions) + ' نشست</span>' +
            '</div>' +
            '<div class="xs sec-text num" style="margin-bottom:10px">ثبت‌نام: ' + fmtDateShort(u.createdAt) + ' • آخرین همگام‌سازی: ' + fmtDateShort(u.lastSyncAt) + '</div>' +
            '<div class="grid-3">' +
              '<button class="btn btn-xs btn-soft" data-account-id="' + esc(u.accountId) + '" onclick="ACCOUNT_UI.adminResetToken(this.dataset.accountId)">🔑 کد بازیابی</button>' +
              '<button class="btn btn-xs btn-soft" data-account-id="' + esc(u.accountId) + '" onclick="ACCOUNT_UI.adminRevokeDevices(this.dataset.accountId)">🔒 قطع دستگاه‌ها</button>' +
              (!isSelf ? '<button class="btn btn-xs btn-danger" data-account-id="' + esc(u.accountId) + '" data-username="' + esc(u.username) + '" onclick="ACCOUNT_UI.adminDelete(this.dataset.accountId,this.dataset.username)">🗑 حذف حساب</button>' : '<span class="xs muted" style="text-align:center;align-self:center">محافظت‌شده</span>') +
            '</div>' +
          '</div>';
        }).join('') : '<div class="empty-box">حسابی پیدا نشد</div>'));
  }

  /* ==================== UI ACTION DISPATCHERS ==================== */
  var _adminSearchTimer = null;
  var ACCOUNT_UI = {
    setAuthMode: function (m) {
      state.authMode = m;
      uiNotify();
    },
    submitLogin: async function () {
      var u = (document.getElementById('accLoginUser') || {}).value || '';
      var p = (document.getElementById('accLoginPass') || {}).value || '';
      state.busy = true;
      uiNotify();
      try {
        var r = await login(u, p);
        if (!r.ok && _hooks && _hooks.toast) _hooks.toast(r.error || 'ورود ناموفق بود', 'err');
        else if (r.ok && _hooks && _hooks.toast) _hooks.toast('خوش آمدی ' + r.account.username + ' ✓', 'ok');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    submitRegister: async function () {
      var u = (document.getElementById('accRegUser') || {}).value || '';
      var p1 = (document.getElementById('accRegPass') || {}).value || '';
      var p2 = (document.getElementById('accRegPass2') || {}).value || '';
      if (p1 !== p2) {
        if (_hooks && _hooks.toast) _hooks.toast('رمز عبور و تکرار آن یکسان نیستند', 'warn');
        return;
      }
      state.busy = true;
      uiNotify();
      try {
        var db = _hooks && _hooks.getDB ? _hooks.getDB() : null;
        var pubId = db && db.profile ? db.profile.userId : '';
        var r = await register(u, p1, pubId);
        if (!r.ok && _hooks && _hooks.toast) _hooks.toast(r.error || 'ثبت‌نام ناموفق بود', 'err');
        else if (r.ok && _hooks && _hooks.toast) _hooks.toast('حساب شما با رمزنگاری E2EE ساخته شد ✓', 'ok');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    submitRecovery: async function () {
      var u = (document.getElementById('accRecUser') || {}).value || '';
      var c = (document.getElementById('accRecCode') || {}).value || '';
      var p = (document.getElementById('accRecPass') || {}).value || '';
      state.busy = true;
      uiNotify();
      try {
        var r = await redeemRecovery(u, c, p);
        if (!r.ok && _hooks && _hooks.toast) _hooks.toast(r.error || 'بازیابی ناموفق بود', 'err');
        else if (r.ok && _hooks && _hooks.toast) _hooks.toast('رمز عبور جدید تنظیم شد ✓', 'ok');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    submitAdminBootstrap: async function () {
      var sec = (document.getElementById('accBootSecret') || {}).value || '';
      var p = (document.getElementById('accBootPass') || {}).value || '';
      state.busy = true;
      uiNotify();
      try {
        var db = _hooks && _hooks.getDB ? _hooks.getDB() : null;
        var pubId = db && db.profile ? db.profile.userId : '';
        var r = await adminBootstrap(sec, p, pubId);
        if (!r.ok && _hooks && _hooks.toast) _hooks.toast(r.error || 'راه‌اندازی مدیر ناموفق بود', 'err');
        else if (r.ok && _hooks && _hooks.toast) _hooks.toast('حساب مدیر اصلی (parsa_pag) آماده شد ✓', 'ok');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    submitChangePassword: async function () {
      var cur = (document.getElementById('accCurPass') || {}).value || '';
      var nw = (document.getElementById('accNewPass') || {}).value || '';
      var r = await changePassword(cur, nw, true);
      if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'رمز عبور تغییر یافت و تمام داده‌ها حفظ شدند ✓' : (r.error || 'خطا'), r.ok ? 'ok' : 'err');
    },
    submitChangeUsername: async function () {
      var cur = (document.getElementById('accCurPass') || {}).value || '';
      var nw = (document.getElementById('accNewUser') || {}).value || '';
      var r = await changeUsername(cur, nw);
      if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'نام کاربری تغییر یافت ✓' : (r.error || 'خطا'), r.ok ? 'ok' : 'err');
    },
    syncNow: function () { return syncNow(false); },
    logout: function () {
      if (_hooks && _hooks.confirmBox) {
        _hooks.confirmBox('خروج از حساب کاربری', 'تمام داده‌های مطالعه‌ات روی این دستگاه باقی می‌ماند و فقط نشست ابری این دستگاه بسته می‌شود.', function () {
          logout();
        }, 'خروج از حساب', false);
      } else {
        logout();
      }
    },
    logoutOthers: async function () {
      var r = await logoutOtherDevices();
      if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'دسترسی سایر دستگاه‌ها بسته شد ✓' : 'خطا در بستن سایر دستگاه‌ها', r.ok ? 'ok' : 'err');
    },
    revokeDevice: async function (deviceId) {
      var r = await revokeDevice(deviceId);
      if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'دسترسی دستگاه لغو شد ✓' : 'لغو دستگاه انجام نشد', r.ok ? 'ok' : 'err');
    },
    createPairCode: async function () {
      var r = await createPairingCode();
      if (r && r.ok) {
        if (_hooks && _hooks.toast) _hooks.toast('کد جفت‌سازی ۱۰ دقیقه‌ای ساخته شد ✓', 'ok');
        return r;
      }
      if (r && r.needsPassword && _hooks && _hooks.openModal) {
        _hooks.openModal(
          '<h3>🔗 ساخت کد جفت‌سازی ۱۰ دقیقه‌ای</h3>' +
          '<p class="xs sec-text" style="margin-bottom:12px;line-height:1.8">به دلیل امنیت WebCrypto روی مرورگر، کلید اصلی به‌صورت غیرقابل استخراج نگهداری می‌شود. برای ساخت کد جفت‌سازی یک‌بار رمز عبور حساب را وارد کن:</p>' +
          '<div class="field"><label>رمز عبور حساب</label><input id="accPairPassModal" type="password" class="input" dir="ltr" autocomplete="current-password" placeholder="رمز عبور حساب"></div>' +
          '<div class="grid-2">' +
            '<button class="btn btn-soft" onclick="APP.closeModal()">انصراف</button>' +
            '<button class="btn btn-primary" data-testid="pair_password_submit_btn" onclick="ACCOUNT_UI.submitCreatePairWithPassword()">ساخت کد</button>' +
          '</div>'
        );
        return r;
      }
      if (_hooks && _hooks.toast) _hooks.toast((r && r.error) || 'ساخت کد جفت‌سازی ناموفق بود', 'err');
      return r;
    },
    submitCreatePairWithPassword: async function () {
      var pw = (document.getElementById('accPairPassModal') || {}).value || '';
      var r = await createPairingCode(pw);
      if (r && r.ok) {
        if (_hooks && _hooks.closeModal) _hooks.closeModal();
        if (_hooks && _hooks.toast) _hooks.toast('کد جفت‌سازی ۱۰ دقیقه‌ای ساخته شد ✓', 'ok');
      } else {
        if (_hooks && _hooks.toast) _hooks.toast((r && r.error) || 'رمز عبور نادرست است', 'err');
      }
      return r;
    },
    submitUnlockKey: async function () {
      var pw = (document.getElementById('accUnlockPass') || {}).value || '';
      state.busy = true;
      uiNotify();
      try {
        var r = await unlockWithPassword(pw);
        if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'کلید همگام‌سازی بازگشایی شد ✓' : (r.error || 'خطا در بازگشایی کلید'), r.ok ? 'ok' : 'err');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    submitRedeemPair: async function () {
      var code = (document.getElementById('accRedeemPairIn') || {}).value || '';
      state.busy = true;
      uiNotify();
      try {
        var r = await redeemPairingCode(code);
        if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'کلید با کد جفت‌سازی دریافت شد ✓' : (r.error || 'کد جفت‌سازی نامعتبر است'), r.ok ? 'ok' : 'err');
      } finally {
        state.busy = false;
        uiNotify();
      }
    },
    resolveMigration: function (choice) { return resolveMigration(choice); },
    openAdminConsole: function () {
      if (global.APP && typeof global.APP.openMore === 'function') {
        global.APP.openMore('admin');
        adminLoadAccounts('');
      }
    },
    onAdminSearch: function (val) {
      if (_adminSearchTimer) clearTimeout(_adminSearchTimer);
      _adminSearchTimer = setTimeout(function () {
        adminLoadAccounts(val);
      }, 300);
    },
    adminResetToken: async function (id) {
      var r = await adminIssueResetToken(id);
      if (!r.ok && _hooks && _hooks.toast) _hooks.toast(r.error || 'صدور کد ناموفق بود', 'err');
    },
    adminRevokeDevices: async function (id) {
      var r = await adminRevokeDevices(id);
      if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'تمام دستگاه‌های کاربر لغو شدند ✓' : 'خطا', r.ok ? 'ok' : 'err');
    },
    adminDelete: function (id, uname) {
      if (_hooks && _hooks.confirmBox) {
        _hooks.confirmBox('حذف کامل حساب کاربری', 'آیا از حذف کامل حساب «' + uname + '» و تمام داده‌های ابری او مطمئن هستی؟ این عملیات قابل بازگشت نیست.', async function () {
          var r = await adminDeleteAccount(id);
          if (_hooks && _hooks.toast) _hooks.toast(r.ok ? 'حساب کاربر حذف شد ✓' : ((r.data && r.data.error) || 'خطا در حذف'), r.ok ? 'ok' : 'err');
        }, 'بله، حذف شود', true);
      }
    },
    copyText: function (txt) {
      if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
        global.navigator.clipboard.writeText(txt).then(function () {
          if (_hooks && _hooks.toast) _hooks.toast('در حافظه کپی شد ✓', 'ok');
        });
      }
    },
    dismissIosHint: function () {
      try { if (global.localStorage) global.localStorage.setItem(LOCAL_IOS_HINT_DISMISSED, '1'); } catch (e) {}
      uiNotify();
    },
    renderIosInstallBanner: function () {
      if (!isIosSafariBrowser()) return '';
      try {
        if (global.localStorage && global.localStorage.getItem(LOCAL_IOS_HINT_DISMISSED) === '1') return '';
      } catch (e) {}
      return '<div class="card" style="padding:11px 13px;border-color:color-mix(in srgb,var(--accent) 45%,transparent);background:var(--accent-soft);margin-bottom:12px">' +
        '<div class="row-between">' +
          '<b class="small">📲 نصب روی صفحه اصلی آیفون (iOS PWA)</b>' +
          '<button class="btn btn-xs btn-soft" onclick="ACCOUNT_UI.dismissIosHint()">✕</button>' +
        '</div>' +
        '<p class="xs sec-text" style="margin-top:4px;line-height:1.75">برای استفاده تمام‌صفحه و آفلاین روی آیفون، دکمه <b>Share (مربع با فلش بالا)</b> در Safari را بزنید و گزینه <b>Add to Home Screen</b> را انتخاب کنید.</p>' +
      '</div>';
    }
  };

  async function setPrivacy(isPrivate) {
    var nextVal = Boolean(isPrivate);
    if (state.account) {
      state.account = Object.assign({}, state.account, { isPrivate: nextVal });
    }
    if (!state.sessionToken) return { ok: false, offline: true };
    try {
      var res = await apiCall('POST', '/v1/auth/privacy', { isPrivate: nextVal });
      if (res.ok && res.data && res.data.ok) {
        if (res.data.account) {
          state.account = Object.assign({}, state.account || {}, res.data.account);
          await persistSession(state.sessionToken, state.expiresAt, state.account, null);
        }
        return { ok: true, isPrivate: nextVal };
      }
      return { ok: false, error: (res.data && res.data.error) || 'خطا در ثبت حریم خصوصی' };
    } catch (e) {
      return { ok: false, offline: true };
    }
  }

  var SAFE_MEDIA_ID_RE = /^img_[A-Za-z0-9_-]{4,64}$/;
  var MEDIA_SYNC_QUEUE_KEY = 'sts_media_sync_queue_v1';
  var _inflightMediaOps = new Map();
  var _flushingMediaQueue = false;

  function loadMediaSyncQueue() {
    try {
      var raw = global.localStorage ? global.localStorage.getItem(MEDIA_SYNC_QUEUE_KEY) : '';
      if (!raw) return { uploads: [], deletes: [] };
      var parsed = JSON.parse(raw);
      return {
        uploads: Array.isArray(parsed.uploads) ? parsed.uploads.filter(function (id) { return SAFE_MEDIA_ID_RE.test(String(id || '')); }) : [],
        deletes: Array.isArray(parsed.deletes) ? parsed.deletes.filter(function (id) { return SAFE_MEDIA_ID_RE.test(String(id || '')); }) : []
      };
    } catch (e) {
      return { uploads: [], deletes: [] };
    }
  }

  function saveMediaSyncQueue(q) {
    try {
      if (!global.localStorage) return;
      global.localStorage.setItem(MEDIA_SYNC_QUEUE_KEY, JSON.stringify({
        uploads: Array.from(new Set(q.uploads || [])).slice(-200),
        deletes: Array.from(new Set(q.deletes || [])).slice(-200)
      }));
    } catch (e) {}
  }

  function queueMediaUpload(mediaId) {
    if (!SAFE_MEDIA_ID_RE.test(String(mediaId || ''))) return;
    var q = loadMediaSyncQueue();
    q.deletes = q.deletes.filter(function (x) { return x !== mediaId; });
    if (q.uploads.indexOf(mediaId) < 0) q.uploads.push(mediaId);
    saveMediaSyncQueue(q);
  }

  function dequeueMediaUpload(mediaId) {
    var q = loadMediaSyncQueue();
    var next = q.uploads.filter(function (x) { return x !== mediaId; });
    if (next.length !== q.uploads.length) { q.uploads = next; saveMediaSyncQueue(q); }
  }

  function queueMediaDelete(mediaId) {
    if (!SAFE_MEDIA_ID_RE.test(String(mediaId || ''))) return;
    var q = loadMediaSyncQueue();
    q.uploads = q.uploads.filter(function (x) { return x !== mediaId; });
    if (q.deletes.indexOf(mediaId) < 0) q.deletes.push(mediaId);
    saveMediaSyncQueue(q);
  }

  function dequeueMediaDelete(mediaId) {
    var q = loadMediaSyncQueue();
    var next = q.deletes.filter(function (x) { return x !== mediaId; });
    if (next.length !== q.deletes.length) { q.deletes = next; saveMediaSyncQueue(q); }
  }

  async function uploadMediaBlob(mediaId, fullDataUrl, thumbDataUrl, mime) {
    if (!SAFE_MEDIA_ID_RE.test(String(mediaId || ''))) return { ok: false, code: 'INVALID_ID' };
    if (!state.sessionToken || !state.account || !state.dekKey) {
      queueMediaUpload(mediaId);
      return { ok: false, code: 'SIGNED_OUT', queued: true };
    }
    var inflightKey = 'up:' + mediaId;
    if (_inflightMediaOps.has(inflightKey)) {
      return _inflightMediaOps.get(inflightKey);
    }
    var p = (async function () {
      try {
        var enc = await encryptDocument(
          state.dekKey,
          state.account.accountId,
          'media_' + mediaId,
          1,
          { mime: mime || 'image/jpeg', fullDataUrl: fullDataUrl || '', thumbDataUrl: thumbDataUrl || '' }
        );
        var res = await apiCall('PUT', '/v1/sync/media/' + encodeURIComponent(mediaId), {
          ciphertext: enc.ciphertext,
          nonce: enc.nonce,
          payloadHash: enc.payloadHash
        });
        var ok = Boolean(res.ok && res.data && res.data.ok);
        if (ok) dequeueMediaUpload(mediaId);
        else if (!res.status || res.status >= 500 || res.status === 429) queueMediaUpload(mediaId);
        return { ok: ok, status: res.status };
      } catch (e) {
        queueMediaUpload(mediaId);
        return { ok: false, offline: true, queued: true };
      } finally {
        _inflightMediaOps.delete(inflightKey);
      }
    })();
    _inflightMediaOps.set(inflightKey, p);
    return p;
  }

  async function downloadMediaBlob(mediaId) {
    if (!SAFE_MEDIA_ID_RE.test(String(mediaId || ''))) return null;
    if (!state.sessionToken || !state.account || !state.dekKey) return null;
    var inflightKey = 'dl:' + mediaId;
    if (_inflightMediaOps.has(inflightKey)) return _inflightMediaOps.get(inflightKey);
    var p = (async function () {
      try {
        var res = await apiCall('GET', '/v1/sync/media/' + encodeURIComponent(mediaId));
        if (!res.ok || !res.data || !res.data.ok || !res.data.ciphertext || !res.data.nonce) return null;
        return await decryptDocument(
          state.dekKey,
          state.account.accountId,
          'media_' + mediaId,
          1,
          res.data.ciphertext,
          res.data.nonce
        );
      } catch (e) {
        return null;
      } finally {
        _inflightMediaOps.delete(inflightKey);
      }
    })();
    _inflightMediaOps.set(inflightKey, p);
    return p;
  }

  async function deleteMediaBlob(mediaId) {
    if (!SAFE_MEDIA_ID_RE.test(String(mediaId || ''))) return { ok: false };
    // Cancel any stale pending upload for the deleted image immediately
    dequeueMediaUpload(mediaId);
    if (!state.sessionToken || !state.account) {
      queueMediaDelete(mediaId);
      return { ok: false, code: 'SIGNED_OUT', queued: true };
    }
    try {
      var res = await apiCall('DELETE', '/v1/sync/media/' + encodeURIComponent(mediaId));
      var ok = Boolean(res.ok && res.data && res.data.ok);
      if (ok) dequeueMediaDelete(mediaId);
      else if (!res.status || res.status >= 500 || res.status === 429) queueMediaDelete(mediaId);
      return { ok: ok };
    } catch (e) {
      queueMediaDelete(mediaId);
      return { ok: false, offline: true, queued: true };
    }
  }

  async function flushMediaSyncQueue() {
    if (_flushingMediaQueue) return;
    if (!state.sessionToken || !state.account || !state.dekKey) return;
    var q = loadMediaSyncQueue();
    if (!q.uploads.length && !q.deletes.length) return;
    _flushingMediaQueue = true;
    try {
      for (var i = 0; i < q.deletes.length; i++) {
        var delId = q.deletes[i];
        var delRes = await deleteMediaBlob(delId);
        if (delRes && delRes.offline) break;
      }
      var store = (typeof window !== 'undefined' && window.MEDIA_STORE) ? window.MEDIA_STORE : null;
      if (store && typeof store.get === 'function') {
        for (var j = 0; j < q.uploads.length; j++) {
          var upId = q.uploads[j];
          var full = await store.get(upId, 'full', { skipRemote: true });
          if (!full) { dequeueMediaUpload(upId); continue; }
          var thumb = await store.get(upId, 'thumb', { skipRemote: true });
          var upRes = await uploadMediaBlob(upId, full, thumb || full, 'image/jpeg');
          if (upRes && upRes.offline) break;
        }
      }
    } finally {
      _flushingMediaQueue = false;
    }
  }

  var ACCOUNT_SYNC = {
    state: state,
    init: init,
    onLocalDbChanged: onLocalDbChanged,
    onAppResume: onAppResume,
    syncNow: syncNow,
    uploadMediaBlob: uploadMediaBlob,
    downloadMediaBlob: downloadMediaBlob,
    deleteMediaBlob: deleteMediaBlob,
    flushMediaSyncQueue: flushMediaSyncQueue,
    setPrivacy: setPrivacy,
    register: register,
    login: login,
    logout: logout,
    logoutOtherDevices: logoutOtherDevices,
    adminBootstrap: adminBootstrap,
    redeemRecovery: redeemRecovery,
    changeUsername: changeUsername,
    changePassword: changePassword,
    refreshDevices: refreshDevices,
    revokeDevice: revokeDevice,
    unlockWithPassword: unlockWithPassword,
    createPairingCode: createPairingCode,
    redeemPairingCode: redeemPairingCode,
    isPrimaryAdmin: isPrimaryAdmin,
    adminLoadAccounts: adminLoadAccounts,
    adminIssueResetToken: adminIssueResetToken,
    adminRevokeDevices: adminRevokeDevices,
    adminDeleteAccount: adminDeleteAccount,
    exportPreMigrationBackup: exportPreMigrationBackup,
    restorePreMigrationBackup: restorePreMigrationBackup,
    renderAccountView: renderAccountView,
    renderAdminView: renderAdminView,
    statusBadgeHtml: statusBadgeHtml,
    hasAndroidBridge: hasAndroidBridge,
    getSessionToken: function () { return state.sessionToken || ''; },
    getAccount: function () { return state.account; },
    getRuntimeConfig: getRuntimeConfig
  };

  var exportsObj = {
    E2EE_CRYPTO: {
      deriveAuthProof: deriveAuthProof,
      deriveKek: deriveKek,
      generateMasterDek: generateMasterDek,
      wrapMasterDekWithKek: wrapMasterDekWithKek,
      unwrapMasterDekBytesWithKek: unwrapMasterDekBytesWithKek,
      encryptDocument: encryptDocument,
      decryptDocument: decryptDocument,
      encryptPairingBundle: encryptPairingBundle,
      decryptPairingBundle: decryptPairingBundle,
      validatePassword: validatePassword,
      validateUsername: validateUsername,
      bytesToB64: bytesToB64,
      b64ToBytes: b64ToBytes
    },
    SMART_MERGE: {
      mergeDb: mergeDb,
      hasMeaningfulLocalData: hasMeaningfulLocalData,
      summarizeDbCounts: summarizeDbCounts
    },
    ACCOUNT_SYNC: ACCOUNT_SYNC,
    ACCOUNT_UI: ACCOUNT_UI
  };

  global.E2EE_CRYPTO = exportsObj.E2EE_CRYPTO;
  global.SMART_MERGE = exportsObj.SMART_MERGE;
  global.ACCOUNT_SYNC = ACCOUNT_SYNC;
  global.ACCOUNT_UI = ACCOUNT_UI;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
