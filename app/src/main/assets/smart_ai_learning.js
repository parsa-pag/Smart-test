/**
 * PAG Smart Sheet — Smart AI Assistant Phase 3C
 * Interactive AI Learning Module:
 *  - Quiz Generator, Preview/Edit/Reorder, Interactive Taking, Safe Resume, Timer & Results
 *  - Flashcard Generator, Preview/Edit/Reorder/Dedupe, Browse & Flip-Card Study UI
 *  - Safe Math Notation Renderer (HTML-escaped + LTR isolated)
 *
 * Works across Android WebView, Electron Desktop, and PWA via SMART_AI preferences storage
 * and explicit, user-confirmed host callbacks for DB.cards and DB.exams.
 */
(function (global) {
  'use strict';

  var PREF_ACTIVE_QUIZ = 'ai_active_quiz_v1';
  var PREF_QUIZ_HISTORY = 'ai_quiz_history_v1';
  var PREF_CARD_REVIEW_META = 'ai_card_review_meta_v1';
  var STYLE_ID = 'salStylesV1';
  var MAX_QUIZ_HISTORY = 30;

  var QUESTION_TYPE_LABELS = {
    multiple_choice: 'چهارگزینه‌ای',
    true_false: 'صحیح / غلط',
    short_answer: 'کوتاه‌پاسخ',
    conceptual: 'مفهومی / تشریحی'
  };

  var DIFFICULTY_LABELS = {
    easy: 'آسان',
    medium: 'متوسط',
    hard: 'دشوار'
  };

  var CARD_STATUS_LABELS = {
    new: 'جدید',
    known: 'بلدم',
    difficult: 'دشوار',
    needs_review: 'نیاز به مرور'
  };

  var LEARNING_CSS = [
    '.sal-shell{display:flex;flex-direction:column;gap:12px;width:100%;min-width:0;direction:rtl;color:var(--text);padding-bottom:16px;}',
    '.sal-mode-tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:var(--surface-2);border:1px solid var(--border-soft);border-radius:var(--radius-sm-eff,12px);padding:4px;}',
    '.sal-mode-btn{min-height:44px;border:0;border-radius:calc(var(--radius-sm-eff,12px) - 3px);background:transparent;color:var(--text-2);font-family:inherit;font-size:13px;font-weight:800;cursor:pointer;transition:background .15s,color .15s;}',
    '.sal-mode-btn.active{background:var(--surface-elevated,var(--surface));color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.08);}',
    '.sal-card{background:var(--surface);border:1px solid var(--border-soft);border-radius:var(--radius-md-eff,16px);padding:14px;display:flex;flex-direction:column;gap:10px;min-width:0;}',
    '.sal-subcard{background:var(--surface-2);border:1px solid var(--border-soft);border-radius:var(--radius-sm-eff,12px);padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0;}',
    '.sal-banner{padding:10px 12px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface-2);font-size:12.5px;line-height:1.7;}',
    '.sal-banner.ok{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sal-banner.warn{background:var(--warn-soft);color:var(--warn-text);border-color:transparent;}',
    '.sal-banner.bad{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sal-grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;}',
    '.sal-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.sal-between{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
    '.sal-field{display:flex;flex-direction:column;gap:5px;min-width:0;}',
    '.sal-label{font-size:12px;font-weight:800;color:var(--text-2);}',
    '.sal-input,.sal-select,.sal-textarea{width:100%;min-height:44px;padding:8px 11px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface-input,var(--bg-solid,var(--surface)));color:var(--text);font-family:inherit;font-size:13px;box-sizing:border-box;}',
    '.sal-textarea{min-height:84px;resize:vertical;line-height:1.65;}',
    '.sal-check{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.6;cursor:pointer;padding:4px 0;min-height:44px;align-items:center;}',
    '.sal-check input{width:18px;height:18px;accent-color:var(--accent);flex-shrink:0;}',
    '.sal-btn{min-height:44px;padding:0 14px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface);color:var(--text);font-family:inherit;font-size:12.5px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background .15s,border-color .15s,opacity .15s;}',
    '.sal-btn:disabled{opacity:.5;cursor:not-allowed;}',
    '.sal-btn-primary{background:var(--accent);color:var(--accent-text,#fff);border-color:transparent;}',
    '.sal-btn-ok{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sal-btn-warn{background:var(--warn-soft);color:var(--warn-text);border-color:transparent;}',
    '.sal-btn-bad{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sal-btn-soft{background:var(--surface-2);border-color:var(--border-soft);}',
    '.sal-btn-sm{min-height:40px;padding:0 10px;font-size:12px;}',
    '.sal-badge{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:800;background:var(--surface-2);color:var(--text-2);border:1px solid var(--border-soft);}',
    '.sal-badge.unverified{background:var(--warn-soft);color:var(--warn-text);border-color:transparent;}',
    '.sal-badge.verified{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sal-badge.bad{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sal-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
    '.sal-chip{min-height:40px;padding:0 12px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--text-2);font-family:inherit;font-size:12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:5px;}',
    '.sal-chip.active{background:var(--accent-soft);color:var(--text);border-color:var(--accent);}',
    '.sal-muted{color:var(--text-3);font-size:11.5px;line-height:1.6;}',
    '.sal-nav-strip{display:flex;gap:6px;overflow-x:auto;padding:4px 0 6px;-webkit-overflow-scrolling:touch;}',
    '.sal-nav-dot{min-width:44px;height:44px;padding:0 8px;border-radius:10px;border:1px solid var(--border);background:var(--surface);color:var(--text-2);font-family:inherit;font-size:12.5px;font-weight:800;cursor:pointer;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;gap:2px;}',
    '.sal-nav-dot.current{border-color:var(--accent);background:var(--accent-soft);color:var(--text);}',
    '.sal-nav-dot.answered{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sal-nav-dot.flagged{box-shadow:inset 0 -3px 0 var(--warn);}',
    '.sal-progress{height:8px;width:100%;border-radius:999px;background:var(--surface-2);overflow:hidden;}',
    '.sal-progress > span{display:block;height:100%;background:var(--accent);transition:width .2s;}',
    '.sal-opt{width:100%;text-align:right;min-height:48px;padding:10px 12px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface);color:var(--text);font-family:inherit;font-size:13.5px;line-height:1.65;cursor:pointer;display:flex;align-items:flex-start;gap:10px;}',
    '.sal-opt.selected{border-color:var(--accent);background:var(--accent-soft);font-weight:700;}',
    '.sal-opt-key{min-width:26px;height:26px;border-radius:8px;background:var(--surface-2);display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;flex-shrink:0;}',
    '.sal-opt.selected .sal-opt-key{background:var(--accent);color:var(--accent-text,#fff);}',
    '.sal-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;}',
    '.sal-stat{background:var(--surface-2);border:1px solid var(--border-soft);border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:3px;text-align:center;}',
    '.sal-stat b{font-size:18px;font-weight:900;color:var(--text);}',
    '.sal-stat span{font-size:11.5px;color:var(--text-2);}',
    '.sal-flashcard{min-height:200px;padding:20px 16px;border-radius:var(--radius-lg-eff,18px);border:1.5px solid var(--border);background:var(--surface-2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;cursor:pointer;transition:background .18s,border-color .18s;user-select:text;}',
    '.sal-flashcard.flipped{background:var(--accent-soft);border-color:var(--accent);}',
    '.sal-flashcard-text{font-size:16px;line-height:1.85;font-weight:700;word-break:break-word;overflow-wrap:anywhere;width:100%;}',
    '.sal-math{display:inline-block;padding:1px 6px;margin:0 2px;border-radius:6px;background:var(--surface-2);border:1px solid var(--border-soft);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.94em;direction:ltr;unicode-bidi:isolate;}',
    '.sal-math-block{display:block;margin:8px 0;padding:10px 12px;border-radius:10px;background:var(--surface-2);border:1px solid var(--border);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;line-height:1.65;overflow-x:auto;direction:ltr;unicode-bidi:isolate;text-align:left;}',
    '@media (prefers-reduced-motion:reduce){.sal-mode-btn,.sal-btn,.sal-progress > span,.sal-flashcard{transition:none !important;}}'
  ].join('\n');

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Renders already-escaped inline text with safe LTR isolation for $$...$$ and $...$ math expressions.
   */
  function applyMathToEscapedText(escaped) {
    var blocks = [];
    var out = String(escaped == null ? '' : escaped).replace(/\$\$([\s\S]+?)\$\$/g, function (_, expr) {
      var trimmed = String(expr || '').trim();
      if (!trimmed) return '';
      var idx = blocks.length;
      blocks.push('<div class="sal-math-block" dir="ltr">' + trimmed + '</div>');
      return '\u0000MB' + idx + '\u0000';
    });
    out = out.replace(/\$(?!\s)([^\$\n]+?)(?<!\s)\$/g, function (_, expr) {
      var trimmed = String(expr || '').trim();
      if (!trimmed) return '';
      return '<span class="sal-math" dir="ltr">' + trimmed + '</span>';
    });
    out = out.replace(/\u0000MB(\d+)\u0000/g, function (_, idx) {
      return blocks[Number(idx)] || '';
    });
    return out;
  }

  /**
   * Escapes ALL HTML first, then safely isolates $$...$$ blocks and $...$ inline math as LTR.
   * Safe for rendering untrusted AI output inside RTL Persian UI.
   */
  function renderSafeMathText(rawText) {
    var s = String(rawText == null ? '' : rawText).replace(/\r\n?/g, '\n');
    if (!s) return '';
    return applyMathToEscapedText(escapeHtml(s)).replace(/\n/g, '<br>');
  }

  function toFaDigits(v) {
    var map = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    return String(v == null ? '' : v).replace(/\d/g, function (d) { return map[Number(d)]; });
  }

  function formatDurationSec(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return toFaDigits((m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r);
  }

  function makeId(prefix) {
    return String(prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function cloneJson(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return obj; }
  }

  function normalizeTextFallback(s) {
    return String(s == null ? '' : s)
      .replace(/[\u200C\u200B\uFEFF]/g, '')
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .toLowerCase()
      .replace(/[.,،؛:;!?؟"'«»()\[\]{}\-–—_\/\\]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeKey(intelligence, s) {
    if (intelligence && typeof intelligence.normalizeMatchText === 'function') {
      return intelligence.normalizeMatchText(s);
    }
    return normalizeTextFallback(s);
  }

  function ensureStylesInjected() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = LEARNING_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  /**
   * Pure controller for AI Quizzes and AI Flashcards.
   * Testable in Node without DOM.
   */
  function createLearningController(options) {
    var opts = options || {};
    var aiCore = opts.aiCore || null;
    var providers = opts.providers || null;
    var intelligence = opts.intelligence || null;
    var hostDeps = opts.hostDeps || {};
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};
    var onTick = typeof opts.onTick === 'function' ? opts.onTick : null;
    var nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var setIntervalFn = typeof opts.setInterval === 'function' ? opts.setInterval : (typeof setInterval === 'function' ? setInterval : null);
    var clearIntervalFn = typeof opts.clearInterval === 'function' ? opts.clearInterval : (typeof clearInterval === 'function' ? clearInterval : null);
    var setTimeoutFn = typeof opts.setTimeout === 'function' ? opts.setTimeout : (typeof setTimeout === 'function' ? setTimeout : null);
    var clearTimeoutFn = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : (typeof clearTimeout === 'function' ? clearTimeout : null);

    var tickerId = null;
    var persistDebounceId = null;
    var dirtyTextPersist = false;

    var state = {
      initialized: false,
      mode: 'quiz', // 'quiz' | 'cards'
      subView: 'quiz_setup', // quiz_setup|quiz_preview|quiz_take|quiz_results|cards_setup|cards_preview|cards_browse|cards_study
      busy: false,
      busyKind: '',
      errorMsg: '',
      noticeMsg: '',
      quizForm: {
        subject: '',
        catId: 0,
        topic: '',
        count: 5,
        difficulty: 'medium',
        questionTypes: ['multiple_choice'],
        includeExplanations: true,
        basedOnMistakes: false,
        basedOnStudyHistory: false,
        useTimer: false
      },
      quizDraft: null,
      editingQuestionIdx: -1,
      activeQuiz: null,
      quizResults: null,
      quizHistory: [],
      finalizedQuizIds: {},
      pendingFinishConfirm: false,
      cardForm: {
        subject: '',
        catId: 0,
        topic: '',
        count: 5,
        sourceMode: 'topic', // 'topic' | 'mistakes' | 'exam' | 'snippet'
        selectedExamId: '',
        sourceSnippet: ''
      },
      cardDraft: null,
      editingCardIdx: -1,
      cardReviewMeta: {},
      cardFilter: 'all', // 'all' | 'needs_review' | 'difficult' | 'known' | 'ai_generated'
      studyQueue: [],
      studyIndex: 0,
      studyFlipped: false
    };

    function emit() {
      onChange(state);
    }

    function toast(msg, kind) {
      if (hostDeps && typeof hostDeps.toast === 'function') hostDeps.toast(msg, kind || '');
    }

    function readPref(key, fallback) {
      if (!aiCore || !aiCore.preferences || typeof aiCore.preferences.get !== 'function') {
        return Promise.resolve(fallback);
      }
      return Promise.resolve(aiCore.preferences.get(key)).then(function (res) {
        if (res === undefined || res === null) return fallback;
        if (typeof res === 'object' && res.ok === true && Object.prototype.hasOwnProperty.call(res, 'found')) {
          if (!res.found) return fallback;
          if (typeof res.valueJson === 'string') {
            try {
              var parsed = JSON.parse(res.valueJson);
              return parsed === undefined || parsed === null ? fallback : parsed;
            } catch (e) {
              return fallback;
            }
          }
          return res.value === undefined || res.value === null ? fallback : res.value;
        }
        return res;
      }).catch(function () { return fallback; });
    }

    function writePref(key, value) {
      if (!aiCore || !aiCore.preferences || typeof aiCore.preferences.set !== 'function') {
        return Promise.resolve({ ok: false });
      }
      return Promise.resolve(aiCore.preferences.set(key, value)).then(function (res) {
        if (res && res.ok === false && key === PREF_ACTIVE_QUIZ && !state.errorMsg) {
          state.noticeMsg = 'هشدار: فضای ذخیره‌سازی موقت محدود است؛ لطفاً کوییز را همین‌جا به پایان برسانید.';
        }
        return res || { ok: true };
      }).catch(function () { return { ok: false }; });
    }

    function pruneCardReviewMeta(metaObj) {
      var map = (metaObj && typeof metaObj === 'object' && !Array.isArray(metaObj)) ? metaObj : {};
      var keys = Object.keys(map);
      if (keys.length <= 500) return map;
      keys.sort(function (a, b) {
        var ta = Number((map[a] && map[a].lastReviewedAt) || 0);
        var tb = Number((map[b] && map[b].lastReviewedAt) || 0);
        return tb - ta;
      });
      var pruned = {};
      for (var i = 0; i < 500; i++) {
        pruned[keys[i]] = map[keys[i]];
      }
      return pruned;
    }

    function readCategories() {
      if (hostDeps && typeof hostDeps.readCategories === 'function') {
        var list = hostDeps.readCategories();
        return Array.isArray(list) ? list : [];
      }
      return [];
    }

    function readExistingCardFronts() {
      if (hostDeps && typeof hostDeps.readExistingCardFronts === 'function') {
        var list = hostDeps.readExistingCardFronts();
        return Array.isArray(list) ? list : [];
      }
      return [];
    }

    function readHostCards() {
      if (hostDeps && typeof hostDeps.readCards === 'function') {
        var list = hostDeps.readCards();
        return Array.isArray(list) ? list : [];
      }
      return [];
    }

    function readHostExams() {
      if (hostDeps && typeof hostDeps.readExams === 'function') {
        var list = hostDeps.readExams();
        return Array.isArray(list) ? list : [];
      }
      return [];
    }

    function readRecentMistakes(catId) {
      if (hostDeps && typeof hostDeps.readRecentMistakes === 'function') {
        var list = hostDeps.readRecentMistakes(catId);
        return Array.isArray(list) ? list : [];
      }
      return [];
    }

    function getActiveProviderConfig() {
      if (!providers || !providers.configs || typeof providers.configs.list !== 'function') {
        return Promise.resolve(null);
      }
      var activeIdPromise = typeof providers.configs.getActiveId === 'function'
        ? Promise.resolve(providers.configs.getActiveId()).catch(function () { return ''; })
        : Promise.resolve('');
      return Promise.all([
        Promise.resolve(providers.configs.list()),
        activeIdPromise
      ]).then(function (pair) {
        var arr = Array.isArray(pair[0]) ? pair[0] : [];
        var activeId = typeof pair[1] === 'string' ? pair[1] : '';
        if (activeId) {
          var byActiveId = arr.find(function (c) { return c && c.id === activeId && c.enabled !== false; });
          if (byActiveId) return byActiveId;
        }
        return arr.find(function (c) { return c && c.isActive && c.enabled !== false; }) ||
          arr.find(function (c) { return c && c.enabled !== false; }) || null;
      }).catch(function () { return null; });
    }

    function extractProviderError(res, fallbackMsg) {
      if (!res) return { code: 'PROVIDER_FAILED', message: fallbackMsg };
      var code = res.code || (res.error && typeof res.error === 'object' && res.error.code) || 'PROVIDER_FAILED';
      var message = typeof res.error === 'string'
        ? res.error
        : ((res.error && typeof res.error === 'object' && res.error.message) || res.message || fallbackMsg);
      return { code: String(code || 'PROVIDER_FAILED'), message: String(message || fallbackMsg) };
    }

    function callProvider(systemPrompt, userPrompt) {
      if (!providers || typeof providers.sendChatCompletion !== 'function') {
        return Promise.resolve({ ok: false, error: { code: 'NO_PROVIDER', message: 'موتور سرویس‌دهنده هوش مصنوعی در دسترس نیست.' } });
      }
      return getActiveProviderConfig().then(function (cfg) {
        if (!cfg) {
          return { ok: false, error: { code: 'NO_ACTIVE_PROVIDER', message: 'ابتدا از تب «سرویس‌ها» یک سرویس‌دهنده هوش مصنوعی فعال و کلید API آن را تنظیم کنید.' } };
        }
        return Promise.resolve(providers.sendChatCompletion({
          providerId: cfg.id,
          model: cfg.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          stream: false,
          temperature: 0.4,
          maxTokens: 2500
        }));
      }).catch(function (err) {
        return {
          ok: false,
          error: {
            code: (err && err.code) || 'PROVIDER_ERROR',
            message: (err && err.message) || 'ارتباط با سرویس‌دهنده ناموفق بود.'
          }
        };
      });
    }

    function extractProviderText(res) {
      if (!res) return '';
      if (typeof res.rawText === 'string' && res.rawText) return res.rawText;
      if (typeof res.assistantText === 'string' && res.assistantText) return res.assistantText;
      if (typeof res.text === 'string' && res.text) return res.text;
      if (typeof res.content === 'string' && res.content) return res.content;
      if (res.data && typeof res.data.text === 'string') return res.data.text;
      if (res.data && typeof res.data.content === 'string') return res.data.content;
      if (res.message && typeof res.message.content === 'string') return res.message.content;
      return '';
    }

    function clearDebounceTimer() {
      if (persistDebounceId !== null && clearTimeoutFn) {
        clearTimeoutFn(persistDebounceId);
        persistDebounceId = null;
      }
    }

    function flushPendingPersist() {
      clearDebounceTimer();
      if (dirtyTextPersist) {
        dirtyTextPersist = false;
        persistActiveQuiz();
      }
    }

    function scheduleDebouncedPersist() {
      dirtyTextPersist = true;
      clearDebounceTimer();
      if (!setTimeoutFn) {
        dirtyTextPersist = false;
        persistActiveQuiz();
        return;
      }
      persistDebounceId = setTimeoutFn(function () {
        persistDebounceId = null;
        if (dirtyTextPersist) {
          dirtyTextPersist = false;
          persistActiveQuiz();
        }
      }, 450);
    }

    function stopTicker() {
      clearDebounceTimer();
      if (dirtyTextPersist) {
        dirtyTextPersist = false;
        persistActiveQuiz();
      }
      if (tickerId !== null && clearIntervalFn) {
        clearIntervalFn(tickerId);
        tickerId = null;
      }
    }

    function commitActiveQuestionTime() {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized || aq.pausedAt) return;
      var q = aq.questions[aq.currentIndex];
      if (!q) return;
      var entered = Number(aq.questionEnteredAt || 0);
      if (entered > 0) {
        var delta = Math.max(0, Math.floor((nowFn() - entered) / 1000));
        if (delta > 0) {
          var key = q.id || String(aq.currentIndex);
          if (!aq.answers[key]) aq.answers[key] = { selectedIndex: null, text: '', timeSec: 0, flagged: false };
          aq.answers[key].timeSec = (Number(aq.answers[key].timeSec) || 0) + delta;
          aq.elapsedSec = (Number(aq.elapsedSec) || 0) + delta;
          aq.questionEnteredAt = nowFn();
        }
      }
    }

    function persistActiveQuiz() {
      clearDebounceTimer();
      dirtyTextPersist = false;
      if (!state.activeQuiz) {
        return writePref(PREF_ACTIVE_QUIZ, null);
      }
      return writePref(PREF_ACTIVE_QUIZ, cloneJson(state.activeQuiz));
    }

    function startTicker() {
      if (tickerId !== null && clearIntervalFn) {
        clearIntervalFn(tickerId);
        tickerId = null;
      }
      if (!setIntervalFn) return;
      if (state.subView !== 'quiz_take' || !state.activeQuiz || !state.activeQuiz.useTimer || state.activeQuiz.finalized || state.activeQuiz.pausedAt) {
        return;
      }
      tickerId = setIntervalFn(function () {
        if (state.subView !== 'quiz_take' || !state.activeQuiz || !state.activeQuiz.useTimer || state.activeQuiz.finalized || state.activeQuiz.pausedAt) {
          stopTicker();
          return;
        }
        commitActiveQuestionTime();
        if (onTick) {
          onTick(state.activeQuiz.elapsedSec || 0);
        } else {
          emit();
        }
      }, 1000);
      if (tickerId && typeof tickerId.unref === 'function') {
        tickerId.unref();
      }
    }

    function tickTimer(seconds) {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized || aq.pausedAt) return;
      var delta = Math.max(0, Math.round(Number(seconds) || 0));
      if (delta <= 0) return;
      var q = aq.questions[aq.currentIndex];
      if (!q) return;
      var key = q.id || String(aq.currentIndex);
      if (!aq.answers[key]) aq.answers[key] = { selectedIndex: null, text: '', timeSec: 0, flagged: false };
      aq.answers[key].timeSec = (Number(aq.answers[key].timeSec) || 0) + delta;
      aq.elapsedSec = (Number(aq.elapsedSec) || 0) + delta;
      aq.questionEnteredAt = nowFn();
      persistActiveQuiz();
      emit();
    }

    function onAppHidden() {
      if (state.activeQuiz && !state.activeQuiz.finalized && !state.activeQuiz.pausedAt) {
        commitActiveQuestionTime();
        state.activeQuiz.pausedAt = nowFn();
        stopTicker();
        persistActiveQuiz();
      }
    }

    function onAppResume() {
      if (state.activeQuiz && !state.activeQuiz.finalized && state.activeQuiz.pausedAt) {
        state.activeQuiz.pausedAt = 0;
        state.activeQuiz.questionEnteredAt = nowFn();
        if (state.subView === 'quiz_take') startTicker();
        persistActiveQuiz();
        emit();
      }
    }

    function init() {
      return Promise.all([
        readPref(PREF_ACTIVE_QUIZ, null),
        readPref(PREF_QUIZ_HISTORY, []),
        readPref(PREF_CARD_REVIEW_META, {})
      ]).then(function (results) {
        var savedActive = results[0];
        var savedHist = Array.isArray(results[1])
          ? results[1].filter(function (h) { return h && typeof h === 'object' && typeof h.id === 'string' && Number(h.totalQuestions) > 0; })
          : [];
        var savedMeta = (results[2] && typeof results[2] === 'object' && !Array.isArray(results[2])) ? pruneCardReviewMeta(results[2]) : {};

        state.quizHistory = savedHist.slice(0, MAX_QUIZ_HISTORY);
        state.finalizedQuizIds = {};
        for (var i = 0; i < state.quizHistory.length; i++) {
          if (state.quizHistory[i] && state.quizHistory[i].id) {
            state.finalizedQuizIds[state.quizHistory[i].id] = true;
          }
        }
        state.cardReviewMeta = savedMeta;

        var cleanSavedQuestions = (savedActive && typeof savedActive === 'object' && Array.isArray(savedActive.questions))
          ? savedActive.questions.filter(function (q) { return q && typeof q === 'object' && typeof q.question === 'string' && q.question.trim().length > 0; })
          : [];
        if (savedActive && cleanSavedQuestions.length > 0 && !savedActive.finalized) {
          savedActive.questions = cleanSavedQuestions;
          savedActive.answers = (savedActive.answers && typeof savedActive.answers === 'object' && !Array.isArray(savedActive.answers)) ? savedActive.answers : {};
          savedActive.currentIndex = Math.max(0, Math.min(cleanSavedQuestions.length - 1, Number(savedActive.currentIndex) || 0));
          savedActive.pausedAt = 0;
          savedActive.questionEnteredAt = nowFn();
          state.activeQuiz = savedActive;
          state.noticeMsg = 'یک کوییز ناتمام بازیابی شد. می‌توانید از همان نقطه ادامه دهید.';
        } else {
          state.activeQuiz = null;
        }
        state.initialized = true;
        emit();
        return { ok: true, restoredActiveQuiz: Boolean(state.activeQuiz) };
      });
    }

    function setMode(mode) {
      if (mode !== 'quiz' && mode !== 'cards') return;
      if (state.subView === 'quiz_take' && state.activeQuiz && !state.activeQuiz.finalized) {
        commitActiveQuestionTime();
        persistActiveQuiz();
        stopTicker();
      }
      state.mode = mode;
      state.errorMsg = '';
      if (mode === 'quiz') {
        state.subView = state.quizDraft ? 'quiz_preview' : (state.quizResults ? 'quiz_results' : 'quiz_setup');
      } else {
        state.subView = state.cardDraft ? 'cards_preview' : 'cards_setup';
      }
      emit();
    }

    function setSubView(view) {
      var allowed = ['quiz_setup', 'quiz_preview', 'quiz_take', 'quiz_results', 'cards_setup', 'cards_preview', 'cards_browse', 'cards_study'];
      if (allowed.indexOf(view) < 0) return;
      if (state.subView === 'quiz_take' && view !== 'quiz_take') {
        commitActiveQuestionTime();
        persistActiveQuiz();
        stopTicker();
      }
      state.errorMsg = '';
      state.subView = view;
      state.mode = view.indexOf('cards_') === 0 ? 'cards' : 'quiz';
      if (view === 'quiz_take' && state.activeQuiz && !state.activeQuiz.finalized) {
        state.activeQuiz.pausedAt = 0;
        state.activeQuiz.questionEnteredAt = nowFn();
        startTicker();
      }
      if (view === 'cards_study') {
        rebuildStudyQueue();
      }
      emit();
    }

    function updateQuizForm(patch) {
      if (!patch || typeof patch !== 'object') return;
      state.quizForm = Object.assign({}, state.quizForm, patch);
      if (patch.catId !== undefined) {
        var cid = Number(patch.catId) || 0;
        state.quizForm.catId = cid;
        if (cid > 0) {
          var found = readCategories().find(function (c) { return Number(c.id) === cid; });
          if (found && found.name) state.quizForm.subject = found.name;
        }
      }
    }

    function toggleQuizQuestionType(qType) {
      var allowed = ['multiple_choice', 'true_false', 'short_answer', 'conceptual'];
      if (allowed.indexOf(qType) < 0) return;
      var cur = Array.isArray(state.quizForm.questionTypes) ? state.quizForm.questionTypes.slice() : ['multiple_choice'];
      var idx = cur.indexOf(qType);
      if (idx >= 0) {
        if (cur.length <= 1) return; // keep at least one type
        cur.splice(idx, 1);
      } else {
        cur.push(qType);
      }
      state.quizForm.questionTypes = cur;
      emit();
    }

    function buildMinimalStudySnippet() {
      if (!hostDeps || typeof hostDeps.getStudySummarySnippet !== 'function') return '';
      return String(hostDeps.getStudySummarySnippet() || '').slice(0, 320);
    }

    function generateQuiz(overrideParams) {
      if (state.busy) return Promise.resolve({ ok: false, code: 'BUSY' });
      var form = Object.assign({}, state.quizForm, overrideParams || {});
      var subject = String(form.subject || '').trim() || 'عمومی';
      var count = Math.max(1, Math.min(20, Number(form.count) || 5));
      var types = Array.isArray(form.questionTypes) && form.questionTypes.length ? form.questionTypes : ['multiple_choice'];

      var mistakeHints = [];
      if (form.basedOnMistakes) {
        mistakeHints = readRecentMistakes(form.catId).slice(0, 6).map(function (m) {
          return typeof m === 'string' ? m : String((m && (m.title || m.summary || m.topic)) || '');
        }).filter(Boolean);
      }
      var studySnippet = form.basedOnStudyHistory ? buildMinimalStudySnippet() : '';

      var promptPack = (intelligence && typeof intelligence.buildQuizGenerationPrompt === 'function')
        ? intelligence.buildQuizGenerationPrompt({
            subject: subject,
            topic: form.topic,
            count: count,
            difficulty: form.difficulty,
            questionTypes: types,
            includeExplanations: form.includeExplanations !== false,
            mistakeHints: mistakeHints,
            studySummarySnippet: studySnippet
          })
        : {
            systemPrompt: 'Only return valid JSON array of quiz questions in Persian.',
            userPrompt: 'Generate ' + count + ' questions for ' + subject + (form.topic ? (' - ' + form.topic) : '')
          };

      state.busy = true;
      state.busyKind = 'quiz';
      state.errorMsg = '';
      state.noticeMsg = '';
      emit();

      return callProvider(promptPack.systemPrompt, promptPack.userPrompt).then(function (res) {
        state.busy = false;
        state.busyKind = '';
        if (!res || res.ok === false) {
          var errInfo = extractProviderError(res, 'خطا در تولید کوییز. پاسخ‌های قبلی شما حفظ شده‌اند.');
          state.errorMsg = errInfo.message;
          emit();
          return { ok: false, code: errInfo.code, error: state.errorMsg };
        }
        var rawText = extractProviderText(res);
        var validation = (intelligence && typeof intelligence.validateGeneratedQuiz === 'function')
          ? intelligence.validateGeneratedQuiz(rawText, {
              maxQuestions: count,
              topic: form.topic,
              defaultType: types[0],
              existingStems: []
            })
          : { ok: false, questions: [], errors: ['ماژول اعتبارسنجی در دسترس نیست'], duplicatesRemoved: 0 };

        if (!validation.questions || validation.questions.length === 0) {
          state.errorMsg = 'پاسخ مدل ساختار معتبر سوال نداشت و رد شد. می‌توانید دوباره تلاش کنید یا نوع سوال را ساده‌تر انتخاب کنید.';
          emit();
          return { ok: false, code: validation.code || 'VALIDATION_FAILED', errors: validation.errors || [] };
        }

        state.quizDraft = {
          id: makeId('quiz'),
          title: subject + (form.topic ? ' — ' + form.topic : ''),
          subject: subject,
          catId: Number(form.catId) || 0,
          topic: String(form.topic || '').trim(),
          difficulty: form.difficulty,
          useTimer: Boolean(form.useTimer),
          questions: validation.questions,
          validationErrors: validation.errors || [],
          duplicatesRemoved: validation.duplicatesRemoved || 0,
          createdAt: nowFn()
        };
        state.editingQuestionIdx = -1;
        state.subView = 'quiz_preview';
        state.noticeMsg = validation.partial
          ? ('برخی موارد ناقص یا تکراری حذف شدند (' + toFaDigits(validation.questions.length) + ' سوال معتبر آماده بازبینی است).')
          : (toFaDigits(validation.questions.length) + ' سوال تولید شد. پیش از شروع می‌توانید آن‌ها را ویرایش یا حذف کنید.');
        emit();
        return { ok: true, quizDraft: state.quizDraft, partial: Boolean(validation.partial) };
      });
    }

    function updateDraftQuestion(index, patch) {
      if (!state.quizDraft || !Array.isArray(state.quizDraft.questions)) return false;
      var q = state.quizDraft.questions[index];
      if (!q || !patch || typeof patch !== 'object') return false;
      if (typeof patch.question === 'string' && patch.question.trim()) q.question = patch.question.trim().slice(0, 700);
      if (typeof patch.explanation === 'string') q.explanation = patch.explanation.trim().slice(0, 900);
      if (typeof patch.topic === 'string') q.topic = patch.topic.trim().slice(0, 100);
      if (typeof patch.suggestedAnswer === 'string') q.suggestedAnswer = patch.suggestedAnswer.trim().slice(0, 900);
      if (Array.isArray(patch.options)) {
        var cleanOpts = patch.options.map(function (o) { return String(o || '').trim(); }).filter(Boolean);
        if (cleanOpts.length >= 2) q.options = cleanOpts;
      }
      if (patch.suggestedCorrectIndex !== undefined) {
        if (patch.suggestedCorrectIndex === null || patch.suggestedCorrectIndex === '') {
          q.suggestedCorrectIndex = null;
          q.keyMissing = true;
        } else {
          var ci = Number(patch.suggestedCorrectIndex);
          if (Number.isInteger(ci) && ci >= 0 && ci < (q.options || []).length) {
            q.suggestedCorrectIndex = ci;
            q.suggestedAnswer = q.options[ci];
            q.keyMissing = false;
          }
        }
      }
      // Manual edit by user keeps verification honest (user can mark verified only explicitly)
      if (patch.userVerified === true && !q.keyMissing) {
        q.verified = true;
        q.verificationStatus = 'verified_external_key';
      }
      state.editingQuestionIdx = -1;
      emit();
      return true;
    }

    function removeDraftQuestion(index) {
      if (!state.quizDraft || !Array.isArray(state.quizDraft.questions)) return false;
      if (index < 0 || index >= state.quizDraft.questions.length) return false;
      state.quizDraft.questions.splice(index, 1);
      state.editingQuestionIdx = -1;
      if (!state.quizDraft.questions.length) {
        state.quizDraft = null;
        state.subView = 'quiz_setup';
      }
      emit();
      return true;
    }

    function moveDraftQuestion(index, delta) {
      if (!state.quizDraft || !Array.isArray(state.quizDraft.questions)) return false;
      var target = index + delta;
      var list = state.quizDraft.questions;
      if (index < 0 || index >= list.length || target < 0 || target >= list.length) return false;
      var tmp = list[index];
      list[index] = list[target];
      list[target] = tmp;
      emit();
      return true;
    }

    function startQuizFromDraft() {
      if (!state.quizDraft || !Array.isArray(state.quizDraft.questions) || !state.quizDraft.questions.length) {
        return { ok: false, code: 'NO_DRAFT' };
      }
      var draft = cloneJson(state.quizDraft);
      state.activeQuiz = {
        id: draft.id || makeId('quiz'),
        title: draft.title || 'کوییز تمرینی',
        subject: draft.subject || 'عمومی',
        catId: Number(draft.catId) || 0,
        topic: draft.topic || '',
        questions: draft.questions,
        answers: {},
        currentIndex: 0,
        useTimer: Boolean(draft.useTimer),
        elapsedSec: 0,
        questionEnteredAt: nowFn(),
        startedAt: nowFn(),
        pausedAt: 0,
        finalized: false
      };
      state.pendingFinishConfirm = false;
      state.errorMsg = '';
      state.noticeMsg = '';
      state.subView = 'quiz_take';
      persistActiveQuiz();
      startTicker();
      emit();
      return { ok: true, quizId: state.activeQuiz.id };
    }

    function resumeActiveQuiz() {
      if (!state.activeQuiz || state.activeQuiz.finalized) return false;
      state.activeQuiz.pausedAt = 0;
      state.activeQuiz.questionEnteredAt = nowFn();
      state.pendingFinishConfirm = false;
      state.subView = 'quiz_take';
      startTicker();
      emit();
      return true;
    }

    function discardActiveQuiz() {
      stopTicker();
      state.activeQuiz = null;
      state.pendingFinishConfirm = false;
      persistActiveQuiz();
      state.subView = 'quiz_setup';
      emit();
      return true;
    }

    function selectAnswer(questionId, selectedIndex) {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized) return false;
      var q = aq.questions.find(function (x) { return x.id === questionId; });
      if (!q) return false;
      var idx = Number(selectedIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= (q.options || []).length) return false;
      commitActiveQuestionTime();
      if (!aq.answers[questionId]) aq.answers[questionId] = { selectedIndex: null, text: '', timeSec: 0, flagged: false };
      aq.answers[questionId].selectedIndex = idx;
      persistActiveQuiz();
      emit();
      return true;
    }

    function setTextAnswer(questionId, textValue) {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized) return false;
      var q = aq.questions.find(function (x) { return x.id === questionId; });
      if (!q) return false;
      if (!aq.answers[questionId]) aq.answers[questionId] = { selectedIndex: null, text: '', timeSec: 0, flagged: false };
      aq.answers[questionId].text = String(textValue == null ? '' : textValue).slice(0, 1200);
      scheduleDebouncedPersist();
      return true;
    }

    function toggleFlagQuestion(questionId) {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized) return false;
      if (!aq.answers[questionId]) aq.answers[questionId] = { selectedIndex: null, text: '', timeSec: 0, flagged: false };
      aq.answers[questionId].flagged = !aq.answers[questionId].flagged;
      persistActiveQuiz();
      emit();
      return true;
    }

    function goToQuestion(index) {
      var aq = state.activeQuiz;
      if (!aq || aq.finalized) return false;
      var nextIdx = Math.max(0, Math.min(aq.questions.length - 1, Number(index) || 0));
      commitActiveQuestionTime();
      aq.currentIndex = nextIdx;
      aq.questionEnteredAt = nowFn();
      persistActiveQuiz();
      emit();
      return true;
    }

    function finishQuiz(confirmed) {
      var aq = state.activeQuiz;
      if (!aq) return { ok: false, code: 'NO_ACTIVE_QUIZ' };
      if (aq.finalized || state.finalizedQuizIds[aq.id]) {
        return { ok: false, code: 'DUPLICATE_SUBMISSION', message: 'این کوییز قبلاً ثبت شده است.' };
      }
      if (!confirmed) {
        state.pendingFinishConfirm = true;
        emit();
        return { ok: false, code: 'CONFIRMATION_REQUIRED' };
      }
      commitActiveQuestionTime();
      stopTicker();
      aq.finalized = true;
      state.pendingFinishConfirm = false;
      state.finalizedQuizIds[aq.id] = true;

      var scored = (intelligence && typeof intelligence.scoreQuizAttempt === 'function')
        ? intelligence.scoreQuizAttempt(aq, aq.answers, { elapsedSec: aq.elapsedSec })
        : { totalQuestions: aq.questions.length, answeredCount: 0, unansweredCount: aq.questions.length, elapsedSec: aq.elapsedSec, questionResults: [], byTopic: [], topicBreakdownAvailable: false, recommendedReviewQuestions: [] };

      state.quizResults = Object.assign({}, scored, {
        quizId: aq.id,
        title: aq.title,
        subject: aq.subject,
        catId: Number(aq.catId) || 0,
        topic: aq.topic || '',
        completedAt: nowFn(),
        savedToExams: false,
        questions: cloneJson(aq.questions)
      });

      var histRecord = {
        id: aq.id,
        title: aq.title,
        subject: aq.subject,
        catId: Number(aq.catId) || 0,
        completedAt: state.quizResults.completedAt,
        totalQuestions: scored.totalQuestions,
        answeredCount: scored.answeredCount,
        unansweredCount: scored.unansweredCount,
        verifiedCorrectCount: scored.verifiedCorrectCount || 0,
        verifiedIncorrectCount: scored.verifiedIncorrectCount || 0,
        unverifiedMatchCount: scored.unverifiedMatchCount || 0,
        unverifiedMismatchCount: scored.unverifiedMismatchCount || 0,
        manualReviewCount: scored.manualReviewCount || 0,
        elapsedSec: scored.elapsedSec || 0,
        sourceType: 'ai_practice'
      };
      state.quizHistory = [histRecord].concat(state.quizHistory.filter(function (h) { return h && h.id !== aq.id; })).slice(0, MAX_QUIZ_HISTORY);

      state.activeQuiz = null;
      state.subView = 'quiz_results';
      writePref(PREF_ACTIVE_QUIZ, null);
      writePref(PREF_QUIZ_HISTORY, state.quizHistory);
      emit();
      return { ok: true, results: state.quizResults };
    }

    function saveResultsToExamHistory(userConfirmed) {
      if (!userConfirmed) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
      var res = state.quizResults;
      if (!res) return { ok: false, code: 'NO_RESULTS' };
      if (res.savedToExams) return { ok: false, code: 'ALREADY_SAVED' };
      if (!hostDeps || typeof hostDeps.saveCompletedQuizToExamHistory !== 'function') {
        return { ok: false, code: 'HOST_UNSUPPORTED', message: 'ثبت در تاریخچه آزمون‌ها در این محیط در دسترس نیست.' };
      }

      var hasOnlyMc = res.questions.every(function (q) { return q.type === 'multiple_choice' || q.type === 'true_false'; });
      var allVerified = res.unverifiedCount === 0 && res.missingKeyCount === 0 && hasOnlyMc;
      var payload = {
        id: 'ai_prac_' + res.quizId,
        title: '[تمرین AI] ' + res.title,
        catId: Number(res.catId) || 0,
        ts: res.completedAt || nowFn(),
        count: res.totalQuestions,
        correct: allVerified ? res.verifiedCorrectCount : res.unverifiedMatchCount,
        wrong: allVerified ? res.verifiedIncorrectCount : res.unverifiedMismatchCount,
        blank: res.unansweredCount,
        deleted: 0,
        missingKey: res.missingKeyCount || 0,
        incompleteKey: !allVerified, // never compute official % from unverified AI keys
        percent: allVerified ? res.verifiedPercent : null,
        rawPercent: allVerified ? res.verifiedPercent : null,
        negPercent: null,
        elapsedSec: res.elapsedSec || 0,
        avgQSec: res.totalQuestions > 0 ? Math.round((res.elapsedSec || 0) / res.totalQuestions) : 0,
        sourceType: 'ai_practice',
        aiGenerated: true,
        verified: allVerified,
        excludeFromOfficialStats: true
      };

      var out = hostDeps.saveCompletedQuizToExamHistory(payload);
      if (out && out.ok) {
        res.savedToExams = true;
        toast('نتیجه با برچسب تمرین AI (مجزا از آمار رسمی) ذخیره شد.', 'ok');
        emit();
        return { ok: true, examId: out.examId || payload.id };
      }
      state.errorMsg = (out && out.error) || 'ذخیره در تاریخچه آزمون‌ها انجام نشد.';
      emit();
      return { ok: false, code: 'SAVE_FAILED', error: state.errorMsg };
    }

    function createFlashcardsFromQuizMistakes() {
      var res = state.quizResults;
      if (!res || !Array.isArray(res.recommendedReviewQuestions) || !res.recommendedReviewQuestions.length) {
        state.noticeMsg = 'سوال اشتباه یا نیازمند مرور برای تبدیل به فلش‌کارت وجود ندارد.';
        emit();
        return { ok: false, code: 'NONE' };
      }
      var lines = res.recommendedReviewQuestions.slice(0, 8).map(function (rq, idx) {
        var qr = res.questionResults.find(function (x) { return x.id === rq.id; }) || {};
        return (idx + 1) + ') ' + rq.question + (qr.suggestedAnswer ? (' | پاسخ پیشنهادی: ' + qr.suggestedAnswer) : '');
      }).join('\n');
      state.cardForm.subject = res.subject || 'عمومی';
      state.cardForm.catId = Number(res.catId) || 0;
      state.cardForm.topic = res.topic || '';
      state.cardForm.sourceMode = 'snippet';
      state.cardForm.sourceSnippet = lines.slice(0, 900);
      state.cardForm.count = Math.min(10, Math.max(2, res.recommendedReviewQuestions.length));
      state.mode = 'cards';
      state.subView = 'cards_setup';
      emit();
      return { ok: true };
    }

    /* ---------------- FLASHCARDS ---------------- */
    function updateCardForm(patch) {
      if (!patch || typeof patch !== 'object') return;
      state.cardForm = Object.assign({}, state.cardForm, patch);
      if (patch.catId !== undefined) {
        var cid = Number(patch.catId) || 0;
        state.cardForm.catId = cid;
        if (cid > 0) {
          var found = readCategories().find(function (c) { return Number(c.id) === cid; });
          if (found && found.name) state.cardForm.subject = found.name;
        }
      }
    }

    function generateFlashcards(overrideParams) {
      if (state.busy) return Promise.resolve({ ok: false, code: 'BUSY' });
      var form = Object.assign({}, state.cardForm, overrideParams || {});
      var subject = String(form.subject || '').trim() || 'عمومی';
      var count = Math.max(1, Math.min(20, Number(form.count) || 5));
      var mistakeHints = [];
      var snippet = '';

      if (form.sourceMode === 'mistakes') {
        mistakeHints = readRecentMistakes(form.catId).slice(0, 8).map(function (m) {
          return typeof m === 'string' ? m : String((m && (m.title || m.summary || m.topic)) || '');
        }).filter(Boolean);
      } else if (form.sourceMode === 'exam' && form.selectedExamId) {
        var ex = readHostExams().find(function (e) { return String(e.id) === String(form.selectedExamId); });
        if (ex) {
          snippet = 'آزمون انتخاب‌شده: ' + (ex.title || '') + ' (تعداد کل: ' + (ex.count || 0) + '، غلط: ' + (ex.wrong || 0) + '، نزده: ' + (ex.blank || 0) + ')';
        }
      } else if (form.sourceMode === 'snippet') {
        snippet = String(form.sourceSnippet || '').trim().slice(0, 900);
      }

      var existingFronts = readExistingCardFronts();
      var promptPack = (intelligence && typeof intelligence.buildFlashcardGenerationPrompt === 'function')
        ? intelligence.buildFlashcardGenerationPrompt({
            subject: subject,
            topic: form.topic,
            count: count,
            mistakeHints: mistakeHints,
            sourceSnippet: snippet,
            existingFronts: existingFronts
          })
        : {
            systemPrompt: 'Only return valid JSON array of flashcards with front and back in Persian.',
            userPrompt: 'Generate ' + count + ' flashcards for ' + subject
          };

      state.busy = true;
      state.busyKind = 'cards';
      state.errorMsg = '';
      state.noticeMsg = '';
      emit();

      return callProvider(promptPack.systemPrompt, promptPack.userPrompt).then(function (res) {
        state.busy = false;
        state.busyKind = '';
        if (!res || res.ok === false) {
          var cardErr = extractProviderError(res, 'خطا در تولید فلش‌کارت.');
          state.errorMsg = cardErr.message;
          emit();
          return { ok: false, code: cardErr.code, error: state.errorMsg };
        }
        var rawText = extractProviderText(res);
        var validation = (intelligence && typeof intelligence.validateGeneratedFlashcards === 'function')
          ? intelligence.validateGeneratedFlashcards(rawText, {
              maxCards: count,
              topic: form.topic,
              existingFronts: existingFronts
            })
          : { ok: false, cards: [], errors: ['ماژول اعتبارسنجی در دسترس نیست'], duplicatesRemoved: 0 };

        if (!validation.cards || !validation.cards.length) {
          state.errorMsg = validation.duplicatesRemoved > 0
            ? 'تمام کارت‌های تولیدشده تکراری بودند و حذف شدند.'
            : 'پاسخ مدل ساختار معتبر فلش‌کارت نداشت.';
          emit();
          return { ok: false, code: validation.code || 'VALIDATION_FAILED', duplicatesRemoved: validation.duplicatesRemoved || 0 };
        }

        state.cardDraft = {
          subject: subject,
          catId: Number(form.catId) || 0,
          topic: String(form.topic || '').trim(),
          cards: validation.cards,
          validationErrors: validation.errors || [],
          duplicatesRemoved: validation.duplicatesRemoved || 0
        };
        state.editingCardIdx = -1;
        state.subView = 'cards_preview';
        state.noticeMsg = toFaDigits(validation.cards.length) + ' فلش‌کارت آماده بازبینی است' +
          (validation.duplicatesRemoved > 0 ? (' (' + toFaDigits(validation.duplicatesRemoved) + ' کارت تکراری حذف شد).') : '.');
        emit();
        return { ok: true, cardDraft: state.cardDraft };
      });
    }

    function updateDraftCard(index, patch) {
      if (!state.cardDraft || !Array.isArray(state.cardDraft.cards)) return false;
      var c = state.cardDraft.cards[index];
      if (!c || !patch || typeof patch !== 'object') return false;
      if (typeof patch.front === 'string' && patch.front.trim()) c.front = patch.front.trim().slice(0, 360);
      if (typeof patch.back === 'string' && patch.back.trim()) c.back = patch.back.trim().slice(0, 700);
      if (typeof patch.topic === 'string') c.topic = patch.topic.trim().slice(0, 100);
      state.editingCardIdx = -1;
      emit();
      return true;
    }

    function removeDraftCard(index) {
      if (!state.cardDraft || !Array.isArray(state.cardDraft.cards)) return false;
      if (index < 0 || index >= state.cardDraft.cards.length) return false;
      state.cardDraft.cards.splice(index, 1);
      state.editingCardIdx = -1;
      if (!state.cardDraft.cards.length) {
        state.cardDraft = null;
        state.subView = 'cards_setup';
      }
      emit();
      return true;
    }

    function moveDraftCard(index, delta) {
      if (!state.cardDraft || !Array.isArray(state.cardDraft.cards)) return false;
      var target = index + delta;
      var list = state.cardDraft.cards;
      if (index < 0 || index >= list.length || target < 0 || target >= list.length) return false;
      var tmp = list[index];
      list[index] = list[target];
      list[target] = tmp;
      emit();
      return true;
    }

    function approveAndSaveCards(userConfirmed) {
      if (!userConfirmed) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
      if (!state.cardDraft || !Array.isArray(state.cardDraft.cards) || !state.cardDraft.cards.length) {
        return { ok: false, code: 'NO_DRAFT' };
      }
      if (!hostDeps || typeof hostDeps.saveApprovedFlashcards !== 'function') {
        return { ok: false, code: 'HOST_UNSUPPORTED', message: 'ذخیره در بانک فلش‌کارت در این محیط در دسترس نیست.' };
      }

      var existingSet = new Set(readExistingCardFronts().map(function (f) { return normalizeKey(intelligence, f); }).filter(Boolean));
      var toSave = [];
      var skippedDup = 0;
      for (var i = 0; i < state.cardDraft.cards.length; i++) {
        var c = state.cardDraft.cards[i];
        var nf = normalizeKey(intelligence, c.front);
        if (!nf || existingSet.has(nf)) { skippedDup++; continue; }
        existingSet.add(nf);
        toSave.push({
          front: c.front,
          back: c.back,
          catId: Number(state.cardDraft.catId) || 0,
          topic: c.topic || state.cardDraft.topic || '',
          difficulty: c.difficulty || 'medium',
          source: 'ai_generated',
          verified: c.verified === true,
          reviewStatus: 'new'
        });
      }
      if (!toSave.length) {
        state.errorMsg = 'همه کارت‌های پیش‌نویس در مجموعه فعلی شما وجود دارند.';
        emit();
        return { ok: false, code: 'ALL_DUPLICATES', skippedDuplicates: skippedDup };
      }

      var out = hostDeps.saveApprovedFlashcards(toSave);
      if (out && out.ok) {
        var savedIds = Array.isArray(out.ids) ? out.ids : [];
        for (var j = 0; j < savedIds.length; j++) {
          state.cardReviewMeta[String(savedIds[j])] = {
            status: 'new',
            lastReviewedAt: 0,
            sourceType: 'ai_generated',
            verified: false
          };
        }
        state.cardReviewMeta = pruneCardReviewMeta(state.cardReviewMeta);
        writePref(PREF_CARD_REVIEW_META, state.cardReviewMeta);
        state.cardDraft = null;
        state.subView = 'cards_browse';
        state.noticeMsg = toFaDigits(toSave.length) + ' فلش‌کارت با موفقیت به کارت‌های شما اضافه شد' +
          (skippedDup > 0 ? (' (' + toFaDigits(skippedDup) + ' مورد تکراری رد شد).') : '.');
        toast(state.noticeMsg, 'ok');
        emit();
        return { ok: true, savedCount: toSave.length, skippedDuplicates: skippedDup };
      }
      state.errorMsg = (out && out.error) || 'ذخیره فلش‌کارت‌ها انجام نشد.';
      emit();
      return { ok: false, code: 'SAVE_FAILED', error: state.errorMsg };
    }

    function getFilteredCards() {
      var cards = readHostCards();
      var filter = state.cardFilter || 'all';
      return cards.filter(function (c) {
        if (!c) return false;
        var meta = state.cardReviewMeta[String(c.id)] || {};
        var st = meta.status || c.reviewStatus || 'new';
        var isAi = c.source === 'ai_generated' || meta.sourceType === 'ai_generated';
        if (filter === 'ai_generated') return isAi;
        if (filter === 'difficult') return st === 'difficult';
        if (filter === 'needs_review') return st === 'needs_review' || st === 'difficult';
        if (filter === 'known') return st === 'known';
        return true;
      });
    }

    function setCardFilter(filter) {
      var allowed = ['all', 'needs_review', 'difficult', 'known', 'ai_generated'];
      if (allowed.indexOf(filter) < 0) return;
      state.cardFilter = filter;
      if (state.subView === 'cards_study') rebuildStudyQueue();
      emit();
    }

    function rebuildStudyQueue() {
      state.studyQueue = getFilteredCards().slice();
      state.studyIndex = 0;
      state.studyFlipped = false;
    }

    function flipStudyCard() {
      state.studyFlipped = !state.studyFlipped;
      emit();
    }

    function markCardStatus(cardId, status) {
      if (['known', 'difficult', 'needs_review'].indexOf(status) < 0) return false;
      var key = String(cardId);
      var prev = state.cardReviewMeta[key] || {};
      state.cardReviewMeta[key] = Object.assign({}, prev, {
        status: status,
        lastReviewedAt: nowFn()
      });
      state.cardReviewMeta = pruneCardReviewMeta(state.cardReviewMeta);
      writePref(PREF_CARD_REVIEW_META, state.cardReviewMeta);
      if (hostDeps && typeof hostDeps.updateHostCardStatus === 'function') {
        var hostRes = hostDeps.updateHostCardStatus(cardId, status);
        if (hostRes && hostRes.ok === false) {
          state.cardReviewMeta[key] = prev;
          state.errorMsg = hostRes.error || 'به‌روزرسانی وضعیت کارت ذخیره نشد.';
          emit();
          return false;
        }
      }
      if (state.subView === 'cards_study' && state.studyQueue.length > 0) {
        state.studyFlipped = false;
        if (state.studyIndex + 1 < state.studyQueue.length) {
          state.studyIndex++;
        } else {
          state.studyIndex = 0;
          state.noticeMsg = 'مرور این دسته کامل شد. می‌توانید دوباره مرور کنید یا فیلتر را تغییر دهید.';
        }
      }
      emit();
      return true;
    }

    function startFromTeacherAction(actionType, contextText) {
      var cleanCtx = String(contextText || '').trim().slice(0, 900);
      if (actionType === 'short_quiz') {
        state.mode = 'quiz';
        state.quizForm.count = 3;
        state.quizForm.topic = cleanCtx.split('\n')[0].slice(0, 90);
        state.subView = 'quiz_setup';
        emit();
        return { ok: true, subView: 'quiz_setup' };
      }
      if (actionType === 'to_flashcards') {
        state.mode = 'cards';
        state.cardForm.sourceMode = 'snippet';
        state.cardForm.sourceSnippet = cleanCtx;
        state.cardForm.count = 4;
        state.subView = 'cards_setup';
        emit();
        return { ok: true, subView: 'cards_setup' };
      }
      return { ok: false, code: 'UNKNOWN_ACTION' };
    }

    return {
      state: state,
      init: init,
      setMode: setMode,
      setSubView: setSubView,
      updateQuizForm: updateQuizForm,
      toggleQuizQuestionType: toggleQuizQuestionType,
      generateQuiz: generateQuiz,
      updateDraftQuestion: updateDraftQuestion,
      removeDraftQuestion: removeDraftQuestion,
      moveDraftQuestion: moveDraftQuestion,
      startQuizFromDraft: startQuizFromDraft,
      resumeActiveQuiz: resumeActiveQuiz,
      discardActiveQuiz: discardActiveQuiz,
      selectAnswer: selectAnswer,
      setTextAnswer: setTextAnswer,
      toggleFlagQuestion: toggleFlagQuestion,
      goToQuestion: goToQuestion,
      finishQuiz: finishQuiz,
      saveResultsToExamHistory: saveResultsToExamHistory,
      createFlashcardsFromQuizMistakes: createFlashcardsFromQuizMistakes,
      updateCardForm: updateCardForm,
      generateFlashcards: generateFlashcards,
      updateDraftCard: updateDraftCard,
      removeDraftCard: removeDraftCard,
      moveDraftCard: moveDraftCard,
      approveAndSaveCards: approveAndSaveCards,
      getFilteredCards: getFilteredCards,
      setCardFilter: setCardFilter,
      rebuildStudyQueue: rebuildStudyQueue,
      flipStudyCard: flipStudyCard,
      markCardStatus: markCardStatus,
      startFromTeacherAction: startFromTeacherAction,
      tickTimer: tickTimer,
      onAppHidden: onAppHidden,
      onAppResume: onAppResume,
      stopTicker: stopTicker,
      flushPendingPersist: flushPendingPersist,
      readCategories: readCategories,
      readHostExams: readHostExams,
      readHostCards: readHostCards
    };
  }

  /* ==================== UI RENDERING ==================== */
  var controller = null;
  var hostDeps = {};
  var listenersBound = false;
  var onHostRepaint = null;

  function showConfirm(title, message, onYes, confirmLabel, danger) {
    if (hostDeps && typeof hostDeps.confirmBox === 'function') {
      hostDeps.confirmBox(title, message, onYes, confirmLabel || 'تأیید', Boolean(danger));
    } else if (typeof confirm === 'function') {
      if (confirm(title + '\n' + message)) onYes();
    } else {
      onYes();
    }
  }

  function renderCategoryOptions(selectedCatId) {
    var cats = controller ? controller.readCategories() : [];
    var html = '<option value="0"' + (Number(selectedCatId) === 0 ? ' selected' : '') + '>همه / عمومی</option>';
    for (var i = 0; i < cats.length; i++) {
      var c = cats[i];
      var sel = Number(c.id) === Number(selectedCatId) ? ' selected' : '';
      html += '<option value="' + escapeHtml(c.id) + '"' + sel + '>' + escapeHtml(c.name || '') + '</option>';
    }
    return html;
  }

  function renderQuizSetup(st) {
    var f = st.quizForm;
    var resumeCard = st.activeQuiz && !st.activeQuiz.finalized
      ? '<div class="sal-banner warn" data-testid="sal_resume_quiz_banner">' +
          '<div class="sal-between">' +
            '<span><b>کوییز ناتمام:</b> ' + escapeHtml(st.activeQuiz.title) + ' (' + toFaDigits(st.activeQuiz.currentIndex + 1) + '/' + toFaDigits(st.activeQuiz.questions.length) + ')</span>' +
            '<div class="sal-row">' +
              '<button type="button" class="sal-btn sal-btn-primary sal-btn-sm" data-sal-action="resume-quiz" data-testid="sal_resume_quiz_btn">ادامه</button>' +
              '<button type="button" class="sal-btn sal-btn-bad sal-btn-sm" data-sal-action="discard-quiz">حذف</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      : '';

    var typeChips = Object.keys(QUESTION_TYPE_LABELS).map(function (t) {
      var active = (f.questionTypes || []).indexOf(t) >= 0;
      return '<button type="button" class="sal-chip ' + (active ? 'active' : '') + '" data-sal-action="toggle-qtype" data-sal-id="' + t + '" data-testid="sal_qtype_' + t + '">' +
        (active ? '✓ ' : '') + QUESTION_TYPE_LABELS[t] + '</button>';
    }).join('');

    var histHtml = st.quizHistory.length
      ? '<div class="sal-card">' +
          '<b style="font-size:13px">آخرین کوییزهای تمرینی</b>' +
          st.quizHistory.slice(0, 5).map(function (h) {
            return '<div class="sal-subcard">' +
              '<div class="sal-between">' +
                '<b style="font-size:12.5px">' + escapeHtml(h.title) + '</b>' +
                '<span class="sal-badge unverified">تمرین AI</span>' +
              '</div>' +
              '<div class="sal-muted">پاسخ: ' + toFaDigits(h.answeredCount) + '/' + toFaDigits(h.totalQuestions) +
              ' • تطابق تأییدنشده: ' + toFaDigits(h.unverifiedMatchCount || 0) +
              (h.verifiedCorrectCount ? (' • درست تأییدشده: ' + toFaDigits(h.verifiedCorrectCount)) : '') +
              ' • زمان: ' + formatDurationSec(h.elapsedSec) + '</div>' +
            '</div>';
          }).join('') +
        '</div>'
      : '';

    return resumeCard +
      '<div class="sal-card" data-testid="sal_quiz_setup">' +
        '<div class="sal-between">' +
          '<b style="font-size:14px">تولید کوییز تعاملی هوشمند</b>' +
          '<span class="sal-badge unverified">تا تأیید مستقل، تأییدنشده</span>' +
        '</div>' +
        '<div class="sal-grid-2">' +
          '<label class="sal-field"><span class="sal-label">درس</span><select class="sal-select" id="salQuizCatId">' + renderCategoryOptions(f.catId) + '</select></label>' +
          '<label class="sal-field"><span class="sal-label">نام درس (دلخواه)</span><input class="sal-input" id="salQuizSubject" value="' + escapeHtml(f.subject) + '" placeholder="مثلاً ریاضی یا فیزیک" /></label>' +
        '</div>' +
        '<label class="sal-field"><span class="sal-label">مبحث / زیرمبحث</span><input class="sal-input" id="salQuizTopic" value="' + escapeHtml(f.topic) + '" placeholder="مثلاً مشتق، معادلات درجه دوم…" data-testid="sal_quiz_topic_input" /></label>' +
        '<div class="sal-grid-2">' +
          '<label class="sal-field"><span class="sal-label">تعداد سوال (۱ تا ۲۰)</span><input type="number" min="1" max="20" class="sal-input" id="salQuizCount" value="' + escapeHtml(f.count) + '" /></label>' +
          '<label class="sal-field"><span class="sal-label">سطح دشواری</span>' +
            '<select class="sal-select" id="salQuizDifficulty">' +
              '<option value="easy"' + (f.difficulty === 'easy' ? ' selected' : '') + '>آسان</option>' +
              '<option value="medium"' + (f.difficulty === 'medium' ? ' selected' : '') + '>متوسط</option>' +
              '<option value="hard"' + (f.difficulty === 'hard' ? ' selected' : '') + '>دشوار</option>' +
            '</select>' +
          '</label>' +
        '</div>' +
        '<div class="sal-field"><span class="sal-label">انواع سوال</span><div class="sal-chips">' + typeChips + '</div></div>' +
        '<div>' +
          '<label class="sal-check"><input type="checkbox" id="salQuizExpl"' + (f.includeExplanations ? ' checked' : '') + ' /><span>شامل توضیح آموزشی برای هر سوال</span></label>' +
          '<label class="sal-check"><input type="checkbox" id="salQuizMistakes"' + (f.basedOnMistakes ? ' checked' : '') + ' /><span>تمرکز بر اشتباهات قبلی مرتبط (فقط خلاصه کوتاه ارسال می‌شود)</span></label>' +
          '<label class="sal-check"><input type="checkbox" id="salQuizHistory"' + (f.basedOnStudyHistory ? ' checked' : '') + ' /><span>لحاظ کردن خلاصه کوتاه وضعیت مطالعه</span></label>' +
          '<label class="sal-check"><input type="checkbox" id="salQuizTimer"' + (f.useTimer ? ' checked' : '') + ' /><span>فعال کردن زمان‌سنج اختیاری</span></label>' +
        '</div>' +
        '<div class="sal-row">' +
          '<button type="button" class="sal-btn sal-btn-primary" style="flex:1" data-sal-action="generate-quiz" data-testid="sal_generate_quiz_btn"' + (st.busy ? ' disabled' : '') + '>' +
            (st.busy && st.busyKind === 'quiz' ? '⏳ در حال طراحی سوالات…' : '✨ طراحی کوییز') +
          '</button>' +
        '</div>' +
        '<div class="sal-muted">کوییز تولیدشده به‌طور خودکار وارد تاریخچه آزمون‌ها نمی‌شود و تا زمان تأیید مستقل، به‌عنوان «تمرین تأییدنشده AI» نمایش داده می‌شود.</div>' +
      '</div>' + histHtml;
  }

  function renderQuizPreview(st) {
    var d = st.quizDraft;
    if (!d) return renderQuizSetup(st);

    var qCards = d.questions.map(function (q, idx) {
      if (st.editingQuestionIdx === idx) {
        var optsText = (q.options || []).join('\n');
        return '<div class="sal-subcard" data-testid="sal_edit_q_' + idx + '">' +
          '<b style="font-size:12.5px">ویرایش سوال ' + toFaDigits(idx + 1) + '</b>' +
          '<label class="sal-field"><span class="sal-label">متن سوال</span><textarea class="sal-textarea" id="salEditQStem">' + escapeHtml(q.question) + '</textarea></label>' +
          ((q.type === 'multiple_choice' || q.type === 'true_false')
            ? '<label class="sal-field"><span class="sal-label">گزینه‌ها (هر خط یک گزینه)</span><textarea class="sal-textarea" id="salEditQOpts">' + escapeHtml(optsText) + '</textarea></label>' +
              '<label class="sal-field"><span class="sal-label">اندیس گزینه صحیح (۰-محور)</span><input type="number" min="0" max="5" class="sal-input" id="salEditQIdx" value="' + (q.suggestedCorrectIndex !== null ? escapeHtml(q.suggestedCorrectIndex) : '') + '" /></label>'
            : '<label class="sal-field"><span class="sal-label">پاسخ نمونه</span><textarea class="sal-textarea" id="salEditQAns">' + escapeHtml(q.suggestedAnswer || '') + '</textarea></label>') +
          '<label class="sal-field"><span class="sal-label">توضیح</span><textarea class="sal-textarea" id="salEditQExpl">' + escapeHtml(q.explanation || '') + '</textarea></label>' +
          '<div class="sal-row">' +
            '<button type="button" class="sal-btn sal-btn-primary sal-btn-sm" data-sal-action="save-edit-q" data-sal-id="' + idx + '">ذخیره</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="cancel-edit-q">انصراف</button>' +
          '</div>' +
        '</div>';
      }

      return '<div class="sal-subcard" data-testid="sal_preview_q_' + idx + '">' +
        '<div class="sal-between">' +
          '<div class="sal-row">' +
            '<span class="sal-badge">سوال ' + toFaDigits(idx + 1) + ' • ' + escapeHtml(QUESTION_TYPE_LABELS[q.type] || q.type) + '</span>' +
            '<span class="sal-badge ' + (q.verified ? 'verified' : 'unverified') + '">' + (q.verified ? 'تأییدشده' : 'پیشنهاد AI تأییدنشده') + '</span>' +
          '</div>' +
          '<div class="sal-row">' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="move-q-up" data-sal-id="' + idx + '" aria-label="جابه‌جایی به بالا">↑</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="move-q-down" data-sal-id="' + idx + '" aria-label="جابه‌جایی به پایین">↓</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="edit-q" data-sal-id="' + idx + '">ویرایش</button>' +
            '<button type="button" class="sal-btn sal-btn-bad sal-btn-sm" data-sal-action="remove-q" data-sal-id="' + idx + '">حذف</button>' +
          '</div>' +
        '</div>' +
        '<div style="font-size:13.5px;line-height:1.8">' + renderSafeMathText(q.question) + '</div>' +
        ((q.options && q.options.length)
          ? '<ul style="margin:0;padding-inline-start:20px;font-size:12.5px;line-height:1.75">' +
              q.options.map(function (opt, oi) {
                var isSug = (q.suggestedCorrectIndex === oi);
                return '<li>' + renderSafeMathText(opt) + (isSug ? ' <span class="sal-badge unverified">پیشنهاد AI</span>' : '') + '</li>';
              }).join('') +
            '</ul>'
          : (q.suggestedAnswer ? '<div class="sal-muted"><b>پاسخ نمونه (تأییدنشده):</b> ' + renderSafeMathText(q.suggestedAnswer) + '</div>' : '')) +
      '</div>';
    }).join('');

    return '<div class="sal-card" data-testid="sal_quiz_preview">' +
      '<div class="sal-between">' +
        '<div><b style="font-size:14px">پیش‌نمایش کوییز: ' + escapeHtml(d.title) + '</b><div class="sal-muted">' + toFaDigits(d.questions.length) + ' سوال • دشواری: ' + escapeHtml(DIFFICULTY_LABELS[d.difficulty] || d.difficulty) + '</div></div>' +
        '<div class="sal-row">' +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="generate-quiz"' + (st.busy ? ' disabled' : '') + '>↻ تولید مجدد</button>' +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-quiz-setup">تنظیمات</button>' +
        '</div>' +
      '</div>' +
      qCards +
      '<button type="button" class="sal-btn sal-btn-primary" data-sal-action="start-quiz" data-testid="sal_start_quiz_btn">▶ شروع کوییز</button>' +
    '</div>';
  }

  function renderQuizTake(st) {
    var aq = st.activeQuiz;
    if (!aq) return renderQuizSetup(st);
    var idx = Math.max(0, Math.min(aq.questions.length - 1, aq.currentIndex));
    var q = aq.questions[idx];
    var ans = aq.answers[q.id] || { selectedIndex: null, text: '', timeSec: 0, flagged: false };
    var answeredCount = aq.questions.filter(function (item) {
      var a = aq.answers[item.id];
      if (!a) return false;
      if (item.type === 'multiple_choice' || item.type === 'true_false') return Number.isInteger(a.selectedIndex);
      return Boolean(a.text && a.text.trim());
    }).length;
    var pct = Math.round((answeredCount / Math.max(1, aq.questions.length)) * 100);

    var navStrip = aq.questions.map(function (item, ni) {
      var a = aq.answers[item.id];
      var isAns = a && ((item.type === 'multiple_choice' || item.type === 'true_false') ? Number.isInteger(a.selectedIndex) : Boolean(a.text && a.text.trim()));
      var cls = 'sal-nav-dot' + (ni === idx ? ' current' : '') + (isAns ? ' answered' : '') + (a && a.flagged ? ' flagged' : '');
      return '<button type="button" class="' + cls + '" data-sal-action="goto-q" data-sal-id="' + ni + '" data-testid="sal_nav_q_' + ni + '">' +
        toFaDigits(ni + 1) + (a && a.flagged ? '⚑' : '') + '</button>';
    }).join('');

    var inputHtml = '';
    if (q.type === 'multiple_choice' || q.type === 'true_false') {
      inputHtml = (q.options || []).map(function (opt, oi) {
        var sel = ans.selectedIndex === oi;
        return '<button type="button" class="sal-opt ' + (sel ? 'selected' : '') + '" data-sal-action="select-opt" data-sal-qid="' + escapeHtml(q.id) + '" data-sal-opt="' + oi + '" data-testid="sal_opt_' + oi + '">' +
          '<span class="sal-opt-key">' + toFaDigits(oi + 1) + '</span>' +
          '<span>' + renderSafeMathText(opt) + '</span>' +
        '</button>';
      }).join('');
    } else {
      inputHtml = '<label class="sal-field">' +
        '<span class="sal-label">پاسخ شما (این سوال پس از پایان به‌صورت دستی بررسی می‌شود)</span>' +
        '<textarea class="sal-textarea" id="salTextAnswer" data-sal-qid="' + escapeHtml(q.id) + '" placeholder="پاسخ خود را اینجا بنویسید…" data-testid="sal_text_answer_input">' + escapeHtml(ans.text || '') + '</textarea>' +
      '</label>';
    }

    return '<div class="sal-card" data-testid="sal_quiz_take">' +
      '<div class="sal-between">' +
        '<b style="font-size:13.5px">' + escapeHtml(aq.title) + '</b>' +
        '<div class="sal-row">' +
          (aq.useTimer ? '<span class="sal-badge" data-testid="sal_quiz_timer">⏱ ' + formatDurationSec(aq.elapsedSec) + '</span>' : '') +
          '<span class="sal-badge">' + toFaDigits(answeredCount) + '/' + toFaDigits(aq.questions.length) + ' پاسخ‌داده‌شده</span>' +
        '</div>' +
      '</div>' +
      '<div class="sal-progress"><span style="width:' + pct + '%"></span></div>' +
      '<div class="sal-nav-strip" role="navigation" aria-label="سوالات کوییز">' + navStrip + '</div>' +
      '<div class="sal-subcard">' +
        '<div class="sal-between">' +
          '<span class="sal-badge">سوال ' + toFaDigits(idx + 1) + ' از ' + toFaDigits(aq.questions.length) + ' • ' + escapeHtml(QUESTION_TYPE_LABELS[q.type] || q.type) + '</span>' +
          '<button type="button" class="sal-btn sal-btn-sm ' + (ans.flagged ? 'sal-btn-warn' : 'sal-btn-soft') + '" data-sal-action="flag-q" data-sal-qid="' + escapeHtml(q.id) + '" data-testid="sal_flag_q_btn">' +
            (ans.flagged ? '⚑ نشانه‌دار' : '⚐ نشانه برای مرور') +
          '</button>' +
        '</div>' +
        '<div style="font-size:14.5px;line-height:1.85;font-weight:700">' + renderSafeMathText(q.question) + '</div>' +
        inputHtml +
      '</div>' +
      '<div class="sal-between">' +
        '<div class="sal-row">' +
          '<button type="button" class="sal-btn sal-btn-soft" data-sal-action="goto-q" data-sal-id="' + (idx - 1) + '"' + (idx <= 0 ? ' disabled' : '') + '>→ قبلی</button>' +
          '<button type="button" class="sal-btn sal-btn-soft" data-sal-action="goto-q" data-sal-id="' + (idx + 1) + '"' + (idx >= aq.questions.length - 1 ? ' disabled' : '') + '>بعدی ←</button>' +
        '</div>' +
        '<button type="button" class="sal-btn sal-btn-primary" data-sal-action="finish-quiz" data-testid="sal_finish_quiz_btn">✓ پایان و نمایش نتیجه</button>' +
      '</div>' +
    '</div>';
  }

  function renderQuizResults(st) {
    var res = st.quizResults;
    if (!res) return renderQuizSetup(st);

    var topicHtml = res.topicBreakdownAvailable && res.byTopic.length
      ? '<div class="sal-subcard"><b style="font-size:12.5px">تفکیک بر اساس مبحث (فقط سوالات دارای برچسب مبحث)</b>' +
          res.byTopic.map(function (t) {
            return '<div class="sal-between" style="font-size:12px"><span>' + escapeHtml(t.topic) + '</span>' +
              '<span>تعداد: ' + toFaDigits(t.total) + ' • تطابق تأییدنشده: ' + toFaDigits(t.unverifiedMatch) +
              (t.verifiedCorrect ? (' • درست تأییدشده: ' + toFaDigits(t.verifiedCorrect)) : '') +
              ' • بی‌پاسخ: ' + toFaDigits(t.unanswered) + '</span></div>';
          }).join('') +
        '</div>'
      : '<div class="sal-muted">تفکیک مبحثی نمایش داده نشد چون برچسب مبحث برای این سوالات وجود نداشت.</div>';

    var detailHtml = res.questionResults.map(function (qr) {
      var stBadge = qr.status === 'verified_correct' ? '<span class="sal-badge verified">درست (کلید تأییدشده)</span>'
        : qr.status === 'verified_incorrect' ? '<span class="sal-badge bad">نادرست (کلید تأییدشده)</span>'
          : qr.status === 'unverified_match' ? '<span class="sal-badge unverified">مطابق کلید AI (تأییدنشده)</span>'
            : qr.status === 'unverified_mismatch' ? '<span class="sal-badge bad">متفاوت با کلید AI (تأییدنشده)</span>'
              : qr.status === 'manual_review' ? '<span class="sal-badge">نیازمند بررسی دستی</span>'
                : qr.status === 'missing_key' ? '<span class="sal-badge unverified">فاقد کلید</span>'
                  : '<span class="sal-badge">بی‌پاسخ</span>';

      return '<div class="sal-subcard">' +
        '<div class="sal-between"><span class="sal-badge">سوال ' + toFaDigits(qr.index + 1) + ' • ' + formatDurationSec(qr.timeSec) + '</span>' + stBadge + '</div>' +
        '<div style="font-size:13px;line-height:1.8">' + renderSafeMathText(qr.question) + '</div>' +
        (qr.userText ? '<div class="sal-muted"><b>پاسخ شما:</b> ' + renderSafeMathText(qr.userText) + '</div>' : '') +
        (qr.suggestedAnswer ? '<div class="sal-muted"><b>پاسخ پیشنهادی (' + (qr.verified ? 'تأییدشده' : 'تأییدنشده AI') + '):</b> ' + renderSafeMathText(qr.suggestedAnswer) + '</div>' : '') +
        (qr.explanation ? '<div class="sal-muted"><b>توضیح (' + (qr.verified ? 'تأییدشده' : 'تأییدنشده AI') + '):</b> ' + renderSafeMathText(qr.explanation) + '</div>' : '') +
      '</div>';
    }).join('');

    return '<div class="sal-card" data-testid="sal_quiz_results">' +
      '<div class="sal-between">' +
        '<b style="font-size:14.5px">نتیجه تمرین: ' + escapeHtml(res.title) + '</b>' +
        '<span class="sal-badge unverified">منبع: تمرین AI</span>' +
      '</div>' +
      '<div class="sal-banner warn">' + escapeHtml(res.disclaimer || '') + '</div>' +
      '<div class="sal-stat-grid">' +
        '<div class="sal-stat"><b>' + toFaDigits(res.totalQuestions) + '</b><span>کل سوالات</span></div>' +
        '<div class="sal-stat"><b>' + toFaDigits(res.answeredCount) + '</b><span>پاسخ‌داده‌شده</span></div>' +
        '<div class="sal-stat"><b>' + toFaDigits(res.unansweredCount) + '</b><span>بی‌پاسخ</span></div>' +
        '<div class="sal-stat"><b>' + toFaDigits(res.unverifiedMatchCount || 0) + '</b><span>مطابق کلید AI</span></div>' +
        '<div class="sal-stat"><b>' + toFaDigits(res.manualReviewCount || 0) + '</b><span>بررسی دستی</span></div>' +
        '<div class="sal-stat"><b>' + formatDurationSec(res.elapsedSec) + '</b><span>زمان کل</span></div>' +
      '</div>' +
      topicHtml +
      '<div class="sal-row">' +
        '<button type="button" class="sal-btn sal-btn-primary sal-btn-sm" data-sal-action="save-quiz-to-exams" data-testid="sal_save_exam_btn"' + (res.savedToExams ? ' disabled' : '') + '>' +
          (res.savedToExams ? '✓ در تاریخچه ذخیره شد' : '💾 ذخیره با برچسب تمرین AI') +
        '</button>' +
        (res.recommendedReviewQuestions && res.recommendedReviewQuestions.length
          ? '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="mistakes-to-cards">🃏 تبدیل سوالات مرور به فلش‌کارت</button>'
          : '') +
        '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-quiz-setup">کوییز جدید</button>' +
      '</div>' +
      detailHtml +
    '</div>';
  }

  function renderCardsSetup(st) {
    var f = st.cardForm;
    var exams = controller ? controller.readHostExams() : [];
    var examOptions = exams.slice(0, 20).map(function (ex) {
      return '<option value="' + escapeHtml(ex.id) + '"' + (String(f.selectedExamId) === String(ex.id) ? ' selected' : '') + '>' +
        escapeHtml(ex.title || ('آزمون ' + ex.id)) + '</option>';
    }).join('');

    return '<div class="sal-card" data-testid="sal_cards_setup">' +
      '<div class="sal-between">' +
        '<b style="font-size:14px">تولید فلش‌کارت هوشمند</b>' +
        '<div class="sal-row">' +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-cards-browse" data-testid="sal_browse_cards_btn">📚 مرور کارت‌ها (' + toFaDigits(controller.readHostCards().length) + ')</button>' +
        '</div>' +
      '</div>' +
      '<div class="sal-grid-2">' +
        '<label class="sal-field"><span class="sal-label">درس</span><select class="sal-select" id="salCardCatId">' + renderCategoryOptions(f.catId) + '</select></label>' +
        '<label class="sal-field"><span class="sal-label">نام درس (دلخواه)</span><input class="sal-input" id="salCardSubject" value="' + escapeHtml(f.subject) + '" placeholder="مثلاً زیست‌شناسی" /></label>' +
      '</div>' +
      '<div class="sal-grid-2">' +
        '<label class="sal-field"><span class="sal-label">مبحث</span><input class="sal-input" id="salCardTopic" value="' + escapeHtml(f.topic) + '" placeholder="مثلاً ژنتیک یا فتوسنتز" /></label>' +
        '<label class="sal-field"><span class="sal-label">تعداد کارت</span><input type="number" min="1" max="20" class="sal-input" id="salCardCount" value="' + escapeHtml(f.count) + '" /></label>' +
      '</div>' +
      '<label class="sal-field"><span class="sal-label">منبع تولید</span>' +
        '<select class="sal-select" id="salCardSource">' +
          '<option value="topic"' + (f.sourceMode === 'topic' ? ' selected' : '') + '>مبحث انتخاب‌شده</option>' +
          '<option value="mistakes"' + (f.sourceMode === 'mistakes' ? ' selected' : '') + '>اشتباهات قبلی مرتبط</option>' +
          '<option value="exam"' + (f.sourceMode === 'exam' ? ' selected' : '') + '>خلاصه آزمون انتخاب‌شده</option>' +
          '<option value="snippet"' + (f.sourceMode === 'snippet' ? ' selected' : '') + '>متن / یادداشت دلخواه</option>' +
        '</select>' +
      '</label>' +
      (f.sourceMode === 'exam'
        ? '<label class="sal-field"><span class="sal-label">انتخاب آزمون</span><select class="sal-select" id="salCardExamId"><option value="">انتخاب کنید…</option>' + examOptions + '</select></label>'
        : '') +
      (f.sourceMode === 'snippet'
        ? '<label class="sal-field"><span class="sal-label">متن مرجع</span><textarea class="sal-textarea" id="salCardSnippet" placeholder="بخشی از درس یا توضیح دستیار را وارد کنید…">' + escapeHtml(f.sourceSnippet) + '</textarea></label>'
        : '') +
      '<button type="button" class="sal-btn sal-btn-primary" data-sal-action="generate-cards" data-testid="sal_generate_cards_btn"' + (st.busy ? ' disabled' : '') + '>' +
        (st.busy && st.busyKind === 'cards' ? '⏳ در حال ساخت فلش‌کارت…' : '✨ ساخت پیش‌نویس فلش‌کارت') +
      '</button>' +
      '<div class="sal-muted">کارت‌های ساخته‌شده فقط پس از بازبینی و تأیید شما در بانک فلش‌کارت‌ها ذخیره می‌شوند و کارت‌های تکراری به‌صورت خودکار حذف می‌شوند.</div>' +
    '</div>';
  }

  function renderCardsPreview(st) {
    var d = st.cardDraft;
    if (!d) return renderCardsSetup(st);

    var listHtml = d.cards.map(function (c, idx) {
      if (st.editingCardIdx === idx) {
        return '<div class="sal-subcard">' +
          '<label class="sal-field"><span class="sal-label">روی کارت (پرسش)</span><textarea class="sal-textarea" id="salEditCFront">' + escapeHtml(c.front) + '</textarea></label>' +
          '<label class="sal-field"><span class="sal-label">پشت کارت (پاسخ)</span><textarea class="sal-textarea" id="salEditCBack">' + escapeHtml(c.back) + '</textarea></label>' +
          '<div class="sal-row">' +
            '<button type="button" class="sal-btn sal-btn-primary sal-btn-sm" data-sal-action="save-edit-card" data-sal-id="' + idx + '">ذخیره</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="cancel-edit-card">انصراف</button>' +
          '</div>' +
        '</div>';
      }
      return '<div class="sal-subcard" data-testid="sal_preview_card_' + idx + '">' +
        '<div class="sal-between">' +
          '<span class="sal-badge unverified">کارت ' + toFaDigits(idx + 1) + ' • پیشنهاد AI</span>' +
          '<div class="sal-row">' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="move-c-up" data-sal-id="' + idx + '" aria-label="بالا">↑</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="move-c-down" data-sal-id="' + idx + '" aria-label="پایین">↓</button>' +
            '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="edit-card" data-sal-id="' + idx + '">ویرایش</button>' +
            '<button type="button" class="sal-btn sal-btn-bad sal-btn-sm" data-sal-action="remove-card" data-sal-id="' + idx + '">حذف</button>' +
          '</div>' +
        '</div>' +
        '<div style="font-weight:700;font-size:13.5px">' + renderSafeMathText(c.front) + '</div>' +
        '<div class="sal-muted">' + renderSafeMathText(c.back) + '</div>' +
      '</div>';
    }).join('');

    return '<div class="sal-card" data-testid="sal_cards_preview">' +
      '<div class="sal-between">' +
        '<b style="font-size:14px">بازبینی فلش‌کارت‌ها (' + toFaDigits(d.cards.length) + ')</b>' +
        '<div class="sal-row">' +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="generate-cards">↻ تولید مجدد</button>' +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-cards-setup">بازگشت</button>' +
        '</div>' +
      '</div>' +
      listHtml +
      '<button type="button" class="sal-btn sal-btn-primary" data-sal-action="save-approved-cards" data-testid="sal_save_cards_btn">✓ تأیید و ذخیره در فلش‌کارت‌ها</button>' +
    '</div>';
  }

  function renderCardFilterChips(activeFilter) {
    var defs = [
      { id: 'all', label: 'همه' },
      { id: 'needs_review', label: 'نیاز به مرور' },
      { id: 'difficult', label: 'دشوار' },
      { id: 'known', label: 'بلدم' },
      { id: 'ai_generated', label: 'ساخت AI' }
    ];
    return '<div class="sal-chips">' + defs.map(function (df) {
      return '<button type="button" class="sal-chip ' + (activeFilter === df.id ? 'active' : '') + '" data-sal-action="filter-cards" data-sal-id="' + df.id + '">' + df.label + '</button>';
    }).join('') + '</div>';
  }

  function renderCardsBrowse(st) {
    var list = controller.getFilteredCards();
    var items = list.length
      ? list.map(function (c) {
          var meta = st.cardReviewMeta[String(c.id)] || {};
          var status = meta.status || c.reviewStatus || 'new';
          var isAi = c.source === 'ai_generated' || meta.sourceType === 'ai_generated';
          return '<div class="sal-subcard">' +
            '<div class="sal-between">' +
              '<div class="sal-row">' +
                '<span class="sal-badge">' + escapeHtml(CARD_STATUS_LABELS[status] || status) + '</span>' +
                (isAi ? '<span class="sal-badge unverified">AI</span>' : '') +
              '</div>' +
              '<div class="sal-row">' +
                '<button type="button" class="sal-btn sal-btn-ok sal-btn-sm" data-sal-action="mark-card" data-sal-cid="' + escapeHtml(c.id) + '" data-sal-status="known">بلدم</button>' +
                '<button type="button" class="sal-btn sal-btn-warn sal-btn-sm" data-sal-action="mark-card" data-sal-cid="' + escapeHtml(c.id) + '" data-sal-status="difficult">دشوار</button>' +
              '</div>' +
            '</div>' +
            '<div style="font-weight:700;font-size:13.5px">' + renderSafeMathText(c.front) + '</div>' +
            '<div class="sal-muted">' + renderSafeMathText(c.back) + '</div>' +
          '</div>';
        }).join('')
      : '<div class="sal-muted" style="text-align:center;padding:18px 8px">کارتی با این فیلتر پیدا نشد.</div>';

    return '<div class="sal-card" data-testid="sal_cards_browse">' +
      '<div class="sal-between">' +
        '<b style="font-size:14px">کارت‌های ذخیره‌شده (' + toFaDigits(list.length) + ')</b>' +
        '<div class="sal-row">' +
          (list.length ? '<button type="button" class="sal-btn sal-btn-primary sal-btn-sm" data-sal-action="start-card-study" data-testid="sal_start_study_btn">▶ مرور با کارت</button>' : '') +
          '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-cards-setup">+ ساخت با AI</button>' +
        '</div>' +
      '</div>' +
      renderCardFilterChips(st.cardFilter) +
      '<div class="sal-muted">وضعیت‌های «بلدم / دشوار / نیاز به مرور» برای تمرین دستی شما ذخیره می‌شوند و ادعای الگوریتم علمی فاصله‌دار ندارند.</div>' +
      items +
    '</div>';
  }

  function renderCardsStudy(st) {
    var q = st.studyQueue || [];
    if (!q.length) {
      return '<div class="sal-card"><div class="sal-muted">کارتی در این صف برای مرور نیست.</div>' +
        '<button type="button" class="sal-btn sal-btn-soft" data-sal-action="go-cards-browse">بازگشت به لیست</button></div>';
    }
    var idx = Math.max(0, Math.min(q.length - 1, st.studyIndex));
    var card = q[idx];
    return '<div class="sal-card" data-testid="sal_cards_study">' +
      '<div class="sal-between">' +
        '<b style="font-size:14px">مرور فلش‌کارت (' + toFaDigits(idx + 1) + ' از ' + toFaDigits(q.length) + ')</b>' +
        '<button type="button" class="sal-btn sal-btn-soft sal-btn-sm" data-sal-action="go-cards-browse">لیست کارت‌ها</button>' +
      '</div>' +
      renderCardFilterChips(st.cardFilter) +
      '<div class="sal-flashcard ' + (st.studyFlipped ? 'flipped' : '') + '" role="button" tabindex="0" data-sal-action="flip-card" data-testid="sal_study_flip_surface">' +
        '<span class="sal-badge">' + (st.studyFlipped ? 'پشت کارت (پاسخ)' : 'روی کارت (برای نمایش پاسخ لمس کنید)') + '</span>' +
        '<div class="sal-flashcard-text">' + renderSafeMathText(st.studyFlipped ? card.back : card.front) + '</div>' +
      '</div>' +
      (st.studyFlipped
        ? '<div class="sal-grid-2" style="grid-template-columns:repeat(3,1fr)">' +
            '<button type="button" class="sal-btn sal-btn-ok" data-sal-action="mark-card" data-sal-cid="' + escapeHtml(card.id) + '" data-sal-status="known" data-testid="sal_mark_known_btn">✓ بلدم</button>' +
            '<button type="button" class="sal-btn sal-btn-soft" data-sal-action="mark-card" data-sal-cid="' + escapeHtml(card.id) + '" data-sal-status="needs_review">↻ مرور مجدد</button>' +
            '<button type="button" class="sal-btn sal-btn-warn" data-sal-action="mark-card" data-sal-cid="' + escapeHtml(card.id) + '" data-sal-status="difficult" data-testid="sal_mark_difficult_btn">! دشوار</button>' +
          '</div>'
        : '<button type="button" class="sal-btn sal-btn-primary" data-sal-action="flip-card">نمایش پاسخ</button>') +
    '</div>';
  }

  function renderHtml() {
    ensureStylesInjected();
    if (!controller) return '<div class="sal-shell"><div class="sal-banner bad">ماژول تمرین هوشمند بارگذاری نشد.</div></div>';
    var st = controller.state;
    var body = '';
    switch (st.subView) {
      case 'quiz_preview': body = renderQuizPreview(st); break;
      case 'quiz_take': body = renderQuizTake(st); break;
      case 'quiz_results': body = renderQuizResults(st); break;
      case 'cards_setup': body = renderCardsSetup(st); break;
      case 'cards_preview': body = renderCardsPreview(st); break;
      case 'cards_browse': body = renderCardsBrowse(st); break;
      case 'cards_study': body = renderCardsStudy(st); break;
      default: body = renderQuizSetup(st);
    }

    return '<div id="salRoot" class="sal-shell" data-testid="sal_root">' +
      '<div class="sal-mode-tabs" role="tablist" aria-label="حالت تمرین هوشمند">' +
        '<button type="button" class="sal-mode-btn ' + (st.mode === 'quiz' ? 'active' : '') + '" data-sal-action="mode-quiz" data-testid="sal_mode_quiz" role="tab">📝 کوییز تعاملی</button>' +
        '<button type="button" class="sal-mode-btn ' + (st.mode === 'cards' ? 'active' : '') + '" data-sal-action="mode-cards" data-testid="sal_mode_cards" role="tab">🃏 فلش‌کارت هوشمند</button>' +
      '</div>' +
      (st.errorMsg ? '<div class="sal-banner bad" role="alert">' + escapeHtml(st.errorMsg) + '</div>' : '') +
      (st.noticeMsg ? '<div class="sal-banner ok">' + escapeHtml(st.noticeMsg) + '</div>' : '') +
      body +
    '</div>';
  }

  function syncQuizFormFromDom() {
    if (typeof document === 'undefined' || !controller) return;
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : undefined; };
    var chk = function (id) { var el = document.getElementById(id); return el ? Boolean(el.checked) : undefined; };
    var catId = val('salQuizCatId');
    if (catId !== undefined) {
      controller.updateQuizForm({
        catId: Number(catId) || 0,
        subject: val('salQuizSubject'),
        topic: val('salQuizTopic'),
        count: Math.max(1, Math.min(20, Number(val('salQuizCount')) || 5)),
        difficulty: val('salQuizDifficulty') || 'medium',
        includeExplanations: chk('salQuizExpl'),
        basedOnMistakes: chk('salQuizMistakes'),
        basedOnStudyHistory: chk('salQuizHistory'),
        useTimer: chk('salQuizTimer')
      });
    }
  }

  function syncCardFormFromDom() {
    if (typeof document === 'undefined' || !controller) return;
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : undefined; };
    var catId = val('salCardCatId');
    if (catId !== undefined) {
      controller.updateCardForm({
        catId: Number(catId) || 0,
        subject: val('salCardSubject'),
        topic: val('salCardTopic'),
        count: Math.max(1, Math.min(20, Number(val('salCardCount')) || 5)),
        sourceMode: val('salCardSource') || 'topic',
        selectedExamId: val('salCardExamId') || controller.state.cardForm.selectedExamId || '',
        sourceSnippet: val('salCardSnippet') !== undefined ? val('salCardSnippet') : controller.state.cardForm.sourceSnippet
      });
    }
  }

  function bindListeners() {
    if (listenersBound || typeof document === 'undefined') return;
    listenersBound = true;

    document.addEventListener('click', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[data-sal-action]') : null;
      if (!target || !controller) return;
      var root = document.getElementById('salRoot');
      if (!root || !root.contains(target)) return;

      var action = target.getAttribute('data-sal-action');
      var id = target.getAttribute('data-sal-id') || '';

      switch (action) {
        case 'mode-quiz': controller.setMode('quiz'); break;
        case 'mode-cards': controller.setMode('cards'); break;
        case 'go-quiz-setup': controller.setSubView('quiz_setup'); break;
        case 'go-cards-setup': controller.setSubView('cards_setup'); break;
        case 'go-cards-browse': controller.setSubView('cards_browse'); break;
        case 'start-card-study': controller.setSubView('cards_study'); break;
        case 'toggle-qtype':
          syncQuizFormFromDom();
          controller.toggleQuizQuestionType(id);
          break;
        case 'generate-quiz':
          syncQuizFormFromDom();
          controller.generateQuiz();
          break;
        case 'edit-q':
          controller.state.editingQuestionIdx = Number(id);
          if (onHostRepaint) onHostRepaint();
          break;
        case 'cancel-edit-q':
          controller.state.editingQuestionIdx = -1;
          if (onHostRepaint) onHostRepaint();
          break;
        case 'save-edit-q': {
          var qIdx = Number(id);
          var stemEl = document.getElementById('salEditQStem');
          var optsEl = document.getElementById('salEditQOpts');
          var cIdxEl = document.getElementById('salEditQIdx');
          var ansEl = document.getElementById('salEditQAns');
          var expEl = document.getElementById('salEditQExpl');
          var patch = {};
          if (stemEl) patch.question = stemEl.value;
          if (optsEl) patch.options = optsEl.value.split('\n');
          if (cIdxEl) patch.suggestedCorrectIndex = cIdxEl.value === '' ? null : Number(cIdxEl.value);
          if (ansEl) patch.suggestedAnswer = ansEl.value;
          if (expEl) patch.explanation = expEl.value;
          controller.updateDraftQuestion(qIdx, patch);
          break;
        }
        case 'remove-q': controller.removeDraftQuestion(Number(id)); break;
        case 'move-q-up': controller.moveDraftQuestion(Number(id), -1); break;
        case 'move-q-down': controller.moveDraftQuestion(Number(id), 1); break;
        case 'start-quiz': controller.startQuizFromDraft(); break;
        case 'resume-quiz': controller.resumeActiveQuiz(); break;
        case 'discard-quiz':
          showConfirm('حذف کوییز ناتمام', 'پاسخ‌های ذخیره‌شده این کوییز حذف شوند؟', function () {
            controller.discardActiveQuiz();
          }, 'حذف', true);
          break;
        case 'goto-q': controller.goToQuestion(Number(id)); break;
        case 'select-opt':
          controller.selectAnswer(target.getAttribute('data-sal-qid'), Number(target.getAttribute('data-sal-opt')));
          break;
        case 'flag-q':
          controller.toggleFlagQuestion(target.getAttribute('data-sal-qid'));
          break;
        case 'finish-quiz':
          showConfirm('پایان کوییز', 'آیا از ثبت نهایی و پایان کوییز مطمئن هستید؟', function () {
            controller.finishQuiz(true);
          }, 'پایان کوییز', false);
          break;
        case 'save-quiz-to-exams':
          showConfirm('ذخیره در تاریخچه آزمون‌ها', 'این کوییز با برچسب «تمرین AI» ذخیره می‌شود و در آمار رسمی آزمون‌ها لحاظ نخواهد شد. ادامه می‌دهید؟', function () {
            controller.saveResultsToExamHistory(true);
          }, 'ذخیره', false);
          break;
        case 'mistakes-to-cards': controller.createFlashcardsFromQuizMistakes(); break;
        case 'generate-cards':
          syncCardFormFromDom();
          controller.generateFlashcards();
          break;
        case 'edit-card':
          controller.state.editingCardIdx = Number(id);
          if (onHostRepaint) onHostRepaint();
          break;
        case 'cancel-edit-card':
          controller.state.editingCardIdx = -1;
          if (onHostRepaint) onHostRepaint();
          break;
        case 'save-edit-card': {
          var cf = document.getElementById('salEditCFront');
          var cb = document.getElementById('salEditCBack');
          controller.updateDraftCard(Number(id), {
            front: cf ? cf.value : '',
            back: cb ? cb.value : ''
          });
          break;
        }
        case 'remove-card': controller.removeDraftCard(Number(id)); break;
        case 'move-c-up': controller.moveDraftCard(Number(id), -1); break;
        case 'move-c-down': controller.moveDraftCard(Number(id), 1); break;
        case 'save-approved-cards':
          showConfirm('ذخیره فلش‌کارت‌ها', 'کارت‌های غیرتکراری این پیش‌نویس به بانک فلش‌کارت‌های شما اضافه می‌شوند. ادامه می‌دهید؟', function () {
            controller.approveAndSaveCards(true);
          }, 'تأیید و ذخیره', false);
          break;
        case 'filter-cards': controller.setCardFilter(id); break;
        case 'flip-card': controller.flipStudyCard(); break;
        case 'mark-card':
          controller.markCardStatus(target.getAttribute('data-sal-cid'), target.getAttribute('data-sal-status'));
          break;
      }
    });

    document.addEventListener('change', function (ev) {
      if (!controller || !ev.target) return;
      var root = document.getElementById('salRoot');
      if (!root || !root.contains(ev.target)) return;
      if (ev.target.id === 'salCardSource') {
        syncCardFormFromDom();
        if (onHostRepaint) onHostRepaint();
      } else if (ev.target.id === 'salQuizCatId') {
        syncQuizFormFromDom();
        if (onHostRepaint) onHostRepaint();
      } else if (ev.target.id === 'salCardCatId') {
        syncCardFormFromDom();
        if (onHostRepaint) onHostRepaint();
      }
    });

    document.addEventListener('input', function (ev) {
      if (!controller || !ev.target) return;
      if (ev.target.id === 'salTextAnswer') {
        controller.setTextAnswer(ev.target.getAttribute('data-sal-qid'), ev.target.value);
      }
    });
  }

  function init(deps) {
    hostDeps = Object.assign({}, hostDeps, deps || {});
    onHostRepaint = typeof hostDeps.onChange === 'function' ? hostDeps.onChange : null;
    ensureStylesInjected();
    if (!controller) {
      controller = createLearningController({
        aiCore: global.SMART_AI || null,
        providers: global.SMART_AI_PROVIDERS || null,
        intelligence: global.SMART_AI_INTELLIGENCE || null,
        hostDeps: hostDeps,
        onTick: typeof hostDeps.onTick === 'function' ? hostDeps.onTick : null,
        onChange: function () {
          if (onHostRepaint) onHostRepaint();
        }
      });
    }
    bindListeners();
    return controller.init();
  }

  function handleBack() {
    if (!controller) return false;
    var sv = controller.state.subView;
    if (controller.state.editingQuestionIdx >= 0) {
      controller.state.editingQuestionIdx = -1;
      if (onHostRepaint) onHostRepaint();
      return true;
    }
    if (controller.state.editingCardIdx >= 0) {
      controller.state.editingCardIdx = -1;
      if (onHostRepaint) onHostRepaint();
      return true;
    }
    if (sv === 'quiz_take' || sv === 'quiz_preview' || sv === 'quiz_results') {
      controller.setSubView('quiz_setup');
      return true;
    }
    if (sv === 'cards_study') {
      controller.setSubView('cards_browse');
      return true;
    }
    if (sv === 'cards_preview' || sv === 'cards_browse') {
      controller.setSubView('cards_setup');
      return true;
    }
    return false;
  }

  var api = {
    version: '3.2.0-ai-learning',
    QUESTION_TYPE_LABELS: QUESTION_TYPE_LABELS,
    DIFFICULTY_LABELS: DIFFICULTY_LABELS,
    CARD_STATUS_LABELS: CARD_STATUS_LABELS,
    LEARNING_CSS: LEARNING_CSS,
    PREF_KEYS: {
      ACTIVE_QUIZ: PREF_ACTIVE_QUIZ,
      QUIZ_HISTORY: PREF_QUIZ_HISTORY,
      CARD_REVIEW_META: PREF_CARD_REVIEW_META
    },
    renderSafeMathText: renderSafeMathText,
    applyMathToEscapedText: applyMathToEscapedText,
    createLearningController: createLearningController,
    init: init,
    render: renderHtml,
    onEnter: function () { if (controller && onHostRepaint) onHostRepaint(); },
    onTeacherAction: function (actionType, contextText) {
      if (!controller) return { ok: false };
      return controller.startFromTeacherAction(actionType, contextText);
    },
    onAppHidden: function () { if (controller) controller.onAppHidden(); },
    onAppResume: function () { if (controller) controller.onAppResume(); },
    handleBack: handleBack,
    getController: function () { return controller; }
  };

  global.SMART_AI_LEARNING = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
