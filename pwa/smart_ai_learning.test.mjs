import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
const smartAiCoreMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_core.js'));
const providersMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_providers.js'));
const intel = require(path.join(rootDir, 'app/src/main/assets/smart_ai_intelligence.js'));
const learning = require(path.join(rootDir, 'app/src/main/assets/smart_ai_learning.js'));

function createCore() {
  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  return smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, env: { platform: 'pwa' } });
}

function createFakeProviders(handler) {
  return {
    configs: {
      list: async () => [{ id: 'p1', label: 'Mock', preset: 'openai', model: 'mock-model', isActive: true, enabled: true, supportsJsonMode: true }]
    },
    sendChatCompletion: handler
  };
}

function createHostMock(opts = {}) {
  const cards = opts.cards ? opts.cards.slice() : [
    { id: 10, catId: 1, front: 'فرمول مشتق x^2 چیست؟', back: '2x', box: 1, source: 'user', reviewStatus: 'new' }
  ];
  const exams = opts.exams ? opts.exams.slice() : [
    { id: 'ex1', title: 'آزمون ریاضی ۱', catId: 1, count: 10, wrong: 3, blank: 1 }
  ];
  const savedExams = [];
  const statusUpdates = [];
  let nextCardId = 100;

  return {
    cards,
    exams,
    savedExams,
    statusUpdates,
    readCategories: () => [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
    readExistingCardFronts: () => cards.map(c => c.front),
    readCards: () => cards.slice(),
    readExams: () => exams.slice(),
    readRecentMistakes: () => [{ title: 'آزمون ریاضی ۱ - سوال ۳', topic: 'مشتق' }],
    getStudySummarySnippet: () => 'مطالعه ۷ روز اخیر: 6.5 ساعت، استریک: 4 روز.',
    saveApprovedFlashcards: (items) => {
      if (opts.failSaveCards) return { ok: false, error: 'DB write failed' };
      const ids = [];
      for (const item of items) {
        const id = nextCardId++;
        cards.push({ id, ...item });
        ids.push(id);
      }
      return { ok: true, ids };
    },
    updateHostCardStatus: (cardId, status) => {
      statusUpdates.push({ cardId, status });
      const c = cards.find(x => String(x.id) === String(cardId));
      if (c) c.reviewStatus = status;
      return { ok: true };
    },
    saveCompletedQuizToExamHistory: (payload) => {
      if (opts.failSaveExam) return { ok: false, error: 'Exam write failed' };
      savedExams.push(payload);
      exams.push(payload);
      return { ok: true, examId: payload.id };
    },
    toast: () => {}
  };
}

test('validateGeneratedQuiz supports all 4 question types, rejects malformed/secret items, and marks AI answers unverified', () => {
  const raw = JSON.stringify({
    questions: [
      {
        type: 'multiple_choice',
        question: 'مشتق $f(x)=x^2$ کدام است؟',
        options: ['$x$', '$2x$', '$x^2$', '$2$'],
        correctIndex: 1,
        explanation: 'با قاعده توان مشتق برابر $2x$ است.',
        topic: 'مشتق',
        difficulty: 'easy'
      },
      {
        type: 'true_false',
        question: 'هر تابع مشتق‌پذیر پیوسته است.',
        answer: 'صحیح',
        explanation: 'مشتق‌پذیری نتیجه پیوستگی را می‌دهد.',
        topic: 'مشتق',
        difficulty: 'medium'
      },
      {
        type: 'short_answer',
        question: 'واحد نیرو در SI چیست؟',
        sampleAnswer: 'نیوتن (N)',
        topic: 'دینامیک',
        difficulty: 'easy'
      },
      {
        type: 'conceptual',
        question: 'چرا قانون دوم نیوتن با جرم متغیر نیاز به فرم تکانه دارد؟',
        suggestedAnswer: 'زیرا F = dp/dt حالت عمومی‌تر است.',
        topic: 'دینامیک',
        difficulty: 'hard'
      },
      { type: 'multiple_choice', question: 'سوال ناقص', options: ['فقط یک گزینه'], correctIndex: 0 },
      { type: 'multiple_choice', question: 'کلید نامعتبر', options: ['الف', 'ب'], correctIndex: 9 },
      { type: 'short_answer', question: 'پاسخ همراه کلید sk-1234567890abcdefghijklmnop', sampleAnswer: 'x' },
      { type: 'multiple_choice', question: 'مشتق $f(x)=x^2$ کدام است؟', options: ['$x$', '$2x$'], correctIndex: 1 } // duplicate stem
    ]
  });

  const res = intel.validateGeneratedQuiz(raw, { maxQuestions: 10 });
  assert.equal(res.partial, true);
  assert.equal(res.questions.length, 4);
  assert.equal(res.duplicatesRemoved, 1);
  assert.deepEqual(res.questions.map(q => q.type), ['multiple_choice', 'true_false', 'short_answer', 'conceptual']);
  for (const q of res.questions) {
    assert.equal(q.verified, false);
    assert.equal(q.verificationStatus, 'unverified_ai_generated');
    assert.equal(q.addToExamHistory, false);
    assert.equal(q.sourceType, 'ai_practice');
  }
});

test('validateGeneratedQuiz handles completely malformed output and allows missing key only when requested', () => {
  const bad = intel.validateGeneratedQuiz('این اصلاً JSON نیست!');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'MALFORMED_RESPONSE');
  assert.equal(bad.questions.length, 0);

  const missingKeyRaw = JSON.stringify([
    { type: 'multiple_choice', question: 'سوال بدون کلید؟', options: ['الف', 'ب', 'ج', 'د'], correctIndex: null }
  ]);
  const strict = intel.validateGeneratedQuiz(missingKeyRaw, { allowMissingKey: false });
  assert.equal(strict.questions.length, 0);

  const allowed = intel.validateGeneratedQuiz(missingKeyRaw, { allowMissingKey: true });
  assert.equal(allowed.questions.length, 1);
  assert.equal(allowed.questions[0].keyMissing, true);
  assert.equal(allowed.questions[0].verificationStatus, 'missing_key');
});

test('validateGeneratedFlashcards detects duplicates within batch and against existing DB.cards fronts', () => {
  const raw = JSON.stringify({
    flashcards: [
      { front: 'فرمول مشتق x^2 چیست؟', back: '2x' }, // duplicate of existing (Arabic/Persian normalized)
      { front: 'فرمول انتگرال cos(x) چیست؟', back: 'sin(x) + C', topic: 'انتگرال' },
      { front: 'فرمول انتگرال cos(x) چیست؟', back: 'تکراری داخل بسته' }, // duplicate inside batch
      { front: '  ', back: 'خالی' }, // malformed
      { front: 'کارت جدید', back: 'پاسخ sk-secretsecretsecretsecretsecret12345' } // secret-like rejected
    ]
  });

  const res = intel.validateGeneratedFlashcards(raw, { existingFronts: ['فرمول مشتق x^2 چيست؟'] });
  assert.equal(res.cards.length, 1);
  assert.equal(res.duplicatesRemoved, 2);
  assert.equal(res.cards[0].front, 'فرمول انتگرال cos(x) چیست؟');
  assert.equal(res.cards[0].verified, false);
  assert.equal(res.cards[0].verificationStatus, 'unverified_ai_generated');
});

test('scoreQuizAttempt separates verified vs unverified vs manual_review vs missing_key and gates topic breakdown', () => {
  const quizNoTopics = {
    questions: [
      { id: 'q1', type: 'multiple_choice', question: 'Q1', options: ['a', 'b'], suggestedCorrectIndex: 1, verified: true, verificationStatus: 'verified_external_key' },
      { id: 'q2', type: 'multiple_choice', question: 'Q2', options: ['a', 'b'], suggestedCorrectIndex: 0, verified: false, verificationStatus: 'unverified_ai_generated' },
      { id: 'q3', type: 'multiple_choice', question: 'Q3', options: ['a', 'b'], suggestedCorrectIndex: null, keyMissing: true, verified: false, verificationStatus: 'missing_key' },
      { id: 'q4', type: 'short_answer', question: 'Q4', options: [], suggestedAnswer: 'sample', verified: false, verificationStatus: 'unverified_ai_generated' },
      { id: 'q5', type: 'true_false', question: 'Q5', options: ['صحیح', 'غلط'], suggestedCorrectIndex: 0, verified: false, verificationStatus: 'unverified_ai_generated' }
    ]
  };
  const answers = {
    q1: { selectedIndex: 1, timeSec: 12 }, // verified correct
    q2: { selectedIndex: 1, timeSec: 15 }, // unverified mismatch
    q3: { selectedIndex: 0, timeSec: 8 },  // missing key
    q4: { text: 'پاسخ کاربر', timeSec: 20 } // manual review
    // q5 unanswered
  };
  const scored = intel.scoreQuizAttempt(quizNoTopics, answers, { elapsedSec: 60 });
  assert.equal(scored.totalQuestions, 5);
  assert.equal(scored.answeredCount, 4);
  assert.equal(scored.unansweredCount, 1);
  assert.equal(scored.verifiedCorrectCount, 1);
  assert.equal(scored.verifiedIncorrectCount, 0);
  assert.equal(scored.unverifiedMismatchCount, 1);
  assert.equal(scored.manualReviewCount, 1);
  assert.equal(scored.missingKeyCount, 1);
  assert.equal(scored.verifiedPercent, 100);
  assert.equal(scored.unverifiedPracticePercent, 0);
  assert.equal(scored.topicBreakdownAvailable, false);
  assert.equal(scored.byTopic.length, 0);
  assert.equal(scored.elapsedSec, 60);
  assert.equal(scored.hasVerifiedOfficialScore, false);
  assert.equal(scored.recommendedReviewQuestions.length, 3); // q2 mismatch, q4 manual_review, q5 unanswered

  const quizWithTopics = {
    questions: [
      { id: 't1', type: 'multiple_choice', question: 'T1', topic: 'مشتق', options: ['a', 'b'], suggestedCorrectIndex: 0, verified: false, verificationStatus: 'unverified_ai_generated' },
      { id: 't2', type: 'multiple_choice', question: 'T2', topic: 'حد', options: ['a', 'b'], suggestedCorrectIndex: 1, verified: false, verificationStatus: 'unverified_ai_generated' }
    ]
  };
  const scoredTopics = intel.scoreQuizAttempt(quizWithTopics, { t1: { selectedIndex: 0, timeSec: 5 }, t2: { selectedIndex: 0, timeSec: 5 } });
  assert.equal(scoredTopics.topicBreakdownAvailable, true);
  assert.equal(scoredTopics.byTopic.length, 2);
});

test('Full quiz lifecycle: generate, preview edit/reorder/remove, take, persist, background pause, restore, finish guard, and explicit save to DB.exams', async () => {
  let fakeNow = 100000;
  const aiCore = createCore();
  const host = createHostMock();
  const providers = createFakeProviders(async (req) => {
    assert.ok(req.messages[1].content.includes('ریاضی'));
    return {
      ok: true,
      text: JSON.stringify([
        { type: 'multiple_choice', question: 'سوال اول', options: ['الف', 'ب', 'ج', 'د'], correctIndex: 1, explanation: 'توضیح ۱', topic: 'مشتق' },
        { type: 'true_false', question: 'سوال دوم', correctIndex: 0, explanation: 'توضیح ۲', topic: 'پیوستگی' },
        { type: 'short_answer', question: 'سوال سوم', sampleAnswer: 'پاسخ نمونه' }
      ])
    };
  });

  const ctrl = learning.createLearningController({
    aiCore,
    providers,
    intelligence: intel,
    hostDeps: host,
    now: () => fakeNow,
    setInterval: null,
    clearInterval: null
  });
  await ctrl.init();

  // Generate quiz (never silently added to DB.exams)
  ctrl.updateQuizForm({ catId: 1, subject: 'ریاضی', topic: 'مشتق', count: 3, questionTypes: ['multiple_choice', 'true_false', 'short_answer'], useTimer: true });
  const gen = await ctrl.generateQuiz();
  assert.equal(gen.ok, true);
  assert.equal(ctrl.state.subView, 'quiz_preview');
  assert.equal(ctrl.state.quizDraft.questions.length, 3);
  assert.equal(host.savedExams.length, 0);

  // Edit, reorder, remove in preview
  assert.equal(ctrl.updateDraftQuestion(0, { question: 'سوال اول ویرایش‌شده' }), true);
  assert.equal(ctrl.moveDraftQuestion(1, -1), true);
  assert.equal(ctrl.state.quizDraft.questions[0].type, 'true_false');
  assert.equal(ctrl.removeDraftQuestion(2), true);
  assert.equal(ctrl.state.quizDraft.questions.length, 2);

  // Start quiz
  const started = ctrl.startQuizFromDraft();
  assert.equal(started.ok, true);
  assert.equal(ctrl.state.subView, 'quiz_take');

  const q0 = ctrl.state.activeQuiz.questions[0];
  const q1 = ctrl.state.activeQuiz.questions[1];

  // Answer q0, flag it, advance time
  fakeNow += 10000;
  ctrl.selectAnswer(q0.id, 0);
  ctrl.toggleFlagQuestion(q0.id);
  assert.equal(ctrl.state.activeQuiz.answers[q0.id].selectedIndex, 0);
  assert.equal(ctrl.state.activeQuiz.answers[q0.id].flagged, true);
  assert.equal(ctrl.state.activeQuiz.elapsedSec, 10);

  // Simulate background pause — elapsed time during background MUST NOT count
  ctrl.onAppHidden();
  fakeNow += 60000;
  ctrl.onAppResume();
  assert.equal(ctrl.state.activeQuiz.elapsedSec, 10);

  // Navigate to q1, answer after 5 seconds
  ctrl.goToQuestion(1);
  fakeNow += 5000;
  ctrl.selectAnswer(q1.id, 1);
  assert.equal(ctrl.state.activeQuiz.elapsedSec, 15);

  // Simulate app restart — restore persisted activeQuiz and answers
  const ctrl2 = learning.createLearningController({
    aiCore,
    providers,
    intelligence: intel,
    hostDeps: host,
    now: () => fakeNow,
    setInterval: null,
    clearInterval: null
  });
  const init2 = await ctrl2.init();
  assert.equal(init2.restoredActiveQuiz, true);
  assert.equal(ctrl2.state.activeQuiz.answers[q0.id].selectedIndex, 0);
  assert.equal(ctrl2.state.activeQuiz.answers[q1.id].selectedIndex, 1);
  assert.equal(ctrl2.state.activeQuiz.elapsedSec, 15);

  // Finishing without confirmation requires confirm
  assert.equal(ctrl2.finishQuiz(false).code, 'CONFIRMATION_REQUIRED');
  const fin1 = ctrl2.finishQuiz(true);
  assert.equal(fin1.ok, true);
  assert.equal(ctrl2.state.subView, 'quiz_results');
  assert.equal(fin1.results.answeredCount, 2);
  assert.equal(fin1.results.unverifiedMatchCount, 2);

  // Duplicate finish guard
  const fin2 = ctrl2.finishQuiz(true);
  assert.equal(fin2.ok, false);
  assert.equal(fin2.code, 'NO_ACTIVE_QUIZ');

  // Explicit save to DB.exams requires confirmation & stamps ai_practice + excludeFromOfficialStats
  assert.equal(ctrl2.saveResultsToExamHistory(false).code, 'CONFIRMATION_REQUIRED');
  assert.equal(host.savedExams.length, 0);
  const saveEx = ctrl2.saveResultsToExamHistory(true);
  assert.equal(saveEx.ok, true);
  assert.equal(host.savedExams.length, 1);
  assert.equal(host.savedExams[0].sourceType, 'ai_practice');
  assert.equal(host.savedExams[0].aiGenerated, true);
  assert.equal(host.savedExams[0].excludeFromOfficialStats, true);
  assert.equal(host.savedExams[0].percent, null);
  assert.equal(ctrl2.saveResultsToExamHistory(true).code, 'ALREADY_SAVED');
});

test('Provider failure preserves existing active quiz and answers', async () => {
  const aiCore = createCore();
  const host = createHostMock();
  let shouldFail = false;
  const providers = createFakeProviders(async () => {
    if (shouldFail) return { ok: false, error: { code: 'NETWORK', message: 'ارتباط قطع شد' } };
    return {
      ok: true,
      text: JSON.stringify([{ type: 'multiple_choice', question: 'سوال امن', options: ['الف', 'ب'], correctIndex: 0 }])
    };
  });

  const ctrl = learning.createLearningController({ aiCore, providers, intelligence: intel, hostDeps: host });
  await ctrl.init();
  await ctrl.generateQuiz();
  ctrl.startQuizFromDraft();
  const qid = ctrl.state.activeQuiz.questions[0].id;
  ctrl.selectAnswer(qid, 1);

  shouldFail = true;
  const failRes = await ctrl.generateQuiz();
  assert.equal(failRes.ok, false);
  assert.ok(ctrl.state.activeQuiz);
  assert.equal(ctrl.state.activeQuiz.answers[qid].selectedIndex, 1);
  ctrl.stopTicker();
});

test('Flashcard generator: dedupe, preview edit/reorder/remove, explicit confirm save, flip study, status persistence', async () => {
  const aiCore = createCore();
  const host = createHostMock();
  const providers = createFakeProviders(async () => ({
    ok: true,
    text: JSON.stringify({
      flashcards: [
        { front: 'فرمول مشتق x^2 چیست؟', back: '2x' }, // duplicate existing
        { front: 'مشتق sin(x) چیست؟', back: 'cos(x)', topic: 'مثلثات' },
        { front: 'مشتق cos(x) چیست؟', back: '-sin(x)', topic: 'مثلثات' }
      ]
    })
  }));

  const ctrl = learning.createLearningController({ aiCore, providers, intelligence: intel, hostDeps: host });
  await ctrl.init();
  ctrl.updateCardForm({ catId: 1, subject: 'ریاضی', topic: 'مثلثات', count: 3, sourceMode: 'mistakes' });
  const gen = await ctrl.generateFlashcards();
  assert.equal(gen.ok, true);
  assert.equal(ctrl.state.cardDraft.cards.length, 2);
  assert.equal(ctrl.state.cardDraft.duplicatesRemoved, 1);
  // Not saved before user confirms
  assert.equal(host.cards.length, 1);
  assert.equal(ctrl.approveAndSaveCards(false).code, 'CONFIRMATION_REQUIRED');

  // Edit & reorder
  assert.equal(ctrl.updateDraftCard(0, { back: 'cos(x) در رادیان' }), true);
  assert.equal(ctrl.moveDraftCard(1, -1), true);
  assert.equal(ctrl.state.cardDraft.cards[0].front, 'مشتق cos(x) چیست؟');

  // Confirm save to DB.cards
  const saveRes = ctrl.approveAndSaveCards(true);
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.savedCount, 2);
  assert.equal(host.cards.length, 3);

  // Study mode flip & mark difficult/known
  ctrl.setCardFilter('ai_generated');
  ctrl.setSubView('cards_study');
  assert.equal(ctrl.state.studyQueue.length, 2);
  assert.equal(ctrl.state.studyFlipped, false);
  ctrl.flipStudyCard();
  assert.equal(ctrl.state.studyFlipped, true);
  const firstId = ctrl.state.studyQueue[0].id;
  ctrl.markCardStatus(firstId, 'difficult');
  assert.equal(ctrl.state.cardReviewMeta[String(firstId)].status, 'difficult');
  assert.equal(host.statusUpdates[0].status, 'difficult');

  ctrl.setCardFilter('difficult');
  assert.equal(ctrl.getFilteredCards().length, 1);
});

test('renderSafeMathText isolates LTR math safely and escapes all XSS payloads', () => {
  const html = learning.renderSafeMathText('معادله $E = mc^2$ و بلوک $$\\frac{a}{b}$$ <script>alert(1)</script> <img src=x onerror=alert(2)>');
  assert.ok(html.includes('<span class="sal-math" dir="ltr">E = mc^2</span>'));
  assert.ok(html.includes('<div class="sal-math-block" dir="ltr">\\frac{a}{b}</div>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img '));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('Teacher quick actions prefill minimal snippet without dumping full DB', async () => {
  const aiCore = createCore();
  const host = createHostMock();
  const ctrl = learning.createLearningController({ aiCore, providers: createFakeProviders(async () => ({ ok: true, text: '[]' })), intelligence: intel, hostDeps: host });
  await ctrl.init();

  const qAct = ctrl.startFromTeacherAction('short_quiz', 'مشتق زنجیره‌ای\nتوضیح مختصر');
  assert.equal(qAct.ok, true);
  assert.equal(ctrl.state.subView, 'quiz_setup');
  assert.equal(ctrl.state.quizForm.count, 3);
  assert.equal(ctrl.state.quizForm.topic, 'مشتق زنجیره‌ای');

  const cAct = ctrl.startFromTeacherAction('to_flashcards', 'قانون اول نیوتن: جسم در حالت سکون یا حرکت یکنواخت می‌ماند.');
  assert.equal(cAct.ok, true);
  assert.equal(ctrl.state.subView, 'cards_setup');
  assert.equal(ctrl.state.cardForm.sourceMode, 'snippet');
  assert.ok(ctrl.state.cardForm.sourceSnippet.includes('نیوتن'));
});

test('Cross-platform wiring, official stats exclusion guard, and PWA parity checks', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const uiJs = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/smart_ai_ui.js'), 'utf8');
  const learningJs = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/smart_ai_learning.js'), 'utf8');
  const pwaSw = fs.readFileSync(path.join(rootDir, 'pwa/sw.js'), 'utf8');
  const syncScript = fs.readFileSync(path.join(rootDir, 'scripts/sync-pwa.mjs'), 'utf8');

  assert.ok(indexHtml.includes('<script src="smart_ai_learning.js"></script>'));
  assert.ok(indexHtml.includes("!ex.excludeFromOfficialStats && ex.sourceType !== 'ai_practice'"));
  assert.ok(indexHtml.includes('saveApprovedFlashcards'));
  assert.ok(indexHtml.includes('saveCompletedQuizToExamHistory'));

  assert.ok(uiJs.includes("data-sai-action=\"nav-learning\""));
  assert.ok(uiJs.includes("data-sai-teacher=\"short_quiz\""));
  assert.ok(uiJs.includes("data-sai-teacher=\"to_flashcards\""));
  assert.ok(uiJs.includes('applyMathToEscapedText'));

  assert.ok(pwaSw.includes("'./smart_ai_learning.js'"));
  assert.ok(syncScript.includes('smart_ai_learning.js'));

  // Security hygiene checks
  assert.ok(!/\beval\s*\(/.test(learningJs));
  assert.ok(!/\bnew\s+Function\b/.test(learningJs));
  assert.ok(!/\bonclick\s*=/i.test(learningJs));
  assert.ok(learningJs.includes('var(--accent-text,#fff)'));
  assert.doesNotMatch(learningJs, /color:#fff/);
});

test('Phase 3D: real SMART_AI_PROVIDERS activeId, rawText/assistantText, string errors, debounced typing, onTick, and corrupt recovery', async () => {
  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  const aiCore = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, env: { platform: 'pwa' } });

  const requestedUrls = [];
  let returnErrorNext = false;
  const fakeFetch = async (url, opts) => {
    requestedUrls.push(String(url));
    if (returnErrorNext) {
      return {
        ok: false,
        status: 429,
        headers: { get: () => '' },
        text: async () => JSON.stringify({ error: { message: 'محدودیت نرخ درخواست موقت' } })
      };
    }
    const payload = {
      choices: [{
        message: {
          content: JSON.stringify({
            questions: [
              { type: 'multiple_choice', question: 'سوال واقعی از سرویس فعال؟', options: ['بله', 'خیر'], correctIndex: 0, explanation: 'توضیح', topic: 'الکترومغناطیس' }
            ]
          })
        }
      }]
    };
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => k && k.toLowerCase() === 'content-type' ? 'application/json' : '' },
      text: async () => JSON.stringify(payload)
    };
  };

  const providers = providersMod.createProviderEngine({ aiCore, fetchFn: fakeFetch });
  await providers.configs.save({ id: 'openai', preset: 'openai', model: 'gpt-4o-mini', enabled: true });
  await providers.configs.save({ id: 'groq', preset: 'groq', model: 'llama-3.3-70b-versatile', enabled: true });
  await providers.keys.set('openai', 'sk-openai-fake-key-999999');
  await providers.keys.set('groq', 'gsk_fake_groq_key_1234567890');
  await providers.configs.setActive('groq');

  let fakeNow = 50000;
  let tickCount = 0;
  let changeCount = 0;
  let intervalFn = null;
  let timeoutFn = null;
  const host = createHostMock();

  const ctrl = learning.createLearningController({
    aiCore,
    providers,
    intelligence: intel,
    hostDeps: host,
    now: () => fakeNow,
    setInterval: (fn) => { intervalFn = fn; return 77; },
    clearInterval: () => { intervalFn = null; },
    setTimeout: (fn) => { timeoutFn = fn; return 88; },
    clearTimeout: () => { timeoutFn = null; },
    onTick: () => { tickCount++; },
    onChange: () => { changeCount++; }
  });
  await ctrl.init();

  // Real provider integration respects configs.getActiveId() === 'groq' and reads rawText/assistantText
  ctrl.updateQuizForm({ catId: 2, subject: 'فیزیک', topic: 'مغناطیس', count: 1, useTimer: true, questionTypes: ['multiple_choice', 'short_answer'] });
  const gen = await ctrl.generateQuiz();
  assert.equal(gen.ok, true);
  assert.ok(requestedUrls[0].includes('api.groq.com'), `Expected groq endpoint, got ${requestedUrls[0]}`);
  assert.equal(ctrl.state.quizDraft.questions.length, 1);

  // String error returned by real providers.sendChatCompletion is surfaced in Persian UI state
  returnErrorNext = true;
  const failGen = await ctrl.generateQuiz();
  assert.equal(failGen.ok, false);
  assert.ok(ctrl.state.errorMsg.length > 0);
  assert.notEqual(ctrl.state.errorMsg, 'خطا در تولید کوییز. پاسخ‌های قبلی شما حفظ شده‌اند.');

  // Timer tick triggers lightweight onTick without full onChange repaint
  ctrl.startQuizFromDraft();
  const changesBeforeTick = changeCount;
  fakeNow += 3000;
  assert.ok(typeof intervalFn === 'function');
  intervalFn();
  assert.equal(tickCount, 1);
  assert.equal(changeCount, changesBeforeTick);
  assert.equal(ctrl.state.activeQuiz.elapsedSec, 3);

  // Debounced setTextAnswer does not emit or immediately write until flushed / backgrounded
  const qid = ctrl.state.activeQuiz.questions[0].id;
  ctrl.setTextAnswer(qid, 'پاسخ موقت تشریحی');
  assert.ok(typeof timeoutFn === 'function');
  ctrl.onAppHidden(); // must flush debounced text immediately
  assert.equal(timeoutFn, null);
  const storedActive = await aiCore.preferences.get(learning.PREF_KEYS.ACTIVE_QUIZ);
  assert.equal(JSON.parse(storedActive.valueJson).answers[qid].text, 'پاسخ موقت تشریحی');
  ctrl.stopTicker();

  // Corrupt saved quiz + oversize cardReviewMeta sanitization on init()
  await aiCore.preferences.set(learning.PREF_KEYS.ACTIVE_QUIZ, { questions: [null, {}, { question: '   ' }], finalized: false });
  const hugeMeta = {};
  for (let i = 0; i < 520; i++) hugeMeta['c_' + i] = { status: 'known', lastReviewedAt: i + 1 };
  await aiCore.preferences.set(learning.PREF_KEYS.CARD_REVIEW_META, hugeMeta);

  const ctrlRecovered = learning.createLearningController({ aiCore, providers, intelligence: intel, hostDeps: host });
  const recInit = await ctrlRecovered.init();
  assert.equal(recInit.restoredActiveQuiz, false);
  assert.equal(ctrlRecovered.state.activeQuiz, null);
  assert.equal(Object.keys(ctrlRecovered.state.cardReviewMeta).length, 500);
});

test('Phase 3D: host DB.exams official stats exclude saved ai_practice quizzes and updateHostCardStatus updates Leitner nextTs', () => {
  const html = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIdx = appScript.lastIndexOf('})();');
  appScript = appScript.slice(0, lastIdx) +
    `\nwindow.__STS_TEST_API = { DB, UI, calcGamification, weekSummary, catStats, renderStatsTab, renderCategoryDetailView, isOfficialExamRecord, isExamRecordScored, dateKey, SMART_AI_UI_DEPS_HOLDER: null };\n` +
    appScript.slice(lastIdx);

  const storageMap = new Map();
  let capturedUiDeps = null;
  const makeEl = (id) => ({
    id, innerHTML: '', textContent: '', value: '', style: { display: '' }, attributes: {}, children: [], dataset: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] !== undefined ? this.attributes[k] : null; },
    classList: { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } },
    appendChild(c) { this.children.push(c); return c; },
    focus() {}, setSelectionRange() {}, remove() {}
  });
  const els = new Map([
    'styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody',
    'drawerBg', 'drawer', 'toastHost', 'themePreviewHost', 'themeFullscreenHost', 'topLivePill', 'topLiveDot', 'topLiveText', 'moreBadge'
  ].map(id => [id, makeEl(id)]));
  const metaTheme = makeEl('meta-theme-color');
  const timers = [];
  const sandbox = {
    console, Math, Date, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, crypto: webcrypto,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    navigator: { vibrate: () => {} },
    location: { protocol: 'https:', hostname: 'localhost' },
    fetch: () => Promise.resolve({ ok: false, status: 503, text: async () => '' }),
    scrollY: 0, innerWidth: 400, innerHeight: 820, scrollTo: () => {}, addEventListener: () => {},
    requestAnimationFrame: (cb) => { if (cb) cb(); },
    SMART_AI_UI: { init(deps) { capturedUiDeps = deps; } },
    localStorage: {
      getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    },
    document: {
      title: 'PAG Smart Sheet', hidden: false, activeElement: null,
      documentElement: { style: { setProperty() {} } },
      body: { className: 'theme-midnight', classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, appendChild() {} },
      head: { appendChild() {} },
      createElement: t => makeEl('dyn-' + t),
      querySelector: sel => sel === 'meta[name="theme-color"]' ? metaTheme : (sel && sel.startsWith('#') ? (els.get(sel.slice(1)) || null) : null),
      querySelectorAll: () => [], addEventListener: () => {}
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(appScript, sandbox, { filename: 'app/src/main/assets/index.html' });
  while (timers.length) timers.shift()();

  const api = sandbox.__STS_TEST_API;
  const nowTs = Date.now();
  api.DB.categories = [{ id: 1, name: 'فیزیک', color: '#38bdf8' }];
  api.DB.exams = [
    { id: 'ex_off_1', ts: nowTs, catId: 1, title: 'آزمون رسمی ۱', count: 10, correct: 8, wrong: 2, blank: 0, percent: 80, rawPercent: 80, incompleteKey: false, hardMarks: [] }
  ];
  api.DB.cards = [
    { id: 'card_1', catId: 1, front: 'Q', back: 'A', box: 0, nextTs: nowTs - 1000, reviewStatus: 'new' }
  ];

  // Explicitly save an AI practice quiz to host DB.exams
  const saveAiRes = capturedUiDeps.saveCompletedQuizToExamHistory({
    id: 'ai_q1',
    title: '[تمرین AI] فیزیک',
    catId: 1,
    ts: nowTs,
    count: 5,
    correct: 0,
    wrong: 5,
    blank: 0,
    incompleteKey: true,
    percent: null,
    excludeFromOfficialStats: true,
    sourceType: 'ai_practice'
  });
  assert.equal(saveAiRes.ok, true);
  assert.equal(api.DB.exams.length, 2);

  // Official stats MUST remain strictly 1 exam @ 80%
  assert.equal(api.calcGamification().examCount, 1);
  const ws = api.weekSummary(0, nowTs);
  assert.equal(ws.exams.length, 1);
  assert.equal(ws.avgPct, 80);

  const cs = api.catStats(1);
  assert.equal(cs.list.length, 2);
  assert.equal(cs.count, 1);
  assert.equal(cs.weekCount, 1);
  assert.equal(cs.todayCount, 1);
  assert.equal(cs.avg, 80);

  // Stats tab HTML must reflect 8 صحیح (official only), not 8+0; intelligence input sees only 1 official exam
  const statsHtml = api.renderStatsTab();
  assert.ok(statsHtml.includes('صحیح <b>۸</b> • غلط <b>۲</b>'));
  const intelIn = capturedUiDeps.getIntelligenceInput();
  assert.equal(intelIn.exams.length, 1);
  assert.equal(intelIn.exams[0].id, 'ex_off_1');

  // Category detail renders AI badge instead of 0% for ai_practice history item
  api.UI.catId = 1;
  api.UI.catTab = 'hist';
  const catHtml = api.renderCategoryDetailView();
  assert.ok(catHtml.includes('تمرین هوشمند AI'));
  assert.ok(catHtml.includes('>AI<'));

  // Host Leitner status update MUST bump nextTs into the future and increment fcDone
  const updRes = capturedUiDeps.updateHostCardStatus('card_1', 'known');
  assert.equal(updRes.ok, true);
  assert.equal(api.DB.cards[0].box, 1);
  assert.ok(api.DB.cards[0].nextTs > Date.now() + 86400000);
  assert.equal(api.DB.meta.fcDone, 1);
});
