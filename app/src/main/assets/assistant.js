(function (global) {
  'use strict';

  var callbacks = Object.create(null);
  var planDraft = null;
  var downloadPercent = 0;
  var dayNames = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
  var MODEL_BYTES = 344686592;

  function ctx() { return global.__PAG_ASSISTANT_CONTEXT || null; }
  function esc(value) {
    var c = ctx();
    return c && typeof c.esc === 'function' ? c.esc(String(value == null ? '' : value)) :
      String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
      });
  }
  function fa(value) {
    var c = ctx();
    return c && typeof c.fa === 'function' ? c.fa(value) : String(value);
  }
  function bridge() { return global.AndroidBridge || null; }
  function db() { var c = ctx(); return c && c.DB ? c.DB : null; }
  function ui() { var c = ctx(); return c && c.UI ? c.UI : null; }
  function save() { var c = ctx(); return !!(c && c.saveDB && c.saveDB()); }
  function render(preserve) { var c = ctx(); if (c && c.renderAll) c.renderAll(preserve !== false); }
  function toast(message, type) { var c = ctx(); if (c && c.toast) c.toast(message, type || ''); }

  function ensureThreadStore() {
    var d = db();
    if (!d) return null;
    if (!d.meta || typeof d.meta !== 'object') d.meta = {};
    if (!Array.isArray(d.meta.assistantThreads)) d.meta.assistantThreads = [];
    var list = d.meta.assistantThreads;
    list = list.filter(function (x) { return x && typeof x === 'object' && typeof x.id === 'string' && Array.isArray(x.messages); });
    d.meta.assistantThreads = list.slice(-20);
    var active = d.meta.assistantActiveThreadId;
    var current = list.find(function (x) { return x.id === active; });
    if (!current) {
      current = makeThread();
      list.push(current);
      d.meta.assistantActiveThreadId = current.id;
    }
    return current;
  }

  function makeThread() {
    return { id: 'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7), title: 'گفتگوی جدید', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
  }

  function activeThread() {
    var d = db();
    if (!d) return null;
    var t = ensureThreadStore();
    if (t && d.meta.assistantActiveThreadId !== t.id) d.meta.assistantActiveThreadId = t.id;
    return t;
  }

  function addMessage(thread, role, content, pending) {
    if (!thread) return null;
    var msg = { id: 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7), role: role, content: String(content || ''), createdAt: Date.now(), pending: !!pending };
    thread.messages.push(msg);
    if (thread.messages.length > 100) thread.messages = thread.messages.slice(-100);
    thread.updatedAt = Date.now();
    if (role === 'user' && thread.title === 'گفتگوی جدید') thread.title = String(content || '').slice(0, 32) || 'گفتگوی جدید';
    return msg;
  }

  function getModelStatus() {
    var b = bridge();
    if (!b || typeof b.aiStatus !== 'function') return { available: false, supported: false, modelExists: false, downloading: false };
    try {
      var value = b.aiStatus();
      var status = typeof value === 'string' ? JSON.parse(value || '{}') : value;
      status = status || {};
      status.available = true;
      return status;
    } catch (e) {
      return { available: true, supported: false, modelExists: false, downloading: false, reason: 'وضعیت مدل قابل دریافت نیست.' };
    }
  }

  function normalizeDigits(value) {
    return String(value || '').replace(/[۰-۹]/g, function (d) { return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); })
      .replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); });
  }

  function parseTime(value) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
    if (!m) return null;
    var h = Number(m[1]), min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  function timeText(minutes) {
    var h = Math.floor(minutes / 60), m = minutes % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function plannerIntent(text) {
    var s = normalizeDigits(text).toLowerCase();
    return /(برنامه.?ریزی|برنامه هفتگی|برنامه برای هفته|برام برنامه|برنامه بده|زمان.?بندی هفته)/.test(s);
  }

  function parsePlannerRequest(text) {
    var c = ctx(), d = db();
    var s = normalizeDigits(text).toLowerCase();
    var hoursMatch = /(\d+(?:\.\d+)?)\s*ساعت/.exec(s);
    var hours = hoursMatch ? Number(hoursMatch[1]) : Number((d && d.settings && d.settings.dailyGoalHours) || 4);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 8) hours = 4;
    var chosenDays = [];
    var range = /(?:^|[^آ-ی])(شنبه|یکشنبه|دوشنبه|سه.?شنبه|چهارشنبه|پنجشنبه|جمعه)\s*تا\s*(شنبه|یکشنبه|دوشنبه|سه.?شنبه|چهارشنبه|پنجشنبه|جمعه)(?:$|[^آ-ی])/.exec(s);
    if (range) {
      var canon = function (x) { return String(x).replace(/[\s\u200c]/g, ''); };
      var a = dayNames.findIndex(function (x) { return canon(x) === canon(range[1]); });
      var b = dayNames.findIndex(function (x) { return canon(x) === canon(range[2]); });
      if (a >= 0 && b >= 0) {
        var i = a;
        while (true) { chosenDays.push(i); if (i === b) break; i = (i + 1) % 7; if (chosenDays.length > 7) break; }
      }
    } else {
      dayNames.forEach(function (name, i) {
        var token = name.replace('سه‌شنبه', 'سه\\s*شنبه').replace(/[.*+?^${}()|[\\]\\]/g, '\\      dayNames.forEach(function (name, i) {
        var variants = [name, name.replace('سه‌شنبه', 'سه شنبه')];
        if (variants.some(function (v) { return s.indexOf(v) >= 0; })) chosenDays.push(i);
      });');
        var re = new RegExp('(^|[^آ-ی])' + token + '($|[^آ-ی])');
        if (re.test(s.replace(/\u200c/g, ''))) chosenDays.push(i);
      });
    }
    if (!chosenDays.length) chosenDays = [0, 1, 2, 3, 4, 5, 6];

    var subjects = [];
    var subjectMatch = /(?:درس(?:‌?ها)?|مباحث)\s*[:：]\s*([^؛\n]+)/.exec(text);
    if (subjectMatch) subjects = subjectMatch[1].split(/[،,؛]/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (!subjects.length && d && Array.isArray(d.categories)) {
      subjects = d.categories.map(function (x) { return x && x.name; }).filter(Boolean);
    }
    subjects = Array.from(new Set(subjects)).slice(0, 12);
    if (!subjects.length) return { ok: false, need: 'subjects', hours: hours, days: chosenDays };

    var startMatch = /(?:از ساعت|شروع از)\s*(\d{1,2})(?::(\d{2}))?/.exec(s);
    var startMinute = startMatch ? Number(startMatch[1]) * 60 + Number(startMatch[2] || 0) : 16 * 60;
    if (!Number.isFinite(startMinute) || startMinute < 6 * 60 || startMinute > 21 * 60) startMinute = 16 * 60;
    var endMinute = 22 * 60;
    var dates = c && c.weekDays ? c.weekDays(1) : [];
    if (!Array.isArray(dates) || dates.length !== 7) return { ok: false, need: 'dates' };

    var tasks = [];
    var skipped = [];
    chosenDays.forEach(function (dayIndex) {
      var date = dates[dayIndex];
      var existing = (d.tasks || []).filter(function (t) { return t && t.kind === 'day' && t.date === date && t.mode === 'time'; });
      var busy = existing.map(function (t) {
        return { start: parseTime(t.from), end: parseTime(t.to) };
      }).filter(function (x) { return x.start !== null && x.end !== null && x.end > x.start; });
      var cursor = startMinute;
      var sessionCount = Math.max(1, Math.ceil(hours));
      for (var n = 0; n < sessionCount; n++) {
        var duration = Math.min(60, Math.max(30, Math.round((hours * 60) - n * 60)));
        var found = false;
        while (cursor + duration <= endMinute) {
          var collision = busy.find(function (x) { return cursor < x.end && cursor + duration > x.start; });
          if (!collision) { found = true; break; }
          cursor = collision.end + 15;
        }
        if (!found) { skipped.push(dayNames[dayIndex]); break; }
        var subject = subjects[(dayIndex + n) % subjects.length];
        var category = (d.categories || []).find(function (x) { return x && x.name === subject; });
        var task = {
          kind: 'day', date: date, done: false, doneDay: null, spent: 0, srcId: null,
          title: subject + ' — مطالعه', desc: 'پیشنهاد دستیار برای برنامه هفتگی',
          catId: category ? category.id : 0, actType: 'study', testCount: 0,
          mode: 'time', from: timeText(cursor), to: timeText(cursor + duration),
          repeatWeekly: false, excludeFromStats: false, excludeFromStudyTime: false,
          updatedAt: Date.now()
        };
        tasks.push(task);
        busy.push({ start: cursor, end: cursor + duration });
        cursor += duration + 15;
      }
    });
    if (!tasks.length) return { ok: false, need: 'availability' };
    return { ok: true, tasks: tasks, skipped: Array.from(new Set(skipped)), hours: hours, subjects: subjects, days: chosenDays, dates: dates };
  }

  function baseReply(text) {
    var s = String(text || '').trim().toLowerCase();
    if (/^(سلام|درود|hi|hello|hey)(?:\s|$)/.test(s)) return 'سلام! من دستیار PAG Smart Sheet هستم. می‌تونم در گفت‌وگو، استفاده از برنامه و برنامه‌ریزی هفتگی کمکت کنم.';
    if (/(ممنون|مرسی|تشکر|دمت گرم)/.test(s)) return 'خواهش می‌کنم! هر زمان خواستی می‌تونیم برنامه‌ات رو مرتب‌تر کنیم.';
    if (/(چه کار|چیکار|قابلیت|کمک می.?کنی)/.test(s)) return 'در حالت پایه می‌تونم درخواست‌های ساده رو مدیریت کنم و برنامه هفتگی پیشنهادی بسازم. برای گفت‌وگوی آزادتر، می‌تونی مدل محلی اختیاری رو دانلود کنی.';
    if (/(سوال|حل کن|جواب تست|مسئله|معادله)/.test(s)) return 'تمرکز من حل سؤال‌های درسی نیست؛ برای گفت‌وگو و مدیریت برنامه مطالعه طراحی شدم. می‌تونم زمان‌بندی مطالعه‌ات رو تنظیم کنم.';
    return 'پیامت رو دریافت کردم. در حالت پایه امکانات گفت‌وگوی من محدود است؛ برای مکالمه طبیعی‌تر می‌تونی مدل هوش مصنوعی محلی رو از همین صفحه دانلود کنی. برای ساخت برنامه هم بنویس «برای هفته آینده برنامه‌ریزی کن».';
  }

  function contextForModel(thread) {
    var d = db() || {};
    return JSON.stringify({
      dailyGoalHours: d.settings && d.settings.dailyGoalHours || 4,
      subjects: (d.categories || []).map(function (x) { return x && x.name; }).filter(Boolean).slice(0, 20),
      recentConversation: (thread.messages || []).slice(-8).map(function (m) { return { role: m.role, content: String(m.content || '').slice(0, 1200) }; })
    }).slice(0, 8500);
  }

  function addPlanResponse(thread, result) {
    if (!result.ok && result.need === 'subjects') {
      addMessage(thread, 'assistant', 'برای ساخت برنامه، اول درس‌ها رو مشخص کن. می‌تونی از دسته‌بندی‌های موجود استفاده کنی یا در پیام بعدی بنویسی: «درس‌ها: ریاضی، فیزیک، شیمی».');
      return;
    }
    if (!result.ok) {
      addMessage(thread, 'assistant', 'برای ساخت برنامه زمان آزاد کافی پیدا نکردم. ساعت شروع یا تعداد ساعت مطالعه روزانه رو تغییر بده و دوباره درخواست کن.');
      return;
    }
    planDraft = result;
    var note = 'پیشنهاد برنامه هفته آینده آماده شد: ' + fa(result.tasks.length) + ' جلسه، روزانه حدود ' + fa(result.hours) + ' ساعت. ساعت شروع پیش‌فرض ' + '۱۶:۰۰' + ' است؛ قبل از ثبت، همه جلسه‌ها را بررسی کن.';
    if (result.skipped.length) note += ' برای ' + result.skipped.join('، ') + ' به‌دلیل تداخل زمانی بعضی جلسه‌ها جا نشد.';
    addMessage(thread, 'assistant', note);
  }

  function renderModelCard() {
    var status = getModelStatus();
    var b = bridge();
    if (!status.available) {
      return '<div class="assistant-model-card"><div class="assistant-model-title">مدل محلی اختیاری</div><div class="assistant-model-note">در نسخه وب، حالت پایه در دسترس است. دانلود و اجرای مدل محلی در نسخه اندروید ارائه می‌شود.</div></div>';
    }
    var html = '<div class="assistant-model-card"><div class="assistant-model-row"><div><b class="assistant-model-title">هوش مصنوعی محلی اختیاری</b><div class="assistant-model-note">Qwen3 0.6B · INT4 · حدود ۳۲۹ مگابایت · بدون API پولی</div></div>';
    if (status.modelExists) {
      html += '<span class="assistant-status-ok">دانلود شده ✓</span>';
    } else if (status.downloading) {
      html += '<span class="assistant-status-live">در حال دانلود</span>';
    } else {
      html += '<span class="assistant-status-muted">اختیاری</span>';
    }
    html += '</div>';
    if (!status.supported) {
      html += '<div class="assistant-model-note">' + esc(status.reason || 'این دستگاه برای اجرای مدل مناسب نیست.') + '</div>';
    } else if (status.modelExists) {
      html += '<div class="assistant-model-note">مدل روی گوشی ذخیره شده است. هنگام ارسال پیام، بارگذاری در پس‌زمینه انجام می‌شود و در صورت پشتیبانی از GPU از آن استفاده خواهد شد.</div>';
      html += '<button class="btn btn-xs btn-soft" onclick="APP.assistantDeleteModel()">حذف مدل از گوشی</button>';
    } else if (status.downloading) {
      html += '<div class="assistant-progress"><div class="assistant-progress-track"><span style="width:' + downloadPercent + '%"></span></div><small>' + fa(downloadPercent) + '٪ دانلود شده</small></div>';
      html += '<button class="btn btn-xs btn-soft" onclick="APP.assistantCancelDownload()">توقف دانلود</button>';
    } else {
      html += '<div class="assistant-model-note">مدل فقط با انتخاب خودت دانلود می‌شود. برای دانلود حدود ۳۲۹ مگابایت اینترنت و فضای ذخیره‌سازی لازم است.</div>';
      html += '<button class="btn btn-sm btn-primary" onclick="APP.assistantDownload()" ' + (status.supported ? '' : 'disabled') + '>دانلود مدل محلی</button>';
    }
    html += '</div>';
    return html;
  }

  function renderPlanPreview() {
    if (!planDraft || !Array.isArray(planDraft.tasks)) return '';
    var html = '<div class="assistant-plan-preview"><div class="assistant-plan-heading">پیش‌نمایش برنامه پیشنهادی</div><div class="assistant-model-note">این برنامه هنوز ثبت نشده است.</div>';
    var groups = {};
    planDraft.tasks.forEach(function (t) { (groups[t.date] = groups[t.date] || []).push(t); });
    var dates = planDraft.dates || [];
    dates.forEach(function (date, i) {
      var list = groups[date] || [];
      if (!list.length) return;
      html += '<div class="assistant-plan-day"><b>' + dayNames[i] + '</b>';
      list.forEach(function (t) {
        html += '<div class="assistant-plan-task"><span>' + esc(t.title) + '</span><small>' + esc(t.from) + ' تا ' + esc(t.to) + '</small></div>';
      });
      html += '</div>';
    });
    html += '<div class="assistant-plan-actions"><button class="btn btn-sm btn-primary" onclick="APP.assistantApplyPlan()">تأیید و ثبت برنامه</button><button class="btn btn-sm btn-soft" onclick="APP.assistantDiscardPlan()">لغو</button></div></div>';
    return html;
  }

  function render() {
    var thread = activeThread();
    var d = db();
    if (!thread || !d) return '<div class="card">دستیار در دسترس نیست.</div>';
    var threads = d.meta.assistantThreads || [];
    var html = '<div class="assistant-page"><div class="row-between" style="gap:8px;margin-bottom:10px"><div><b style="font-size:17px">دستیار هوشمند</b><div class="xs muted">گفت‌وگو و برنامه‌ریزی شخصی</div></div><button class="btn btn-xs btn-soft" onclick="APP.assistantNewChat()">＋ گفتگوی جدید</button></div>';
    html += renderModelCard();
    html += '<div class="assistant-thread-select"><label class="xs muted" for="assistantThreadSelect">گفتگوهای قبلی</label><select id="assistantThreadSelect" class="input" onchange="APP.assistantOpenThread(this.value)">';
    threads.slice().reverse().forEach(function (t) {
      html += '<option value="' + esc(t.id) + '" ' + (t.id === thread.id ? 'selected' : '') + '>' + esc(t.title || 'گفتگوی بدون عنوان') + '</option>';
    });
    html += '</select></div>';
    html += '<div id="assistantMessages" class="assistant-messages">';
    if (!thread.messages.length) {
      html += '<div class="assistant-welcome"><div class="assistant-avatar">✦</div><b>سلام! من دستیار Smart Test هستم.</b><p>می‌تونم درباره برنامه‌ریزی و امکانات برنامه باهات گفت‌وگو کنم. برای شروع، از دکمه برنامه‌ریزی هفتگی استفاده کن.</p><button class="btn btn-sm btn-soft" onclick="APP.assistantQuick(\'برای هفته آینده برام برنامه‌ریزی کن\')">برنامه‌ریزی هفتگی</button></div>';
    } else {
      thread.messages.forEach(function (m) {
        html += '<div class="assistant-message ' + (m.role === 'user' ? 'user' : 'bot') + '"><div class="assistant-bubble" data-assistant-message="' + esc(m.id) + '">' + esc(m.content || (m.pending ? 'در حال آماده‌سازی پاسخ...' : '')) + (m.pending ? '<span class="assistant-typing">در حال نوشتن…</span>' : '') + '</div></div>';
      });
    }
    html += '</div>' + renderPlanPreview();
    html += '<div class="assistant-composer"><textarea id="assistantInput" class="textarea" rows="2" placeholder="پیامت رو اینجا بنویس…" onkeydown="if(event.key===\'Enter\'&&!event.shiftKey){event.preventDefault();APP.assistantSend();}"></textarea><button class="btn btn-primary" onclick="APP.assistantSend()">ارسال</button></div>';
    html += '<div class="assistant-disclaimer">حالت پایه بدون مدل دانلودی کار می‌کند اما مکالمه محدودتری دارد. مدل محلی اختیاری است و برای ارسال پیام به سرور خارجی نیاز ندارد.</div></div>';
    return html;
  }

  function updateLiveMessage(threadId, messageId, content, pending) {
    var d = db();
    var t = d && d.meta && d.meta.assistantThreads && d.meta.assistantThreads.find(function (x) { return x.id === threadId; });
    var m = t && t.messages.find(function (x) { return x.id === messageId; });
    if (!m) return;
    m.content = content;
    m.pending = !!pending;
    t.updatedAt = Date.now();
    var host = document.getElementById('assistantMessages');
    if (host) {
      var bubble = host.querySelector('[data-assistant-message="' + messageId + '"]');
      if (bubble) bubble.textContent = content + (pending ? ' …' : '');
      else render(true);
      host.scrollTop = host.scrollHeight;
    }
  }

  function callbackHandler(id, raw) {
    var data;
    try { data = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}); } catch (e) { data = {}; }
    var entry = callbacks[id];
    if (!entry) return;
    if (entry.kind === 'delete') {
      if (data.event === 'model_deleted' || data.event === 'error') {
        delete callbacks[id];
        toast(data.message || (data.event === 'model_deleted' ? 'مدل حذف شد.' : 'حذف مدل ناموفق بود.'), data.event === 'error' ? 'err' : 'ok');
        render(true);
      }
      return;
    }
    if (entry.kind === 'download') {
      if (data.event === 'download_progress') {
        var total = Number(data.totalBytes || MODEL_BYTES);
        downloadPercent = Math.max(0, Math.min(100, Math.floor(Number(data.downloadedBytes || 0) * 100 / total)));
        var bar = document.querySelector('.assistant-progress-track span');
        var label = document.querySelector('.assistant-progress small');
        if (bar) bar.style.width = downloadPercent + '%';
        if (label) label.textContent = fa(downloadPercent) + '٪ دانلود شده';
      } else if (data.event === 'download_done') {
        downloadPercent = 100;
        delete callbacks[id];
        toast('مدل هوش مصنوعی با موفقیت دانلود شد ✓', 'ok');
        render(true);
      } else if (data.event === 'download_cancelled') {
        delete callbacks[id];
        toast(data.message || 'دانلود متوقف شد', 'warn');
        render(true);
      } else if (data.event === 'error') {
        delete callbacks[id];
        toast(data.message || 'خطا در دانلود مدل', 'err');
        render(true);
      }
      return;
    }
    var d = db();
    var t = d && d.meta && d.meta.assistantThreads && d.meta.assistantThreads.find(function (x) { return x.id === entry.threadId; });
    var m = t && t.messages.find(function (x) { return x.id === entry.messageId; });
    if (!m) { delete callbacks[id]; return; }
    if (data.event === 'chunk') {
      m.content += String(data.message || '');
      updateLiveMessage(entry.threadId, entry.messageId, m.content, true);
    } else if (data.event === 'done') {
      m.pending = false;
      save();
      delete callbacks[id];
      render(true);
    } else if (data.event === 'error') {
      m.pending = false;
      m.content = data.message || 'مدل نتوانست پاسخ دهد.';
      save();
      delete callbacks[id];
      toast('پاسخ‌گویی مدل با خطا روبه‌رو شد', 'warn');
      render(true);
    }
  }

  function send() {
    var d = db(), thread = activeThread(), input = document.getElementById('assistantInput');
    var text = input ? String(input.value || '').trim() : '';
    if (!text || !thread || !d) return;
    addMessage(thread, 'user', text, false);
    if (input) input.value = '';
    planDraft = null;

    if (plannerIntent(text)) {
      var proposal = parsePlannerRequest(text);
      addPlanResponse(thread, proposal);
      save();
      render(true);
      return;
    }

    var status = getModelStatus();
    var b = bridge();
    if (status.available && status.supported && status.modelExists && b && typeof b.aiSendMessage === 'function') {
      var placeholder = addMessage(thread, 'assistant', '', true);
      var callbackId = 'ai_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
      callbacks[callbackId] = { kind: 'chat', threadId: thread.id, messageId: placeholder.id };
      save();
      render(true);
      try {
        b.aiSendMessage(text, contextForModel(thread), callbackId);
      } catch (e) {
        placeholder.pending = false;
        placeholder.content = 'امکان ارتباط با مدل محلی وجود ندارد. دوباره تلاش کن.';
        delete callbacks[callbackId];
        save();
        render(true);
      }
      return;
    }

    addMessage(thread, 'assistant', baseReply(text), false);
    save();
    render(true);
  }

  function applyPlan() {
    var c = ctx(), d = db(), thread = activeThread();
    if (!c || !d || !planDraft || !Array.isArray(planDraft.tasks)) return;
    var snapshot = JSON.stringify(d.tasks || []);
    var added = 0;
    planDraft.tasks.forEach(function (proposal) {
      var duplicate = (d.tasks || []).some(function (t) {
        return t && t.kind === 'day' && t.date === proposal.date && t.title === proposal.title && t.from === proposal.from && t.to === proposal.to;
      });
      if (duplicate) return;
      var task = Object.assign({}, proposal, { id: c.uniqueEntityId ? c.uniqueEntityId() : ('ai_task_' + Date.now() + '_' + added) });
      d.tasks.push(task);
      added++;
    });
    if (!added) {
      toast('برنامه مشابهی از قبل ثبت شده است.', 'warn');
      return;
    }
    if (!save()) {
      try { d.tasks = JSON.parse(snapshot); } catch (e) {}
      toast('ذخیره برنامه ناموفق بود؛ اطلاعات قبلی حفظ شد.', 'err');
      return;
    }
    planDraft = null;
    addMessage(thread, 'assistant', 'برنامه پیشنهادی با موفقیت ثبت شد. می‌تونی از بخش «برنامه» جزئیات هر روز رو ویرایش کنی.');
    if (c.COMMUNITY && c.COMMUNITY.scheduleAutoSync) c.COMMUNITY.scheduleAutoSync();
    render(true);
    toast(fa(added) + ' جلسه به برنامه هفتگی اضافه شد ✓', 'ok');
  }

  function newChat() {
    var d = db();
    if (!d) return;
    var thread = makeThread();
    d.meta.assistantThreads.push(thread);
    d.meta.assistantActiveThreadId = thread.id;
    if (d.meta.assistantThreads.length > 20) d.meta.assistantThreads = d.meta.assistantThreads.slice(-20);
    planDraft = null;
    var b = bridge(); if (b && b.aiResetConversation) b.aiResetConversation();
    save();
    render(false);
  }

  function openThread(id) {
    var d = db();
    var t = d && d.meta && d.meta.assistantThreads && d.meta.assistantThreads.find(function (x) { return x.id === id; });
    if (!t) return;
    d.meta.assistantActiveThreadId = id;
    planDraft = null;
    var b = bridge(); if (b && b.aiResetConversation) b.aiResetConversation();
    render(false);
  }

  function download() {
    var b = bridge();
    if (!b || !b.aiDownloadModel) { toast('دانلود مدل در این نسخه در دسترس نیست.', 'warn'); return; }
    var id = 'dl_' + Date.now().toString(36);
    callbacks[id] = { kind: 'download' };
    downloadPercent = 0;
    b.aiDownloadModel(id);
    render(true);
  }

  function cancelDownload() {
    var b = bridge();
    if (b && b.aiCancelDownload) b.aiCancelDownload();
  }

  function deleteModel() {
    var b = bridge();
    if (!b || !b.aiDeleteModel) return;
    var id = 'del_' + Date.now().toString(36);
    callbacks[id] = { kind: 'delete' };
    b.aiDeleteModel(id);
    toast('درخواست حذف مدل ارسال شد.', '');
  }

  function quick(text) {
    var input = document.getElementById('assistantInput');
    if (input) { input.value = text; input.focus(); }
  }

  function discardPlan() { planDraft = null; render(true); }

  var style = document.createElement('style');
  style.textContent =
    '.assistant-page{display:flex;flex-direction:column;gap:10px;min-width:0;padding-bottom:12px}' +
    '.assistant-model-card,.assistant-plan-preview{padding:12px;border:1px solid var(--border-soft);border-radius:16px;background:var(--surface)}' +
    '.assistant-model-row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}' +
    '.assistant-model-title{font-size:13px;font-weight:800}.assistant-model-note{font-size:11px;color:var(--text-3);line-height:1.8;margin:5px 0}' +
    '.assistant-status-ok,.assistant-status-live,.assistant-status-muted{font-size:10px;padding:4px 8px;border-radius:20px;background:var(--surface-2)}' +
    '.assistant-status-ok{color:var(--ok-text)}.assistant-status-live{color:var(--warn-text)}.assistant-status-muted{color:var(--text-3)}' +
    '.assistant-progress-track{height:7px;background:var(--surface-2);border-radius:20px;overflow:hidden}.assistant-progress-track span{display:block;height:100%;background:var(--accent);width:0;transition:width .2s}' +
    '.assistant-thread-select{display:flex;align-items:center;gap:8px}.assistant-thread-select label{white-space:nowrap}.assistant-thread-select select{min-width:0}' +
    '.assistant-messages{display:flex;flex-direction:column;gap:9px;min-height:180px;max-height:48vh;overflow:auto;padding:10px;border:1px solid var(--border-soft);border-radius:16px;background:var(--surface-input);scroll-behavior:smooth}' +
    '.assistant-message{display:flex;width:100%}.assistant-message.user{justify-content:flex-start}.assistant-message.bot{justify-content:flex-end}' +
    '.assistant-bubble{max-width:90%;padding:10px 12px;border-radius:14px;background:var(--surface-2);font-size:12px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.assistant-message.user .assistant-bubble{background:var(--accent-soft);border:1px solid var(--border-soft)}.assistant-message.bot .assistant-bubble{border:1px solid var(--border-soft)}' +
    '.assistant-typing{display:block;font-size:10px;color:var(--text-3);margin-top:4px}' +
    '.assistant-welcome{text-align:center;padding:18px 8px;color:var(--text-2);font-size:12px;line-height:1.9}.assistant-welcome p{margin:7px auto 10px;max-width:300px;color:var(--text-3)}' +
    '.assistant-avatar{width:42px;height:42px;border-radius:15px;display:grid;place-items:center;margin:0 auto 10px;background:var(--accent-soft);color:var(--accent);font-size:23px}' +
    '.assistant-composer{display:flex;gap:7px;align-items:flex-end}.assistant-composer textarea{flex:1;min-width:0;resize:vertical;max-height:140px}' +
    '.assistant-disclaimer{font-size:10px;color:var(--text-3);line-height:1.7;text-align:center}' +
    '.assistant-plan-heading{font-size:13px;font-weight:800;margin-bottom:4px}.assistant-plan-day{padding:8px 0;border-top:1px solid var(--border-soft)}' +
    '.assistant-plan-task{display:flex;justify-content:space-between;gap:8px;padding:5px 0;font-size:11px}.assistant-plan-task small{white-space:nowrap;color:var(--text-3)}' +
    '.assistant-plan-actions{display:flex;gap:7px;margin-top:8px}.assistant-plan-actions button{flex:1}';
  document.head.appendChild(style);

  global.__aiCallback = callbackHandler;
  global.PAG_ASSISTANT_FEATURE = { render: render };
  if (global.APP) {
    global.APP.assistantSend = send;
    global.APP.assistantNewChat = newChat;
    global.APP.assistantOpenThread = openThread;
    global.APP.assistantDownload = download;
    global.APP.assistantCancelDownload = cancelDownload;
    global.APP.assistantDeleteModel = deleteModel;
    global.APP.assistantApplyPlan = applyPlan;
    global.APP.assistantDiscardPlan = discardPlan;
    global.APP.assistantQuick = quick;
  }

  global.PAG_ASSISTANT_TESTS = {
    plannerIntent: plannerIntent,
    normalizeDigits: normalizeDigits,
    parseTime: parseTime,
    timeText: timeText,
    parsePlannerRequest: parsePlannerRequest
  };
})(window);
