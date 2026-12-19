/*!
 * PAG Smart Sheet — Smart AI Assistant Phase 3B
 * Educational Intelligence Engine & Personalized Study Assistant
 *
 * Platform-independent UMD module (Android WebView, Electron Desktop, PWA, Node tests).
 *
 * Design & Safety Guarantees:
 * - Zero dependency on any LLM provider for core calculations.
 * - All statistics, trends, conflicts, and review priorities are deterministic & testable.
 * - Never invents missing topics, difficulties, scores, or legacy exam question details.
 * - Never labels a subject "weak" merely because it has little recorded study time.
 * - Never silently mutates DB.tasks or DB.exams; all plan writes require explicit approval
 *   through SafeHostGateway / ai_plan_batches with preview, edit, reject, replace, and undo.
 * - Generated quizzes/flashcards are strictly validated and marked unverified until
 *   independently verified.
 * - Context builder minimizes payload, respects privacy/consent/excluded tasks, and
 *   omits personal stats on unrelated general educational questions.
 */
(function (global) {
  'use strict';

  var DAY_MS = 86400000;
  var SAFE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var SAFE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  var ALLOWED_ACT_TYPES = ['study', 'test', 'review', 'exam', 'sum'];
  var ALLOWED_PRIORITIES = ['high', 'medium', 'low'];
  var PERSIAN_WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];
  var SECRET_LIKE_RE = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,}|x-goog-api-key\s*[:=]\s*[A-Za-z0-9._~+/-]{8,})/i;

  function cleanStr(v, maxLen) {
    var s = String(v == null ? '' : v).replace(/\0/g, '').trim();
    return s.length > (maxLen || 200) ? s.slice(0, maxLen || 200) : s;
  }

  function hasSecretLike(text) {
    return SECRET_LIKE_RE.test(String(text || ''));
  }

  function round1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function parseDateKeyLocal(key) {
    if (!SAFE_DATE_RE.test(String(key || ''))) return null;
    var parts = String(key).split('-').map(Number);
    var d = new Date(parts[0], parts[1] - 1, parts[2]);
    if (d.getFullYear() !== parts[0] || d.getMonth() !== parts[1] - 1 || d.getDate() !== parts[2]) return null;
    return d;
  }

  function formatDateKeyLocal(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function addDays(dateKey, delta) {
    var d = parseDateKeyLocal(dateKey);
    if (!d) return '';
    d.setDate(d.getDate() + Math.trunc(Number(delta) || 0));
    return formatDateKeyLocal(d);
  }

  function daysBetween(fromKey, toKey) {
    var a = parseDateKeyLocal(fromKey);
    var b = parseDateKeyLocal(toKey);
    if (!a || !b) return null;
    return Math.round((b.getTime() - a.getTime()) / DAY_MS);
  }

  function getWeekStartKey(offset, todayKeyOpt) {
    var base = SAFE_DATE_RE.test(todayKeyOpt || '') ? parseDateKeyLocal(todayKeyOpt) : new Date();
    if (!base) base = new Date();
    var daysFromSat = (base.getDay() + 1) % 7;
    var off = Math.trunc(Number(offset) || 0);
    var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - daysFromSat + off * 7);
    return formatDateKeyLocal(d);
  }

  function getNextWeekDays(todayKeyOpt) {
    var satKey = getWeekStartKey(1, todayKeyOpt);
    return [0, 1, 2, 3, 4, 5, 6].map(function (i) { return addDays(satKey, i); });
  }

  function getPersianWeekdayName(dateKey) {
    var d = parseDateKeyLocal(dateKey);
    return d ? (PERSIAN_WEEKDAYS[d.getDay()] || '') : '';
  }

  function normalizeClock(raw) {
    var s = cleanStr(raw || '', 8);
    var m = s.match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return '';
    var hh = Number(m[1]);
    var mm = Number(m[2]);
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  function normalizeActType(raw) {
    var s = cleanStr(raw || '', 24).toLowerCase();
    if (ALLOWED_ACT_TYPES.indexOf(s) >= 0) return s;
    if (s === 'مطالعه' || s === 'خواندن' || s === 'درس') return 'study';
    if (s === 'تست' || s === 'تست‌زنی' || s === 'تست زنی' || s === 'practice') return 'test';
    if (s === 'مرور' || s === 'تکرار' || s === 'flashcard') return 'review';
    if (s === 'آزمون' || s === 'امتحان' || s === 'quiz') return 'exam';
    if (s === 'جمع‌بندی' || s === 'جمع بندی' || s === 'خلاصه‌برداری' || s === 'summary') return 'sum';
    return 'study';
  }

  function normalizePriority(raw) {
    var s = cleanStr(raw || '', 24).toLowerCase();
    if (ALLOWED_PRIORITIES.indexOf(s) >= 0) return s;
    if (s === 'urgent' || s === 'critical' || s === 'بالا' || s === 'زیاد' || s === 'فوری' || s === 'مهم') return 'high';
    if (s === 'پایین' || s === 'کم') return 'low';
    return 'medium';
  }

  function resolveCategoryMapping(rawCatId, rawSubjectName, categories) {
    var cats = Array.isArray(categories) ? categories : [];
    var cid = Number(rawCatId);
    if (Number.isFinite(cid) && cid > 0) {
      var byId = cats.find(function (c) { return c && Number(c.id) === cid; });
      if (byId) return { catId: Number(byId.id), catName: cleanStr(byId.name || '', 60) };
      if (!cats.length) return { catId: cid, catName: '' };
    }
    var subKey = normalizeMatchText(rawSubjectName || '');
    if (subKey && cats.length) {
      var exact = cats.find(function (c) { return c && normalizeMatchText(c.name || '') === subKey; });
      if (exact) return { catId: Number(exact.id), catName: cleanStr(exact.name || '', 60) };
      var partial = cats.find(function (c) {
        if (!c || !c.name) return false;
        var cn = normalizeMatchText(c.name);
        return cn && (cn.indexOf(subKey) !== -1 || subKey.indexOf(cn) !== -1);
      });
      if (partial) return { catId: Number(partial.id), catName: cleanStr(partial.name || '', 60) };
    }
    return { catId: 0, catName: cleanStr(rawSubjectName || '', 60) };
  }

  function buildTaskDedupKey(t) {
    if (!t || typeof t !== 'object') return '';
    return [
      cleanStr(t.date || '', 16),
      normalizeClock(t.from || '') || cleanStr(t.from || '', 8),
      normalizeClock(t.to || '') || cleanStr(t.to || '', 8),
      String(Number.isFinite(Number(t.catId)) ? Number(t.catId) : 0),
      normalizeMatchText(t.title || ''),
      normalizeMatchText(t.topic || '')
    ].join('|');
  }

  function checkDuplicateTasks(candidateTasks, existingTasks) {
    var existing = Array.isArray(existingTasks) ? existingTasks : [];
    var existingKeys = new Set();
    var existingTimeTitleKeys = new Set();
    existing.forEach(function (et) {
      if (!et || typeof et !== 'object') return;
      existingKeys.add(buildTaskDedupKey(et));
      existingTimeTitleKeys.add([
        cleanStr(et.date || '', 16),
        normalizeClock(et.from || '') || cleanStr(et.from || '', 8),
        normalizeClock(et.to || '') || cleanStr(et.to || '', 8),
        normalizeMatchText(et.title || '')
      ].join('|'));
    });

    var seenInBatch = new Set();
    var uniqueTasks = [];
    var duplicateInBatch = [];
    var existingDuplicates = [];

    (Array.isArray(candidateTasks) ? candidateTasks : []).forEach(function (t, idx) {
      if (!t || typeof t !== 'object') return;
      var k = buildTaskDedupKey(t);
      var kShort = [t.date, t.from, t.to, normalizeMatchText(t.title || '')].join('|');
      if (seenInBatch.has(k) || seenInBatch.has(kShort)) {
        duplicateInBatch.push({ index: idx, title: t.title, date: t.date, from: t.from, to: t.to });
        return;
      }
      seenInBatch.add(k);
      seenInBatch.add(kShort);
      if (existingKeys.has(k) || existingTimeTitleKeys.has(kShort)) {
        existingDuplicates.push({ index: idx, title: t.title, date: t.date, from: t.from, to: t.to });
        return;
      }
      uniqueTasks.push(t);
    });

    return {
      uniqueTasks: uniqueTasks,
      duplicateInBatch: duplicateInBatch,
      existingDuplicates: existingDuplicates
    };
  }

  function computeWeekOffsetForDate(dateKey, todayKeyOpt) {
    var todayKey = SAFE_DATE_RE.test(todayKeyOpt || '') ? todayKeyOpt : formatDateKeyLocal(new Date());
    var curWeekStart = getWeekStartKey(0, todayKey);
    var targetWeekStart = getWeekStartKey(0, dateKey);
    var diff = daysBetween(curWeekStart, targetWeekStart);
    return diff === null ? 0 : Math.round(diff / 7);
  }

  function computePlanSignature(tasks) {
    if (!Array.isArray(tasks) || !tasks.length) return '';
    var normalized = tasks.map(function (t) {
      if (!t || typeof t !== 'object') return '';
      return [
        cleanStr(t.date || '', 16),
        cleanStr(t.from || '', 8),
        cleanStr(t.to || '', 8),
        cleanStr(t.actType || 'study', 16),
        String(Number.isFinite(Number(t.catId)) ? Number(t.catId) : 0),
        normalizeMatchText(t.title || ''),
        normalizeMatchText(t.topic || '')
      ].join('|');
    }).filter(Boolean).sort();
    var str = normalized.join('\n');
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'pln_' + (h >>> 0).toString(36) + '_' + normalized.length;
  }

  function validateStudyPlan(rawPlanInput, opts) {
    var o = opts || {};
    var todayKey = SAFE_DATE_RE.test(o.today || '') ? o.today : formatDateKeyLocal(new Date());
    var categories = Array.isArray(o.categories) ? o.categories : [];
    var allowedCatSet = Array.isArray(o.allowedCatIds)
      ? new Set(o.allowedCatIds.map(Number))
      : (categories.length ? new Set(categories.map(function (c) { return Number(c.id); })) : null);
    var allowedDateSet = Array.isArray(o.allowedDates) && o.allowedDates.length
      ? new Set(o.allowedDates.filter(function (d) { return SAFE_DATE_RE.test(d); }))
      : null;

    var parsedPlan = typeof rawPlanInput === 'string' ? extractJsonBlockSafe(rawPlanInput) : rawPlanInput;
    var planObj = (parsedPlan && typeof parsedPlan === 'object' && !Array.isArray(parsedPlan)) ? parsedPlan : {};
    var rawTasks = Array.isArray(parsedPlan)
      ? parsedPlan
      : (Array.isArray(planObj.proposedTasks)
          ? planObj.proposedTasks
          : (Array.isArray(planObj.tasks) ? planObj.tasks : []));
    var title = cleanStr(planObj.planTitle || planObj.title || 'برنامه مطالعاتی پیشنهادی', 120) || 'برنامه مطالعاتی پیشنهادی';

    if (!rawTasks.length) {
      return {
        ok: false,
        valid: false,
        code: 'EMPTY_PLAN',
        title: title,
        tasks: [],
        invalidTasks: [],
        skippedInvalid: [],
        duplicateInBatch: [],
        existingDuplicates: [],
        duplicateCount: 0,
        partial: false,
        partialInvalid: false,
        conflicts: [],
        errors: ['برنامه پیشنهادی هیچ جلسه معتبری ندارد.'],
        signature: '',
        targetStart: '',
        targetEnd: '',
        targetDates: [],
        targetWeekOffset: 0,
        scope: 'empty'
      };
    }

    var validTasks = [];
    var invalidTasks = [];
    var errors = [];
    var maxItems = Math.min(rawTasks.length, 40);

    for (var i = 0; i < maxItems; i++) {
      var t = rawTasks[i];
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        var rStruct = 'ردیف ' + (i + 1) + ' ساختار معتبر ندارد.';
        invalidTasks.push({ index: i, title: '', reason: rStruct });
        errors.push(rStruct);
        continue;
      }
      var taskTitle = cleanStr(t.title || t.subject || '', 100);
      var topic = cleanStr(t.topic || t.subtopic || '', 120);
      var desc = cleanStr(t.desc || t.description || t.rationale || '', 300);
      if (!taskTitle) {
        var rTitle = 'ردیف ' + (i + 1) + ' عنوان جلسه ندارد.';
        invalidTasks.push({ index: i, title: '', reason: rTitle });
        errors.push(rTitle);
        continue;
      }
      if (hasSecretLike(taskTitle) || hasSecretLike(topic) || hasSecretLike(desc)) {
        var rSec = 'ردیف «' + taskTitle + '» به دلیل الگوی متن حساس مسدود شد.';
        invalidTasks.push({ index: i, title: taskTitle, reason: rSec });
        errors.push(rSec);
        continue;
      }
      var d = cleanStr(t.date || '', 16);
      if (!parseDateKeyLocal(d)) {
        var rDate = 'تاریخ «' + (d || 'خالی') + '» برای جلسه «' + taskTitle + '» در تقویم معتبر نیست.';
        invalidTasks.push({ index: i, title: taskTitle, reason: rDate });
        errors.push(rDate);
        continue;
      }
      if (allowedDateSet && !allowedDateSet.has(d)) {
        var rOut = 'تاریخ «' + d + '» خارج از بازه مجاز است.';
        invalidTasks.push({ index: i, title: taskTitle, reason: rOut });
        errors.push(rOut);
        continue;
      }

      var from = normalizeClock(t.from || '');
      var to = normalizeClock(t.to || '');
      if (from && !to && Number.isFinite(Number(t.durationMin)) && Number(t.durationMin) > 0) {
        var smInit = timeToMin(from);
        if (smInit !== null && smInit + Math.round(Number(t.durationMin)) <= 23 * 60 + 59) {
          to = minToTime(smInit + Math.round(Number(t.durationMin)));
        }
      }
      var sm = timeToMin(from);
      var em = timeToMin(to);
      if (sm === null || em === null || em <= sm) {
        var rTime = 'بازه زمانی جلسه «' + taskTitle + '» (' + (t.from || '?') + ' تا ' + (t.to || '?') + ') نامعتبر است.';
        invalidTasks.push({ index: i, title: taskTitle, reason: rTime });
        errors.push(rTime);
        continue;
      }

      var mappedCat = resolveCategoryMapping(t.catId, t.catName || t.subject || t.category || '', categories);
      var cid = mappedCat.catId;
      if (allowedCatSet && cid !== 0 && !allowedCatSet.has(cid)) cid = 0;

      validTasks.push({
        title: taskTitle,
        topic: topic,
        desc: desc,
        date: d,
        weekdayName: getPersianWeekdayName(d),
        from: from,
        to: to,
        durationMin: em - sm,
        actType: normalizeActType(t.actType || t.type || 'study'),
        mode: t.mode === 'live' ? 'live' : 'time',
        catId: cid,
        catName: mappedCat.catName,
        priority: normalizePriority(t.priority),
        testCount: Math.max(0, Math.min(2000, Math.round(Number(t.testCount) || 0))),
        repeatWeekly: Boolean(t.repeatWeekly)
      });
    }

    var existingTasks = Array.isArray(o.existingTasks) ? o.existingTasks : [];
    var dedup = checkDuplicateTasks(validTasks, existingTasks);
    var cleanedTasks = dedup.uniqueTasks;
    var conflicts = cleanedTasks.length ? findScheduleConflicts(cleanedTasks, existingTasks) : [];

    var dateList = Array.from(new Set(cleanedTasks.map(function (t) { return t.date; }))).sort();
    var targetStart = dateList[0] || '';
    var targetEnd = dateList[dateList.length - 1] || '';

    var nextDaysSet = new Set(Array.isArray(o.nextWeekDays) && o.nextWeekDays.length === 7 ? o.nextWeekDays : getNextWeekDays(todayKey));
    var thisWeekStart = getWeekStartKey(0, todayKey);
    var thisWeekSet = new Set([0, 1, 2, 3, 4, 5, 6].map(function (k) { return addDays(thisWeekStart, k); }));
    var scope = 'custom';
    if (dateList.length > 0 && dateList.every(function (dKey) { return dKey === todayKey; })) {
      scope = 'today';
    } else if (dateList.length > 0 && dateList.every(function (dKey) { return nextDaysSet.has(dKey); })) {
      scope = 'next_week';
    } else if (dateList.length > 0 && dateList.every(function (dKey) { return thisWeekSet.has(dKey); })) {
      scope = 'this_week';
    }

    var targetWeekOffset = targetStart ? computeWeekOffsetForDate(targetStart, todayKey) : 0;
    var hasValid = cleanedTasks.length > 0;
    var ok = o.strictAllOrNothing ? (hasValid && invalidTasks.length === 0) : hasValid;

    return {
      ok: ok,
      valid: ok,
      partial: hasValid && invalidTasks.length > 0,
      partialInvalid: hasValid && invalidTasks.length > 0,
      code: ok ? 'OK' : 'INVALID_PLAN',
      title: title,
      tasks: cleanedTasks,
      invalidTasks: invalidTasks,
      skippedInvalid: invalidTasks,
      duplicateInBatch: dedup.duplicateInBatch,
      existingDuplicates: dedup.existingDuplicates,
      duplicateCount: dedup.duplicateInBatch.length + dedup.existingDuplicates.length,
      conflicts: conflicts,
      errors: errors,
      signature: cleanedTasks.length ? computePlanSignature(cleanedTasks) : '',
      targetStart: targetStart,
      targetEnd: targetEnd,
      targetWeekStart: targetStart,
      targetWeekEnd: targetEnd,
      targetDates: dateList,
      targetWeekOffset: targetWeekOffset,
      scope: scope,
      requiresUserConfirmation: true
    };
  }

  function validateNextWeekPlan(rawPlan, opts) {
    var o = opts || {};
    var todayKey = SAFE_DATE_RE.test(o.today || '') ? o.today : formatDateKeyLocal(new Date());
    var nextDays = Array.isArray(o.nextWeekDays) && o.nextWeekDays.length === 7
      ? o.nextWeekDays.filter(function (d) { return SAFE_DATE_RE.test(d); })
      : getNextWeekDays(todayKey);
    var nextDaySet = new Set(nextDays);
    var allowedCatSet = Array.isArray(o.allowedCatIds) ? new Set(o.allowedCatIds.map(Number)) : null;
    var allowCurrentDatesFallback = o.requireNextWeek === false;

    var planObj = (rawPlan && typeof rawPlan === 'object') ? rawPlan : {};
    var rawTasks = Array.isArray(planObj.tasks)
      ? planObj.tasks
      : (Array.isArray(planObj.proposedTasks) ? planObj.proposedTasks : []);
    var title = cleanStr(planObj.title || planObj.planTitle || 'برنامه مطالعاتی هفته آینده', 120) || 'برنامه مطالعاتی هفته آینده';

    if (!rawTasks.length) {
      return {
        ok: false,
        code: 'EMPTY_PLAN',
        title: title,
        tasks: [],
        conflicts: [],
        errors: ['برنامه پیشنهادی هیچ جلسه معتبری ندارد.'],
        signature: '',
        targetWeekStart: nextDays[0] || '',
        targetWeekEnd: nextDays[nextDays.length - 1] || '',
        hasOutOfWeekDates: false
      };
    }

    var validTasks = [];
    var errors = [];
    var hasOutOfWeekDates = false;
    var allowedActs = { study: true, test: true, review: true, exam: true, sum: true };

    for (var i = 0; i < Math.min(rawTasks.length, 40); i++) {
      var t = rawTasks[i];
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        errors.push('ردیف ' + (i + 1) + ' ساختار معتبر ندارد.');
        continue;
      }
      var taskTitle = cleanStr(t.title || '', 100);
      var topic = cleanStr(t.topic || '', 120);
      if (!taskTitle || hasSecretLike(taskTitle) || hasSecretLike(topic)) {
        errors.push('عنوان جلسه ' + (i + 1) + ' نامعتبر یا خالی است.');
        continue;
      }
      var d = cleanStr(t.date || '', 16);
      if (!parseDateKeyLocal(d)) {
        errors.push('تاریخ جلسه «' + taskTitle + '» معتبر نیست.');
        continue;
      }
      if (!allowCurrentDatesFallback && nextDaySet.size && !nextDaySet.has(d)) {
        hasOutOfWeekDates = true;
        errors.push('تاریخ «' + d + '» در بازه هفته آینده (' + nextDays[0] + ' تا ' + nextDays[nextDays.length - 1] + ') قرار ندارد.');
        continue;
      }
      var from = normalizeClock(t.from || '');
      var to = normalizeClock(t.to || '');
      var sm = timeToMin(from);
      var em = timeToMin(to);
      if (sm === null || em === null || em <= sm) {
        errors.push('ساعت شروع/پایان جلسه «' + taskTitle + '» نامعتبر است.');
        continue;
      }
      var actType = cleanStr(t.actType || 'study', 16).toLowerCase();
      if (!allowedActs[actType]) actType = 'study';
      var cid = Number(t.catId || 0);
      if (!Number.isFinite(cid) || cid < 0) cid = 0;
      if (allowedCatSet && cid !== 0 && !allowedCatSet.has(cid)) cid = 0;
      var desc = cleanStr(t.desc || t.rationale || '', 300);
      if (hasSecretLike(desc)) desc = '';
      validTasks.push({
        title: taskTitle,
        topic: topic,
        desc: desc,
        date: d,
        from: from,
        to: to,
        actType: actType,
        mode: t.mode === 'live' ? 'live' : 'time',
        catId: cid,
        priority: normalizePriority(t.priority),
        testCount: Math.max(0, Math.min(2000, Math.round(Number(t.testCount) || 0))),
        repeatWeekly: Boolean(t.repeatWeekly)
      });
    }

    var existingTasks = Array.isArray(o.existingTasks) ? o.existingTasks : [];
    var conflicts = validTasks.length ? findScheduleConflicts(validTasks, existingTasks) : [];
    var ok = validTasks.length > 0 && errors.length === 0;
    return {
      ok: ok,
      code: ok ? 'OK' : (hasOutOfWeekDates ? 'OUT_OF_NEXT_WEEK' : 'INVALID_PLAN'),
      title: title,
      tasks: validTasks,
      conflicts: conflicts,
      errors: errors,
      signature: validTasks.length ? computePlanSignature(validTasks) : '',
      targetWeekStart: nextDays[0] || '',
      targetWeekEnd: nextDays[nextDays.length - 1] || '',
      nextWeekDays: nextDays,
      hasOutOfWeekDates: hasOutOfWeekDates
    };
  }

  function timeToMin(hhmm) {
    if (!SAFE_TIME_RE.test(String(hhmm || ''))) return null;
    var p = String(hhmm).split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function minToTime(mins) {
    var clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(mins)));
    var h = Math.floor(clamped / 60);
    var m = clamped % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function median(nums) {
    if (!Array.isArray(nums) || !nums.length) return null;
    var sorted = nums.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  }

  function stdDev(nums) {
    if (!Array.isArray(nums) || nums.length < 2) return 0;
    var sum = 0;
    for (var i = 0; i < nums.length; i++) sum += nums[i];
    var mean = sum / nums.length;
    var sq = 0;
    for (var j = 0; j < nums.length; j++) sq += Math.pow(nums[j] - mean, 2);
    return Math.sqrt(sq / nums.length);
  }

  function extractJsonBlockSafe(rawText) {
    var text = String(rawText || '').trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) {}
    var fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fence && fence[1]) {
      try { return JSON.parse(fence[1].trim()); } catch (e) {}
    }
    var firstBrace = text.indexOf('{');
    var firstBracket = text.indexOf('[');
    var start = -1;
    var end = -1;
    if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
      start = firstBracket;
      end = text.lastIndexOf(']');
    } else if (firstBrace >= 0) {
      start = firstBrace;
      end = text.lastIndexOf('}');
    }
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch (e) {}
    }
    return null;
  }

  /* ==================== 1. STUDY PERFORMANCE ANALYSIS ==================== */
  function analyzeStudyPerformance(input, opts) {
    var data = input || {};
    var o = opts || {};
    var nowMs = Number(o.nowMs) > 0 ? Number(o.nowMs) : Date.now();
    var todayKey = SAFE_DATE_RE.test(data.today || '') ? data.today : formatDateKeyLocal(new Date(nowMs));
    var events = Array.isArray(data.events) ? data.events : [];
    var tasks = Array.isArray(data.tasks) ? data.tasks : [];
    var categories = Array.isArray(data.categories) ? data.categories : [];
    var exams = Array.isArray(data.exams) ? data.exams : [];
    var dailyGoalHours = Math.max(0, Math.min(18, Number(data.dailyGoalHours) || 0));

    var catNames = {};
    categories.forEach(function (c) {
      if (c && Number.isFinite(Number(c.id))) {
        catNames[Number(c.id)] = cleanStr(c.name || c.n || '', 80) || ('درس ' + c.id);
      }
    });

    var currentWeekDays = [];
    var prevWeekDays = [];
    for (var i = 0; i < 7; i++) {
      currentWeekDays.push(addDays(todayKey, -i));
      prevWeekDays.push(addDays(todayKey, -(i + 7)));
    }
    var currentWeekSet = new Set(currentWeekDays);
    var prevWeekSet = new Set(prevWeekDays);

    var currentMonthDays = [];
    var prevMonthDays = [];
    for (var m = 0; m < 30; m++) {
      currentMonthDays.push(addDays(todayKey, -m));
      prevMonthDays.push(addDays(todayKey, -(m + 30)));
    }
    var currentMonthSet = new Set(currentMonthDays);
    var prevMonthSet = new Set(prevMonthDays);

    var byDay = {};
    var byCat = {};
    var byHourSlot = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    var totalFromEvents = 0;
    var todaySec = 0;
    var weekSec = 0;
    var prevWeekSec = 0;
    var monthSec = 0;
    var prevMonthSec = 0;

    function ensureCat(cid) {
      if (!byCat[cid]) {
        byCat[cid] = {
          catId: cid,
          name: catNames[cid] || (cid === 0 ? 'مطالعه عمومی' : ('درس ' + cid)),
          totalSec: 0,
          weekSec: 0,
          prevWeekSec: 0,
          monthSec: 0,
          lastStudyDate: '',
          daysSinceLastStudy: null,
          plannedSec: 0,
          actualTaskSec: 0,
          completedTasks: 0,
          incompleteTasks: 0,
          examCount: 0,
          scoredExamCount: 0,
          avgPercent: null,
          _pctSum: 0,
          classification: 'insufficient_data',
          reason: ''
        };
      }
      return byCat[cid];
    }

    categories.forEach(function (c) {
      if (c && Number.isFinite(Number(c.id))) ensureCat(Number(c.id));
    });

    events.forEach(function (ev) {
      if (!ev || !SAFE_DATE_RE.test(ev.d || '')) return;
      var sec = Math.max(0, Math.round(Number(ev.sec) || 0));
      if (sec <= 0) return;
      var cid = Number.isFinite(Number(ev.catId)) ? Number(ev.catId) : 0;
      totalFromEvents += sec;
      byDay[ev.d] = (byDay[ev.d] || 0) + sec;
      if (ev.d === todayKey) todaySec += sec;
      if (currentWeekSet.has(ev.d)) weekSec += sec;
      if (prevWeekSet.has(ev.d)) prevWeekSec += sec;
      if (currentMonthSet.has(ev.d)) monthSec += sec;
      if (prevMonthSet.has(ev.d)) prevMonthSec += sec;

      var cat = ensureCat(cid);
      cat.totalSec += sec;
      if (currentWeekSet.has(ev.d)) cat.weekSec += sec;
      if (prevWeekSet.has(ev.d)) cat.prevWeekSec += sec;
      if (currentMonthSet.has(ev.d)) cat.monthSec += sec;
      if (!cat.lastStudyDate || ev.d > cat.lastStudyDate) cat.lastStudyDate = ev.d;

      if (ev.hour !== undefined && ev.hour !== null && Number.isFinite(Number(ev.hour))) {
        var h = ((Math.trunc(Number(ev.hour)) % 24) + 24) % 24;
        if (h >= 5 && h < 12) byHourSlot.morning += sec;
        else if (h >= 12 && h < 17) byHourSlot.afternoon += sec;
        else if (h >= 17 && h < 22) byHourSlot.evening += sec;
        else byHourSlot.night += sec;
      }
    });

    // Authoritative total prefers host-supplied net totalSec (which accounts for manual adjustments)
    var totalSec = Number.isFinite(Number(data.totalSec))
      ? Math.max(0, Math.round(Number(data.totalSec)))
      : totalFromEvents;

    // Tasks analysis (respecting excludeFromStats / excludeFromStudyTime)
    var completedTasks = 0;
    var incompleteTasks = 0;
    var overdueIncomplete = 0;
    var plannedByDay = {};
    var plannedTotalSec = 0;
    var actualTaskTotalSec = 0;
    var postponedGroups = {};
    var unrealisticDays = [];

    tasks.forEach(function (t) {
      if (!t || typeof t !== 'object' || t.excludeFromStats) return;
      var cid = Number.isFinite(Number(t.catId)) ? Number(t.catId) : 0;
      var cat = ensureCat(cid);
      var isStudy = !t.excludeFromStudyTime && (t.actType === 'study' || t.actType === 'review' || !t.actType);
      var durSec = 0;
      var sm = timeToMin(t.from);
      var em = timeToMin(t.to);
      if (sm !== null && em !== null && em > sm && t.mode !== 'test') {
        durSec = (em - sm) * 60;
      }
      if (isStudy && durSec > 0) {
        plannedTotalSec += durSec;
        cat.plannedSec += durSec;
        if (SAFE_DATE_RE.test(t.date || '')) {
          plannedByDay[t.date] = (plannedByDay[t.date] || 0) + durSec;
        }
      }
      var spentSec = Math.max(0, Math.round(Number(t.spent) || 0));
      if (isStudy && spentSec > 0) {
        actualTaskTotalSec += spentSec;
        cat.actualTaskSec += spentSec;
      }
      if (t.done) {
        completedTasks++;
        cat.completedTasks++;
      } else {
        incompleteTasks++;
        cat.incompleteTasks++;
        if (SAFE_DATE_RE.test(t.date || '') && t.date < todayKey) {
          overdueIncomplete++;
          var normTitle = cleanStr(t.title || '', 80).toLowerCase();
          if (normTitle) {
            var groupKey = cid + '::' + normTitle;
            if (!postponedGroups[groupKey]) {
              postponedGroups[groupKey] = { catId: cid, title: cleanStr(t.title || '', 80), count: 0, dates: [] };
            }
            postponedGroups[groupKey].count++;
            postponedGroups[groupKey].dates.push(t.date);
          }
        }
      }
    });

    Object.keys(plannedByDay).forEach(function (dk) {
      var plannedHours = plannedByDay[dk] / 3600;
      var threshold = dailyGoalHours > 0 ? Math.max(dailyGoalHours * 1.5, dailyGoalHours + 2) : 10;
      if (plannedHours > threshold || plannedHours > 12) {
        unrealisticDays.push({ date: dk, plannedHours: round1(plannedHours), thresholdHours: round1(threshold) });
      }
    });

    var repeatedlyPostponed = Object.values(postponedGroups)
      .filter(function (g) { return g.count >= 2; })
      .sort(function (a, b) { return b.count - a.count; });

    // Merge exam performance per category (only complete-key scored exams!)
    exams.forEach(function (ex) {
      if (!ex || typeof ex !== 'object') return;
      var cid = Number.isFinite(Number(ex.catId)) ? Number(ex.catId) : 0;
      var cat = ensureCat(cid);
      cat.examCount++;
      var incomplete = Boolean(ex.incompleteKey || Number(ex.missingKey || 0) > 0);
      if (!incomplete && ex.percent !== null && ex.percent !== undefined && Number.isFinite(Number(ex.percent))) {
        cat.scoredExamCount++;
        cat._pctSum += Number(ex.percent);
      }
    });

    // Consistency & streak
    var weekDailySecs = currentWeekDays.map(function (d) { return byDay[d] || 0; });
    var activeDays7 = weekDailySecs.filter(function (s) { return s > 0; }).length;
    var activeDays30 = currentMonthDays.filter(function (d) { return (byDay[d] || 0) > 0; }).length;
    var weekMean = weekSec / 7;
    var weekStd = stdDev(weekDailySecs);
    var cv = weekMean > 0 ? weekStd / weekMean : null;
    var consistencyScore = activeDays7 === 0
      ? 0
      : Math.max(0, Math.min(100, Math.round((activeDays7 / 7) * 70 + (cv !== null ? Math.max(0, 1 - Math.min(1, cv / 1.5)) * 30 : 0))));
    var irregularPattern = activeDays7 >= 2 && cv !== null && cv > 0.85;

    var streakDays = Number.isFinite(Number(data.streakDays))
      ? Math.max(0, Math.round(Number(data.streakDays)))
      : (function () {
          var s = 0;
          var cursor = (byDay[todayKey] || 0) > 0 ? todayKey : addDays(todayKey, -1);
          while (s < 365 && (byDay[cursor] || 0) > 0) {
            s++;
            cursor = addDays(cursor, -1);
          }
          return s;
        })();

    // Classify subjects strictly separating low data from poor performance
    var strongSubjects = [];
    var weakSubjects = [];
    var underAttendedSubjects = [];
    var insufficientDataSubjects = [];

    var subjectRows = Object.values(byCat).map(function (cat) {
      cat.avgPercent = cat.scoredExamCount > 0 ? round1(cat._pctSum / cat.scoredExamCount) : null;
      cat.sharePct = totalFromEvents > 0 ? round1((cat.totalSec / totalFromEvents) * 100) : 0;
      cat.daysSinceLastStudy = cat.lastStudyDate ? daysBetween(cat.lastStudyDate, todayKey) : null;
      delete cat._pctSum;

      if (cat.scoredExamCount >= 2 && cat.avgPercent >= 70) {
        cat.classification = 'strong';
        cat.reason = 'میانگین ' + cat.avgPercent + '٪ در ' + cat.scoredExamCount + ' آزمون دارای کلید کامل';
        strongSubjects.push(cat);
      } else if (cat.scoredExamCount >= 2 && cat.avgPercent < 45) {
        cat.classification = 'weak';
        cat.reason = 'میانگین ' + cat.avgPercent + '٪ در ' + cat.scoredExamCount + ' آزمون دارای کلید کامل';
        weakSubjects.push(cat);
      } else if (cat.scoredExamCount === 1 && cat.avgPercent < 40) {
        // Single exam is insufficient to declare a lasting weakness
        cat.classification = 'insufficient_data';
        cat.reason = 'فقط یک آزمون ثبت شده (' + cat.avgPercent + '٪)؛ برای نتیجه‌گیری قطعی به داده بیشتر نیاز است';
        insufficientDataSubjects.push(cat);
      } else if (cat.scoredExamCount === 0 && (cat.daysSinceLastStudy === null || cat.daysSinceLastStudy >= 5 || (weekSec >= 3600 && cat.weekSec < weekSec * 0.05))) {
        // Never mark weak just because study time is low!
        cat.classification = cat.totalSec === 0 ? 'insufficient_data' : 'under_attended';
        cat.reason = cat.totalSec === 0
          ? 'هنوز مطالعه یا آزمون معتبری برای این درس ثبت نشده است'
          : 'زمان مطالعه اخیر کم است (' + (cat.daysSinceLastStudy !== null ? cat.daysSinceLastStudy + ' روز وقفه' : 'بدون مطالعه اخیر') + ') — این به معنی ضعف علمی نیست';
        if (cat.totalSec === 0) insufficientDataSubjects.push(cat);
        else underAttendedSubjects.push(cat);
      } else if (cat.scoredExamCount === 0) {
        cat.classification = 'insufficient_data';
        cat.reason = 'سابقه آزمون امتیازدار موجود نیست؛ فقط داده‌های زمان مطالعه در دسترس است';
        insufficientDataSubjects.push(cat);
      } else {
        cat.classification = 'balanced';
        cat.reason = 'میانگین ' + cat.avgPercent + '٪ در ' + cat.scoredExamCount + ' آزمون دارای کلید کامل';
      }
      return cat;
    }).sort(function (a, b) { return b.totalSec - a.totalSec; });

    // Peak productivity window
    var slotEntries = Object.keys(byHourSlot).map(function (k) { return { slot: k, sec: byHourSlot[k] }; })
      .sort(function (a, b) { return b.sec - a.sec; });
    var totalSlotSec = slotEntries.reduce(function (s, x) { return s + x.sec; }, 0);
    var peakSlot = totalSlotSec >= 1800 ? slotEntries[0].slot : null;

    var weekTrendPct = prevWeekSec >= 1800 ? round1(((weekSec - prevWeekSec) / prevWeekSec) * 100) : null;
    var monthTrendPct = prevMonthSec >= 3600 ? round1(((monthSec - prevMonthSec) / prevMonthSec) * 100) : null;

    var dataFreshness = 'empty';
    if (totalSec > 0 || tasks.length > 0 || exams.length > 0) {
      dataFreshness = activeDays7 > 0 ? 'fresh' : (activeDays30 > 0 ? 'moderate' : 'stale');
    }

    var warnings = [];
    if (totalSec === 0 && events.length === 0) {
      warnings.push('هنوز زمان مطالعه‌ای ثبت نشده است؛ تحلیل روند پس از ثبت حداقل چند جلسه ممکن می‌شود.');
    }
    if (irregularPattern) {
      warnings.push('نوسان روزانه مطالعه در ۷ روز اخیر بالاست (الگوی نامنظم).');
    }
    if (repeatedlyPostponed.length > 0) {
      warnings.push(repeatedlyPostponed.length + ' مورد برنامه به‌طور تکراری عقب افتاده‌اند.');
    }
    if (unrealisticDays.length > 0) {
      warnings.push(unrealisticDays.length + ' روز دارای حجم برنامه‌ریزی بالاتر از سقف واقع‌بینانه هستند.');
    }

    return {
      generatedAt: nowMs,
      today: todayKey,
      dataFreshness: dataFreshness,
      insufficientData: activeDays7 < 2 && exams.length === 0,
      verifiedFacts: {
        totalSec: totalSec,
        totalHours: round2(totalSec / 3600),
        todaySec: todaySec,
        todayHours: round2(todaySec / 3600),
        weekSec: weekSec,
        weekHours: round2(weekSec / 3600),
        prevWeekSec: prevWeekSec,
        weekTrendPct: weekTrendPct,
        monthSec: monthSec,
        monthHours: round2(monthSec / 3600),
        prevMonthSec: prevMonthSec,
        monthTrendPct: monthTrendPct,
        activeDays7: activeDays7,
        activeDays30: activeDays30,
        consistencyScore: consistencyScore,
        streakDays: streakDays,
        dailyGoalHours: dailyGoalHours,
        completedTasks: completedTasks,
        incompleteTasks: incompleteTasks,
        overdueIncompleteTasks: overdueIncomplete,
        plannedTotalSec: plannedTotalSec,
        actualTaskTotalSec: actualTaskTotalSec,
        plannedVsActualRatio: plannedTotalSec > 0 ? round2(actualTaskTotalSec / plannedTotalSec) : null,
        peakProductivitySlot: peakSlot,
        hourSlotTotalsSec: byHourSlot,
        irregularPattern: irregularPattern
      },
      subjects: subjectRows,
      classifications: {
        strong: strongSubjects.map(function (s) { return { catId: s.catId, name: s.name, avgPercent: s.avgPercent, examCount: s.scoredExamCount, reason: s.reason }; }),
        weak: weakSubjects.map(function (s) { return { catId: s.catId, name: s.name, avgPercent: s.avgPercent, examCount: s.scoredExamCount, reason: s.reason }; }),
        underAttended: underAttendedSubjects.map(function (s) { return { catId: s.catId, name: s.name, weekSec: s.weekSec, daysSinceLastStudy: s.daysSinceLastStudy, reason: s.reason }; }),
        insufficientData: insufficientDataSubjects.map(function (s) { return { catId: s.catId, name: s.name, reason: s.reason }; })
      },
      repeatedlyPostponed: repeatedlyPostponed,
      unrealisticDays: unrealisticDays,
      warnings: warnings
    };
  }

  /* ==================== 2. ADVANCED EXAM ANALYSIS ==================== */
  function analyzeExams(input, opts) {
    var data = input || {};
    var exams = Array.isArray(data.exams) ? data.exams : [];
    var detailsById = (data.examDetailsById && typeof data.examDetailsById === 'object') ? data.examDetailsById : {};
    var categories = Array.isArray(data.categories) ? data.categories : [];

    var catNames = {};
    categories.forEach(function (c) {
      if (c && Number.isFinite(Number(c.id))) {
        catNames[Number(c.id)] = cleanStr(c.name || c.n || '', 80) || ('درس ' + c.id);
      }
    });

    var perExam = [];
    var legacyCount = 0;
    var incompleteKeyCount = 0;
    var detailedCount = 0;
    var missingTopicMetadata = false;
    var missingDifficultyMetadata = false;

    var aggregate = {
      correct: 0,
      wrong: 0,
      blank: 0,
      deleted: 0,
      missingKey: 0,
      flagged: 0,
      hardMarked: 0,
      slowWrong: [],
      slowCorrect: [],
      rushedWrong: [],
      reasonCounts: { k: 0, c: 0, t: 0 }
    };

    var bySubject = {};
    var recurringMistakesBySubject = {};

    exams.slice().sort(function (a, b) { return Number(a.ts || 0) - Number(b.ts || 0); }).forEach(function (ex) {
      if (!ex || typeof ex !== 'object') return;
      var cid = Number.isFinite(Number(ex.catId)) ? Number(ex.catId) : 0;
      var catName = catNames[cid] || (cid === 0 ? 'آزمون عمومی' : ('درس ' + cid));
      var detail = detailsById[ex.id] || null;
      var incomplete = Boolean(ex.incompleteKey || Number(ex.missingKey || 0) > 0 || (detail && detail.keyStatus && !detail.keyStatus.complete));
      var hasExplicitDifficulty = Boolean(ex.difficulty || (detail && detail.difficulty));
      if (!hasExplicitDifficulty) missingDifficultyMetadata = true;

      if (incomplete) incompleteKeyCount++;
      if (!detail || !Array.isArray(detail.questions)) legacyCount++;
      else detailedCount++;

      var pct = (!incomplete && ex.percent !== null && ex.percent !== undefined && Number.isFinite(Number(ex.percent)))
        ? round1(Number(ex.percent))
        : null;

      if (!bySubject[cid]) {
        bySubject[cid] = {
          catId: cid,
          name: catName,
          totalExams: 0,
          scoredExams: 0,
          percents: [],
          avgPercent: null,
          trendDelta: null,
          detailedExams: 0,
          wrongCount: 0,
          slowWrongCount: 0
        };
      }
      var sub = bySubject[cid];
      sub.totalExams++;
      if (pct !== null) {
        sub.scoredExams++;
        sub.percents.push({ ts: Number(ex.ts || 0), percent: pct });
      }

      var examSummary = {
        examId: ex.id,
        title: cleanStr(ex.title || '', 120),
        catId: cid,
        subjectName: catName,
        ts: Number(ex.ts || 0),
        incompleteKey: incomplete,
        percent: pct,
        difficulty: hasExplicitDifficulty ? cleanStr(ex.difficulty || detail.difficulty, 32) : null,
        detailsStatus: detail && Array.isArray(detail.questions)
          ? (incomplete ? 'incomplete_key' : 'complete')
          : 'unavailable_legacy',
        questionStats: null,
        timeManagement: null,
        limitations: []
      };

      if (!detail || !Array.isArray(detail.questions)) {
        examSummary.limitations.push('جزئیات سوال‌به‌سوال برای این آزمون قدیمی ثبت نشده است؛ تحلیلی ساخته نمی‌شود.');
        perExam.push(examSummary);
        return;
      }

      sub.detailedExams++;
      var qs = detail.questions;
      var qStats = { correct: 0, wrong: 0, blank: 0, deleted: 0, missingKey: 0, flagged: 0, hardMarked: 0, hasTopicData: false };
      var timedSec = [];
      var examSlowWrong = [];
      var examSlowCorrect = [];
      var examRushedWrong = [];
      var topicMistakes = {};

      qs.forEach(function (q) {
        if (!q || typeof q !== 'object') return;
        if (q.topic || q.subtopic) qStats.hasTopicData = true;
        if (q.status === 'correct') { qStats.correct++; aggregate.correct++; }
        else if (q.status === 'wrong') { qStats.wrong++; aggregate.wrong++; sub.wrongCount++; }
        else if (q.status === 'blank') { qStats.blank++; aggregate.blank++; }
        else if (q.status === 'deleted') { qStats.deleted++; aggregate.deleted++; }
        else if (q.status === 'missing_key') { qStats.missingKey++; aggregate.missingKey++; }

        if (q.flagged) { qStats.flagged++; aggregate.flagged++; }
        if (q.hardLevel) { qStats.hardMarked++; aggregate.hardMarked++; }
        if (q.reason === 'k' || q.reason === 'c' || q.reason === 't') {
          aggregate.reasonCounts[q.reason]++;
        }
        if (q.status === 'wrong' && q.topic) {
          var tName = cleanStr(q.topic, 80);
          topicMistakes[tName] = (topicMistakes[tName] || 0) + 1;
        }
        if (q.timeSec !== null && q.timeSec !== undefined && Number.isFinite(Number(q.timeSec)) && Number(q.timeSec) >= 0) {
          timedSec.push(Number(q.timeSec));
        }
      });

      if (!qStats.hasTopicData) {
        missingTopicMetadata = true;
        examSummary.limitations.push('برچسب مبحث/زیرمبحث در داده‌های اصلی این آزمون وجود ندارد؛ تحلیل در سطح کل آزمون و شماره سوال محدود است.');
      }

      if (timedSec.length >= 3) {
        var med = median(timedSec);
        var slowThreshold = Math.max(med * 1.5, med + 30);
        var rushThreshold = Math.max(10, med * 0.4);
        qs.forEach(function (q) {
          if (!q || q.timeSec === null || q.timeSec === undefined || !Number.isFinite(Number(q.timeSec))) return;
          var t = Number(q.timeSec);
          var entry = {
            examId: ex.id,
            examTitle: examSummary.title,
            catId: cid,
            q: q.q,
            displayNum: q.displayNum || q.q,
            timeSec: Math.round(t),
            medianSec: Math.round(med),
            topic: q.topic ? cleanStr(q.topic, 80) : null,
            reason: q.reason || null
          };
          if (q.status === 'wrong' && t >= slowThreshold) {
            examSlowWrong.push(entry);
            aggregate.slowWrong.push(entry);
            sub.slowWrongCount++;
          } else if (q.status === 'correct' && t >= slowThreshold) {
            examSlowCorrect.push(entry);
            aggregate.slowCorrect.push(entry);
          } else if (q.status === 'wrong' && t <= rushThreshold) {
            examRushedWrong.push(entry);
            aggregate.rushedWrong.push(entry);
          }
        });
        examSummary.timeManagement = {
          timedQuestionCount: timedSec.length,
          medianSec: round1(med),
          slowThresholdSec: round1(slowThreshold),
          rushThresholdSec: round1(rushThreshold),
          slowWrongCount: examSlowWrong.length,
          slowCorrectCount: examSlowCorrect.length,
          rushedWrongCount: examRushedWrong.length,
          signal: (examSlowWrong.length + examSlowCorrect.length >= 2 || examRushedWrong.length >= 2)
            ? 'potential_time_management_issue'
            : 'within_typical_range'
        };
      } else {
        examSummary.limitations.push('داده زمان پاسخ برای حداقل ۳ سوال ثبت نشده است؛ تحلیل مدیریت زمان انجام نشد.');
      }

      Object.keys(topicMistakes).forEach(function (tp) {
        var key = cid + '::' + tp;
        if (!recurringMistakesBySubject[key]) {
          recurringMistakesBySubject[key] = { catId: cid, subjectName: catName, topic: tp, wrongCount: 0, examCount: 0 };
        }
        recurringMistakesBySubject[key].wrongCount += topicMistakes[tp];
        recurringMistakesBySubject[key].examCount++;
      });

      examSummary.questionStats = qStats;
      if (incomplete) {
        examSummary.limitations.push('کلید پاسخ ناقص است؛ درصد نهایی محاسبه یا وارد تحلیل روند نمی‌شود.');
      }
      perExam.push(examSummary);
    });

    var subjectComparisons = Object.values(bySubject).map(function (s) {
      if (s.percents.length > 0) {
        var sum = s.percents.reduce(function (a, b) { return a + b.percent; }, 0);
        s.avgPercent = round1(sum / s.percents.length);
      }
      if (s.percents.length >= 2) {
        s.trendDelta = round1(s.percents[s.percents.length - 1].percent - s.percents[0].percent);
      }
      return {
        catId: s.catId,
        name: s.name,
        totalExams: s.totalExams,
        scoredExams: s.scoredExams,
        detailedExams: s.detailedExams,
        avgPercent: s.avgPercent,
        trendDelta: s.trendDelta,
        wrongCount: s.wrongCount,
        slowWrongCount: s.slowWrongCount
      };
    });

    var recurringTopics = Object.values(recurringMistakesBySubject)
      .filter(function (r) { return r.wrongCount >= 2; })
      .sort(function (a, b) { return b.wrongCount - a.wrongCount; });

    var limitations = [];
    if (exams.length === 0) limitations.push('هیچ آزمونی برای تحلیل ثبت نشده است.');
    if (legacyCount > 0) limitations.push(legacyCount + ' آزمون قدیمی فاقد رکورد سوال‌به‌سوال (exam_details) است.');
    if (incompleteKeyCount > 0) limitations.push(incompleteKeyCount + ' آزمون دارای کلید پاسخ ناقص است و از میانگین درصد حذف شده است.');
    if (missingTopicMetadata) limitations.push('اطلاعات مبحثی در داده‌های برخی یا همه آزمون‌ها موجود نیست؛ هیچ مبحثی حدس زده یا ساخته نمی‌شود.');
    if (missingDifficultyMetadata) limitations.push('سطح دشواری آزمون‌ها به‌صورت صریح در تمام رکوردها ثبت نشده است.');

    var repeatedErrorReasons = [];
    if (aggregate.reasonCounts.k > 0) repeatedErrorReasons.push({ code: 'k', label: 'نقص دانش/مفهوم', count: aggregate.reasonCounts.k });
    if (aggregate.reasonCounts.c > 0) repeatedErrorReasons.push({ code: 'c', label: 'بی‌دقتی/محاسباتی', count: aggregate.reasonCounts.c });
    if (aggregate.reasonCounts.t > 0) repeatedErrorReasons.push({ code: 't', label: 'مدیریت زمان', count: aggregate.reasonCounts.t });
    repeatedErrorReasons.sort(function (a, b) { return b.count - a.count; });

    return {
      totalExams: exams.length,
      detailedExams: detailedCount,
      legacyExams: legacyCount,
      incompleteKeyExams: incompleteKeyCount,
      topicClassificationAvailable: !missingTopicMetadata && detailedCount > 0,
      aggregate: {
        correct: aggregate.correct,
        wrong: aggregate.wrong,
        blank: aggregate.blank,
        deleted: aggregate.deleted,
        missingKey: aggregate.missingKey,
        flagged: aggregate.flagged,
        hardMarked: aggregate.hardMarked,
        slowWrong: aggregate.slowWrong.slice(0, 20),
        slowCorrect: aggregate.slowCorrect.slice(0, 20),
        rushedWrong: aggregate.rushedWrong.slice(0, 20),
        reasonCounts: aggregate.reasonCounts
      },
      repeatedErrorReasons: repeatedErrorReasons,
      recurringTopics: recurringTopics,
      subjectComparisons: subjectComparisons,
      perExam: perExam,
      limitations: limitations
    };
  }

  /* ==================== 3. SMART REVIEW ENGINE ==================== */
  function buildSmartReviewPlan(input, opts) {
    var data = input || {};
    var o = opts || {};
    var maxItems = Math.max(1, Math.min(30, Number(o.maxItems) || 12));
    var priorityCatSet = new Set(Array.isArray(o.priorityCatIds) ? o.priorityCatIds.map(Number) : []);
    var dueHard = Array.isArray(data.dueHardQuestions) ? data.dueHardQuestions : [];
    var dueCards = Array.isArray(data.dueFlashcards) ? data.dueFlashcards : [];
    var examReport = data.examReport || null;
    var studyReport = data.studyReport || null;
    var recs = [];

    dueHard.forEach(function (h) {
      if (!h) return;
      var cid = Number(h.catId || 0);
      var isVery = h.level === 'very';
      var score = (isVery ? 90 : 72) + (priorityCatSet.has(cid) ? 15 : 0);
      recs.push({
        id: 'rev_hard_' + (h.examId || 'x') + '_' + (h.q || 0),
        sourceType: 'hard_question',
        catId: cid,
        title: 'مرور سوال سخت شماره ' + (h.displayNum || h.q || '') + (h.examTitle ? ' (' + cleanStr(h.examTitle, 50) + ')' : ''),
        priorityScore: score,
        reason: isVery ? 'علامت‌گذاری‌شده به‌عنوان «خیلی سخت» و سررسید امروز' : 'سوال سخت سررسید شده برای مرور مجدد',
        evidence: { examId: h.examId || '', q: h.q || 0, level: h.level || 'hard' }
      });
    });

    if (examReport && examReport.aggregate) {
      (examReport.aggregate.slowWrong || []).slice(0, 5).forEach(function (sw) {
        var cid = Number(sw.catId || 0);
        recs.push({
          id: 'rev_sw_' + sw.examId + '_' + sw.q,
          sourceType: 'exam_mistake',
          catId: cid,
          title: 'بررسی غلط زمان‌بر — سوال ' + sw.displayNum + (sw.examTitle ? ' (' + sw.examTitle + ')' : ''),
          priorityScore: 82 + (priorityCatSet.has(cid) ? 10 : 0),
          reason: 'پاسخ نادرست رغم صرف زمان ' + sw.timeSec + ' ثانیه (میانه آزمون: ' + sw.medianSec + ' ثانیه)',
          evidence: { examId: sw.examId, q: sw.q, timeSec: sw.timeSec, medianSec: sw.medianSec }
        });
      });
      (examReport.recurringTopics || []).slice(0, 5).forEach(function (tp) {
        var cid = Number(tp.catId || 0);
        recs.push({
          id: 'rev_tp_' + cid + '_' + tp.topic,
          sourceType: 'exam_mistake',
          catId: cid,
          title: 'مرور مبحث پرتکرار اشتباه: ' + tp.topic + ' (' + tp.subjectName + ')',
          priorityScore: 85 + Math.min(15, tp.wrongCount * 3) + (priorityCatSet.has(cid) ? 10 : 0),
          reason: tp.wrongCount + ' پاسخ اشتباه ثبت‌شده در ' + tp.examCount + ' آزمون',
          evidence: { topic: tp.topic, wrongCount: tp.wrongCount, examCount: tp.examCount }
        });
      });
    }

    var cardsByCat = {};
    dueCards.forEach(function (c) {
      if (!c) return;
      var cid = Number(c.catId || 0);
      cardsByCat[cid] = (cardsByCat[cid] || 0) + 1;
    });
    Object.keys(cardsByCat).forEach(function (k) {
      var cid = Number(k);
      var cnt = cardsByCat[k];
      recs.push({
        id: 'rev_fc_' + cid,
        sourceType: 'flashcard',
        catId: cid,
        title: 'مرور ' + cnt + ' فلش‌کارت سررسیدشده',
        priorityScore: 55 + Math.min(25, cnt * 2) + (priorityCatSet.has(cid) ? 10 : 0),
        reason: cnt + ' فلش‌کارت آماده مرور بر اساس زمان‌بندی ذخیره‌شده در جعبه لایتنر برنامه',
        evidence: { dueCount: cnt, catId: cid }
      });
    });

    if (studyReport && studyReport.classifications && Array.isArray(studyReport.classifications.underAttended)) {
      studyReport.classifications.underAttended.slice(0, 3).forEach(function (ua) {
        var cid = Number(ua.catId || 0);
        recs.push({
          id: 'rev_ua_' + cid,
          sourceType: 'under_attended_subject',
          catId: cid,
          title: 'مرور کوتاه درس کم‌توجه: ' + ua.name,
          priorityScore: 48 + (priorityCatSet.has(cid) ? 12 : 0),
          reason: ua.reason || 'مدت‌زمان زیادی از آخرین مطالعه این درس گذشته است',
          evidence: { catId: cid, daysSinceLastStudy: ua.daysSinceLastStudy }
        });
      });
    }

    recs.sort(function (a, b) { return b.priorityScore - a.priorityScore; });
    return {
      algorithmNote: 'اولویت‌بندی بر اساس امتیازدهی قاعده‌مند (سوالات سخت سررسیدشده، اشتباهات زمان‌بر/پرتکرار آزمون، فلش‌کارت‌های سررسید و وقفه مطالعه) انجام می‌شود و ادعای الگوریتم علمی اثبات‌شده ندارد.',
      autoTaskCreation: false,
      recommendations: recs.slice(0, maxItems)
    };
  }

  /* ==================== 4. INTELLIGENT STUDY PLANNER & CONFLICTS ==================== */
  function findScheduleConflicts(proposedTasks, existingTasks) {
    var existing = Array.isArray(existingTasks) ? existingTasks : [];
    var proposed = Array.isArray(proposedTasks) ? proposedTasks : [];
    var conflicts = [];

    proposed.forEach(function (pt, idx) {
      if (!pt || !SAFE_DATE_RE.test(pt.date || '')) return;
      var ps = timeToMin(pt.from);
      var pe = timeToMin(pt.to);
      if (ps === null || pe === null || pe <= ps) return;

      existing.forEach(function (et) {
        if (!et || et.date !== pt.date) return;
        var es = timeToMin(et.from);
        var ee = timeToMin(et.to);
        if (es === null || ee === null || ee <= es) return;
        if (ps < ee && pe > es) {
          conflicts.push({
            proposedIndex: idx,
            proposedTitle: pt.title || '',
            date: pt.date,
            proposedRange: pt.from + '-' + pt.to,
            existingId: et.id || '',
            existingTitle: et.title || '',
            existingRange: et.from + '-' + et.to
          });
        }
      });
    });

    return conflicts;
  }

  function buildIntelligentStudyPlan(input, opts) {
    var data = input || {};
    var o = opts || {};
    var todayKey = SAFE_DATE_RE.test(data.today || '') ? data.today : formatDateKeyLocal(new Date());
    var useNextWeek = o.targetWeek === 'next' || (!Array.isArray(data.weekDays) && Array.isArray(data.nextWeekDays));
    var sourceDays = useNextWeek
      ? (Array.isArray(data.nextWeekDays) && data.nextWeekDays.length ? data.nextWeekDays : getNextWeekDays(todayKey))
      : (Array.isArray(data.weekDays) && data.weekDays.length ? data.weekDays : [0, 1, 2, 3, 4, 5, 6].map(function (i) { return addDays(todayKey, i); }));
    var weekDays = sourceDays.filter(function (d) { return SAFE_DATE_RE.test(d); });
    if (!weekDays.length) {
      weekDays = getNextWeekDays(todayKey);
    }

    var existingTasks = Array.isArray(data.existingTasks) ? data.existingTasks : [];
    var studyReport = data.studyReport || analyzeStudyPerformance({
      today: todayKey,
      events: data.events || [],
      tasks: existingTasks,
      categories: data.categories || [],
      exams: data.exams || [],
      dailyGoalHours: data.dailyGoalHours || 3
    });
    var reviewPlan = data.reviewPlan || buildSmartReviewPlan({
      dueHardQuestions: data.dueHardQuestions || [],
      dueFlashcards: data.dueFlashcards || [],
      examReport: data.examReport || null,
      studyReport: studyReport
    });

    var dailyGoalH = Math.max(1, Math.min(8, Number(o.maxDailyHours || data.dailyGoalHours) || 3));
    var minBreakMin = Math.max(10, Math.min(45, Number(o.minBreakMinutes) || 15));
    var blockMin = Math.max(30, Math.min(90, Number(o.blockMinutes) || 60));
    var startWindowMin = Number.isFinite(Number(o.windowStartMin)) ? Math.max(6 * 60, Number(o.windowStartMin)) : 14 * 60;
    var endWindowMin = Number.isFinite(Number(o.windowEndMin)) ? Math.min(23 * 60, Number(o.windowEndMin)) : 21 * 60;
    var upcomingExams = Array.isArray(data.upcomingExams) ? data.upcomingExams : [];
    var userPriorityIds = new Set(Array.isArray(o.priorityCatIds) ? o.priorityCatIds.map(Number) : []);

    // Build subject priority queue with explicit traceable reasons
    var queue = [];
    var seenCat = new Set();

    upcomingExams.forEach(function (ue) {
      if (!ue) return;
      var cid = Number(ue.catId || 0);
      var dLeft = SAFE_DATE_RE.test(ue.date || '') ? daysBetween(todayKey, ue.date) : null;
      if (dLeft !== null && dLeft >= 0 && dLeft <= 14) {
        queue.push({
          catId: cid,
          name: cleanStr(ue.title || ue.name || ('درس ' + cid), 60),
          actType: 'study',
          weight: dLeft <= 3 ? 100 : 85,
          rationale: 'آزمون پیش‌رو در ' + dLeft + ' روز آینده'
        });
        seenCat.add(cid);
      }
    });

    (studyReport.classifications.weak || []).forEach(function (w) {
      queue.push({
        catId: w.catId,
        name: w.name,
        actType: 'study',
        weight: 88 + (userPriorityIds.has(w.catId) ? 10 : 0),
        rationale: 'نیاز به تقویت بر اساس عملکرد آزمون‌ها: ' + w.reason
      });
      seenCat.add(w.catId);
    });

    if (o.includeRevision !== false && reviewPlan.recommendations.length > 0) {
      var topRev = reviewPlan.recommendations[0];
      queue.push({
        catId: topRev.catId,
        name: 'مرور هدفمند',
        actType: 'review',
        weight: 76,
        rationale: topRev.reason
      });
    }

    (studyReport.classifications.underAttended || []).forEach(function (u) {
      if (seenCat.has(u.catId)) return;
      queue.push({
        catId: u.catId,
        name: u.name,
        actType: 'study',
        weight: 60 + (userPriorityIds.has(u.catId) ? 12 : 0),
        rationale: u.reason
      });
      seenCat.add(u.catId);
    });

    (studyReport.subjects || []).forEach(function (s) {
      if (seenCat.has(s.catId) || s.catId === 0) return;
      queue.push({
        catId: s.catId,
        name: s.name,
        actType: 'study',
        weight: 45 + (userPriorityIds.has(s.catId) ? 15 : 0),
        rationale: 'تداوم مطالعه و حفظ تعادل هفتگی بین درس‌ها'
      });
      seenCat.add(s.catId);
    });

    if (!queue.length) {
      queue.push({
        catId: 0,
        name: 'مطالعه متمرکز',
        actType: 'study',
        weight: 50,
        rationale: 'هنوز درس خاصی اولویت‌بندی نشده؛ یک جلسه متمرکز پایه پیشنهاد شده است.'
      });
    }
    queue.sort(function (a, b) { return b.weight - a.weight; });

    var proposedTasks = [];
    var cursorIdx = 0;

    function isSlotFree(date, startMin, endMin) {
      var all = existingTasks.concat(proposedTasks);
      for (var i = 0; i < all.length; i++) {
        var t = all[i];
        if (!t || t.date !== date) continue;
        var ts = timeToMin(t.from);
        var te = timeToMin(t.to);
        if (ts === null || te === null) continue;
        if (startMin < te + minBreakMin && endMin + minBreakMin > ts) {
          return false;
        }
      }
      return true;
    }

    var warnings = [];
    weekDays.forEach(function (date) {
      var existingMin = 0;
      existingTasks.forEach(function (t) {
        if (!t || t.date !== date || t.excludeFromStudyTime) return;
        var ts = timeToMin(t.from);
        var te = timeToMin(t.to);
        if (ts !== null && te !== null && te > ts) existingMin += (te - ts);
      });
      var remainingMin = Math.max(0, Math.round(dailyGoalH * 60) - existingMin);
      if (remainingMin < blockMin) {
        if (existingMin >= dailyGoalH * 60) {
          warnings.push('روز ' + date + ' از قبل پر است؛ برای جلوگیری از فشار بیش‌ازحد، برنامه جدیدی به آن اضافه نشد.');
        }
        return;
      }

      var placedTodayMin = 0;
      var slotStart = startWindowMin;
      var maxBlocksPerDay = Math.min(3, Math.floor(remainingMin / blockMin));
      var placedCount = 0;

      while (placedCount < maxBlocksPerDay && slotStart + blockMin <= endWindowMin && placedTodayMin + blockMin <= remainingMin) {
        if (isSlotFree(date, slotStart, slotStart + blockMin)) {
          var item = queue[cursorIdx % queue.length];
          cursorIdx++;
          proposedTasks.push({
            title: (item.actType === 'review' ? 'مرور هوشمند' : ('مطالعه ' + item.name)),
            desc: 'پیشنهاد AI — ' + item.rationale,
            date: date,
            from: minToTime(slotStart),
            to: minToTime(slotStart + blockMin),
            actType: item.actType,
            mode: 'time',
            catId: item.catId,
            testCount: 0,
            repeatWeekly: false,
            rationale: item.rationale
          });
          placedTodayMin += blockMin;
          placedCount++;
          slotStart += blockMin + minBreakMin;
        } else {
          slotStart += 30;
        }
      }
    });

    var conflicts = findScheduleConflicts(proposedTasks, existingTasks);
    return {
      title: (useNextWeek ? 'برنامه مطالعاتی هفته آینده (' : 'برنامه پیشنهادی هوشمند (') + weekDays.length + ' روز)',
      targetWeek: useNextWeek ? 'next' : 'custom',
      targetWeekStart: weekDays[0] || '',
      targetWeekEnd: weekDays[weekDays.length - 1] || '',
      weekDays: weekDays,
      proposedTasks: proposedTasks,
      conflicts: conflicts,
      signature: computePlanSignature(proposedTasks),
      warnings: warnings,
      requiresApproval: true,
      dailyGoalHours: dailyGoalH,
      minBreakMinutes: minBreakMin
    };
  }

  /* ==================== 5. QUIZ & FLASHCARD GENERATION VALIDATOR & SCORING ==================== */
  function normalizeMatchText(s) {
    return String(s == null ? '' : s)
      .replace(/[\u200C\u200B\uFEFF]/g, '')
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .toLowerCase()
      .replace(/[.,،؛:;!?؟"'«»()\[\]{}\-–—_\/\\]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeQuestionType(rawType) {
    var t = String(rawType || 'multiple_choice').toLowerCase().trim().replace(/[\s\-]+/g, '_');
    if (t === 'multiple_choice' || t === 'mcq' || t === 'single_choice' || t === 'choice' || t === 'تستی' || t === 'چهارگزینه_ای' || t === 'چهارگزینه‌ای') {
      return 'multiple_choice';
    }
    if (t === 'true_false' || t === 'tf' || t === 'boolean' || t === 'صحیح_غلط' || t === 'درست_نادرست') {
      return 'true_false';
    }
    if (t === 'short_answer' || t === 'short' || t === 'کوتاه_پاسخ' || t === 'تشریحی_کوتاه') {
      return 'short_answer';
    }
    if (t === 'conceptual' || t === 'concept' || t === 'essay' || t === 'open' || t === 'مفهومی' || t === 'تشریحی') {
      return 'conceptual';
    }
    return '';
  }

  function parseTrueFalseIndex(rawVal) {
    if (rawVal === true || rawVal === 0 || rawVal === '0') return 0;
    if (rawVal === false || rawVal === 1 || rawVal === '1') return 1;
    var s = normalizeMatchText(rawVal);
    if (s === 'true' || s === 't' || s === 'صحیح' || s === 'درست' || s === 'بله') return 0;
    if (s === 'false' || s === 'f' || s === 'غلط' || s === 'نادرست' || s === 'خیر') return 1;
    return -1;
  }

  function validateGeneratedQuiz(rawOutput, opts) {
    var o = opts || {};
    var parsed = typeof rawOutput === 'string' ? extractJsonBlockSafe(rawOutput) : rawOutput;
    var items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.questions) ? parsed.questions : null);
    if (!items) {
      return {
        ok: false,
        partial: false,
        code: 'MALFORMED_RESPONSE',
        questions: [],
        errors: ['پاسخ مدل ساختار آرایه سوال نداشت'],
        duplicatesRemoved: 0
      };
    }
    var verifiedSource = o.independentKeyVerified === true;
    var allowMissingKey = o.allowMissingKey === true;
    var maxQ = Math.max(1, Math.min(30, Number(o.maxQuestions) || 20));
    var seenStems = new Set();
    if (Array.isArray(o.existingStems)) {
      for (var sIdx = 0; sIdx < o.existingStems.length; sIdx++) {
        var ns = normalizeMatchText(o.existingStems[sIdx]);
        if (ns) seenStems.add(ns);
      }
    }
    var valid = [];
    var errors = [];
    var duplicatesRemoved = 0;

    for (var i = 0; i < Math.min(items.length, maxQ); i++) {
      var q = items[i];
      if (!q || typeof q !== 'object') { errors.push('q[' + i + '] invalid object'); continue; }
      var qType = normalizeQuestionType(q.type || q.questionType || o.defaultType || 'multiple_choice');
      if (!qType) { errors.push('q[' + i + '] unsupported type'); continue; }

      var stem = cleanStr(q.question || q.stem || '', 700);
      if (!stem || hasSecretLike(stem)) { errors.push('q[' + i + '] missing/rejected stem'); continue; }

      var normStem = normalizeMatchText(stem);
      if (!normStem || seenStems.has(normStem)) {
        duplicatesRemoved++;
        errors.push('q[' + i + '] duplicate stem');
        continue;
      }

      var explanation = cleanStr(q.explanation || '', 900);
      var topic = cleanStr(q.topic || o.topic || '', 100);
      if (hasSecretLike(explanation) || hasSecretLike(topic)) {
        errors.push('q[' + i + '] rejected secret-like field');
        continue;
      }
      var diff = (q.difficulty === 'easy' || q.difficulty === 'medium' || q.difficulty === 'hard') ? q.difficulty : 'medium';
      var qId = cleanStr(q.id || ('aiq_' + (i + 1) + '_' + Math.abs(normStem.length * 31 + i * 17)), 60);

      if (qType === 'multiple_choice') {
        if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) {
          errors.push('q[' + i + '] invalid options');
          continue;
        }
        var cleanOpts = [];
        var seenOpt = new Set();
        var optBad = false;
        for (var oi = 0; oi < q.options.length; oi++) {
          var optStr = cleanStr(q.options[oi], 240);
          if (!optStr || hasSecretLike(optStr)) { optBad = true; break; }
          var optNorm = normalizeMatchText(optStr);
          if (seenOpt.has(optNorm)) { optBad = true; break; }
          seenOpt.add(optNorm);
          cleanOpts.push(optStr);
        }
        if (optBad || cleanOpts.length < 2) { errors.push('q[' + i + '] invalid/duplicate options'); continue; }

        var rawIdx = q.correctIndex !== undefined ? q.correctIndex : q.suggestedCorrectIndex;
        var hasKey = rawIdx !== null && rawIdx !== undefined && rawIdx !== '';
        var ansIdx = hasKey ? Number(rawIdx) : -1;
        if (hasKey && (!Number.isInteger(ansIdx) || ansIdx < 0 || ansIdx >= cleanOpts.length)) {
          errors.push('q[' + i + '] invalid correctIndex');
          continue;
        }
        if (!hasKey && !allowMissingKey) {
          errors.push('q[' + i + '] missing correctIndex');
          continue;
        }
        seenStems.add(normStem);
        valid.push({
          id: qId,
          type: 'multiple_choice',
          question: stem,
          options: cleanOpts,
          suggestedCorrectIndex: hasKey ? ansIdx : null,
          suggestedAnswer: hasKey ? cleanOpts[ansIdx] : '',
          keyMissing: !hasKey,
          explanation: explanation,
          topic: topic,
          difficulty: diff,
          verified: verifiedSource && hasKey,
          verificationStatus: !hasKey ? 'missing_key' : (verifiedSource ? 'verified_external_key' : 'unverified_ai_generated'),
          sourceType: 'ai_practice',
          addToExamHistory: false
        });
      } else if (qType === 'true_false') {
        var tfOpts = (Array.isArray(q.options) && q.options.length === 2)
          ? q.options.map(function (opt) { return cleanStr(opt, 60); }).filter(Boolean)
          : ['صحیح', 'غلط'];
        if (tfOpts.length !== 2 || hasSecretLike(tfOpts[0]) || hasSecretLike(tfOpts[1])) {
          tfOpts = ['صحیح', 'غلط'];
        }
        var tfRaw = q.correctIndex !== undefined ? q.correctIndex
          : (q.suggestedCorrectIndex !== undefined ? q.suggestedCorrectIndex : q.answer);
        var tfIdx = (tfRaw === null || tfRaw === undefined || tfRaw === '') ? -1 : parseTrueFalseIndex(tfRaw);
        if (tfIdx < 0 && !allowMissingKey) {
          errors.push('q[' + i + '] invalid true_false answer');
          continue;
        }
        seenStems.add(normStem);
        valid.push({
          id: qId,
          type: 'true_false',
          question: stem,
          options: tfOpts,
          suggestedCorrectIndex: tfIdx >= 0 ? tfIdx : null,
          suggestedAnswer: tfIdx >= 0 ? tfOpts[tfIdx] : '',
          keyMissing: tfIdx < 0,
          explanation: explanation,
          topic: topic,
          difficulty: diff,
          verified: verifiedSource && tfIdx >= 0,
          verificationStatus: tfIdx < 0 ? 'missing_key' : (verifiedSource ? 'verified_external_key' : 'unverified_ai_generated'),
          sourceType: 'ai_practice',
          addToExamHistory: false
        });
      } else {
        // short_answer or conceptual
        var suggestedAns = cleanStr(q.suggestedAnswer || q.sampleAnswer || q.expectedAnswer || q.answer || '', 900);
        if (hasSecretLike(suggestedAns)) {
          errors.push('q[' + i + '] rejected suggestedAnswer');
          continue;
        }
        if (!suggestedAns && !allowMissingKey) {
          errors.push('q[' + i + '] missing suggestedAnswer');
          continue;
        }
        seenStems.add(normStem);
        valid.push({
          id: qId,
          type: qType,
          question: stem,
          options: [],
          suggestedCorrectIndex: null,
          suggestedAnswer: suggestedAns,
          keyMissing: !suggestedAns,
          explanation: explanation,
          topic: topic,
          difficulty: diff,
          verified: false,
          verificationStatus: !suggestedAns ? 'missing_key' : 'unverified_ai_generated',
          sourceType: 'ai_practice',
          addToExamHistory: false
        });
      }
    }

    return {
      ok: valid.length > 0 && errors.length === 0,
      partial: valid.length > 0 && errors.length > 0,
      code: valid.length ? (errors.length ? 'PARTIAL_VALIDATION' : 'OK') : 'VALIDATION_FAILED',
      questions: valid,
      errors: errors,
      duplicatesRemoved: duplicatesRemoved
    };
  }

  function validateGeneratedFlashcards(rawOutput, opts) {
    var o = opts || {};
    var parsed = typeof rawOutput === 'string' ? extractJsonBlockSafe(rawOutput) : rawOutput;
    var items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.flashcards || parsed.cards) ? (parsed.flashcards || parsed.cards) : null);
    if (!items) {
      return {
        ok: false,
        partial: false,
        code: 'MALFORMED_RESPONSE',
        cards: [],
        errors: ['پاسخ مدل ساختار فلش‌کارت نداشت'],
        duplicatesRemoved: 0
      };
    }
    var verifiedSource = o.independentKeyVerified === true;
    var maxC = Math.max(1, Math.min(30, Number(o.maxCards) || 20));
    var seenFronts = new Set();
    if (Array.isArray(o.existingFronts)) {
      for (var eIdx = 0; eIdx < o.existingFronts.length; eIdx++) {
        var nf = normalizeMatchText(o.existingFronts[eIdx]);
        if (nf) seenFronts.add(nf);
      }
    }
    var valid = [];
    var errors = [];
    var duplicatesRemoved = 0;

    for (var i = 0; i < Math.min(items.length, maxC); i++) {
      var c = items[i];
      if (!c || typeof c !== 'object') { errors.push('card[' + i + '] invalid object'); continue; }
      var front = cleanStr(c.front || c.question || '', 360);
      var back = cleanStr(c.back || c.answer || '', 700);
      var topic = cleanStr(c.topic || o.topic || '', 100);
      if (!front || !back || hasSecretLike(front) || hasSecretLike(back) || hasSecretLike(topic)) {
        errors.push('card[' + i + '] invalid/rejected text');
        continue;
      }
      var normFront = normalizeMatchText(front);
      if (!normFront || seenFronts.has(normFront)) {
        duplicatesRemoved++;
        errors.push('card[' + i + '] duplicate front');
        continue;
      }
      seenFronts.add(normFront);
      valid.push({
        id: cleanStr(c.id || ('aifc_' + (i + 1) + '_' + Math.abs(normFront.length * 19 + i * 11)), 60),
        front: front,
        back: back,
        topic: topic,
        difficulty: (c.difficulty === 'easy' || c.difficulty === 'medium' || c.difficulty === 'hard') ? c.difficulty : 'medium',
        verified: verifiedSource,
        verificationStatus: verifiedSource ? 'verified_external_key' : 'unverified_ai_generated',
        sourceType: 'ai_generated'
      });
    }

    return {
      ok: valid.length > 0 && errors.length === 0,
      partial: valid.length > 0 && errors.length > 0,
      code: valid.length ? (errors.length ? 'PARTIAL_VALIDATION' : 'OK') : 'VALIDATION_FAILED',
      cards: valid,
      errors: errors,
      duplicatesRemoved: duplicatesRemoved
    };
  }

  function scoreQuizAttempt(quiz, answers, opts) {
    var o = opts || {};
    var questions = (quiz && Array.isArray(quiz.questions)) ? quiz.questions : [];
    var ansMap = answers && typeof answers === 'object' ? answers : {};
    var totalQuestions = questions.length;
    var answeredCount = 0;
    var unansweredCount = 0;
    var verifiedCorrectCount = 0;
    var verifiedIncorrectCount = 0;
    var unverifiedMatchCount = 0;
    var unverifiedMismatchCount = 0;
    var missingKeyCount = 0;
    var manualReviewCount = 0;
    var unverifiedCount = 0;
    var totalTimeSec = 0;
    var perQuestionTimeSec = {};
    var topicStats = {};
    var anyTopicMetadata = false;
    var questionResults = [];
    var recommendedReviewQuestions = [];

    for (var i = 0; i < totalQuestions; i++) {
      var q = questions[i];
      var qKey = q.id || String(i);
      var entry = ansMap[qKey] !== undefined ? ansMap[qKey] : ansMap[String(i)];
      var qTime = Math.max(0, Math.round(Number(entry && entry.timeSec) || 0));
      var flagged = Boolean(entry && entry.flagged);
      totalTimeSec += qTime;
      perQuestionTimeSec[qKey] = qTime;

      var qType = normalizeQuestionType(q.type) || 'multiple_choice';
      var isVerified = q.verified === true && q.verificationStatus === 'verified_external_key';
      if (!isVerified) unverifiedCount++;

      var isObjective = (qType === 'multiple_choice' || qType === 'true_false');
      var hasObjKey = isObjective && Number.isInteger(Number(q.suggestedCorrectIndex)) && Number(q.suggestedCorrectIndex) >= 0 && q.keyMissing !== true && q.suggestedCorrectIndex !== null;

      var userSelectedIdx = null;
      var userText = '';
      var isAnswered = false;

      if (entry && typeof entry === 'object') {
        if (isObjective && Number.isInteger(Number(entry.selectedIndex)) && Number(entry.selectedIndex) >= 0 && entry.selectedIndex !== null && entry.selectedIndex !== '') {
          userSelectedIdx = Number(entry.selectedIndex);
          isAnswered = true;
        } else if (!isObjective && typeof entry.text === 'string' && entry.text.trim().length > 0) {
          userText = entry.text.trim();
          isAnswered = true;
        }
      }

      if (isAnswered) answeredCount++;
      else unansweredCount++;

      var status = 'unanswered';
      if (!isAnswered) {
        status = isObjective && !hasObjKey ? 'missing_key' : 'unanswered';
        if (isObjective && !hasObjKey) missingKeyCount++;
      } else if (!isObjective) {
        status = 'manual_review';
        manualReviewCount++;
      } else if (!hasObjKey) {
        status = 'missing_key';
        missingKeyCount++;
      } else {
        var matched = (userSelectedIdx === Number(q.suggestedCorrectIndex));
        if (isVerified) {
          status = matched ? 'verified_correct' : 'verified_incorrect';
          if (matched) verifiedCorrectCount++;
          else verifiedIncorrectCount++;
        } else {
          status = matched ? 'unverified_match' : 'unverified_mismatch';
          if (matched) unverifiedMatchCount++;
          else unverifiedMismatchCount++;
        }
      }

      var topicLabel = cleanStr(q.topic || '', 100);
      if (topicLabel) {
        anyTopicMetadata = true;
        if (!topicStats[topicLabel]) {
          topicStats[topicLabel] = {
            topic: topicLabel,
            total: 0,
            answered: 0,
            unanswered: 0,
            verifiedCorrect: 0,
            verifiedIncorrect: 0,
            unverifiedMatch: 0,
            unverifiedMismatch: 0,
            manualReview: 0,
            missingKey: 0
          };
        }
        var ts = topicStats[topicLabel];
        ts.total++;
        if (isAnswered) ts.answered++; else ts.unanswered++;
        if (status === 'verified_correct') ts.verifiedCorrect++;
        else if (status === 'verified_incorrect') ts.verifiedIncorrect++;
        else if (status === 'unverified_match') ts.unverifiedMatch++;
        else if (status === 'unverified_mismatch') ts.unverifiedMismatch++;
        else if (status === 'manual_review') ts.manualReview++;
        else if (status === 'missing_key') ts.missingKey++;
      }

      var resultItem = {
        index: i,
        id: qKey,
        type: qType,
        question: q.question || '',
        topic: topicLabel,
        options: Array.isArray(q.options) ? q.options.slice() : [],
        userSelectedIndex: userSelectedIdx,
        userText: userText,
        suggestedCorrectIndex: hasObjKey ? Number(q.suggestedCorrectIndex) : null,
        suggestedAnswer: q.suggestedAnswer || '',
        explanation: q.explanation || '',
        verified: isVerified,
        verificationStatus: q.verificationStatus || 'unverified_ai_generated',
        status: status,
        flagged: flagged,
        timeSec: qTime
      };
      questionResults.push(resultItem);

      if (
        status === 'verified_incorrect' ||
        status === 'unverified_mismatch' ||
        status === 'unanswered' ||
        status === 'manual_review' ||
        flagged
      ) {
        recommendedReviewQuestions.push({
          id: qKey,
          index: i,
          question: q.question || '',
          topic: topicLabel,
          status: status,
          flagged: flagged,
          reason: status === 'verified_incorrect' ? 'پاسخ نادرست (کلید تأییدشده)'
            : status === 'unverified_mismatch' ? 'عدم تطابق با کلید پیشنهادی AI (تأییدنشده)'
              : status === 'unanswered' ? 'بی‌پاسخ'
                : status === 'manual_review' ? 'نیازمند بررسی دستی'
                  : 'نشانه‌گذاری‌شده برای مرور'
        });
      }
    }

    var elapsedSec = Number.isFinite(Number(o.elapsedSec)) && Number(o.elapsedSec) >= 0
      ? Math.max(Math.round(Number(o.elapsedSec)), totalTimeSec)
      : totalTimeSec;
    var verifiedDenom = verifiedCorrectCount + verifiedIncorrectCount;
    var unverifiedDenom = unverifiedMatchCount + unverifiedMismatchCount;

    return {
      totalQuestions: totalQuestions,
      answeredCount: answeredCount,
      unansweredCount: unansweredCount,
      verifiedCorrectCount: verifiedCorrectCount,
      verifiedIncorrectCount: verifiedIncorrectCount,
      unverifiedMatchCount: unverifiedMatchCount,
      unverifiedMismatchCount: unverifiedMismatchCount,
      manualReviewCount: manualReviewCount,
      missingKeyCount: missingKeyCount,
      unverifiedCount: unverifiedCount,
      verifiedPercent: verifiedDenom > 0 ? Math.round((verifiedCorrectCount / verifiedDenom) * 1000) / 10 : null,
      unverifiedPracticePercent: unverifiedDenom > 0 ? Math.round((unverifiedMatchCount / unverifiedDenom) * 1000) / 10 : null,
      elapsedSec: elapsedSec,
      totalTimeSec: totalTimeSec,
      perQuestionTimeSec: perQuestionTimeSec,
      topicBreakdownAvailable: anyTopicMetadata,
      byTopic: anyTopicMetadata ? Object.values(topicStats) : [],
      recommendedReviewQuestions: recommendedReviewQuestions,
      questionResults: questionResults,
      hasVerifiedOfficialScore: false,
      disclaimer: unverifiedCount > 0
        ? 'پاسخ‌های پیشنهادی AI تا تأیید مستقل کاربر یا منبع معتبر، تأییدنشده محسوب می‌شوند و در آمار رسمی آزمون‌ها لحاظ نمی‌شوند.'
        : 'این کوییز تمرینی است و تنها با تأیید صریح کاربر ذخیره می‌شود.'
    };
  }

  function buildQuizGenerationPrompt(params) {
    var p = params || {};
    var subject = cleanStr(p.subject || 'عمومی', 80);
    var topic = cleanStr(p.topic || '', 120);
    var count = Math.max(1, Math.min(20, Number(p.count) || 5));
    var difficulty = (p.difficulty === 'easy' || p.difficulty === 'medium' || p.difficulty === 'hard') ? p.difficulty : 'medium';
    var rawTypes = Array.isArray(p.questionTypes) && p.questionTypes.length ? p.questionTypes : ['multiple_choice'];
    var types = rawTypes.map(normalizeQuestionType).filter(Boolean);
    if (!types.length) types = ['multiple_choice'];
    var includeExplanations = p.includeExplanations !== false;
    var mistakes = Array.isArray(p.mistakeHints) ? p.mistakeHints.slice(0, 6).map(function (m) { return cleanStr(m, 140); }).filter(Boolean) : [];
    var studySnippet = cleanStr(p.studySummarySnippet || '', 350);

    var sysLines = [
      'تو یک طراح سوال آموزشی دقیق هستی و فقط به زبان فارسی روان خروجی JSON معتبر می‌دهی.',
      'خروجی باید دقیقاً یک آرایه JSON یا شیء {"questions":[...]} باشد؛ هیچ متن خارج از JSON ننویس.',
      'ساختار هر سوال:',
      '- type: یکی از ' + types.join(', '),
      '- question: متن کامل سوال (برای فرمول ریاضی از $...$ یا $$...$$ استفاده کن)',
      '- options: برای multiple_choice بین ۲ تا ۶ گزینه متمایز؛ برای true_false آرایه ["صحیح","غلط"]؛ برای short_answer و conceptual آرایه خالی []',
      '- correctIndex: برای multiple_choice و true_false عدد صحیح اندیس گزینه پیشنهادی (۰-محور)؛ برای بقیه null',
      '- suggestedAnswer: برای short_answer و conceptual پاسخ نمونه دقیق',
      '- explanation: ' + (includeExplanations ? 'توضیح آموزشی شفاف و مختصر' : 'رشته خالی ""'),
      '- topic: نام مبحث دقیق (در صورت مشخص بودن)',
      '- difficulty: یکی از easy | medium | hard',
      'تمام پاسخ‌ها به‌عنوان پیشنهاد هوش مصنوعی تأییدنشده علامت‌گذاری می‌شوند؛ هیچ آمار یا منبعی جعل نکن.'
    ];

    var userLines = [
      'لطفاً دقیقاً ' + count + ' سوال تمرینی طراحی کن.',
      'درس: ' + subject,
      topic ? ('مبحث/زیرمبحث: ' + topic) : '',
      'سطح دشواری: ' + (difficulty === 'easy' ? 'آسان' : difficulty === 'hard' ? 'دشوار' : 'متوسط'),
      'انواع سوال مجاز: ' + types.join('، ')
    ];
    if (mistakes.length) {
      userLines.push('تمرکز بر خطاهای قبلی مرتبط (حداقل خلاصه): ' + mistakes.join(' | '));
    }
    if (studySnippet) {
      userLines.push('خلاصه مرتبط از وضعیت مطالعه (بدون اطلاعات شخصی): ' + studySnippet);
    }

    return {
      systemPrompt: sysLines.join('\n'),
      userPrompt: userLines.filter(Boolean).join('\n')
    };
  }

  function buildFlashcardGenerationPrompt(params) {
    var p = params || {};
    var subject = cleanStr(p.subject || 'عمومی', 80);
    var topic = cleanStr(p.topic || '', 120);
    var count = Math.max(1, Math.min(20, Number(p.count) || 5));
    var sourceSnippet = cleanStr(p.sourceSnippet || '', 900);
    var mistakes = Array.isArray(p.mistakeHints) ? p.mistakeHints.slice(0, 8).map(function (m) { return cleanStr(m, 160); }).filter(Boolean) : [];
    var existingFronts = Array.isArray(p.existingFronts) ? p.existingFronts.slice(0, 12).map(function (f) { return cleanStr(f, 80); }).filter(Boolean) : [];

    var sysLines = [
      'تو یک دستیار ساخت فلش‌کارت آموزشی هستی و فقط خروجی JSON معتبر به زبان فارسی می‌دهی.',
      'خروجی باید دقیقاً آرایه JSON یا {"flashcards":[...]} باشد؛ هیچ متن خارج از JSON ننویس.',
      'فیلدهای هر کارت: front (پرسش کوتاه و واضح)، back (پاسخ دقیق و آموزشی)، topic، difficulty (easy|medium|hard).',
      'از ساخت کارت‌های تکراری خودداری کن. برای فرمول‌ها از $...$ یا $$...$$ استفاده کن.'
    ];

    var userLines = [
      'لطفاً ' + count + ' فلش‌کارت آموزشی بساز.',
      'درس: ' + subject,
      topic ? ('مبحث: ' + topic) : ''
    ];
    if (mistakes.length) userLines.push('مبتنی بر اشتباهات / سوالات منتخب: ' + mistakes.join(' | '));
    if (sourceSnippet) userLines.push('متن مرجع مرتبط:\n' + sourceSnippet);
    if (existingFronts.length) userLines.push('از تکرار این کارت‌های موجود خودداری کن: ' + existingFronts.join(' | '));

    return {
      systemPrompt: sysLines.join('\n'),
      userPrompt: userLines.filter(Boolean).join('\n')
    };
  }

  /* ==================== 6. INTENT CLASSIFICATION & PROMPT PACK ==================== */
  function classifyEducationalIntent(messageText) {
    var t = String(messageText || '').toLowerCase();
    if (/(کوییز|کوئیز|آزمون تمرینی|سوال تستی بساز|سؤال تستی|طراحی سوال|quiz|practice question)/i.test(t)) {
      return 'quiz_generation';
    }
    if (/(فلش.?کارت|کارت مرور|flashcard)/i.test(t)) {
      return 'flashcard_generation';
    }
    if (/(برنامه هفتگی|برنامه مطالعاتی|برنامه فردا|برنامه ریزی|برنامه‌ریزی|study plan|schedule)/i.test(t)) {
      return 'study_plan';
    }
    if (/(مرور|سوال.?های سخت|جمع.?بندی|بازخوانی|revision|review)/i.test(t)) {
      return 'review_plan';
    }
    if (/(آزمون|درصد|تراز|پاسخ.?برگ|غلط.?هام|غلط‌هام|اشتباه.?هام|مدیریت زمان|exam)/i.test(t)) {
      return 'exam_analysis';
    }
    if (/(ساعت مطالعه|آمار|عملکرد|روند|استمرار|پیشرفت|نقطه ضعف|نقاط ضعف|نقاط قوت|کم.?توجه|مطالعه این هفته|study time|streak)/i.test(t)) {
      return 'study_analysis';
    }
    if (/(توضیح بده|مفهوم|چرا|چطور|حل کن|مثال بزن|فرمول|قانون|تفاوت بین|explain|derive|prove)/i.test(t)) {
      return 'concept_explain';
    }
    return 'general_concept';
  }

  function buildTeacherSystemPrompt(intent, opts) {
    var o = opts || {};
    var levelMap = {
      beginner: 'مبتدی (از پایه با مثال‌های ساده و گام‌به‌گام توضیح بده)',
      intermediate: 'متوسط (تعادل بین مفهوم، فرمول و کاربرد امتحانی)',
      advanced: 'پیشرفته (دقت علمی بالا، نکات ترکیبی و تحلیل عمیق)'
    };
    var levelText = levelMap[o.learnerLevel] || levelMap.intermediate;
    var styleLine = o.explanationStyle ? ('سبک توضیح ترجیحی کاربر: ' + cleanStr(o.explanationStyle, 100) + '.') : '';

    var lines = [
      'تو دستیار آموزشی هوشمند داخل اپلیکیشن PAG Smart Sheet هستی.',
      'همیشه به زبان فارسی روان، دقیق، محترمانه و ساختاریافته پاسخ بده.',
      'سطح یادگیرنده: ' + levelText + '.',
      styleLine,
      'قوانین تدریس: مفاهیم را گام‌به‌گام توضیح بده، مثال واقعی بزن، سوءبرداشت‌های رایج را مشخص کن و در صورت نیاز یک سؤال کوتاه پیگیری برای اطمینان از یادگیری بپرس.',
      'نمادگذاری ریاضی: فرمول‌ها و نمادهای ریاضی را دقیق و خوانا (مثلاً $E = mc^2$ یا بلوک‌های جداگانه LTR) حفظ کن.',
      'قوانین راستی‌آزمایی و صداقت:',
      '۱. تمام محاسبات آماری ارائه‌شده در VERIFIED_FACTS_JSON قطعی و از قبل محاسبه‌شده هستند؛ آن‌ها را تغییر نده و عدد جدیدی جعل نکن.',
      '۲. تحلیل‌ها و پیشنهادهای خودت را به‌صراحت از آمار تأییدشده تفکیک کن.',
      '۳. اگر داده ناقص یا فاقد برچسب مبحث است، محدودیت را شفاف بیان کن و هرگز مبحث یا ضعف را حدس نزن.',
      '۴. هرگز کم بودن زمان مطالعه یک درس را به تنهایی نشانه ضعف علمی معرفی نکن.',
      '۵. تو دسترسی مستقیم به نوشتن در دیتابیس برنامه نداری؛ تمام پیشنهادها فقط پس از تأیید کاربر اعمال می‌شوند.'
    ];

    if (intent === 'quiz_generation') {
      lines.push('برای تولید سوال، فقط آرایه JSON معتبر با فیلدهای question، options، correctIndex، explanation، topic و difficulty برگردان و صراحتاً یادآوری کن پاسخ‌ها تا تأیید مستقل تأییدنشده محسوب می‌شوند.');
    } else if (intent === 'flashcard_generation') {
      lines.push('برای تولید فلش‌کارت، فقط آرایه JSON معتبر با فیلدهای front، back، topic و difficulty برگردان.');
    } else if (intent === 'study_plan') {
      lines.push('برای پیشنهاد برنامه مطالعاتی، تاریخ دقیق را مطابق درخواست کاربر (امروز، فردا، این هفته، هفته آینده یا بازه مشخص) تنظیم کن و با استفاده از ابزارهای داخلی برنامه و زمان‌های خالی کاربر را بسنج. حتماً علاوه بر توضیح فارسی، یک بلوک ```json با ساختار زیر ارائه بده تا دکمه «وارد کردن برنامه به برنامه‌های درسی» برای کاربر فعال شود:');
      lines.push('{"assistantMessage":"توضیح خلاصه فارسی برنامه","planTitle":"عنوان برنامه پیشنهادی","proposedTasks":[{"title":"نام درس یا جلسه","topic":"مبحث دقیق","desc":"توضیح کوتاه یا منبع","date":"YYYY-MM-DD","from":"HH:MM","to":"HH:MM","actType":"study|test|review|exam|sum","priority":"high|medium|low","catId":0,"testCount":0,"repeatWeekly":false}]}');
      lines.push('فقط از شناسه‌های درس categories موجود استفاده کن، از تداخل با برنامه‌های فعلی پرهیز کن، و هیچ تاریخ یا آمار جعلی ننویس.');
    }
    if (o.toolsEnabled) {
      lines.push('ابزارهای داخلی فقط‌خواندنی در دسترس تو هستند (برنامه کاربر، زمان‌های خالی و شلوغ، درس‌ها و مباحث، آمار مطالعه، تنظیمات و شمارش معکوس کنکور، و بررسی اعتبارسنجی پیش‌نویس برنامه). برای پرسش‌های مرتبط با برنامه یا وضعیت درسی، پیش از پاسخ نهایی ابزار مرتبط را صدا بزن تا پاسخ کاملاً مبتنی بر داده واقعی کاربر باشد.');
    }
    return lines.filter(Boolean).join('\n');
  }

  /* ==================== 7. CONTROLLED INTERNAL APP TOOLS (FUNCTION CALLING) ==================== */
  var INTERNAL_APP_TOOLS = Object.freeze([
    {
      name: 'get_user_schedule',
      description: 'خواندن برنامه مطالعاتی فعلی کاربر برای امروز، فردا، این هفته، هفته آینده یا یک بازه تاریخ مشخص (YYYY-MM-DD).',
      parameters: {
        type: 'object',
        properties: {
          range: {
            type: 'string',
            enum: ['today', 'tomorrow', 'this_week', 'next_week', 'date_range'],
            description: 'بازه زمانی مورد نظر'
          },
          startDate: { type: 'string', description: 'تاریخ شروع به فرمت YYYY-MM-DD (برای date_range)' },
          endDate: { type: 'string', description: 'تاریخ پایان به فرمت YYYY-MM-DD (برای date_range)' }
        }
      }
    },
    {
      name: 'get_free_busy_slots',
      description: 'محاسبه بازه‌های زمانی خالی و اشغال‌شده روزانه در بازه تاریخ درخواستی برای چیدمان برنامه بدون تداخل.',
      parameters: {
        type: 'object',
        properties: {
          startDate: { type: 'string', description: 'تاریخ شروع YYYY-MM-DD' },
          endDate: { type: 'string', description: 'تاریخ پایان YYYY-MM-DD (حداکثر ۱۴ روز)' },
          dayStart: { type: 'string', description: 'شروع پنجره روزانه مثلاً 07:00' },
          dayEnd: { type: 'string', description: 'پایان پنجره روزانه مثلاً 23:00' },
          minFreeMinutes: { type: 'integer', description: 'حداقل مدت بازه خالی به دقیقه (پیش‌فرض 30)' }
        }
      }
    },
    {
      name: 'get_subjects_and_topics',
      description: 'دریافت فهرست درس‌ها/دسته‌بندی‌های واقعی کاربر (catId و نام) و مباحث ثبت‌شده در کارها، یادداشت‌ها، فلش‌کارت‌ها و آزمون‌ها.',
      parameters: {
        type: 'object',
        properties: {
          subjectId: { type: 'integer', description: 'اختیاری: فیلتر برای یک شناسه درس خاص' }
        }
      }
    },
    {
      name: 'get_study_stats',
      description: 'دریافت آمار تأییدشده ساعت مطالعه (امروز، ۷ روز اخیر، کل، استریک)، عملکرد دروس در آزمون‌ها و تعداد موارد نیازمند مرور.',
      parameters: {
        type: 'object',
        properties: {
          subjectId: { type: 'integer', description: 'اختیاری: فیلتر آمار برای یک درس خاص' }
        }
      }
    },
    {
      name: 'get_planning_settings',
      description: 'دریافت تاریخ امروز با روز هفته فارسی، تقویم این هفته و هفته آینده، هدف روزانه مطالعه، شمارش معکوس کنکور/آزمون هدف، وضعیت تایمر و ترجیحات حافظه تأییدشده کاربر.',
      parameters: {
        type: 'object',
        properties: {}
      }
    },
    {
      name: 'propose_study_plan',
      description: 'اعتبارسنجی پیش‌نویس برنامه مطالعاتی (ساختار، تاریخ واقعی، تداخل زمانی و تکرار) پیش از ارائه به کاربر. بدون تأیید کاربر هیچ تغییری در دیتابیس ایجاد نمی‌کند.',
      parameters: {
        type: 'object',
        properties: {
          planTitle: { type: 'string', description: 'عنوان برنامه پیشنهادی' },
          tasks: {
            type: 'array',
            description: 'آرایه تسک‌های پیشنهادی برای بررسی اعتبار',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                topic: { type: 'string' },
                date: { type: 'string' },
                from: { type: 'string' },
                to: { type: 'string' },
                catId: { type: 'integer' },
                catName: { type: 'string' },
                actType: { type: 'string' },
                priority: { type: 'string' },
                desc: { type: 'string' }
              },
              required: ['title', 'date', 'from', 'to']
            }
          }
        },
        required: ['tasks']
      }
    }
  ]);

  function computeFreeBusyForRange(tasksList, startDate, endDate, dayStartStr, dayEndStr, minFreeMin) {
    var winStart = timeToMin(normalizeClock(dayStartStr || '07:00'));
    if (winStart === null) winStart = 7 * 60;
    var winEnd = timeToMin(normalizeClock(dayEndStr || '23:00'));
    if (winEnd === null || winEnd <= winStart) winEnd = 23 * 60;
    var minGap = Math.max(15, Math.min(240, Number(minFreeMin) || 30));

    var diffDays = daysBetween(startDate, endDate);
    var countDays = diffDays === null ? 7 : Math.max(1, Math.min(14, diffDays + 1));
    var daysOut = [];

    for (var i = 0; i < countDays; i++) {
      var dKey = addDays(startDate, i);
      if (!dKey) continue;
      var dayTasks = (tasksList || []).filter(function (t) {
        return t && t.date === dKey && !t.excludeFromStats;
      });
      var intervals = [];
      dayTasks.forEach(function (t) {
        var s = timeToMin(normalizeClock(t.from || ''));
        var e = timeToMin(normalizeClock(t.to || ''));
        if (s !== null && e !== null && e > s) {
          intervals.push({ start: Math.max(winStart, s), end: Math.min(winEnd, e), title: cleanStr(t.title || '', 50), from: t.from, to: t.to });
        }
      });
      intervals.sort(function (a, b) { return a.start - b.start; });
      var merged = [];
      intervals.forEach(function (iv) {
        if (iv.end <= iv.start) return;
        if (!merged.length || iv.start > merged[merged.length - 1].end) {
          merged.push({ start: iv.start, end: iv.end });
        } else {
          merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, iv.end);
        }
      });

      var freeSlots = [];
      var cursor = winStart;
      merged.forEach(function (b) {
        if (b.start - cursor >= minGap) {
          freeSlots.push({ from: minToTime(cursor), to: minToTime(b.start), durationMin: b.start - cursor });
        }
        cursor = Math.max(cursor, b.end);
      });
      if (winEnd - cursor >= minGap) {
        freeSlots.push({ from: minToTime(cursor), to: minToTime(winEnd), durationMin: winEnd - cursor });
      }

      daysOut.push({
        date: dKey,
        weekdayName: getPersianWeekdayName(dKey),
        busyCount: intervals.length,
        busySlots: intervals.map(function (iv) { return { from: iv.from, to: iv.to, title: iv.title }; }),
        freeSlots: freeSlots
      });
    }
    return daysOut;
  }

  function createInternalAppToolExecutor(options) {
    var opts = options || {};
    var gateway = opts.gateway || null;
    var aiCore = opts.aiCore || null;
    var getSnapshot = typeof opts.getSnapshot === 'function' ? opts.getSnapshot : function () { return {}; };

    function readSafeSnapshot() {
      var snap = getSnapshot() || {};
      var todayKey = SAFE_DATE_RE.test(snap.today || '') ? snap.today : formatDateKeyLocal(new Date());
      var categories = (gateway && typeof gateway.readCategories === 'function')
        ? (gateway.readCategories() || [])
        : (Array.isArray(snap.categories) ? snap.categories : []);
      var planningState = (gateway && typeof gateway.readPlanningState === 'function')
        ? (gateway.readPlanningState() || {})
        : {};
      var existingTasks = Array.isArray(planningState.tasks)
        ? planningState.tasks
        : (Array.isArray(snap.existingTasks) ? snap.existingTasks : []);
      return {
        today: planningState.today && SAFE_DATE_RE.test(planningState.today) ? planningState.today : todayKey,
        categories: categories,
        planningState: planningState,
        existingTasks: existingTasks,
        snap: snap
      };
    }

    function resolveRangeBounds(args, todayKey) {
      var a = args || {};
      var range = cleanStr(a.range || 'this_week', 24).toLowerCase();
      if (range === 'today') return { startDate: todayKey, endDate: todayKey };
      if (range === 'tomorrow') {
        var tmr = addDays(todayKey, 1);
        return { startDate: tmr, endDate: tmr };
      }
      if (range === 'next_week') {
        var nDays = getNextWeekDays(todayKey);
        return { startDate: nDays[0], endDate: nDays[nDays.length - 1] };
      }
      if (range === 'date_range' && parseDateKeyLocal(a.startDate)) {
        var s = cleanStr(a.startDate, 16);
        var e = parseDateKeyLocal(a.endDate) ? cleanStr(a.endDate, 16) : s;
        if (e < s) e = s;
        if (daysBetween(s, e) > 13) e = addDays(s, 13);
        return { startDate: s, endDate: e };
      }
      var curStart = getWeekStartKey(0, todayKey);
      return { startDate: curStart, endDate: addDays(curStart, 6) };
    }

    return async function executeInternalTool(call) {
      var name = cleanStr(call && call.name ? call.name : '', 64);
      var args = (call && call.arguments && typeof call.arguments === 'object') ? call.arguments : {};
      var base = readSafeSnapshot();
      var todayKey = base.today;
      var catMap = {};
      base.categories.forEach(function (c) {
        if (c) catMap[Number(c.id || 0)] = cleanStr(c.name || '', 60);
      });

      if (name === 'get_user_schedule') {
        var bounds = resolveRangeBounds(args, todayKey);
        var rangeRes = (gateway && typeof gateway.readScheduleRange === 'function')
          ? gateway.readScheduleRange(bounds.startDate, bounds.endDate)
          : null;
        var tasksSource = (rangeRes && Array.isArray(rangeRes.tasks))
          ? rangeRes.tasks
          : base.existingTasks.filter(function (t) {
              return t && !t.excludeFromStats && t.date >= bounds.startDate && t.date <= bounds.endDate;
            });
        var tasksFormatted = tasksSource.slice(0, 80).map(function (t) {
          var cid = Number(t.catId || 0);
          return {
            title: cleanStr(t.title || '', 100),
            topic: cleanStr(t.topic || '', 120),
            date: t.date,
            weekdayName: getPersianWeekdayName(t.date),
            from: t.from || '',
            to: t.to || '',
            actType: t.actType || 'study',
            priority: t.priority || 'medium',
            catId: cid,
            catName: catMap[cid] || '',
            done: Boolean(t.done),
            repeatWeekly: Boolean(t.repeatWeekly)
          };
        });
        return {
          ok: true,
          today: todayKey,
          todayWeekday: getPersianWeekdayName(todayKey),
          startDate: bounds.startDate,
          endDate: bounds.endDate,
          taskCount: tasksFormatted.length,
          tasks: tasksFormatted
        };
      }

      if (name === 'get_free_busy_slots') {
        var startD = parseDateKeyLocal(args.startDate) ? cleanStr(args.startDate, 16) : todayKey;
        var endD = parseDateKeyLocal(args.endDate) ? cleanStr(args.endDate, 16) : addDays(startD, 6);
        if (endD < startD) endD = startD;
        if (daysBetween(startD, endD) > 13) endD = addDays(startD, 13);
        var rangeFreeRes = (gateway && typeof gateway.readScheduleRange === 'function')
          ? gateway.readScheduleRange(startD, endD)
          : null;
        var rangeTasks = (rangeFreeRes && Array.isArray(rangeFreeRes.tasks))
          ? rangeFreeRes.tasks
          : base.existingTasks;
        var slots = computeFreeBusyForRange(rangeTasks, startD, endD, args.dayStart, args.dayEnd, args.minFreeMinutes);
        return {
          ok: true,
          today: todayKey,
          startDate: startD,
          endDate: endD,
          days: slots
        };
      }

      if (name === 'get_subjects_and_topics') {
        var subFilter = Number.isFinite(Number(args.subjectId)) && Number(args.subjectId) > 0 ? Number(args.subjectId) : null;
        var topicsByCat = {};
        var addTopic = function (cidRaw, txtRaw) {
          var cid = Number(cidRaw || 0);
          var txt = cleanStr(txtRaw || '', 80);
          if (!txt || hasSecretLike(txt)) return;
          if (!topicsByCat[cid]) topicsByCat[cid] = new Set();
          if (topicsByCat[cid].size < 15) topicsByCat[cid].add(txt);
        };
        base.existingTasks.forEach(function (t) {
          if (!t || t.excludeFromStats) return;
          if (t.topic) addTopic(t.catId, t.topic);
        });
        if (gateway && typeof gateway.readNotesSummary === 'function') {
          (gateway.readNotesSummary({ limit: 20, subjectId: subFilter }) || []).forEach(function (n) {
            if (n && n.title) addTopic(n.subjectId, n.title);
          });
        }
        if (gateway && typeof gateway.readFlashcardsSummary === 'function') {
          (gateway.readFlashcardsSummary({ limit: 20, subjectId: subFilter }) || []).forEach(function (c) {
            if (c && c.topic) addTopic(c.catId, c.topic);
          });
        }
        var subjectsOut = base.categories
          .filter(function (c) { return c && (subFilter === null || Number(c.id) === subFilter); })
          .map(function (c) {
            var cid = Number(c.id || 0);
            return {
              id: cid,
              name: cleanStr(c.name || '', 60),
              knownTopics: topicsByCat[cid] ? Array.from(topicsByCat[cid]) : []
            };
          });
        return {
          ok: true,
          subjects: subjectsOut
        };
      }

      if (name === 'get_study_stats') {
        var sFilter = Number.isFinite(Number(args.subjectId)) && Number(args.subjectId) > 0 ? Number(args.subjectId) : null;
        var summary = (gateway && typeof gateway.readStudySummary === 'function') ? gateway.readStudySummary() : null;
        var perf = (gateway && typeof gateway.readSubjectPerformance === 'function') ? (gateway.readSubjectPerformance() || []) : [];
        if (sFilter !== null) {
          perf = perf.filter(function (p) { return p && Number(p.catId) === sFilter; });
        }
        var exams = (gateway && typeof gateway.readExamHistory === 'function') ? (gateway.readExamHistory() || []) : [];
        var recentExams = exams
          .filter(function (ex) { return ex && (sFilter === null || Number(ex.catId) === sFilter); })
          .slice(0, 6)
          .map(function (ex) {
            return {
              title: cleanStr(ex.title || '', 80),
              catId: Number(ex.catId || 0),
              percent: ex.incompleteKey ? null : ex.percent,
              incompleteKey: Boolean(ex.incompleteKey)
            };
          });
        return {
          ok: true,
          today: todayKey,
          todayHours: summary ? round2((Number(summary.todaySec) || 0) / 3600) : round2((Number(base.snap.todaySec) || 0) / 3600),
          weekHours: summary ? round2((Number(summary.weekSec) || 0) / 3600) : round2((Number(base.snap.weekSec) || 0) / 3600),
          totalHours: summary ? round1((Number(summary.totalSec) || 0) / 3600) : 0,
          streakDays: summary ? Number(summary.streakDays || 0) : 0,
          dailyGoalHours: summary ? Number(summary.dailyGoalHours || 0) : Number(base.snap.dailyGoalHours || 0),
          subjectPerformance: perf.slice(0, 20),
          recentExams: recentExams
        };
      }

      if (name === 'get_planning_settings') {
        var ps = base.planningState || {};
        var thisWeekStartKey = getWeekStartKey(0, todayKey);
        var thisWeekDays = [0, 1, 2, 3, 4, 5, 6].map(function (i) {
          var dk = addDays(thisWeekStartKey, i);
          return { date: dk, weekdayName: getPersianWeekdayName(dk) };
        });
        var nextWeekDays = getNextWeekDays(todayKey).map(function (dk) {
          return { date: dk, weekdayName: getPersianWeekdayName(dk) };
        });
        var memoriesOut = [];
        if (aiCore && aiCore.memory && typeof aiCore.memory.list === 'function') {
          try {
            var memRes = await aiCore.memory.list('', true);
            if (memRes && Array.isArray(memRes.memories)) {
              memoriesOut = memRes.memories.slice(0, 12).map(function (m) {
                return { category: m.category, key: cleanStr(m.memoryKey || '', 60), content: cleanStr(m.content || '', 200) };
              });
            }
          } catch (memErr) {}
        }
        var examDate = SAFE_DATE_RE.test(ps.examDate || '') ? ps.examDate : '';
        var daysLeft = examDate ? daysBetween(todayKey, examDate) : null;
        return {
          ok: true,
          today: todayKey,
          todayWeekday: getPersianWeekdayName(todayKey),
          thisWeekDays: thisWeekDays,
          nextWeekDays: nextWeekDays,
          dailyGoalHours: Number(ps.dailyGoalHours || base.snap.dailyGoalHours || 0),
          konkurCountdown: {
            examGoalName: cleanStr(ps.examGoalName || 'کنکور', 80),
            examDate: examDate,
            daysRemaining: daysLeft
          },
          activeTimerRunning: Boolean(ps.activeTimerRunning),
          consentedMemories: memoriesOut
        };
      }

      if (name === 'propose_study_plan') {
        var check = validateStudyPlan({
          planTitle: args.planTitle || 'برنامه پیشنهادی AI',
          proposedTasks: Array.isArray(args.tasks) ? args.tasks : []
        }, {
          today: todayKey,
          categories: base.categories,
          existingTasks: base.existingTasks
        });
        return {
          ok: check.ok,
          requiresUserConfirmation: true,
          valid: check.valid,
          validTasksCount: check.tasks.length,
          invalidTasksCount: check.invalidTasks.length,
          existingDuplicatesCount: check.existingDuplicates.length,
          conflictsCount: check.conflicts.length,
          invalidTasks: check.invalidTasks.slice(0, 10),
          conflicts: check.conflicts.slice(0, 10),
          validTasks: check.tasks,
          message: check.valid
            ? 'پیش‌نویس برنامه معتبر است؛ اکنون JSON نهایی را برای نمایش دکمه «وارد کردن برنامه به برنامه‌های درسی» برگردان.'
            : 'برخی ردیف‌ها خطا دارند و باید اصلاح شوند.'
        };
      }

      return { ok: false, code: 'UNKNOWN_TOOL', error: 'ابزار درخواستی مجاز نیست: ' + name };
    };
  }

  function buildPersonalizedPromptPack(userMessage, intelligence, opts) {
    var o = opts || {};
    var intent = o.intent || classifyEducationalIntent(userMessage);
    var includeContext = o.includeContext !== false;
    var needsPersonalStats = (
      intent === 'study_analysis' ||
      intent === 'exam_analysis' ||
      intent === 'study_plan' ||
      intent === 'review_plan'
    );
    var maxChars = Math.max(1000, Math.min(12000, Number(o.maxChars) || 5500));
    var isPrivate = Boolean(o.isPrivate);
    var redactPii = isPrivate || o.redactPii !== false;

    var intel = intelligence || {};
    var systemPrompt = buildTeacherSystemPrompt(intent, {
      learnerLevel: o.learnerLevel,
      explanationStyle: o.explanationStyle,
      toolsEnabled: Boolean(o.toolsEnabled)
    });

    var contextPayload = null;
    if (includeContext && needsPersonalStats) {
      contextPayload = {
        intent: intent,
        dataFreshness: (intel.studyReport && intel.studyReport.dataFreshness) || 'empty',
        insufficientData: Boolean(intel.studyReport && intel.studyReport.insufficientData),
        redactPii: redactPii
      };
      if (intent === 'study_analysis' || intent === 'study_plan' || intent === 'review_plan') {
        if (intel.studyReport) {
          contextPayload.verifiedStudyFacts = intel.studyReport.verifiedFacts;
          contextPayload.subjectClassifications = intel.studyReport.classifications;
          contextPayload.warnings = intel.studyReport.warnings;
        }
      }
      if (intent === 'exam_analysis' || intent === 'study_plan' || intent === 'review_plan') {
        if (intel.examReport) {
          contextPayload.verifiedExamSummary = {
            totalExams: intel.examReport.totalExams,
            detailedExams: intel.examReport.detailedExams,
            legacyExams: intel.examReport.legacyExams,
            incompleteKeyExams: intel.examReport.incompleteKeyExams,
            topicClassificationAvailable: intel.examReport.topicClassificationAvailable,
            subjectComparisons: intel.examReport.subjectComparisons,
            repeatedErrorReasons: intel.examReport.repeatedErrorReasons,
            recurringTopics: intel.examReport.recurringTopics,
            limitations: intel.examReport.limitations
          };
        }
      }
      if (intent === 'review_plan' && intel.reviewPlan) {
        contextPayload.reviewRecommendations = intel.reviewPlan.recommendations.slice(0, 8);
        contextPayload.reviewAlgorithmNote = intel.reviewPlan.algorithmNote;
      }
      if (Array.isArray(o.memories) && o.includeMemories !== false && o.memories.length > 0) {
        contextPayload.approvedPreferences = o.memories.slice(0, 10).map(function (m) {
          return { category: m.category, key: cleanStr(m.memoryKey || m.key || '', 60), content: cleanStr(m.content || '', 220) };
        });
      }
      if (intent === 'study_plan') {
        var todayKeyRef = (intel.studyReport && intel.studyReport.today) || (intel.raw && intel.raw.today) || formatDateKeyLocal(new Date());
        var thisStartKey = getWeekStartKey(0, todayKeyRef);
        var thisWeekDays = [0, 1, 2, 3, 4, 5, 6].map(function (i) {
          var dk = addDays(thisStartKey, i);
          return { date: dk, weekdayName: getPersianWeekdayName(dk) };
        });
        var nextDays = (intel.raw && Array.isArray(intel.raw.nextWeekDays) && intel.raw.nextWeekDays.length === 7)
          ? intel.raw.nextWeekDays.slice()
          : getNextWeekDays(todayKeyRef);
        var nextSet = new Set(nextDays);
        var catsList = (intel.raw && Array.isArray(intel.raw.categories))
          ? intel.raw.categories.slice(0, 20).map(function (c) { return { id: Number(c.id || 0), name: cleanStr(c.name || '', 50) }; })
          : [];
        var nextExisting = (intel.raw && Array.isArray(intel.raw.tasks))
          ? intel.raw.tasks.filter(function (t) { return t && nextSet.has(t.date); }).slice(0, 35).map(function (t) {
              return { date: t.date, from: t.from || '', to: t.to || '', title: cleanStr(t.title || '', 50), catId: Number(t.catId || 0) };
            })
          : [];
        contextPayload.calendarContext = {
          today: todayKeyRef,
          todayWeekday: getPersianWeekdayName(todayKeyRef),
          thisWeekDays: thisWeekDays
        };
        contextPayload.nextWeekCalendar = {
          weekStartDay: 'شنبه',
          targetWeekStart: nextDays[0] || '',
          targetWeekEnd: nextDays[nextDays.length - 1] || '',
          nextWeekDays: nextDays,
          categories: catsList,
          nextWeekExistingTasks: nextExisting
        };
      }
      // Enforce character budget cleanly
      var serialized = JSON.stringify(contextPayload);
      if (serialized.length > maxChars) {
        if (contextPayload.reviewRecommendations) {
          contextPayload.reviewRecommendations = contextPayload.reviewRecommendations.slice(0, 3);
        }
        if (contextPayload.verifiedExamSummary && Array.isArray(contextPayload.verifiedExamSummary.subjectComparisons)) {
          contextPayload.verifiedExamSummary.subjectComparisons = contextPayload.verifiedExamSummary.subjectComparisons.slice(0, 5);
        }
        if (contextPayload.nextWeekCalendar && Array.isArray(contextPayload.nextWeekCalendar.nextWeekExistingTasks)) {
          contextPayload.nextWeekCalendar.nextWeekExistingTasks = contextPayload.nextWeekCalendar.nextWeekExistingTasks.slice(0, 15);
        }
        contextPayload.truncated = true;
      }
    } else if (includeContext && o.includeMemories !== false && Array.isArray(o.memories) && o.memories.length > 0 && intent === 'concept_explain') {
      // Only include explanation-style/goal memories for concept explanation — never dump study stats!
      var styleMems = o.memories.filter(function (m) {
        return m && (m.category === 'study_method' || m.category === 'study_goal');
      }).slice(0, 4);
      if (styleMems.length) {
        contextPayload = {
          intent: intent,
          approvedLearningPreferences: styleMems.map(function (m) {
            return { category: m.category, content: cleanStr(m.content || '', 180) };
          })
        };
      }
    }

    var finalSystemPrompt = contextPayload
      ? systemPrompt + '\n\nVERIFIED_FACTS_JSON (read-only deterministic data):\n' + JSON.stringify(contextPayload)
      : systemPrompt;

    return {
      intent: intent,
      includedPersonalStats: Boolean(contextPayload && needsPersonalStats),
      systemPrompt: finalSystemPrompt,
      contextPayload: contextPayload
    };
  }

  function buildExplainableSummaryText(studyReport, examReport, reviewPlan) {
    var lines = [];
    if (studyReport && studyReport.verifiedFacts) {
      var f = studyReport.verifiedFacts;
      lines.push('آمار تأییدشده مطالعه: ' + f.weekHours + ' ساعت در ۷ روز اخیر (' + f.activeDays7 + ' روز فعال، پیوستگی ' + f.consistencyScore + '/100، استریک ' + f.streakDays + ' روز).');
      if (studyReport.classifications.weak.length) {
        lines.push('درس‌های نیازمند توجه بر اساس آزمون: ' + studyReport.classifications.weak.map(function (x) { return x.name + ' (' + x.avgPercent + '٪)'; }).join('، '));
      }
      if (studyReport.classifications.underAttended.length) {
        lines.push('درس‌های کم‌توجه (نه الزاماً ضعیف): ' + studyReport.classifications.underAttended.map(function (x) { return x.name; }).join('، '));
      }
    }
    if (examReport) {
      lines.push('وضعیت آزمون‌ها: ' + examReport.totalExams + ' آزمون (' + examReport.detailedExams + ' با جزئیات سوال‌به‌سوال، ' + examReport.legacyExams + ' قدیمی، ' + examReport.incompleteKeyExams + ' دارای کلید ناقص).');
      if (examReport.limitations.length) {
        lines.push('محدودیت داده: ' + examReport.limitations[0]);
      }
    }
    if (reviewPlan && reviewPlan.recommendations.length) {
      lines.push('مهم‌ترین مرور پیشنهادی: ' + reviewPlan.recommendations[0].title + ' — ' + reviewPlan.recommendations[0].reason);
    }
    return lines.join('\n');
  }

  var api = {
    version: '3.3.0-edu-learning-tools',
    analyzeStudyPerformance: analyzeStudyPerformance,
    analyzeExams: analyzeExams,
    buildSmartReviewPlan: buildSmartReviewPlan,
    findScheduleConflicts: findScheduleConflicts,
    buildIntelligentStudyPlan: buildIntelligentStudyPlan,
    getWeekStartKey: getWeekStartKey,
    getNextWeekDays: getNextWeekDays,
    getPersianWeekdayName: getPersianWeekdayName,
    computeWeekOffsetForDate: computeWeekOffsetForDate,
    computePlanSignature: computePlanSignature,
    checkDuplicateTasks: checkDuplicateTasks,
    validateStudyPlan: validateStudyPlan,
    validateNextWeekPlan: validateNextWeekPlan,
    INTERNAL_APP_TOOLS: INTERNAL_APP_TOOLS,
    createInternalAppToolExecutor: createInternalAppToolExecutor,
    normalizeMatchText: normalizeMatchText,
    normalizeQuestionType: normalizeQuestionType,
    validateGeneratedQuiz: validateGeneratedQuiz,
    validateGeneratedFlashcards: validateGeneratedFlashcards,
    scoreQuizAttempt: scoreQuizAttempt,
    buildQuizGenerationPrompt: buildQuizGenerationPrompt,
    buildFlashcardGenerationPrompt: buildFlashcardGenerationPrompt,
    classifyEducationalIntent: classifyEducationalIntent,
    buildTeacherSystemPrompt: buildTeacherSystemPrompt,
    buildPersonalizedPromptPack: buildPersonalizedPromptPack,
    buildExplainableSummaryText: buildExplainableSummaryText,
    extractJsonBlockSafe: extractJsonBlockSafe
  };

  global.SMART_AI_INTELLIGENCE = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
