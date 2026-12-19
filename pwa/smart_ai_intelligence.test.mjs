import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const intel = require(path.join(rootDir, 'app/src/main/assets/smart_ai_intelligence.js'));
const smartAiCoreMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_core.js'));

const CATEGORIES = [
  { id: 1, name: 'ریاضی' },
  { id: 2, name: 'فیزیک' },
  { id: 3, name: 'شیمی' },
  { id: 4, name: 'زیست' }
];

test('analyzeStudyPerformance computes trends, consistency, postponed/unrealistic tasks, and never marks low study time as weak', () => {
  const report = intel.analyzeStudyPerformance({
    today: '2026-12-16',
    dailyGoalHours: 4,
    categories: CATEGORIES,
    events: [
      { d: '2026-12-16', sec: 3600, catId: 1, hour: 18 },
      { d: '2026-12-15', sec: 7200, catId: 1, hour: 19 },
      { d: '2026-12-14', sec: 3600, catId: 2, hour: 17 },
      { d: '2026-12-13', sec: 3600, catId: 2, hour: 18 },
      { d: '2026-12-08', sec: 3600, catId: 1, hour: 18 },
      { d: '2026-12-05', sec: 900, catId: 3, hour: 10 } // Chemistry studied briefly long ago, NO exams!
    ],
    tasks: [
      { id: 't1', date: '2026-12-14', from: '14:00', to: '16:00', title: 'مرور تابع', catId: 1, actType: 'study', done: false, spent: 0 },
      { id: 't2', date: '2026-12-15', from: '14:00', to: '16:00', title: 'مرور تابع', catId: 1, actType: 'study', done: false, spent: 0 },
      { id: 't3', date: '2026-12-16', from: '08:00', to: '19:00', title: 'فشار سنگین', catId: 2, actType: 'study', done: false, spent: 0 },
      { id: 't4', date: '2026-12-16', from: '19:00', to: '20:00', title: 'ورزش', catId: 0, actType: 'other', done: true, excludeFromStudyTime: true },
      { id: 't5', date: '2026-12-16', from: '20:00', to: '21:00', title: 'مخفی', catId: 4, actType: 'study', done: true, excludeFromStats: true }
    ],
    exams: [
      { id: 'e1', catId: 1, ts: 1000, percent: 82, incompleteKey: false },
      { id: 'e2', catId: 1, ts: 2000, percent: 78, incompleteKey: false },
      { id: 'e3', catId: 2, ts: 1000, percent: 35, incompleteKey: false },
      { id: 'e4', catId: 2, ts: 2000, percent: 38, incompleteKey: false },
      { id: 'e5', catId: 4, ts: 1000, percent: 25, incompleteKey: false } // Only 1 exam -> insufficient_data, NOT weak
    ]
  });

  assert.equal(report.dataFreshness, 'fresh');
  assert.equal(report.verifiedFacts.todaySec, 3600);
  assert.equal(report.verifiedFacts.weekSec, 18000);
  assert.equal(report.verifiedFacts.activeDays7, 4);
  assert.equal(report.verifiedFacts.peakProductivitySlot, 'evening');
  assert.equal(report.verifiedFacts.weekTrendPct, 300); // 18000 vs 4500 (2026-12-08 + 2026-12-05)
  assert.equal(report.repeatedlyPostponed.length, 1);
  assert.equal(report.repeatedlyPostponed[0].title, 'مرور تابع');
  assert.equal(report.unrealisticDays.length, 1);
  assert.equal(report.unrealisticDays[0].date, '2026-12-16');
  // Excluded task t5 is ignored
  assert.equal(report.verifiedFacts.completedTasks, 1);

  assert.deepEqual(report.classifications.strong.map(x => x.name), ['ریاضی']);
  assert.deepEqual(report.classifications.weak.map(x => x.name), ['فیزیک']);
  // Chemistry has low time & no exams -> underAttended, NEVER weak
  assert.deepEqual(report.classifications.underAttended.map(x => x.name), ['شیمی']);
  assert.ok(!report.classifications.weak.some(x => x.name === 'شیمی'));
  // Biology has only 1 exam -> insufficientData, NOT weak
  assert.ok(report.classifications.insufficientData.some(x => x.name === 'زیست'));
  assert.ok(!report.classifications.weak.some(x => x.name === 'زیست'));
});

test('analyzeExams handles exam_details, time management, legacy exams, incomplete keys, and missing topics honestly', () => {
  const exams = [
    { id: 'ex_det', title: 'فیزیک ۱', catId: 2, ts: 1000, percent: 40, incompleteKey: false },
    { id: 'ex_det2', title: 'فیزیک ۲', catId: 2, ts: 2000, percent: 60, incompleteKey: false },
    { id: 'ex_inc', title: 'شیمی کلید ناقص', catId: 3, ts: 3000, percent: 0, incompleteKey: true, missingKey: 2 },
    { id: 'ex_legacy', title: 'ریاضی قدیمی', catId: 1, ts: 500, percent: 75, incompleteKey: false }
  ];

  const examDetailsById = {
    ex_det: {
      keyStatus: { complete: true },
      questions: [
        { q: 1, displayNum: 1, status: 'wrong', timeSec: 180, flagged: true, hardLevel: 'very', reason: 't' }, // slowWrong
        { q: 2, displayNum: 2, status: 'correct', timeSec: 170, flagged: false, hardLevel: null, reason: null }, // slowCorrect
        { q: 3, displayNum: 3, status: 'wrong', timeSec: 15, flagged: false, hardLevel: null, reason: 'c' }, // rushedWrong
        { q: 4, displayNum: 4, status: 'correct', timeSec: 60, flagged: false, hardLevel: null, reason: null },
        { q: 5, displayNum: 5, status: 'blank', timeSec: 55, flagged: false, hardLevel: null, reason: null },
        { q: 6, displayNum: 6, status: 'deleted', timeSec: 45, flagged: false, hardLevel: null, reason: null }
      ]
    },
    ex_inc: {
      keyStatus: { complete: false },
      questions: [
        { q: 1, status: 'missing_key', timeSec: 40 },
        { q: 2, status: 'correct', timeSec: 50 }
      ]
    }
  };

  const report = intel.analyzeExams({ exams, examDetailsById, categories: CATEGORIES });
  assert.equal(report.totalExams, 4);
  assert.equal(report.detailedExams, 2);
  assert.equal(report.legacyExams, 2); // ex_det2 + ex_legacy have no exam_details
  assert.equal(report.incompleteKeyExams, 1);
  assert.equal(report.topicClassificationAvailable, false);
  assert.ok(report.limitations.some(l => l.includes('مبحث')));

  // Time management detection
  assert.equal(report.aggregate.slowWrong.length, 1);
  assert.equal(report.aggregate.slowWrong[0].q, 1);
  assert.equal(report.aggregate.slowCorrect.length, 1);
  assert.equal(report.aggregate.slowCorrect[0].q, 2);
  assert.equal(report.aggregate.rushedWrong.length, 1);
  assert.equal(report.aggregate.rushedWrong[0].q, 3);
  const exDet = report.perExam.find(e => e.examId === 'ex_det');
  assert.equal(exDet.timeManagement.signal, 'potential_time_management_issue');

  // Legacy exam has NO fabricated questionStats
  const exLeg = report.perExam.find(e => e.examId === 'ex_legacy');
  assert.equal(exLeg.detailsStatus, 'unavailable_legacy');
  assert.equal(exLeg.questionStats, null);

  // Incomplete key exam is excluded from chemistry avgPercent
  const chem = report.subjectComparisons.find(s => s.catId === 3);
  assert.equal(chem.avgPercent, null);
  assert.equal(chem.scoredExams, 0);

  // Physics trend delta computed only from complete-key exams (60 - 40 = +20)
  const phys = report.subjectComparisons.find(s => s.catId === 2);
  assert.equal(phys.trendDelta, 20);
});

test('buildSmartReviewPlan ranks items deterministically without claiming validated spaced repetition', () => {
  const rev = intel.buildSmartReviewPlan({
    dueHardQuestions: [{ examId: 'e1', examTitle: 'فیزیک', catId: 2, q: 7, displayNum: 17, level: 'very' }],
    dueFlashcards: [{ id: 'c1', catId: 3 }, { id: 'c2', catId: 3 }],
    examReport: {
      aggregate: { slowWrong: [{ examId: 'e1', examTitle: 'فیزیک', catId: 2, q: 1, displayNum: 1, timeSec: 180, medianSec: 60 }] },
      recurringTopics: [{ catId: 2, subjectName: 'فیزیک', topic: 'سینماتیک', wrongCount: 4, examCount: 2 }]
    },
    studyReport: { classifications: { underAttended: [{ catId: 4, name: 'زیست', daysSinceLastStudy: 6, reason: '۶ روز وقفه' }] } }
  }, { priorityCatIds: [2] });

  assert.equal(rev.autoTaskCreation, false);
  assert.ok(rev.algorithmNote.includes('ادعای الگوریتم علمی'));
  assert.ok(rev.recommendations.length >= 4);
  assert.equal(rev.recommendations[0].sourceType, 'exam_mistake'); // recurring topic (4 wrong across 2 exams) scores 107
  assert.equal(rev.recommendations[1].sourceType, 'hard_question'); // very hard question scores 105
});

test('buildIntelligentStudyPlan avoids conflicts, caps daily load, includes rationales, and detects explicit overlaps', () => {
  const existing = [
    { id: 'c1', date: '2026-12-16', from: '14:00', to: '16:00', title: 'کلاس مدرسه', actType: 'class' }
  ];
  const plan = intel.buildIntelligentStudyPlan({
    today: '2026-12-16',
    weekDays: ['2026-12-16', '2026-12-17'],
    dailyGoalHours: 4,
    existingTasks: existing,
    categories: CATEGORIES,
    upcomingExams: [{ catId: 2, title: 'فیزیک', date: '2026-12-18' }],
    exams: [{ id: 'e1', catId: 2, percent: 35 }, { id: 'e2', catId: 2, percent: 38 }]
  }, { minBreakMinutes: 15, blockMinutes: 60 });

  assert.equal(plan.requiresApproval, true);
  assert.ok(plan.proposedTasks.length > 0);
  assert.equal(plan.conflicts.length, 0);
  assert.ok(plan.proposedTasks.every(t => t.rationale && t.rationale.length > 5));

  // Verify explicit overlap detector catches conflicting ranges
  const badConflicts = intel.findScheduleConflicts(
    [{ title: 'تست', date: '2026-12-16', from: '15:00', to: '17:00' }],
    existing
  );
  assert.equal(badConflicts.length, 1);
  assert.equal(badConflicts[0].existingId, 'c1');
});

test('SafeHostGateway plan batch lifecycle enforces approval, edit, reject, replace-with-snapshot, and undo', async () => {
  let hostTasks = [
    { id: 'u1', date: '2026-12-16', from: '10:00', to: '11:00', title: 'تسک قبلی کاربر', actType: 'study' }
  ];
  let seq = 1;
  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  const core = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage });
  core.bindHost({
    readCategoryIds: () => [1, 2, 3],
    applyTasks: (tasks) => {
      const ids = [];
      tasks.forEach(t => {
        const id = 'ai_' + (seq++);
        hostTasks.push(Object.assign({}, t, { id }));
        ids.push(id);
      });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: [] };
    },
    replaceTasksForDates: (dates, tasks) => {
      const dSet = new Set(dates);
      const replaced = hostTasks.filter(t => dSet.has(t.date));
      hostTasks = hostTasks.filter(t => !dSet.has(t.date));
      const ids = [];
      tasks.forEach(t => {
        const id = 'ai_' + (seq++);
        hostTasks.push(Object.assign({}, t, { id }));
        ids.push(id);
      });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: replaced };
    },
    restoreTasksSnapshot: (snap, addedIds) => {
      const aSet = new Set(addedIds);
      hostTasks = hostTasks.filter(t => !aSet.has(t.id));
      snap.forEach(t => hostTasks.push(t));
      return { ok: true };
    },
    removeTasksByIds: (ids) => {
      const aSet = new Set(ids);
      hostTasks = hostTasks.filter(t => !aSet.has(t.id));
      return { ok: true };
    }
  });

  // Invalid proposed batch rejected
  const invalid = await core.gateway.proposePlanBatch({
    title: 'بد',
    proposedTasks: [{ title: 'خراب', date: 'not-a-date', from: '18:00', to: '17:00' }]
  });
  assert.equal(invalid.ok, false);

  // Valid batch proposed -> user tasks untouched
  const prop = await core.gateway.proposePlanBatch({
    title: 'برنامه آزمایشی',
    proposedTasks: [{ title: 'مطالعه فیزیک', date: '2026-12-16', from: '16:00', to: '17:00', catId: 2 }]
  });
  assert.equal(prop.ok, true);
  assert.equal(hostTasks.length, 1);

  // Unapproved apply MUST fail
  const unapproved = await core.gateway.applyApprovedPlanBatch(prop.batch.id, false);
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.code, 'USER_CONFIRMATION_REQUIRED');

  // Edit proposed batch
  const edited = await core.gateway.editProposedPlanBatch(prop.batch.id, [
    { title: 'مطالعه فیزیک (ویرایش‌شده)', date: '2026-12-16', from: '17:00', to: '18:00', catId: 2 }
  ]);
  assert.equal(edited.ok, true);

  // Apply with replaceExisting=true & userApproved=true
  const replaced = await core.gateway.applyApprovedPlanBatch(prop.batch.id, true, { replaceExisting: true });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.replacedCount, 1);
  assert.equal(hostTasks.length, 1);
  assert.equal(hostTasks[0].title, 'مطالعه فیزیک (ویرایش‌شده)');

  // Undo restores original user task completely
  const undone = await core.gateway.undoPlanBatch(prop.batch.id, true);
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredCount, 1);
  assert.equal(hostTasks.length, 1);
  assert.equal(hostTasks[0].id, 'u1');

  // Reject flow leaves host untouched
  const prop2 = await core.gateway.proposePlanBatch({
    title: 'ردشونده',
    proposedTasks: [{ title: 'مطالعه ریاضی', date: '2026-12-17', from: '16:00', to: '17:00', catId: 1 }]
  });
  const rej = await core.gateway.rejectPlanBatch(prop2.batch.id);
  assert.equal(rej.ok, true);
  assert.equal(hostTasks.length, 1);
});

test('validateGeneratedQuiz & validateGeneratedFlashcards handle malformed LLM JSON and keep items unverified by default', () => {
  assert.equal(intel.validateGeneratedQuiz('این اصلاً JSON نیست').ok, false);

  const quizRes = intel.validateGeneratedQuiz(JSON.stringify([
    { question: 'حاصل $2+2$ چیست؟', options: ['۳', '۴', '۵', '۶'], correctIndex: 1, explanation: 'جمع پایه', difficulty: 'easy', topic: 'حساب' },
    { question: 'بد', options: ['فقط یکی'], correctIndex: 5 }
  ]));
  assert.equal(quizRes.partial, true);
  assert.equal(quizRes.questions.length, 1);
  assert.equal(quizRes.questions[0].verified, false);
  assert.equal(quizRes.questions[0].verificationStatus, 'unverified_ai_generated');
  assert.equal(quizRes.questions[0].addToExamHistory, false);

  const fcRes = intel.validateGeneratedFlashcards('```json\n[{"front":"قانون دوم نیوتن","back":"$F = ma$"}]\n```');
  assert.equal(fcRes.ok, true);
  assert.equal(fcRes.cards[0].verified, false);
  assert.equal(fcRes.cards[0].verificationStatus, 'unverified_ai_generated');

  const secretFc = intel.validateGeneratedFlashcards([{ front: 'کلید', back: 'sk-proj-1234567890abcdefghijklmnop' }]);
  assert.equal(secretFc.ok, false);
});

test('buildPersonalizedPromptPack minimizes context, omits stats on unrelated concept questions, respects memory toggle and privacy', () => {
  const intelSnap = {
    studyReport: { dataFreshness: 'fresh', insufficientData: false, verifiedFacts: { weekHours: 12 }, classifications: { strong: [], weak: [], underAttended: [], insufficientData: [] }, warnings: [] },
    examReport: { totalExams: 3, detailedExams: 1, legacyExams: 2, incompleteKeyExams: 0, topicClassificationAvailable: false, subjectComparisons: [], repeatedErrorReasons: [], recurringTopics: [], limitations: [] }
  };
  const memories = [{ category: 'study_goal', memoryKey: 'هدف', content: 'قبولی در آزمون' }];

  // Unrelated concept question -> MUST NOT dump personal study statistics!
  const conceptPack = intel.buildPersonalizedPromptPack('قانون اول ترمودینامیک را توضیح بده', intelSnap, {
    includeContext: true,
    includeMemories: true,
    memories
  });
  assert.equal(conceptPack.intent, 'concept_explain');
  assert.equal(conceptPack.includedPersonalStats, false);
  assert.ok(!conceptPack.systemPrompt.includes('"weekHours":12'));
  assert.ok(conceptPack.systemPrompt.includes('نمادگذاری ریاضی'));

  // Study analysis question -> includes verified stats and respects memory disable
  const studyPackNoMem = intel.buildPersonalizedPromptPack('تحلیل ساعت مطالعه این هفته من', intelSnap, {
    includeContext: true,
    includeMemories: false,
    memories,
    isPrivate: true
  });
  assert.equal(studyPackNoMem.intent, 'study_analysis');
  assert.equal(studyPackNoMem.includedPersonalStats, true);
  assert.equal(studyPackNoMem.contextPayload.redactPii, true);
  assert.equal(studyPackNoMem.contextPayload.approvedPreferences, undefined);
  assert.ok(studyPackNoMem.systemPrompt.includes('VERIFIED_FACTS_JSON'));
});

test('cross-platform wiring and PWA sync parity for smart_ai_intelligence.js', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  assert.ok(indexHtml.includes('<script src="smart_ai_intelligence.js"></script>'));
  assert.ok(indexHtml.indexOf('smart_ai_providers.js') < indexHtml.indexOf('smart_ai_intelligence.js'));
  assert.ok(indexHtml.indexOf('smart_ai_intelligence.js') < indexHtml.indexOf('smart_ai_ui.js'));
  assert.ok(indexHtml.includes('replaceTasksForDates'));
  assert.ok(indexHtml.includes('restoreTasksSnapshot'));
  assert.ok(indexHtml.includes('getIntelligenceInput'));

  const swJs = fs.readFileSync(path.join(rootDir, 'pwa/sw.js'), 'utf8');
  assert.ok(swJs.includes("const CACHE_NAME = 'pag-smart-sheet-pwa-v5.6.0';"));
  assert.ok(swJs.includes("'./smart_ai_intelligence.js'"));
});

test('Phase 4A: next-week Saturday calculation, plan generation targetWeek=next, strict validateNextWeekPlan, and plan signature', () => {
  // Base today: Thursday 2026-12-17 -> current week Sat is 2026-12-12, NEXT week Sat..Fri is 2026-12-19..2026-12-25
  const nextWeekDays = intel.getNextWeekDays('2026-12-17');
  assert.equal(nextWeekDays.length, 7);
  assert.equal(nextWeekDays[0], '2026-12-19');
  assert.equal(nextWeekDays[6], '2026-12-25');

  const plan = intel.buildIntelligentStudyPlan({
    today: '2026-12-17',
    existingTasks: [
      { id: 1, title: 'ریاضی پایه', catId: 1, kind: 'day', date: '2026-12-19', from: '16:00', to: '17:00', spent: 0, done: false }
    ],
    events: [
      { d: '2026-12-16', sec: 3600, catId: 1, hour: 10 }
    ],
    exams: [],
    categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
    dailyGoalHours: 3
  }, {
    targetWeek: 'next',
    maxDailyHours: 2
  });
  assert.equal(plan.targetWeek, 'next');
  assert.equal(plan.targetWeekStart, '2026-12-19');
  assert.ok(plan.proposedTasks.length >= 3);
  for (const t of plan.proposedTasks) {
    assert.ok(nextWeekDays.includes(t.date), `Task date ${t.date} must be in next calendar week`);
  }

  // validateNextWeekPlan accepts valid next-week tasks
  const validCheck = intel.validateNextWeekPlan(
    { tasks: plan.proposedTasks },
    { today: '2026-12-17', allowedCatIds: [1, 2] }
  );
  assert.equal(validCheck.ok, true);
  assert.ok(validCheck.signature.length > 0);
  assert.equal(intel.computePlanSignature(plan.proposedTasks), validCheck.signature);

  // Rejects tasks outside next week (e.g. current week date 2026-12-17)
  const wrongWeek = intel.validateNextWeekPlan({
    tasks: [{ title: 'تست تاریخ غلط', date: '2026-12-17', from: '09:00', to: '10:00', catId: 1 }]
  }, { today: '2026-12-17', allowedCatIds: [1] });
  assert.equal(wrongWeek.ok, false);
  assert.ok(wrongWeek.errors.length > 0);

  // Rejects invalid time range (to <= from)
  const badTime = intel.validateNextWeekPlan({
    tasks: [{ title: 'بازه معکوس', date: '2026-12-20', from: '12:00', to: '11:00', catId: 1 }]
  }, { today: '2026-12-17', allowedCatIds: [1] });
  assert.equal(badTime.ok, false);
});

test('validateStudyPlan supports arbitrary valid dates, topic/priority/weekday/category name mapping, partial invalid warnings, and dedup', () => {
  const existing = [
    { id: 'e1', title: 'مرور زیست', date: '2026-12-17', from: '16:00', to: '17:00', catId: 4, actType: 'review' }
  ];
  const res = intel.validateStudyPlan({
    tasks: [
      { title: 'مرور زیست', date: '2026-12-17', from: '16:00', to: '17:00', catId: 4, actType: 'review' }, // duplicate
      { title: 'تست سینماتیک', topic: 'شتاب ثابت', date: '2026-12-18', from: '17:00', durationMin: 90, catName: 'فیزیک', actType: 'تست', priority: 'بالا', testCount: 30, desc: 'جزوه فصل ۱' },
      { title: 'نامعتبر تاریخ', date: '2026-02-30', from: '10:00', to: '11:00' }, // invalid calendar day
      { title: 'جمع‌بندی شیمی', date: '2026-12-22', from: '19:00', to: '20:30', catName: 'شیمی', actType: 'study', priority: 'medium' }
    ]
  }, {
    today: '2026-12-17',
    categories: CATEGORIES,
    existingTasks: existing
  });

  assert.equal(res.ok, true);
  assert.equal(res.partial, true);
  assert.equal(res.duplicateCount, 1);
  assert.equal(res.skippedInvalid.length, 1);
  assert.equal(res.tasks.length, 2);
  assert.equal(res.tasks[0].catId, 2); // mapped from 'فیزیک'
  assert.equal(res.tasks[0].to, '18:30'); // computed from 17:00 + 90m
  assert.equal(res.tasks[0].actType, 'test');
  assert.equal(res.tasks[0].priority, 'high');
  assert.equal(res.tasks[0].topic, 'شتاب ثابت');
  assert.equal(res.tasks[0].weekdayName, 'جمعه'); // 2026-12-18 is Friday
  assert.equal(res.targetStart, '2026-12-18');
  assert.equal(res.targetEnd, '2026-12-22');
});

test('INTERNAL_APP_TOOLS executor reads real host schedule, computes free slots, validates non-mutating plan preview, and rejects unknown tools', async () => {
  const hostTasks = [
    { id: 't1', title: 'کلاس ریاضی', date: '2026-12-18', from: '14:00', to: '16:00', catId: 1, actType: 'class', done: false }
  ];
  const executor = intel.createInternalAppToolExecutor({
    gateway: {
      readCategories: () => CATEGORIES,
      readScheduleRange: (s, e) => ({
        tasks: hostTasks.filter(t => t.date >= s && t.date <= e)
      }),
      readPlanningState: () => ({
        today: '2026-12-17',
        dailyGoalHours: 4,
        examGoalName: 'کنکور',
        examDate: '2027-06-25',
        tasks: hostTasks
      })
    },
    getSnapshot: () => ({
      today: '2026-12-17',
      tomorrowKey: '2026-12-18',
      dailyGoalHours: 4,
      categories: CATEGORIES,
      tasks: hostTasks,
      events: [{ d: '2026-12-17', sec: 5400, catId: 1, hour: 17 }],
      exams: [{ id: 'ex1', catId: 1, ts: 1000, percent: 72, incompleteKey: false }]
    })
  });

  const schedOut = await executor({ name: 'get_user_schedule', arguments: { range: 'date_range', startDate: '2026-12-18', endDate: '2026-12-18' } });
  assert.equal(schedOut.ok, true);
  assert.equal(schedOut.taskCount, 1);
  assert.equal(schedOut.tasks[0].title, 'کلاس ریاضی');

  const freeOut = await executor({ name: 'get_free_busy_slots', arguments: { startDate: '2026-12-18', endDate: '2026-12-18', dayStart: '08:00', dayEnd: '22:00', minFreeMinutes: 60 } });
  assert.equal(freeOut.ok, true);
  assert.equal(freeOut.days.length, 1);
  assert.ok(freeOut.days[0].freeSlots.some(s => s.from === '08:00' && s.to === '14:00'));
  assert.ok(freeOut.days[0].freeSlots.some(s => s.from === '16:00' && s.to === '22:00'));

  const settingsOut = await executor({ name: 'get_planning_settings', arguments: {} });
  assert.equal(settingsOut.ok, true);
  assert.equal(settingsOut.today, '2026-12-17');
  assert.equal(settingsOut.konkurCountdown.daysRemaining, 190);

  const previewOut = await executor({
    name: 'propose_study_plan',
    arguments: {
      planTitle: 'برنامه فردا',
      tasks: [{ title: 'تست فیزیک', date: '2026-12-18', from: '15:00', to: '17:00', catName: 'فیزیک', actType: 'test' }]
    }
  });
  assert.equal(previewOut.ok, true);
  assert.equal(previewOut.requiresUserConfirmation, true);
  assert.equal(previewOut.conflicts.length, 1); // overlaps 14:00-16:00
  assert.equal(hostTasks.length, 1); // host remains strictly untouched

  const unknownOut = await executor({ name: 'drop_all_tables', arguments: {} });
  assert.equal(unknownOut.ok, false);
  assert.equal(unknownOut.code, 'UNKNOWN_TOOL');
});


