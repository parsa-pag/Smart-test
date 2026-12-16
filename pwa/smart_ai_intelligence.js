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
  var ALLOWED_ACT_TYPES = ['study', 'review', 'exam', 'class', 'rest', 'other'];
  var SECRET_LIKE_RE = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,})/i;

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
    var weekDays = Array.isArray(data.weekDays) && data.weekDays.length
      ? data.weekDays.filter(function (d) { return SAFE_DATE_RE.test(d); })
      : [0, 1, 2, 3, 4, 5, 6].map(function (i) { return addDays(todayKey, i); });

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
      title: 'برنامه پیشنهادی هوشمند (' + weekDays.length + ' روز)',
      proposedTasks: proposedTasks,
      conflicts: conflicts,
      warnings: warnings,
      requiresApproval: true,
      dailyGoalHours: dailyGoalH,
      minBreakMinutes: minBreakMin
    };
  }

  /* ==================== 5. QUIZ & FLASHCARD GENERATION VALIDATOR ==================== */
  function validateGeneratedQuiz(rawOutput, opts) {
    var o = opts || {};
    var parsed = typeof rawOutput === 'string' ? extractJsonBlockSafe(rawOutput) : rawOutput;
    var items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.questions) ? parsed.questions : null);
    if (!items) {
      return { ok: false, code: 'MALFORMED_RESPONSE', questions: [], errors: ['پاسخ مدل ساختار آرایه سوال نداشت'] };
    }
    var verifiedSource = o.independentKeyVerified === true;
    var maxQ = Math.max(1, Math.min(30, Number(o.maxQuestions) || 20));
    var valid = [];
    var errors = [];

    for (var i = 0; i < Math.min(items.length, maxQ); i++) {
      var q = items[i];
      if (!q || typeof q !== 'object') { errors.push('q[' + i + '] invalid object'); continue; }
      var stem = cleanStr(q.question || q.stem || '', 500);
      if (!stem || hasSecretLike(stem)) { errors.push('q[' + i + '] missing/rejected stem'); continue; }
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) {
        errors.push('q[' + i + '] invalid options');
        continue;
      }
      var cleanOpts = q.options.map(function (opt) { return cleanStr(opt, 200); }).filter(Boolean);
      if (cleanOpts.length < 2) { errors.push('q[' + i + '] empty options'); continue; }
      var ansIdx = Number(q.correctIndex);
      if (!Number.isInteger(ansIdx) || ansIdx < 0 || ansIdx >= cleanOpts.length) {
        errors.push('q[' + i + '] invalid correctIndex');
        continue;
      }
      var diff = (q.difficulty === 'easy' || q.difficulty === 'medium' || q.difficulty === 'hard') ? q.difficulty : 'medium';
      valid.push({
        question: stem,
        options: cleanOpts,
        suggestedCorrectIndex: ansIdx,
        explanation: cleanStr(q.explanation || '', 600),
        topic: cleanStr(q.topic || o.topic || '', 80),
        difficulty: diff,
        verified: verifiedSource,
        verificationStatus: verifiedSource ? 'verified_external_key' : 'unverified_ai_generated',
        addToExamHistory: false
      });
    }

    return {
      ok: valid.length > 0 && errors.length === 0,
      partial: valid.length > 0 && errors.length > 0,
      code: valid.length ? (errors.length ? 'PARTIAL_VALIDATION' : 'OK') : 'VALIDATION_FAILED',
      questions: valid,
      errors: errors
    };
  }

  function validateGeneratedFlashcards(rawOutput, opts) {
    var o = opts || {};
    var parsed = typeof rawOutput === 'string' ? extractJsonBlockSafe(rawOutput) : rawOutput;
    var items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.flashcards || parsed.cards) ? (parsed.flashcards || parsed.cards) : null);
    if (!items) {
      return { ok: false, code: 'MALFORMED_RESPONSE', cards: [], errors: ['پاسخ مدل ساختار فلش‌کارت نداشت'] };
    }
    var verifiedSource = o.independentKeyVerified === true;
    var maxC = Math.max(1, Math.min(30, Number(o.maxCards) || 20));
    var valid = [];
    var errors = [];

    for (var i = 0; i < Math.min(items.length, maxC); i++) {
      var c = items[i];
      if (!c || typeof c !== 'object') { errors.push('card[' + i + '] invalid object'); continue; }
      var front = cleanStr(c.front || c.question || '', 300);
      var back = cleanStr(c.back || c.answer || '', 500);
      if (!front || !back || hasSecretLike(front) || hasSecretLike(back)) {
        errors.push('card[' + i + '] invalid/rejected text');
        continue;
      }
      valid.push({
        front: front,
        back: back,
        topic: cleanStr(c.topic || o.topic || '', 80),
        difficulty: (c.difficulty === 'easy' || c.difficulty === 'medium' || c.difficulty === 'hard') ? c.difficulty : 'medium',
        verified: verifiedSource,
        verificationStatus: verifiedSource ? 'verified_external_key' : 'unverified_ai_generated'
      });
    }

    return {
      ok: valid.length > 0 && errors.length === 0,
      partial: valid.length > 0 && errors.length > 0,
      code: valid.length ? (errors.length ? 'PARTIAL_VALIDATION' : 'OK') : 'VALIDATION_FAILED',
      cards: valid,
      errors: errors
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
    }
    return lines.filter(Boolean).join('\n');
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
      explanationStyle: o.explanationStyle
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
      // Enforce character budget cleanly
      var serialized = JSON.stringify(contextPayload);
      if (serialized.length > maxChars) {
        if (contextPayload.reviewRecommendations) {
          contextPayload.reviewRecommendations = contextPayload.reviewRecommendations.slice(0, 3);
        }
        if (contextPayload.verifiedExamSummary && Array.isArray(contextPayload.verifiedExamSummary.subjectComparisons)) {
          contextPayload.verifiedExamSummary.subjectComparisons = contextPayload.verifiedExamSummary.subjectComparisons.slice(0, 5);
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
    version: '3.1.0-edu-intelligence',
    analyzeStudyPerformance: analyzeStudyPerformance,
    analyzeExams: analyzeExams,
    buildSmartReviewPlan: buildSmartReviewPlan,
    findScheduleConflicts: findScheduleConflicts,
    buildIntelligentStudyPlan: buildIntelligentStudyPlan,
    validateGeneratedQuiz: validateGeneratedQuiz,
    validateGeneratedFlashcards: validateGeneratedFlashcards,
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
