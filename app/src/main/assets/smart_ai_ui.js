/*!
 * PAG Smart Sheet — Smart AI Assistant Phase 3A UI & Conversation System
 * Shared across Android WebView, Electron Desktop, and iPhone/Desktop PWA.
 *
 * Security invariants:
 * - Zero untrusted HTML injection (Markdown escapes HTML before formatting).
 * - Zero inline event handlers containing user or model data.
 * - Zero raw API keys retained in state, DOM, conversations, memories, or prefs.
 * - Strict separation between conversation history and explicit consented memory.
 * - Reuses existing window.SMART_AI and window.SMART_AI_PROVIDERS engines directly.
 */
(function (global) {
  'use strict';

  var PREF_MEMORY_ENABLED = 'memory_enabled_v1';
  var PREF_INCLUDE_CONTEXT = 'ai_include_context_v1';
  var PREF_ACTIVE_CONV_ID = 'ai_active_conv_id_v1';
  var PREF_INTRO_DISMISSED = 'ai_intro_dismissed_v1';

  var PRESET_ORDER = ['gemini', 'openai', 'openrouter', 'groq', 'together', 'deepseek', 'custom'];

  var MEMORY_CATEGORY_LABELS = {
    study_goal: 'هدف اصلی مطالعه',
    free_hours: 'ساعات آزاد',
    schedule_pref: 'ترجیح زمان‌بندی',
    favorite_subject: 'درس مورد علاقه',
    subject_priority: 'اولویت درس‌ها',
    study_method: 'روش مطالعه',
    time_constraint: 'محدودیت زمانی',
    short_term_goal: 'هدف کوتاه‌مدت',
    long_term_goal: 'هدف بلندمدت'
  };

  var CORS_STATUS_LABELS = {
    direct_often_supported: 'در بیشتر مرورگرها اتصال مستقیم پشتیبانی می‌شود',
    proxy_recommended: 'معمولاً به دلیل CORS مرورگر نیازمند پراکسی HTTPS است',
    depends_on_server: 'بسته به تنظیمات CORS سرور مقصد متفاوت است',
    not_applicable: 'اتصال امن سمت سیستم‌عامل (بدون محدودیت CORS)'
  };

  var STARTER_PROMPTS = [
    {
      id: 'analyze_week',
      title: 'تحلیل مطالعه این هفته',
      prompt: 'با توجه به آمار مطالعه این هفته من، نقاط قوت و بخش‌هایی که نیاز به تمرکز بیشتر دارند را خلاصه کن.'
    },
    {
      id: 'exam_review',
      title: 'بررسی روند آزمون‌ها',
      prompt: 'بر اساس تاریخچه آزمون‌هایم، کدام درس‌ها بیشترین افت یا بیشترین پتانسیل رشد را دارند؟'
    },
    {
      id: 'study_plan',
      title: 'پیشنهاد برنامه مطالعاتی',
      prompt: 'با بررسی برنامه فعلی و زمان‌های خالی من، یک برنامه مطالعاتی دقیق و متعادل برای فردا و روزهای پیش رو پیشنهاد بده.'
    },
    {
      id: 'focus_tips',
      title: 'روش مرور سوال‌های سخت',
      prompt: 'چطور سوال‌های سخت و غلط‌های پرتکرار را با مرور فاصله‌دار بهتر تثبیت کنم؟'
    }
  ];

  var DEFAULT_SYSTEM_PROMPT =
    'تو دستیار آموزشی هوشمند داخل اپلیکیشن PAG Smart Sheet هستی. ' +
    'همیشه به زبان فارسی روان، دقیق، محترمانه و ساختاریافته پاسخ بده. ' +
    'فقط از اطلاعات واقعی ارائه‌شده در STUDENT_CONTEXT_JSON یا خروجی ابزارهای داخلی استفاده کن و هیچ نمره، ساعت یا تاریخچه‌ای را حدس نزن یا جعل نکن. ' +
    'تو دسترسی مستقیم به تغییر دیتابیس برنامه نداری؛ فقط تحلیل و پیشنهاد قابل بررسی ارائه بده.';

  /* ==================== PURE HELPERS ==================== */
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeSafeUrl(rawUrl) {
    var trimmed = String(rawUrl || '').trim();
    if (!trimmed) return '';
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
      return '';
    } catch (e) {
      return '';
    }
  }

  function renderInlineMarkdown(escapedLine) {
    var codeTokens = [];
    var out = escapedLine.replace(/`([^`\n]+)`/g, function (_, code) {
      var idx = codeTokens.length;
      codeTokens.push('<code class="sai-inline-code" dir="ltr">' + code + '</code>');
      return '\u0000IC' + idx + '\u0000';
    });

    // Safe links [text](url) — URL is already HTML-escaped so unescape &amp; only for protocol check, then re-escape
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (full, label, hrefEscaped) {
      var rawHref = hrefEscaped.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
      var safeHref = sanitizeSafeUrl(rawHref);
      if (!safeHref) return label;
      return '<a class="sai-link" href="' + escapeHtml(safeHref) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });

    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

    out = out.replace(/\u0000IC(\d+)\u0000/g, function (_, i) {
      return codeTokens[Number(i)] || '';
    });
    if (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.applyMathToEscapedText === 'function') {
      out = global.SMART_AI_LEARNING.applyMathToEscapedText(out);
    }
    return out;
  }

  /**
   * Safe Markdown renderer: escapes ALL raw HTML first, then converts an allowlisted
   * subset of Markdown syntax to safe tags. Never executes scripts or embeds raw HTML.
   */
  function renderSafeMarkdown(rawText) {
    var text = String(rawText == null ? '' : rawText).replace(/\r\n?/g, '\n');
    if (!text) return '';

    var codeBlocks = [];
    // Extract fenced code blocks before escaping paragraphs so code stays intact
    var withPlaceholders = text.replace(/```([a-zA-Z0-9_+-]{0,24})[ \t]*\n?([\s\S]*?)```/g, function (_, lang, code) {
      var safeLang = String(lang || '').replace(/[^a-zA-Z0-9_+-]/g, '');
      var idx = codeBlocks.length;
      var trimmedCode = String(code || '').replace(/\n$/, '');
      var rawEscaped = escapeHtml(trimmedCode);
      var langLabel = safeLang ? '<span class="sai-code-lang">' + escapeHtml(safeLang) + '</span>' : '<span class="sai-code-lang">code</span>';
      codeBlocks.push(
        '<div class="sai-code-block" dir="ltr">' +
          '<div class="sai-code-head">' +
            langLabel +
            '<button type="button" class="sai-code-copy" data-sai-action="copy-code" data-sai-code-idx="' + idx + '" aria-label="کپی کد">کپی کد</button>' +
          '</div>' +
          '<pre><code>' + rawEscaped + '</code></pre>' +
          '<textarea class="sai-sr-data" hidden data-sai-code-raw="' + idx + '">' + rawEscaped + '</textarea>' +
        '</div>'
      );
      return '\n\u0000CB' + idx + '\u0000\n';
    });

    // Escape remaining text completely
    var lines = escapeHtml(withPlaceholders).split('\n');
    var html = [];
    var inUl = false;
    var inOl = false;
    var inBq = false;
    var paraBuf = [];

    function flushPara() {
      if (!paraBuf.length) return;
      html.push('<p class="sai-md-p">' + paraBuf.join('<br>') + '</p>');
      paraBuf = [];
    }
    function closeLists() {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inOl) { html.push('</ol>'); inOl = false; }
    }
    function closeBq() {
      if (inBq) { html.push('</blockquote>'); inBq = false; }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      var cbMatch = /^\u0000CB(\d+)\u0000$/.exec(trimmed);
      if (cbMatch) {
        flushPara(); closeLists(); closeBq();
        html.push(codeBlocks[Number(cbMatch[1])] || '');
        continue;
      }
      if (!trimmed) {
        flushPara(); closeLists(); closeBq();
        continue;
      }
      if (/^([-*_]){3,}$/.test(trimmed)) {
        flushPara(); closeLists(); closeBq();
        html.push('<hr class="sai-md-hr">');
        continue;
      }
      var hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        flushPara(); closeLists(); closeBq();
        var level = hMatch[1].length;
        html.push('<h' + (level + 2 > 6 ? 6 : level + 2) + ' class="sai-md-h sai-md-h' + level + '">' + renderInlineMarkdown(hMatch[2]) + '</h' + (level + 2 > 6 ? 6 : level + 2) + '>');
        continue;
      }
      var bqMatch = /^&gt;\s?(.*)$/.exec(trimmed);
      if (bqMatch) {
        flushPara(); closeLists();
        if (!inBq) { html.push('<blockquote class="sai-md-bq">'); inBq = true; }
        html.push('<p class="sai-md-p">' + renderInlineMarkdown(bqMatch[1]) + '</p>');
        continue;
      } else {
        closeBq();
      }
      var ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
      if (ulMatch) {
        flushPara();
        if (inOl) { html.push('</ol>'); inOl = false; }
        if (!inUl) { html.push('<ul class="sai-md-list">'); inUl = true; }
        html.push('<li>' + renderInlineMarkdown(ulMatch[1]) + '</li>');
        continue;
      }
      var olMatch = /^(\d+|[۰-۹]+)[.)]\s+(.+)$/.exec(trimmed);
      if (olMatch) {
        flushPara();
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (!inOl) { html.push('<ol class="sai-md-list">'); inOl = true; }
        html.push('<li>' + renderInlineMarkdown(olMatch[2]) + '</li>');
        continue;
      }
      closeLists();
      paraBuf.push(renderInlineMarkdown(line));
    }
    flushPara(); closeLists(); closeBq();
    return html.join('');
  }

  function mapErrorPresentation(code, rawMessage, ctx) {
    var c = String(code || '').toUpperCase();
    var platform = (ctx && ctx.platform) || 'pwa';
    var isPwa = platform === 'pwa';

    switch (c) {
      case 'NO_PROVIDER':
      case 'INVALID_PROVIDER':
        return {
          title: 'سرویس‌دهنده هوش مصنوعی انتخاب نشده',
          detail: 'برای شروع گفتگو، یک سرویس‌دهنده API خارجی (مثل OpenAI، OpenRouter، Groq یا سرور سازگار با OpenAI) تنظیم و فعال کن.',
          tone: 'warn',
          actionLabel: 'تنظیم سرویس‌دهنده',
          actionType: 'open-providers'
        };
      case 'NO_MODEL':
      case 'UNSUPPORTED_MODEL':
        return {
          title: 'مدل معتبری انتخاب یا پشتیبانی نشده',
          detail: 'شناسه مدل انتخاب‌شده خالی است یا در این سرویس‌دهنده در دسترس نیست. فهرست مدل‌ها را دریافت کن یا شناسه دقیق مدل را دستی وارد کن.',
          tone: 'warn',
          actionLabel: 'انتخاب مدل',
          actionType: 'open-providers'
        };
      case 'KEY_NOT_CONFIGURED':
        return {
          title: 'کلید API ثبت نشده است',
          detail: isPwa
            ? 'در نسخه وب (PWA)، کلید API فقط در حافظه موقت همین تب نگه داشته می‌شود و پس از رفرش یا بستن صفحه پاک می‌شود. لطفاً کلید را دوباره وارد کن.'
            : 'برای این سرویس‌دهنده هنوز کلید API ذخیره نشده است. کلید خود را در تنظیمات سرویس‌دهنده وارد کن.',
          tone: 'warn',
          actionLabel: 'وارد کردن کلید API',
          actionType: 'open-providers'
        };
      case 'INVALID_API_KEY':
        return {
          title: 'کلید API نامعتبر است',
          detail: 'سرویس‌دهنده این کلید را رد کرد. صحت کلید، انقضا و دسترسی‌های آن را بررسی و مجدداً ذخیره کن.',
          tone: 'bad',
          actionLabel: 'بررسی کلید در تنظیمات',
          actionType: 'open-providers'
        };
      case 'FORBIDDEN':
        return {
          title: 'دسترسی به این سرویس یا مدل رد شد',
          detail: 'حساب یا کلید API فعلی مجوز دسترسی به این درخواست یا مدل را ندارد.',
          tone: 'bad',
          actionLabel: 'بررسی تنظیمات سرویس‌دهنده',
          actionType: 'open-providers'
        };
      case 'INSUFFICIENT_CREDITS':
        return {
          title: 'اعتبار یا سهمیه حساب کافی نیست',
          detail: 'موجودی حساب در سرویس‌دهنده تمام شده یا سقف مصرف فعال است. حساب سرویس‌دهنده را بررسی کن یا سرویس دیگری را فعال کن.',
          tone: 'bad',
          actionLabel: 'تغییر سرویس‌دهنده',
          actionType: 'open-providers'
        };
      case 'RATE_LIMIT':
        return {
          title: 'محدودیت تعداد درخواست (Rate Limit)',
          detail: 'درخواست‌های متوالی به سقف مجاز سرویس‌دهنده رسید. چند ثانیه صبر کن و دوباره تلاش کن.',
          tone: 'warn',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'PROXY_DISCLOSURE_REQUIRED':
        return {
          title: 'نیاز به تأیید ارسال داده به سرور سفارشی',
          detail: 'در نسخه وب (PWA) قبل از ارسال پیام یا کلید به یک پراکسی یا سرور سفارشی، باید پیام آگاهی امنیتی را در تنظیمات همان سرویس‌دهنده تأیید کنی.',
          tone: 'warn',
          actionLabel: 'تأیید در تنظیمات سرویس',
          actionType: 'open-providers'
        };
      case 'CORS_BLOCKED':
        return {
          title: 'درخواست توسط CORS مرورگر مسدود شد',
          detail: 'این سرویس‌دهنده اجازه اتصال مستقیم از مرورگر را نمی‌دهد. می‌توانی از نسخه اندروید/دسکتاپ استفاده کنی یا یک پراکسی HTTPS معتبر تنظیم کنی.',
          tone: 'bad',
          actionLabel: 'تنظیمات اتصال',
          actionType: 'open-providers'
        };
      case 'NETWORK_UNAVAILABLE':
        return {
          title: isPwa ? 'خطای شبکه یا محدودیت CORS مرورگر' : 'ارتباط با اینترنت یا سرور برقرار نشد',
          detail: isPwa
            ? 'ارتباط با سرویس‌دهنده برقرار نشد. اینترنت را بررسی کن؛ اگر از مرورگر استفاده می‌کنی، ممکن است این سرویس‌دهنده CORS مستقیم را مسدود کرده باشد.'
            : 'اتصال اینترنت یا آدرس سرویس‌دهنده را بررسی کن و دوباره تلاش کن.',
          tone: 'bad',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'TIMEOUT':
        return {
          title: 'زمان انتظار پاسخ به پایان رسید',
          detail: 'سرور در زمان تعیین‌شده پاسخ نداد. ممکن است شبکه کند باشد یا سرویس‌دهنده شلوغ باشد.',
          tone: 'warn',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'SERVER_ERROR':
        return {
          title: 'سرویس‌دهنده موقتاً در دسترس نیست',
          detail: 'خطای داخلی از سمت سرویس‌دهنده دریافت شد. کمی بعد دوباره امتحان کن.',
          tone: 'bad',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'CANCELLED':
        return {
          title: 'تولید پاسخ متوقف شد',
          detail: 'درخواست به دستور شما یا هنگام قطع اتصال متوقف شد. در صورت نیاز می‌توانی دوباره تلاش کنی.',
          tone: 'neutral',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'UNSUPPORTED_STREAMING':
        return {
          title: 'پخش جریانی (Streaming) پشتیبانی نمی‌شود',
          detail: 'این مدل یا سرور پاسخ جریانی را پشتیبانی نمی‌کند. می‌توانی گزینه Streaming را در تنظیمات سرویس خاموش کنی.',
          tone: 'warn',
          actionLabel: 'ویرایش تنظیمات',
          actionType: 'open-providers'
        };
      case 'UNSUPPORTED_FEATURE':
        return {
          title: 'این قابلیت توسط سرویس‌دهنده پشتیبانی نمی‌شود',
          detail: 'دریافت خودکار فهرست مدل‌ها برای این سرویس‌دهنده فعال یا پشتیبانی‌شده نیست. شناسه مدل را به‌صورت دستی وارد کن.',
          tone: 'warn',
          actionLabel: 'ورود دستی مدل',
          actionType: 'dismiss'
        };
      case 'SECRET_REJECTED':
        return {
          title: 'متن شبیه اطلاعات محرمانه رد شد',
          detail: 'برای حفظ امنیت شما، کلید API، رمز عبور یا توکن هرگز در گفتگو، عنوان یا حافظه ذخیره نمی‌شود.',
          tone: 'bad',
          actionLabel: 'متوجه شدم',
          actionType: 'dismiss'
        };
      case 'CONSENT_REQUIRED':
        return {
          title: 'نیاز به تأیید صریح برای ذخیره در حافظه',
          detail: 'هیچ موردی بدون تأیید مستقیم شما در حافظه دستیار ذخیره نمی‌شود.',
          tone: 'warn',
          actionLabel: 'متوجه شدم',
          actionType: 'dismiss'
        };
      case 'HTTPS_REQUIRED':
      case 'PRIVATE_HOST_BLOCKED':
      case 'INVALID_ENDPOINT':
        return {
          title: 'آدرس Base URL معتبر یا امن نیست',
          detail: 'فقط آدرس‌های عمومی HTTPS بدون نام کاربری/رمز عبور و بدون پارامتر کوئری مجاز هستند.',
          tone: 'bad',
          actionLabel: 'اصلاح آدرس',
          actionType: 'open-providers'
        };
      case 'UNSUPPORTED_PLATFORM':
        return {
          title: 'مدل آفلاین در این نسخه پشتیبانی نمی‌شود',
          detail: 'اجرای مدل هوش مصنوعی آفلاین فقط در نسخه اندروید در دسترس است. در نسخه وب یا دسکتاپ می‌توانی از سرویس‌دهنده‌های آنلاین استفاده کنی.',
          tone: 'warn',
          actionLabel: 'تنظیم سرویس آنلاین',
          actionType: 'open-providers'
        };
      case 'MODEL_NOT_DOWNLOADED':
        return {
          title: 'مدل آفلاین هنوز دانلود یا تأیید نشده است',
          detail: 'برای استفاده آفلاین بدون اینترنت، ابتدا مدل Qwen3-0.6B (~۵۸۶ مگابایت) را از بخش سرویس‌ها دانلود کن.',
          tone: 'warn',
          actionLabel: 'رفتن به بخش دانلود مدل',
          actionType: 'open-providers'
        };
      case 'INSUFFICIENT_RAM':
      case 'OUT_OF_MEMORY':
        return {
          title: 'حافظه رم دستگاه کافی نیست',
          detail: rawMessage ? String(rawMessage).slice(0, 240) : 'حافظه رم آزاد برای اجرای مدل آفلاین کافی نیست. چند برنامه پس‌زمینه را ببند یا از سرویس آنلاین استفاده کن.',
          tone: 'bad',
          actionLabel: 'تغییر سرویس‌دهنده',
          actionType: 'open-providers'
        };
      case 'UNSUPPORTED_ABI':
        return {
          title: 'معماری پردازنده پشتیبانی نمی‌شود',
          detail: rawMessage ? String(rawMessage).slice(0, 240) : 'اجرای مدل آفلاین روی پردازنده‌های ۶۴ بیتی (arm64-v8a / x86_64) پشتیبانی می‌شود.',
          tone: 'bad',
          actionLabel: 'تغییر سرویس‌دهنده',
          actionType: 'open-providers'
        };
      case 'INFERENCE_ERROR':
        return {
          title: 'خطا در اجرای مدل آفلاین',
          detail: rawMessage ? String(rawMessage).slice(0, 240) : 'موتور آفلاین نتوانست پاسخ تولید کند. یک بار دیگر امتحان کن یا حافظه را آزاد کن.',
          tone: 'bad',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      case 'MALFORMED_RESPONSE':
      case 'SCHEMA_VALIDATION_FAILED':
        return {
          title: 'پاسخ دریافتی ساختار استاندارد نداشت',
          detail: 'پاسخ برگشتی از سرویس‌دهنده با فرمت استاندارد سازگار نبود یا ناقص دریافت شد.',
          tone: 'bad',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
      default:
        return {
          title: 'انجام درخواست با خطا مواجه شد',
          detail: rawMessage ? String(rawMessage).slice(0, 260) : 'خطای نامشخص در ارتباط با سرویس‌دهنده رخ داد.',
          tone: 'bad',
          actionLabel: 'تلاش مجدد',
          actionType: 'retry'
        };
    }
  }

  function formatClockOrDate(ts, faFn) {
    var num = Number(ts || 0);
    if (!num || !Number.isFinite(num)) return '';
    var d = new Date(num);
    var toFa = typeof faFn === 'function' ? faFn : function (v) { return String(v); };
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    if (sameDay) return toFa(hh + ':' + mm);
    try {
      return d.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' });
    } catch (e) {
      return toFa((d.getMonth() + 1) + '/' + d.getDate());
    }
  }

  function deriveConversationTitle(firstUserText) {
    var cleaned = String(firstUserText || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return 'گفتگوی جدید';
    return cleaned.length > 42 ? cleaned.slice(0, 42).trim() + '…' : cleaned;
  }

  function copyTextToClipboard(text) {
    var value = String(text == null ? '' : text);
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      return global.navigator.clipboard.writeText(value).then(function () { return true; }).catch(function () {
        return legacyCopy(value);
      });
    }
    return Promise.resolve(legacyCopy(value));
  }

  function legacyCopy(value) {
    if (typeof document === 'undefined' || !document.body) return false;
    try {
      var ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (e) {
      return false;
    }
  }

  /* ==================== DECOUPLED STATE CONTROLLER ==================== */
  function createAiUiController(options) {
    var opts = options || {};
    var aiCore = opts.aiCore || null;
    var providers = opts.providers || null;
    var intelligence = opts.intelligence || null;
    var getIntelligenceInput = typeof opts.getIntelligenceInput === 'function' ? opts.getIntelligenceInput : null;
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};
    var onStreamDelta = typeof opts.onStreamDelta === 'function' ? opts.onStreamDelta : function () {};
    var onToast = typeof opts.onToast === 'function' ? opts.onToast : function () {};
    var makeId = typeof opts.makeId === 'function' ? opts.makeId : function (p) {
      return p + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    };
    var nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };

    var state = {
      initialized: false,
      loading: false,
      subView: 'chat', // 'chat' | 'insights' | 'providers' | 'memory'
      historyDrawerOpen: false,
      searchQuery: '',
      introDismissed: false,
      includeContext: true,
      memoryEnabled: true,

      conversations: [],
      activeConversationId: '',
      messages: [],
      draftText: '',

      // Active streaming state
      streaming: false,
      streamRequestId: '',
      streamConvId: '',
      streamText: '',
      streamToolHint: '',
      streamStartedAt: 0,
      streamAborted: false,
      streamHiddenAt: 0,
      streamInterruptedNotice: '',

      // Providers state (never holds raw API keys!)
      providerConfigs: [],
      activeProviderId: '',
      keyStatuses: {},
      providerForm: null,
      providerTestingId: '',
      providerTestResult: null,
      providerStatusMsg: null,
      discoveredModels: [],
      discoveringModels: false,
      discoverError: null,

      // Memory state (strictly separate from conversations)
      memories: [],
      memoryFilterCategory: '',
      memoryForm: null,
      memoryError: null,

      // Transient error banner in chat
      chatError: null,
      confirmPending: null,
      renameConvId: '',
      renameTitleDraft: '',

      // Phase 3B Educational Intelligence & Plan Batch state
      intelReport: null,
      planBatches: [],
      editingBatchId: '',
      editingBatchTasks: null,
      planStatusMsg: null,

      // Phase 4A Next-Week Plan Integration & Offline AI state
      applyingPlanKey: '',
      pendingPlanConflict: null,
      lastAppliedPlanBanner: null,
      offlineStatus: null,
      offlineStatusMsg: null
    };

    var activeAbortController = null;
    var streamFinalizedIds = new Set();
    var offlineUnsubscribe = null;
    var lastOfflineProgressPaintAt = 0;

    function emit() {
      onChange(state);
    }

    function getPlatform() {
      if (aiCore && aiCore.platform && typeof aiCore.platform.getPlatform === 'function') {
        return aiCore.platform.getPlatform();
      }
      return 'pwa';
    }

    function getActiveConfig() {
      if (!state.activeProviderId) return null;
      return state.providerConfigs.find(function (c) { return c.id === state.activeProviderId; }) || null;
    }

    function getActiveKeyStatus() {
      if (!state.activeProviderId) return { hasKey: false, keyHint: '' };
      return state.keyStatuses[state.activeProviderId] || { hasKey: false, keyHint: '' };
    }

    function getFilteredConversations() {
      var q = String(state.searchQuery || '').trim().toLowerCase();
      if (!q) return state.conversations.slice();
      return state.conversations.filter(function (c) {
        return String(c.title || '').toLowerCase().indexOf(q) >= 0 ||
          String(c.summary || '').toLowerCase().indexOf(q) >= 0;
      });
    }

    function getFilteredMemories() {
      var cat = String(state.memoryFilterCategory || '').trim();
      if (!cat) return state.memories.slice();
      return state.memories.filter(function (m) { return m.category === cat; });
    }

    function readPrefValue(rawRes, fallback) {
      if (!rawRes || !rawRes.found) return fallback;
      try {
        var parsed = JSON.parse(rawRes.valueJson);
        return parsed === undefined ? fallback : parsed;
      } catch (e) {
        return fallback;
      }
    }

    async function loadPreferences() {
      if (!aiCore || !aiCore.preferences) return;
      try {
        var memPref = await aiCore.preferences.get(PREF_MEMORY_ENABLED);
        var ctxPref = await aiCore.preferences.get(PREF_INCLUDE_CONTEXT);
        var introPref = await aiCore.preferences.get(PREF_INTRO_DISMISSED);
        var activeConvPref = await aiCore.preferences.get(PREF_ACTIVE_CONV_ID);
        state.memoryEnabled = readPrefValue(memPref, true) !== false;
        state.includeContext = readPrefValue(ctxPref, true) !== false;
        state.introDismissed = readPrefValue(introPref, false) === true;
        var savedConv = readPrefValue(activeConvPref, '');
        if (typeof savedConv === 'string' && savedConv) {
          state.activeConversationId = savedConv;
        }
      } catch (e) {}
    }

    async function refreshProviders() {
      if (!providers || !providers.configs) return;
      try {
        if (typeof providers.configs.syncRegistry === 'function') {
          await providers.configs.syncRegistry();
        }
        var list = await providers.configs.list();
        var activeId = await providers.configs.getActiveId();
        var statuses = {};
        for (var i = 0; i < list.length; i++) {
          var cfg = list[i];
          try {
            var st = await providers.keys.status(cfg.id);
            statuses[cfg.id] = {
              hasKey: Boolean(st && st.hasKey),
              keyHint: st && st.keyHint ? String(st.keyHint) : '',
              storageLevel: st && st.storageLevel ? String(st.storageLevel) : ''
            };
          } catch (e) {
            statuses[cfg.id] = { hasKey: false, keyHint: '', storageLevel: '' };
          }
        }
        state.providerConfigs = list;
        state.activeProviderId = activeId || '';
        state.keyStatuses = statuses;
      } catch (e) {}
    }

    async function refreshConversations() {
      if (!aiCore || !aiCore.conversations) return;
      try {
        var res = await aiCore.conversations.list(false);
        if (res && res.ok && Array.isArray(res.conversations)) {
          state.conversations = res.conversations;
          var stillExists = state.activeConversationId && state.conversations.some(function (c) {
            return c.id === state.activeConversationId;
          });
          if (!stillExists) {
            state.activeConversationId = state.conversations.length ? state.conversations[0].id : '';
            if (aiCore.preferences) {
              await aiCore.preferences.set(PREF_ACTIVE_CONV_ID, state.activeConversationId);
            }
          }
        }
      } catch (e) {}
    }

    async function loadMessages(conversationId) {
      if (!conversationId || !aiCore || !aiCore.conversations) {
        state.messages = [];
        return;
      }
      try {
        var res = await aiCore.conversations.getMessages(conversationId, 200);
        if (res && res.ok && Array.isArray(res.messages)) {
          state.messages = res.messages;
        } else {
          state.messages = [];
        }
      } catch (e) {
        state.messages = [];
      }
    }

    async function refreshMemories() {
      if (!aiCore || !aiCore.memory) return;
      try {
        var res = typeof aiCore.memory.listAll === 'function'
          ? await aiCore.memory.listAll('')
          : await aiCore.memory.list('', false);
        if (res && res.ok && Array.isArray(res.memories)) {
          state.memories = res.memories;
        }
      } catch (e) {}
    }

    function refreshOfflineStatus(silent) {
      if (!providers || typeof providers.getOfflineModelStatus !== 'function') {
        state.offlineStatus = {
          supported: false,
          platform: getPlatform(),
          state: 'unsupported',
          downloaded: false,
          verified: false,
          backend: 'cpu',
          message: 'در این نسخه پشتیبانی نمی‌شود'
        };
        return state.offlineStatus;
      }
      state.offlineStatus = providers.getOfflineModelStatus();
      if (!silent) emit();
      return state.offlineStatus;
    }

    async function refreshPlanBatches() {
      if (!aiCore || !aiCore.plans || typeof aiCore.plans.listBatches !== 'function') return;
      try {
        var bRes = await aiCore.plans.listBatches(50);
        state.planBatches = (bRes && Array.isArray(bRes.batches)) ? bRes.batches : [];
      } catch (e) {}
    }

    async function init() {
      state.loading = true;
      emit();
      if (!offlineUnsubscribe && providers && providers.offline && typeof providers.offline.subscribe === 'function') {
        offlineUnsubscribe = providers.offline.subscribe(function (evt) {
          if (evt && typeof evt === 'object') {
            state.offlineStatus = Object.assign({}, state.offlineStatus || {}, evt, { platform: getPlatform() });
          } else {
            refreshOfflineStatus(true);
          }
          var nowMs = Date.now();
          var stName = state.offlineStatus && state.offlineStatus.state;
          if (stName === 'downloading' && (nowMs - lastOfflineProgressPaintAt < 250)) {
            return;
          }
          lastOfflineProgressPaintAt = nowMs;
          if (stName === 'ready' || stName === 'error' || stName === 'idle' || stName === 'paused') {
            refreshProviders().then(emit);
          } else {
            emit();
          }
        });
      }
      await loadPreferences();
      refreshOfflineStatus(true);
      await refreshProviders();
      await refreshConversations();
      if (state.activeConversationId) {
        await loadMessages(state.activeConversationId);
      } else {
        state.messages = [];
      }
      await refreshMemories();
      await refreshPlanBatches();
      state.loading = false;
      state.initialized = true;
      emit();
    }

    function setSubView(view) {
      if (view !== 'chat' && view !== 'learning' && view !== 'insights' && view !== 'providers' && view !== 'memory') return;
      state.subView = view;
      state.historyDrawerOpen = false;
      state.providerStatusMsg = null;
      state.discoverError = null;
      state.memoryError = null;
      if (view === 'providers') refreshProviders().then(emit);
      if (view === 'memory') refreshMemories().then(emit);
      if (view === 'insights') refreshIntelligence().then(emit);
      if (view === 'learning' && global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.onEnter === 'function') {
        global.SMART_AI_LEARNING.onEnter();
      }
      emit();
    }

    function setHistoryDrawerOpen(open) {
      state.historyDrawerOpen = Boolean(open);
      emit();
    }

    function setSearchQuery(q) {
      state.searchQuery = String(q || '');
      emit();
    }

    function setDraftText(t) {
      state.draftText = String(t || '');
    }

    async function dismissIntro() {
      state.introDismissed = true;
      if (aiCore && aiCore.preferences) {
        await aiCore.preferences.set(PREF_INTRO_DISMISSED, true);
      }
      emit();
    }

    async function setIncludeContext(enabled) {
      state.includeContext = Boolean(enabled);
      if (aiCore && aiCore.preferences) {
        await aiCore.preferences.set(PREF_INCLUDE_CONTEXT, state.includeContext);
      }
      emit();
    }

    async function setMemoryEnabled(enabled) {
      state.memoryEnabled = Boolean(enabled);
      if (aiCore && aiCore.preferences) {
        await aiCore.preferences.set(PREF_MEMORY_ENABLED, state.memoryEnabled);
      }
      onToast(state.memoryEnabled ? 'استفاده از حافظه فعال شد' : 'استفاده از حافظه غیرفعال شد', 'ok');
      emit();
    }

    async function createConversation(title) {
      if (!aiCore || !aiCore.conversations) return null;
      var activeCfg = getActiveConfig();
      var res = await aiCore.conversations.create({
        title: title || 'گفتگوی جدید',
        provider: activeCfg ? activeCfg.id : '',
        modelId: activeCfg ? activeCfg.model : ''
      });
      if (!res || !res.ok) {
        var info = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        state.chatError = info;
        onToast(info.title, 'err');
        emit();
        return null;
      }
      state.conversations.unshift(res.conversation);
      state.activeConversationId = res.conversation.id;
      state.messages = [];
      state.chatError = null;
      state.historyDrawerOpen = false;
      state.subView = 'chat';
      if (aiCore.preferences) {
        await aiCore.preferences.set(PREF_ACTIVE_CONV_ID, res.conversation.id);
      }
      emit();
      return res.conversation;
    }

    async function selectConversation(conversationId) {
      if (!conversationId) return;
      if (state.streaming && state.streamConvId && state.streamConvId !== conversationId) {
        cancelStream('switched');
      }
      state.activeConversationId = conversationId;
      state.chatError = null;
      state.historyDrawerOpen = false;
      state.subView = 'chat';
      state.renameConvId = '';
      if (aiCore && aiCore.preferences) {
        await aiCore.preferences.set(PREF_ACTIVE_CONV_ID, conversationId);
      }
      await loadMessages(conversationId);
      emit();
    }

    async function renameConversation(conversationId, newTitle) {
      if (!aiCore || !aiCore.conversations) return { ok: false };
      var trimmed = String(newTitle || '').trim();
      if (!trimmed) {
        onToast('عنوان گفتگو نمی‌تواند خالی باشد', 'warn');
        return { ok: false, code: 'INVALID_TITLE' };
      }
      var res = await aiCore.conversations.rename(conversationId, trimmed);
      if (!res || !res.ok) {
        var errInfo = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        onToast(errInfo.title, 'err');
        return res;
      }
      state.renameConvId = '';
      state.renameTitleDraft = '';
      await refreshConversations();
      onToast('عنوان گفتگو تغییر کرد', 'ok');
      emit();
      return res;
    }

    async function deleteConversation(conversationId) {
      if (!aiCore || !aiCore.conversations) return { ok: false };
      if (state.streaming && state.streamConvId === conversationId) {
        cancelStream('deleted');
      }
      var res = await aiCore.conversations.softDelete(conversationId);
      if (!res || !res.ok) {
        onToast('حذف گفتگو انجام نشد', 'err');
        return res;
      }
      await refreshConversations();
      if (state.activeConversationId) {
        await loadMessages(state.activeConversationId);
      } else {
        state.messages = [];
      }
      onToast('گفتگو حذف شد', 'ok');
      emit();
      return res;
    }

    function checkReadinessBeforeSend() {
      var cfg = getActiveConfig();
      if (!cfg && state.activeProviderId === 'offline_local' && providers && providers.presets && providers.presets.offline_local) {
        cfg = Object.assign({ id: 'offline_local', preset: 'offline_local', kind: 'local', enabled: true, model: 'qwen3-0.6b-litertlm' }, providers.presets.offline_local);
      }
      if (!cfg) {
        return { ok: false, code: 'NO_PROVIDER' };
      }
      if (!cfg.enabled) {
        return { ok: false, code: 'INVALID_PROVIDER' };
      }
      var isOffline = cfg.id === 'offline_local' || cfg.preset === 'offline_local' || cfg.kind === 'local';
      if (isOffline) {
        var offSt = refreshOfflineStatus(true);
        if (!offSt || !offSt.supported) {
          return { ok: false, code: 'UNSUPPORTED_PLATFORM' };
        }
        if (!offSt.downloaded || !offSt.verified) {
          return { ok: false, code: 'MODEL_NOT_DOWNLOADED' };
        }
        return { ok: true, config: cfg };
      }
      if (!cfg.model || !String(cfg.model).trim()) {
        return { ok: false, code: 'NO_MODEL' };
      }
      var ks = getActiveKeyStatus();
      if (!ks.hasKey) {
        return { ok: false, code: 'KEY_NOT_CONFIGURED' };
      }
      if (getPlatform() === 'pwa' && cfg.preset === 'custom' && cfg.proxyDisclosureAccepted !== true) {
        return { ok: false, code: 'PROXY_DISCLOSURE_REQUIRED' };
      }
      return { ok: true, config: cfg };
    }

    async function persistAssistantOutcome(convId, requestId, cfg, content, metadata) {
      if (streamFinalizedIds.has(requestId)) return null;
      streamFinalizedIds.add(requestId);
      if (!aiCore || !aiCore.conversations) return null;
      var msgRes = await aiCore.conversations.appendMessage({
        id: 'aim_' + requestId,
        conversationId: convId,
        role: 'assistant',
        content: String(content || ''),
        provider: cfg ? cfg.id : '',
        modelId: cfg ? cfg.model : '',
        metadata: metadata || {}
      });
      if (msgRes && msgRes.ok && msgRes.message) {
        if (state.activeConversationId === convId) {
          var already = state.messages.some(function (m) { return m.id === msgRes.message.id; });
          if (!already) state.messages.push(msgRes.message);
        }
        return msgRes.message;
      }
      return null;
    }

    function buildPayloadMessages(convId, uptoMsgIdInclusive) {
      var out = [];
      for (var i = 0; i < state.messages.length; i++) {
        var m = state.messages[i];
        if (!m || m.conversationId !== convId) continue;
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        if (m.metadata && (m.metadata.status === 'failed' || m.metadata.status === 'interrupted')) continue;
        if (!m.content || !String(m.content).trim()) continue;
        out.push({ role: m.role, content: String(m.content) });
        if (uptoMsgIdInclusive && m.id === uptoMsgIdInclusive) break;
      }
      return out.slice(-24);
    }

    async function sendMessage(rawText, optsSend) {
      var sendOpts = optsSend || {};
      var text = String(rawText != null ? rawText : state.draftText).trim();
      if (!text) return { ok: false, code: 'EMPTY_MESSAGE' };
      if (state.streaming) return { ok: false, code: 'BUSY' };

      if (aiCore && aiCore.security && typeof aiCore.security.containsSecretLikeText === 'function') {
        if (aiCore.security.containsSecretLikeText(text)) {
          state.chatError = mapErrorPresentation('SECRET_REJECTED', '', { platform: getPlatform() });
          onToast(state.chatError.title, 'err');
          emit();
          return { ok: false, code: 'SECRET_REJECTED' };
        }
      }

      var ready = checkReadinessBeforeSend();
      if (!ready.ok) {
        state.chatError = mapErrorPresentation(ready.code, '', { platform: getPlatform() });
        emit();
        return { ok: false, code: ready.code };
      }
      var cfg = ready.config;

      // Ensure a conversation exists
      var convId = state.activeConversationId;
      if (!convId || !state.conversations.some(function (c) { return c.id === convId; })) {
        var created = await createConversation(deriveConversationTitle(text));
        if (!created) return { ok: false, code: 'STORAGE_ERROR' };
        convId = created.id;
      } else if (state.messages.length === 0) {
        var currConv = state.conversations.find(function (c) { return c.id === convId; });
        if (currConv && currConv.title === 'گفتگوی جدید') {
          await aiCore.conversations.rename(convId, deriveConversationTitle(text));
          await refreshConversations();
        }
      }

      state.chatError = null;
      state.streamInterruptedNotice = '';

      // Save user message (skip duplicate append when retrying an existing user message)
      var userMsgId = sendOpts.existingUserMsgId || '';
      if (!userMsgId) {
        var userAppend = await aiCore.conversations.appendMessage({
          conversationId: convId,
          role: 'user',
          content: text,
          provider: cfg.id,
          modelId: cfg.model,
          metadata: { status: 'sent' }
        });
        if (!userAppend || !userAppend.ok) {
          var errInfo = mapErrorPresentation(userAppend && userAppend.code, userAppend && userAppend.error, { platform: getPlatform() });
          state.chatError = errInfo;
          emit();
          return userAppend || { ok: false, code: 'STORAGE_ERROR' };
        }
        state.messages.push(userAppend.message);
        userMsgId = userAppend.message.id;
        state.draftText = '';
        await refreshConversations();
      }

      var requestId = makeId('req');
      var abortController = typeof AbortController === 'function' ? new AbortController() : null;
      activeAbortController = abortController;

      state.streaming = true;
      state.streamRequestId = requestId;
      state.streamConvId = convId;
      state.streamText = '';
      state.streamToolHint = '';
      state.streamStartedAt = nowFn();
      state.streamAborted = false;
      state.streamHiddenAt = 0;
      emit();

      var payloadMessages = buildPayloadMessages(convId, userMsgId);
      if (!payloadMessages.length) {
        payloadMessages = [{ role: 'user', content: text }];
      }

      var effectiveSystemPrompt = DEFAULT_SYSTEM_PROMPT;
      var effectiveIncludeContext = state.includeContext;
      var rawInSnapshot = getIntelligenceInput ? getIntelligenceInput() : null;
      var allowedCatIds = rawInSnapshot && Array.isArray(rawInSnapshot.categories)
        ? rawInSnapshot.categories.map(function (c) { return c.id; }).filter(Boolean)
        : null;
      var canUseTools = Boolean(
        state.includeContext !== false &&
        cfg.kind !== 'local' &&
        cfg.supportsTools !== false &&
        intelligence &&
        Array.isArray(intelligence.INTERNAL_APP_TOOLS) &&
        typeof intelligence.createInternalAppToolExecutor === 'function'
      );
      if (intelligence && typeof intelligence.buildPersonalizedPromptPack === 'function') {
        try {
          var intelSnapshot = getIntelligenceInput ? await computeIntelligenceSnapshot() : state.intelReport;
          if (intelSnapshot) state.intelReport = intelSnapshot;
          var activeMems = state.memoryEnabled ? state.memories.filter(function (m) { return m && m.isActive; }) : [];
          var rawIn = rawInSnapshot || (getIntelligenceInput ? getIntelligenceInput() : null);
          var pack = intelligence.buildPersonalizedPromptPack(text, intelSnapshot, {
            includeContext: state.includeContext,
            includeMemories: state.memoryEnabled,
            memories: activeMems,
            isPrivate: Boolean(rawIn && rawIn.isPrivate),
            redactPii: true,
            toolsEnabled: canUseTools,
            today: rawIn && rawIn.today ? rawIn.today : undefined,
            nextWeekDays: rawIn && Array.isArray(rawIn.nextWeekDays) ? rawIn.nextWeekDays : undefined,
            categories: rawIn && Array.isArray(rawIn.categories) ? rawIn.categories : undefined,
            nextWeekExistingTasks: rawIn && Array.isArray(rawIn.tasks) ? rawIn.tasks : undefined
          });
          if (pack && pack.systemPrompt) {
            effectiveSystemPrompt = pack.systemPrompt;
            // Already embedded minimized verified facts; avoid duplicating raw context blob
            effectiveIncludeContext = false;
          }
        } catch (e) {}
      }

      var toolHintLabels = {
        get_user_schedule: 'در حال بررسی برنامه درسی شما…',
        get_free_busy_slots: 'در حال محاسبه زمان‌های خالی و مشغول…',
        get_subjects_and_topics: 'در حال خواندن فهرست درس‌ها…',
        get_study_stats: 'در حال خواندن آمار مطالعه و آزمون‌ها…',
        get_planning_settings: 'در حال بررسی تنظیمات برنامه‌ریزی و کنکور…',
        propose_study_plan: 'در حال آماده‌سازی و اعتبارسنجی برنامه پیشنهادی…'
      };
      var lastToolProposedPlan = null;
      var wrappedToolExecutor = null;
      if (canUseTools) {
        var baseExecutor = intelligence.createInternalAppToolExecutor({
          gateway: aiCore && aiCore.gateway ? aiCore.gateway : null,
          aiCore: aiCore || null,
          getSnapshot: getIntelligenceInput
        });
        wrappedToolExecutor = async function (call) {
          var out = await baseExecutor(call);
          var toolTasks = out && Array.isArray(out.validTasks) ? out.validTasks : (out && Array.isArray(out.tasks) ? out.tasks : null);
          if (call && call.name === 'propose_study_plan' && out && out.ok && toolTasks && toolTasks.length) {
            lastToolProposedPlan = {
              title: out.title || out.planTitle || (call.arguments && (call.arguments.planTitle || call.arguments.title)) || 'برنامه مطالعاتی پیشنهادی',
              tasks: toolTasks
            };
          }
          return out;
        };
      }

      var res;
      try {
        res = await providers.sendChatCompletion({
          requestId: requestId,
          providerId: cfg.id,
          model: cfg.model,
          systemPrompt: effectiveSystemPrompt,
          messages: payloadMessages,
          allowedCatIds: allowedCatIds,
          includeContext: effectiveIncludeContext,
          contextOptions: {
            includeMemories: state.memoryEnabled,
            redactPii: true,
            maxChars: 6000
          },
          tools: canUseTools ? intelligence.INTERNAL_APP_TOOLS : undefined,
          toolExecutor: wrappedToolExecutor || undefined,
          onToolCall: canUseTools ? function (evt) {
            if (state.streamRequestId !== requestId || state.streamAborted) return;
            if (evt && evt.phase === 'start') {
              state.streamToolHint = toolHintLabels[evt.name] || 'در حال بررسی اطلاعات برنامه…';
              emit();
            } else if (evt && evt.phase === 'done') {
              state.streamToolHint = '';
            }
          } : undefined,
          stream: cfg.supportsStreaming !== false,
          onDelta: function (delta, fullText) {
            if (state.streamRequestId !== requestId || state.streamAborted) return;
            state.streamToolHint = '';
            state.streamText = String(fullText != null ? fullText : (state.streamText + (delta || '')));
            onStreamDelta(state.streamText, requestId);
          },
          signal: abortController ? abortController.signal : undefined
        });
      } catch (err) {
        res = { ok: false, code: state.streamAborted ? 'CANCELLED' : 'NETWORK_UNAVAILABLE', error: err && err.message };
      }

      var wasAborted = state.streamAborted;
      var partialSnapshot = state.streamText;
      var wasBackgrounded = state.streamHiddenAt > 0;
      activeAbortController = null;
      state.streaming = false;
      state.streamRequestId = '';
      state.streamConvId = '';
      state.streamText = '';
      state.streamToolHint = '';
      state.streamAborted = false;
      state.streamHiddenAt = 0;

      if (res && res.ok && !wasAborted) {
        var finalText = String(res.assistantText || res.rawText || partialSnapshot || '').trim();
        if (!finalText) finalText = 'پاسخی از مدل دریافت نشد.';
        var msgProposedPlan = null;
        var rawProposedList = res.parsedJson && Array.isArray(res.parsedJson.proposedTasks)
          ? res.parsedJson.proposedTasks
          : (res.parsedJson && Array.isArray(res.parsedJson.tasks)
              ? res.parsedJson.tasks
              : (res.proposedPlan && Array.isArray(res.proposedPlan.tasks)
                  ? res.proposedPlan.tasks
                  : (lastToolProposedPlan && Array.isArray(lastToolProposedPlan.tasks) ? lastToolProposedPlan.tasks : null)));
        if (rawProposedList && rawProposedList.length) {
          var latestRaw = getIntelligenceInput ? (getIntelligenceInput() || {}) : (rawInSnapshot || {});
          var latestCats = Array.isArray(latestRaw.categories) ? latestRaw.categories : [];
          var latestExisting = Array.isArray(latestRaw.tasks)
            ? latestRaw.tasks
            : (Array.isArray(latestRaw.existingTasks) ? latestRaw.existingTasks : []);
          var planTitle = (res.proposedPlan && res.proposedPlan.title)
            || (res.parsedJson && (res.parsedJson.planTitle || res.parsedJson.title))
            || (lastToolProposedPlan && lastToolProposedPlan.title)
            || 'برنامه مطالعاتی پیشنهادی';
          if (intelligence && typeof intelligence.validateStudyPlan === 'function') {
            var vp = intelligence.validateStudyPlan({ title: planTitle, tasks: rawProposedList }, {
              today: latestRaw.today || '',
              categories: latestCats,
              allowedCatIds: allowedCatIds,
              existingTasks: latestExisting
            });
            if (vp.tasks.length > 0 || (vp.skippedInvalid && vp.skippedInvalid.length > 0)) {
              msgProposedPlan = {
                title: planTitle,
                valid: Boolean(vp.ok && vp.tasks.length),
                tasks: Array.isArray(vp.tasks) ? vp.tasks : [],
                skippedInvalid: Array.isArray(vp.skippedInvalid) ? vp.skippedInvalid : [],
                duplicateCount: Number(vp.duplicateCount || 0),
                errors: Array.isArray(vp.errors) ? vp.errors : [],
                targetStart: vp.targetStart || '',
                targetEnd: vp.targetEnd || '',
                targetDates: Array.isArray(vp.targetDates) ? vp.targetDates : [],
                targetWeekOffset: typeof vp.targetWeekOffset === 'number' ? vp.targetWeekOffset : 0,
                scope: vp.scope || 'custom',
                targetWeekStart: vp.targetStart || '',
                targetWeekEnd: vp.targetEnd || '',
                signature: vp.signature || '',
                requiresUserConfirmation: true
              };
            }
          } else if (intelligence && typeof intelligence.validateNextWeekPlan === 'function') {
            var nextDays = Array.isArray(latestRaw.nextWeekDays) ? latestRaw.nextWeekDays : null;
            var nwCheck = intelligence.validateNextWeekPlan({ tasks: rawProposedList }, {
              today: latestRaw.today || '',
              nextWeekDays: nextDays,
              allowedCatIds: allowedCatIds
            });
            msgProposedPlan = {
              title: planTitle,
              valid: Boolean(nwCheck.ok),
              tasks: Array.isArray(nwCheck.tasks) ? nwCheck.tasks : [],
              errors: Array.isArray(nwCheck.errors) ? nwCheck.errors : [],
              targetWeekStart: nwCheck.targetWeekStart || '',
              targetWeekEnd: nwCheck.targetWeekEnd || '',
              targetStart: nwCheck.targetWeekStart || '',
              targetEnd: nwCheck.targetWeekEnd || '',
              targetWeekOffset: 1,
              signature: nwCheck.signature || '',
              requiresUserConfirmation: true
            };
          } else if (res.proposedPlan) {
            msgProposedPlan = res.proposedPlan;
          }
        }
        await persistAssistantOutcome(convId, requestId, cfg, finalText, {
          status: 'complete',
          model: res.model || cfg.model,
          latencyMs: res.latencyMs || 0,
          streamed: Boolean(res.streamed),
          fellBackFromStream: Boolean(res.fellBackFromStream),
          usage: res.usage || null,
          finishReason: res.finishReason || '',
          toolsUsed: Array.isArray(res.toolsUsed) && res.toolsUsed.length ? res.toolsUsed : undefined,
          proposedPlan: msgProposedPlan
        });
        await refreshConversations();
        emit();
        return { ok: true, requestId: requestId, text: finalText, proposedPlan: msgProposedPlan, toolsUsed: res.toolsUsed || [] };
      }

      var errCode = wasAborted ? 'CANCELLED' : ((res && res.code) || 'NETWORK_UNAVAILABLE');
      var errMsg = (res && res.error) || '';
      var mapped = mapErrorPresentation(errCode, errMsg, { platform: getPlatform() });
      var savedPartial = partialSnapshot && partialSnapshot.trim() ? partialSnapshot : '';
      await persistAssistantOutcome(
        convId,
        requestId,
        cfg,
        savedPartial || '',
        {
          status: savedPartial || wasAborted ? 'interrupted' : 'failed',
          errorCode: errCode,
          errorTitle: mapped.title,
          errorDetail: mapped.detail,
          backgroundInterrupted: wasBackgrounded,
          retryText: text,
          retryUserMsgId: userMsgId
        }
      );
      if (wasBackgrounded && !wasAborted) {
        state.streamInterruptedNotice = 'هنگام رفتن برنامه به پس‌زمینه ارتباط قطع شد. می‌توانی دوباره تلاش کنی.';
      }
      if (!wasAborted) {
        state.chatError = mapped;
      }
      await refreshConversations();
      emit();
      return { ok: false, code: errCode, error: mapped.detail };
    }

    function cancelStream(reason) {
      if (!state.streaming) return false;
      state.streamAborted = true;
      var rid = state.streamRequestId;
      if (providers && typeof providers.cancelRequest === 'function' && rid) {
        try { providers.cancelRequest(rid); } catch (e) {}
      }
      if (activeAbortController) {
        try { activeAbortController.abort(); } catch (e) {}
      }
      if (reason === 'user') {
        onToast('تولید پاسخ متوقف شد', 'warn');
      }
      return true;
    }

    async function retryMessage(failedMsgId) {
      if (state.streaming) return { ok: false, code: 'BUSY' };
      var msg = state.messages.find(function (m) { return m.id === failedMsgId; });
      if (!msg || !msg.metadata) return { ok: false, code: 'NOT_FOUND' };
      var retryText = msg.metadata.retryText || '';
      var retryUserMsgId = msg.metadata.retryUserMsgId || '';
      if (!retryText) {
        // Fallback: find the preceding user message
        var idx = state.messages.indexOf(msg);
        for (var i = idx - 1; i >= 0; i--) {
          if (state.messages[i].role === 'user') {
            retryText = state.messages[i].content;
            retryUserMsgId = state.messages[i].id;
            break;
          }
        }
      }
      if (!retryText) return { ok: false, code: 'NOT_FOUND' };
      return sendMessage(retryText, { existingUserMsgId: retryUserMsgId || undefined });
    }

    function onAppHidden() {
      if (state.streaming) {
        state.streamHiddenAt = nowFn();
      }
      if (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.onAppHidden === 'function') {
        global.SMART_AI_LEARNING.onAppHidden();
      }
    }

    function onAppResume() {
      if (state.streaming && state.streamHiddenAt > 0) {
        state.streamInterruptedNotice = 'برنامه در پس‌زمینه بود؛ در حال بررسی ادامه پاسخ…';
        emit();
      }
      if (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.onAppResume === 'function') {
        global.SMART_AI_LEARNING.onAppResume();
      }
      refreshProviders().then(emit);
    }

    /* -------- PROVIDER SETTINGS ACTIONS -------- */
    function openProviderForm(existingIdOrPreset) {
      var presets = (providers && providers.presets) || {};
      var existing = existingIdOrPreset
        ? state.providerConfigs.find(function (c) { return c.id === existingIdOrPreset; })
        : null;
      if (existing) {
        var extra = existing.extraHeaders || {};
        var exPreset = presets[existing.preset] || {};
        state.providerForm = {
          mode: 'edit',
          id: existing.id,
          preset: existing.preset || 'custom',
          label: existing.label || '',
          baseUrl: existing.baseUrl || '',
          model: existing.model || '',
          authScheme: existing.authScheme || exPreset.authScheme || 'bearer',
          apiFormat: existing.apiFormat || exPreset.apiFormat || 'openai_chat',
          supportsStreaming: existing.supportsStreaming !== false,
          supportsModelDiscovery: existing.supportsModelDiscovery !== false,
          supportsJsonMode: existing.supportsJsonMode !== false,
          supportsTools: existing.supportsTools !== undefined ? existing.supportsTools !== false : Boolean(exPreset.supportsTools),
          proxyDisclosureAccepted: Boolean(existing.proxyDisclosureAccepted),
          httpReferer: extra['HTTP-Referer'] || '',
          xTitle: extra['X-Title'] || '',
          openaiOrg: extra['OpenAI-Organization'] || '',
          openaiProject: extra['OpenAI-Project'] || '',
          enabled: existing.enabled !== false,
          apiKeyInput: ''
        };
      } else {
        var presetKey = presets[existingIdOrPreset] ? existingIdOrPreset : 'openai';
        var preset = presets[presetKey] || {};
        state.providerForm = {
          mode: 'create',
          id: presetKey === 'custom' ? 'custom' : presetKey,
          preset: presetKey,
          label: preset.label || presetKey,
          baseUrl: preset.baseUrl || '',
          model: preset.defaultModel || '',
          authScheme: preset.authScheme || 'bearer',
          apiFormat: preset.apiFormat || 'openai_chat',
          supportsStreaming: preset.supportsStreaming !== false,
          supportsModelDiscovery: preset.supportsModelDiscovery !== false,
          supportsJsonMode: preset.supportsJsonMode !== false,
          supportsTools: Boolean(preset.supportsTools),
          proxyDisclosureAccepted: false,
          httpReferer: (preset.extraHeaders && preset.extraHeaders['HTTP-Referer']) || '',
          xTitle: (preset.extraHeaders && preset.extraHeaders['X-Title']) || '',
          openaiOrg: '',
          openaiProject: '',
          enabled: true,
          apiKeyInput: ''
        };
      }
      state.discoveredModels = [];
      state.discoverError = null;
      state.providerStatusMsg = null;
      state.providerTestResult = null;
      emit();
    }

    function changeProviderPreset(presetKey) {
      if (!state.providerForm) return;
      var presets = (providers && providers.presets) || {};
      var p = presets[presetKey] || presets.custom || {};
      var changedPreset = state.providerForm.preset !== presetKey;
      state.providerForm.preset = presetKey;
      if (state.providerForm.mode === 'create') {
        state.providerForm.id = presetKey;
      }
      state.providerForm.label = p.label || presetKey;
      state.providerForm.baseUrl = p.baseUrl || '';
      if (changedPreset) {
        // Use preset defaultModel when provided (e.g., gemini-2.5-flash)
        state.providerForm.model = p.defaultModel || '';
        state.discoveredModels = [];
        state.discoverError = null;
      }
      state.providerForm.authScheme = p.authScheme || 'bearer';
      state.providerForm.apiFormat = p.apiFormat || 'openai_chat';
      state.providerForm.supportsStreaming = p.supportsStreaming !== false;
      state.providerForm.supportsModelDiscovery = p.supportsModelDiscovery !== false;
      state.providerForm.supportsJsonMode = p.supportsJsonMode !== false;
      state.providerForm.supportsTools = Boolean(p.supportsTools);
      state.providerForm.proxyDisclosureAccepted = presetKey === 'custom' ? state.providerForm.proxyDisclosureAccepted : false;
      emit();
    }

    function closeProviderForm() {
      if (state.providerForm) state.providerForm.apiKeyInput = '';
      state.providerForm = null;
      state.discoveredModels = [];
      state.discoverError = null;
      emit();
    }

    async function saveProviderForm(formPatch, rawKeyInput, optsSave) {
      if (!providers || !providers.configs) return { ok: false };
      var keepFormOpen = Boolean(optsSave && optsSave.keepFormOpen);
      var f = Object.assign({}, state.providerForm || {}, formPatch || {});
      var extraHeaders = {};
      if (f.httpReferer && String(f.httpReferer).trim()) extraHeaders['HTTP-Referer'] = String(f.httpReferer).trim();
      if (f.xTitle && String(f.xTitle).trim()) extraHeaders['X-Title'] = String(f.xTitle).trim();
      if (f.openaiOrg && String(f.openaiOrg).trim()) extraHeaders['OpenAI-Organization'] = String(f.openaiOrg).trim();
      if (f.openaiProject && String(f.openaiProject).trim()) extraHeaders['OpenAI-Project'] = String(f.openaiProject).trim();

      var presetKey = f.preset || 'custom';
      var presetObj = (providers && providers.presets && providers.presets[presetKey]) || {};
      var cfgPayload = {
        id: String(f.id || presetKey || '').trim().toLowerCase(),
        preset: presetKey,
        label: String(f.label || '').trim(),
        baseUrl: String(f.baseUrl || '').trim(),
        model: String(f.model || '').trim(),
        authScheme: f.authScheme || presetObj.authScheme || 'bearer',
        apiFormat: f.apiFormat || presetObj.apiFormat || 'openai_chat',
        supportsStreaming: f.supportsStreaming !== undefined ? Boolean(f.supportsStreaming) : presetObj.supportsStreaming !== false,
        supportsModelDiscovery: f.supportsModelDiscovery !== undefined ? Boolean(f.supportsModelDiscovery) : presetObj.supportsModelDiscovery !== false,
        supportsJsonMode: f.supportsJsonMode !== undefined ? Boolean(f.supportsJsonMode) : presetObj.supportsJsonMode !== false,
        supportsTools: f.supportsTools !== undefined ? Boolean(f.supportsTools) : Boolean(presetObj.supportsTools),
        proxyDisclosureAccepted: Boolean(f.proxyDisclosureAccepted),
        extraHeaders: extraHeaders,
        enabled: f.enabled !== false
      };

      var saveRes = await providers.configs.save(cfgPayload);
      if (!saveRes || !saveRes.ok) {
        var info = mapErrorPresentation(saveRes && saveRes.code, saveRes && saveRes.error, { platform: getPlatform() });
        state.providerStatusMsg = { tone: 'bad', text: info.title + ' — ' + info.detail };
        emit();
        return saveRes;
      }

      // Save API key separately via secure key manager; NEVER store in config or state
      var keyToSave = String(rawKeyInput != null ? rawKeyInput : '').trim();
      if (state.providerForm) state.providerForm.apiKeyInput = '';
      if (keyToSave) {
        var keyRes = await providers.keys.set(saveRes.config.id, keyToSave);
        if (!keyRes || !keyRes.ok) {
          state.providerStatusMsg = {
            tone: 'warn',
            text: 'تنظیمات سرویس ذخیره شد، اما ذخیره کلید API ناموفق بود (' + (keyRes && keyRes.code || 'KEY_ERROR') + ').'
          };
          await refreshProviders();
          emit();
          return keyRes;
        }
      }

      // Make first configured provider active automatically
      if (!state.activeProviderId) {
        await providers.configs.setActive(saveRes.config.id);
      }

      await refreshProviders();
      if (keepFormOpen && state.providerForm) {
        state.providerForm = Object.assign({}, state.providerForm, {
          mode: 'edit',
          id: saveRes.config.id,
          preset: saveRes.config.preset,
          label: saveRes.config.label,
          baseUrl: saveRes.config.baseUrl,
          model: saveRes.config.model,
          authScheme: saveRes.config.authScheme,
          apiFormat: saveRes.config.apiFormat,
          apiKeyInput: ''
        });
      } else {
        state.providerForm = null;
        state.providerStatusMsg = { tone: 'ok', text: 'تنظیمات سرویس‌دهنده با موفقیت ذخیره شد.' };
        onToast('سرویس‌دهنده ذخیره شد', 'ok');
      }
      emit();
      return { ok: true, config: saveRes.config };
    }

    async function saveProviderKeyOnly(providerId, rawKey) {
      if (!providers || !providers.keys) return { ok: false };
      var key = String(rawKey || '').trim();
      if (!key) {
        state.providerStatusMsg = { tone: 'warn', text: 'ابتدا کلید API را وارد کن.' };
        emit();
        return { ok: false, code: 'EMPTY_KEY' };
      }
      var res = await providers.keys.set(providerId, key);
      if (!res || !res.ok) {
        state.providerStatusMsg = { tone: 'bad', text: 'کلید API نامعتبر است یا ذخیره نشد (' + (res && res.code || 'ERROR') + ').' };
        emit();
        return res;
      }
      await refreshProviders();
      state.providerStatusMsg = { tone: 'ok', text: 'کلید API با امنیت ذخیره شد.' };
      onToast('کلید API ثبت شد', 'ok');
      emit();
      return { ok: true, keyHint: res.keyHint || '' };
    }

    async function removeProviderKey(providerId) {
      if (!providers || !providers.keys) return { ok: false };
      var res = await providers.keys.remove(providerId);
      await refreshProviders();
      state.providerStatusMsg = { tone: 'ok', text: 'کلید API این سرویس‌دهنده حذف شد.' };
      onToast('کلید API حذف شد', 'ok');
      emit();
      return res;
    }

    async function removeProviderConfig(providerId) {
      if (!providers || !providers.configs) return { ok: false };
      await providers.keys.remove(providerId);
      var res = await providers.configs.remove(providerId);
      await refreshProviders();
      state.providerStatusMsg = { tone: 'ok', text: 'سرویس‌دهنده و کلید مربوطه حذف شدند.' };
      onToast('سرویس‌دهنده حذف شد', 'ok');
      emit();
      return res;
    }

    async function setActiveProvider(providerId) {
      if (!providers || !providers.configs) return { ok: false };
      var res = await providers.configs.setActive(providerId);
      if (res && res.ok) {
        await refreshProviders();
        state.chatError = null;
        onToast('سرویس‌دهنده فعال تغییر کرد', 'ok');
        emit();
      }
      return res;
    }

    async function testProviderConnection(providerId) {
      if (!providers || typeof providers.testConnection !== 'function') return { ok: false };
      state.providerTestingId = providerId;
      state.providerTestResult = null;
      emit();
      var res = await providers.testConnection(providerId);
      state.providerTestingId = '';
      if (res && res.ok) {
        state.providerTestResult = {
          providerId: providerId,
          ok: true,
          latencyMs: res.latencyMs || 0,
          method: res.method || '',
          modelCount: res.modelCount || 0,
          title: 'اتصال برقرار شد'
        };
        onToast('اتصال موفق بود', 'ok');
      } else {
        var mapped = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        state.providerTestResult = {
          providerId: providerId,
          ok: false,
          code: res && res.code,
          title: mapped.title,
          detail: mapped.detail
        };
        onToast(mapped.title, 'err');
      }
      emit();
      return res;
    }

    async function discoverModelsFor(providerId, formPatch, rawKeyInput) {
      if (!providers || typeof providers.discoverModels !== 'function') return { ok: false, models: [] };
      var targetId = providerId;
      if (state.providerForm && (!providerId || state.providerForm.id === providerId || state.providerForm.mode === 'create')) {
        if (state.providerForm.mode === 'create' || (rawKeyInput && String(rawKeyInput).trim())) {
          var savedFirst = await saveProviderForm(formPatch || {}, rawKeyInput || '', { keepFormOpen: true });
          if (!savedFirst || !savedFirst.ok) {
            return { ok: false, models: [], code: savedFirst && savedFirst.code };
          }
          targetId = savedFirst.config.id;
        }
      }
      state.discoveringModels = true;
      state.discoverError = null;
      state.discoveredModels = [];
      emit();
      var res = await providers.discoverModels(targetId);
      state.discoveringModels = false;
      if (res && res.ok && Array.isArray(res.models)) {
        state.discoveredModels = res.models;
        if (!res.models.length) {
          state.discoverError = {
            title: 'فهرست مدل‌ها خالی برگشت',
            detail: 'سرویس‌دهنده مدلی برنگرداند؛ می‌توانی شناسه دقیق مدل را به‌صورت دستی وارد کنی.'
          };
        }
      } else {
        var mapped = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        state.discoverError = { title: mapped.title, detail: mapped.detail };
      }
      emit();
      return res;
    }

    async function selectModel(providerId, modelId) {
      if (!providers || !providers.configs) return { ok: false };
      var res = await providers.configs.selectModel(providerId, modelId);
      if (res && res.ok) {
        await refreshProviders();
        if (state.providerForm && state.providerForm.id === providerId) {
          state.providerForm.model = modelId;
        }
        onToast('مدل انتخاب شد', 'ok');
        emit();
      } else {
        var mapped = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        onToast(mapped.title, 'err');
      }
      return res;
    }

    /* -------- MEMORY MANAGEMENT ACTIONS (SEPARATE FROM CONVERSATIONS) -------- */
    function openMemoryForm(existingId) {
      var existing = existingId
        ? state.memories.find(function (m) { return m.id === existingId; })
        : null;
      if (existing) {
        state.memoryForm = {
          mode: 'edit',
          id: existing.id,
          category: existing.category || 'study_goal',
          memoryKey: existing.memoryKey || '',
          content: existing.content || '',
          isActive: existing.isActive !== false,
          consentGranted: true
        };
      } else {
        state.memoryForm = {
          mode: 'create',
          id: '',
          category: 'study_goal',
          memoryKey: '',
          content: '',
          isActive: true,
          consentGranted: false
        };
      }
      state.memoryError = null;
      emit();
    }

    function closeMemoryForm() {
      state.memoryForm = null;
      state.memoryError = null;
      emit();
    }

    async function saveMemoryForm(patch) {
      if (!aiCore || !aiCore.memory) return { ok: false };
      var f = Object.assign({}, state.memoryForm || {}, patch || {});
      if (f.consentGranted !== true) {
        var consentInfo = mapErrorPresentation('CONSENT_REQUIRED', '', { platform: getPlatform() });
        state.memoryError = consentInfo;
        emit();
        return { ok: false, code: 'CONSENT_REQUIRED' };
      }
      var content = String(f.content || '').trim();
      if (!content) {
        state.memoryError = { title: 'متن حافظه خالی است', detail: 'توضیح کوتاهی درباره هدف یا ترجیح مطالعه بنویس.' };
        emit();
        return { ok: false, code: 'INVALID_CONTENT' };
      }
      var res = f.mode === 'edit' && f.id
        ? await aiCore.memory.update(f.id, {
            category: f.category,
            memoryKey: String(f.memoryKey || '').trim(),
            content: content,
            isActive: f.isActive !== false
          })
        : await aiCore.memory.save({
            category: f.category,
            memoryKey: String(f.memoryKey || '').trim(),
            content: content,
            isActive: f.isActive !== false,
            consentGranted: true,
            source: 'user'
          });

      if (!res || !res.ok) {
        var mapped = mapErrorPresentation(res && res.code, res && res.error, { platform: getPlatform() });
        state.memoryError = mapped;
        emit();
        return res;
      }
      state.memoryForm = null;
      state.memoryError = null;
      await refreshMemories();
      onToast('مورد حافظه ذخیره شد', 'ok');
      emit();
      return res;
    }

    async function toggleMemoryItemActive(id) {
      if (!aiCore || !aiCore.memory) return { ok: false };
      var item = state.memories.find(function (m) { return m.id === id; });
      if (!item) return { ok: false, code: 'NOT_FOUND' };
      var res = await aiCore.memory.update(id, {
        category: item.category,
        memoryKey: item.memoryKey || '',
        content: item.content,
        isActive: !item.isActive
      });
      await refreshMemories();
      emit();
      return res;
    }

    async function deleteMemoryItem(id) {
      if (!aiCore || !aiCore.memory) return { ok: false };
      var res = await aiCore.memory.remove(id);
      if (res && res.ok) {
        await refreshMemories();
        onToast('مورد حافظه حذف شد', 'ok');
        emit();
      }
      return res;
    }

    async function clearAllMemories() {
      if (!aiCore || !aiCore.memory) return { ok: false };
      var list = state.memories.slice();
      for (var i = 0; i < list.length; i++) {
        await aiCore.memory.remove(list[i].id);
      }
      await refreshMemories();
      onToast('تمام حافظه‌های ذخیره‌شده پاک شدند', 'ok');
      emit();
      return { ok: true, deletedCount: list.length };
    }

    function setMemoryFilter(cat) {
      state.memoryFilterCategory = String(cat || '');
      emit();
    }

    function computeBatchSig(tasks) {
      if (intelligence && typeof intelligence.computePlanSignature === 'function') {
        return intelligence.computePlanSignature(tasks);
      }
      return JSON.stringify(tasks || []);
    }

    function isPlanSignatureApplied(signature) {
      if (!signature) return false;
      return (state.planBatches || []).some(function (b) {
        if (!b || b.status !== 'applied') return false;
        return b.signature === signature || computeBatchSig(b.proposedTasks) === signature;
      });
    }

    function startOfflineDownload() {
      if (!providers || !providers.offline) return { ok: false, code: 'UNSUPPORTED_PLATFORM' };
      var res = providers.offline.startDownload();
      refreshOfflineStatus(true);
      if (!res || !res.ok) {
        state.offlineStatusMsg = { tone: 'bad', text: (res && (res.error || res.errorMessage)) || 'امکان شروع دانلود وجود ندارد.' };
        onToast(state.offlineStatusMsg.text, 'err');
      } else {
        state.offlineStatusMsg = { tone: 'ok', text: 'دانلود مدل آفلاین آغاز شد.' };
      }
      emit();
      return res;
    }

    function pauseOfflineDownload() {
      if (!providers || !providers.offline) return { ok: false };
      var res = providers.offline.pauseDownload();
      refreshOfflineStatus(true);
      emit();
      return res;
    }

    function cancelOfflineDownload() {
      if (!providers || !providers.offline) return { ok: false };
      var res = providers.offline.cancelDownload();
      refreshOfflineStatus(true);
      state.offlineStatusMsg = { tone: 'neutral', text: 'دانلود مدل آفلاین لغو شد.' };
      emit();
      return res;
    }

    async function deleteOfflineModel() {
      if (!providers || !providers.offline) return { ok: false };
      var res = providers.offline.deleteModel();
      if (state.activeProviderId === 'offline_local' && providers.configs) {
        await providers.configs.setActive('');
      }
      refreshOfflineStatus(true);
      await refreshProviders();
      state.offlineStatusMsg = { tone: 'ok', text: 'فایل مدل آفلاین حذف و فضای ذخیره‌سازی آزاد شد.' };
      onToast('مدل آفلاین حذف شد', 'ok');
      emit();
      return res;
    }

    function setOfflineBackend(backend) {
      if (!providers || !providers.offline) return { ok: false };
      var res = providers.offline.setBackend(backend);
      refreshOfflineStatus(true);
      if (res && res.ok) {
        onToast('پردازشگر مدل آفلاین تنظیم شد', 'ok');
      }
      emit();
      return res;
    }

    async function activateOfflineProvider() {
      if (!providers || !providers.configs) return { ok: false };
      var res = await providers.configs.setActive('offline_local');
      refreshOfflineStatus(true);
      if (res && res.ok) {
        await refreshProviders();
        state.chatError = null;
        state.offlineStatusMsg = { tone: 'ok', text: 'مدل آفلاین به‌عنوان سرویس‌دهنده فعال انتخاب شد.' };
        onToast('مدل آفلاین فعال شد', 'ok');
      } else {
        state.offlineStatusMsg = { tone: 'warn', text: (res && res.error) || 'ابتدا مدل آفلاین را دانلود و تأیید کن.' };
        onToast(state.offlineStatusMsg.text, 'err');
      }
      emit();
      return res;
    }

    return {
      state: state,
      init: init,
      getPlatform: getPlatform,
      getActiveConfig: getActiveConfig,
      getActiveKeyStatus: getActiveKeyStatus,
      getFilteredConversations: getFilteredConversations,
      getFilteredMemories: getFilteredMemories,
      checkReadinessBeforeSend: checkReadinessBeforeSend,
      setSubView: setSubView,
      setHistoryDrawerOpen: setHistoryDrawerOpen,
      setSearchQuery: setSearchQuery,
      setDraftText: setDraftText,
      dismissIntro: dismissIntro,
      setIncludeContext: setIncludeContext,
      setMemoryEnabled: setMemoryEnabled,
      refreshProviders: refreshProviders,
      refreshOfflineStatus: refreshOfflineStatus,
      startOfflineDownload: startOfflineDownload,
      pauseOfflineDownload: pauseOfflineDownload,
      cancelOfflineDownload: cancelOfflineDownload,
      deleteOfflineModel: deleteOfflineModel,
      setOfflineBackend: setOfflineBackend,
      activateOfflineProvider: activateOfflineProvider,
      refreshConversations: refreshConversations,
      refreshMemories: refreshMemories,
      createConversation: createConversation,
      selectConversation: selectConversation,
      renameConversation: renameConversation,
      deleteConversation: deleteConversation,
      sendMessage: sendMessage,
      cancelStream: cancelStream,
      retryMessage: retryMessage,
      onAppHidden: onAppHidden,
      onAppResume: onAppResume,
      openProviderForm: openProviderForm,
      changeProviderPreset: changeProviderPreset,
      closeProviderForm: closeProviderForm,
      saveProviderForm: saveProviderForm,
      saveProviderKeyOnly: saveProviderKeyOnly,
      removeProviderKey: removeProviderKey,
      removeProviderConfig: removeProviderConfig,
      setActiveProvider: setActiveProvider,
      testProviderConnection: testProviderConnection,
      discoverModelsFor: discoverModelsFor,
      selectModel: selectModel,
      openMemoryForm: openMemoryForm,
      closeMemoryForm: closeMemoryForm,
      saveMemoryForm: saveMemoryForm,
      toggleMemoryItemActive: toggleMemoryItemActive,
      deleteMemoryItem: deleteMemoryItem,
      clearAllMemories: clearAllMemories,
      setMemoryFilter: setMemoryFilter,
      refreshIntelligence: refreshIntelligence,
      generateStudyPlanPreview: generateStudyPlanPreview,
      applyChatPlan: applyChatPlan,
      applyChatPlanToNextWeek: applyChatPlan,
      cancelPendingPlanConflict: cancelPendingPlanConflict,
      isPlanSignatureApplied: isPlanSignatureApplied,
      startEditBatch: startEditBatch,
      cancelEditBatch: cancelEditBatch,
      saveEditedBatch: saveEditedBatch,
      rejectPlanBatch: rejectPlanBatch,
      applyPlanBatch: applyPlanBatch,
      undoPlanBatch: undoPlanBatch,
      openNextWeekSchedule: openNextWeekSchedule
    };

    async function computeIntelligenceSnapshot() {
      if (!intelligence || !getIntelligenceInput) return null;
      var raw = getIntelligenceInput() || {};
      var detailsById = {};
      if (aiCore && aiCore.examDetails && Array.isArray(raw.exams)) {
        for (var i = 0; i < Math.min(raw.exams.length, 30); i++) {
          var ex = raw.exams[i];
          if (!ex || !ex.id) continue;
          try {
            var detRes = await aiCore.examDetails.get(ex.id);
            if (detRes && detRes.found && detRes.detail) {
              detailsById[ex.id] = detRes.detail;
            }
          } catch (e) {}
        }
      }
      var studyReport = intelligence.analyzeStudyPerformance({
        today: raw.today,
        events: raw.events || [],
        tasks: raw.tasks || [],
        categories: raw.categories || [],
        exams: raw.exams || [],
        dailyGoalHours: raw.dailyGoalHours || 0,
        streakDays: raw.streakDays,
        totalSec: raw.totalSec
      });
      var examReport = intelligence.analyzeExams({
        exams: raw.exams || [],
        examDetailsById: detailsById,
        categories: raw.categories || []
      });
      var reviewPlan = intelligence.buildSmartReviewPlan({
        dueHardQuestions: raw.dueHardQuestions || [],
        dueFlashcards: raw.dueFlashcards || [],
        examReport: examReport,
        studyReport: studyReport
      });
      return {
        raw: raw,
        studyReport: studyReport,
        examReport: examReport,
        reviewPlan: reviewPlan
      };
    }

    async function refreshIntelligence() {
      if (!intelligence) return null;
      try {
        state.intelReport = await computeIntelligenceSnapshot();
        await refreshPlanBatches();
      } catch (e) {}
      emit();
      return state.intelReport;
    }

    async function generateStudyPlanPreview(optsPlan) {
      if (!intelligence || !aiCore || !aiCore.gateway) return { ok: false, code: 'UNAVAILABLE' };
      var snap = state.intelReport || await computeIntelligenceSnapshot();
      if (!snap || !snap.raw) return { ok: false, code: 'NO_DATA' };
      var planOpts = Object.assign({ targetWeek: 'next' }, optsPlan || {});
      var plan = intelligence.buildIntelligentStudyPlan({
        today: snap.raw.today,
        weekDays: snap.raw.weekDays,
        nextWeekDays: snap.raw.nextWeekDays,
        existingTasks: snap.raw.tasks || [],
        events: snap.raw.events || [],
        categories: snap.raw.categories || [],
        exams: snap.raw.exams || [],
        upcomingExams: snap.raw.upcomingExams || [],
        dailyGoalHours: snap.raw.dailyGoalHours || 3,
        studyReport: snap.studyReport,
        examReport: snap.examReport,
        reviewPlan: snap.reviewPlan
      }, planOpts);
      var propRes = await aiCore.gateway.proposePlanBatch({
        conversationId: state.activeConversationId || '',
        title: plan.title,
        proposedTasks: plan.proposedTasks
      });
      if (!propRes || !propRes.ok) {
        state.planStatusMsg = { tone: 'bad', text: 'ایجاد پیش‌نمایش برنامه ناموفق بود.' };
        emit();
        return propRes;
      }
      state.planStatusMsg = {
        tone: plan.conflicts && plan.conflicts.length ? 'warn' : 'ok',
        text: 'پیش‌نمایش برنامه هفته آینده آماده است (هیچ تغییری بدون تأیید شما روی برنامه اصلی اعمال نشده است).'
      };
      await refreshIntelligence();
      return { ok: true, batch: propRes.batch, plan: plan };
    }

    function openNextWeekSchedule(offsetOpt) {
      var resolvedOffset = Number.isFinite(Number(offsetOpt))
        ? Math.trunc(Number(offsetOpt))
        : (state.lastAppliedPlanBanner && typeof state.lastAppliedPlanBanner.targetWeekOffset === 'number'
            ? state.lastAppliedPlanBanner.targetWeekOffset
            : 1);
      if (opts && typeof opts.onOpenNextWeek === 'function') {
        opts.onOpenNextWeek(resolvedOffset);
        return true;
      }
      if (aiCore && aiCore.host && typeof aiCore.host.openScheduledWeek === 'function') {
        aiCore.host.openScheduledWeek(resolvedOffset);
        return true;
      }
      return false;
    }

    function cancelPendingPlanConflict() {
      state.pendingPlanConflict = null;
      emit();
    }

    async function applyChatPlan(msgIdOrPlan, modeOpt) {
      if (!aiCore || !aiCore.gateway) return { ok: false, code: 'UNAVAILABLE' };
      var msgId = '';
      var planObj = null;
      if (typeof msgIdOrPlan === 'string') {
        msgId = msgIdOrPlan;
        var foundMsg = state.messages.find(function (m) { return m.id === msgId; });
        planObj = foundMsg && foundMsg.metadata ? foundMsg.metadata.proposedPlan : null;
      } else if (msgIdOrPlan && typeof msgIdOrPlan === 'object') {
        planObj = msgIdOrPlan;
        msgId = planObj.msgId || '';
      }
      if (!planObj || !Array.isArray(planObj.tasks) || !planObj.tasks.length) {
        onToast('برنامه معتبری برای وارد کردن به برنامه‌های درسی پیدا نشد', 'warn');
        return { ok: false, code: 'NO_PLAN' };
      }

      var preCardSig = planObj.signature || computeBatchSig(planObj.tasks);
      if (state.applyingPlanKey && state.applyingPlanKey === preCardSig) {
        return { ok: false, code: 'APPLY_IN_PROGRESS' };
      }
      if (isPlanSignatureApplied(preCardSig)) {
        onToast('این برنامه قبلاً به برنامه‌های درسی اضافه شده است.', 'warn');
        return { ok: false, code: 'ALREADY_APPLIED', signature: preCardSig };
      }

      var rawIn = getIntelligenceInput ? (getIntelligenceInput() || {}) : {};
      var existingList = Array.isArray(rawIn.tasks)
        ? rawIn.tasks
        : (Array.isArray(rawIn.existingTasks)
            ? rawIn.existingTasks
            : (aiCore.host && typeof aiCore.host.readSnapshot === 'function'
                ? ((aiCore.host.readSnapshot() || {}).tasks || [])
                : []));
      var categories = Array.isArray(rawIn.categories) ? rawIn.categories : [];
      var allowedCatIds = categories.length
        ? categories.map(function (c) { return c.id; }).filter(Boolean)
        : null;
      var tasksToValidate = planObj.tasks;
      var validated = (intelligence && typeof intelligence.validateStudyPlan === 'function')
        ? intelligence.validateStudyPlan({ tasks: tasksToValidate, title: planObj.title }, {
            today: rawIn.today || '',
            categories: categories,
            allowedCatIds: allowedCatIds,
            existingTasks: existingList
          })
        : {
            ok: true,
            tasks: tasksToValidate,
            skippedInvalid: [],
            duplicateCount: 0,
            conflicts: [],
            errors: [],
            signature: computeBatchSig(tasksToValidate),
            targetStart: planObj.targetStart || planObj.targetWeekStart || '',
            targetEnd: planObj.targetEnd || planObj.targetWeekEnd || '',
            targetWeekOffset: typeof planObj.targetWeekOffset === 'number' ? planObj.targetWeekOffset : 1
          };

      var preDupSkipped = Number(planObj.duplicateCount || 0);
      var valDupSkipped = Number(validated.duplicateCount || 0);
      var dupSkipped = preDupSkipped + valDupSkipped;
      var preSkippedInvalid = Array.isArray(planObj.skippedInvalid) ? planObj.skippedInvalid.length : 0;
      var valSkippedInvalid = Array.isArray(validated.skippedInvalid) ? validated.skippedInvalid.length : 0;
      var totalInvalidSkipped = preSkippedInvalid || valSkippedInvalid;

      if (!validated.tasks || !validated.tasks.length) {
        if (dupSkipped > 0) {
          var dupMsg = 'همه تسک‌های این برنامه (' + toFa(dupSkipped) + ' مورد) قبلاً در برنامه‌های درسی ثبت شده‌اند.';
          state.planStatusMsg = { tone: 'warn', text: dupMsg };
          onToast(dupMsg, 'warn');
          emit();
          return { ok: false, code: 'ALL_DUPLICATES', duplicateCount: dupSkipped };
        }
        var errText = (validated.errors && validated.errors[0]) || 'برنامه پیشنهادی ساختار یا تاریخ معتبری ندارد.';
        state.planStatusMsg = { tone: 'bad', text: errText };
        onToast(errText, 'err');
        emit();
        return { ok: false, code: 'INVALID_PLAN_SCHEMA', errors: validated.errors || [] };
      }

      var cardSig = planObj.signature || validated.signature || computeBatchSig(validated.tasks);
      var batchSig = computeBatchSig(validated.tasks);
      if (state.applyingPlanKey && (state.applyingPlanKey === cardSig || state.applyingPlanKey === batchSig)) {
        return { ok: false, code: 'APPLY_IN_PROGRESS' };
      }
      if (isPlanSignatureApplied(cardSig) || isPlanSignatureApplied(batchSig)) {
        onToast('این برنامه قبلاً به برنامه‌های درسی اضافه شده است.', 'warn');
        return { ok: false, code: 'ALREADY_APPLIED', signature: cardSig };
      }

      var conflicts = [];
      if (typeof aiCore.gateway.findScheduleConflicts === 'function') {
        conflicts = aiCore.gateway.findScheduleConflicts(validated.tasks) || [];
      } else if (Array.isArray(validated.conflicts) && validated.conflicts.length) {
        conflicts = validated.conflicts;
      } else if (intelligence && typeof intelligence.findScheduleConflicts === 'function') {
        conflicts = intelligence.findScheduleConflicts(validated.tasks, existingList) || [];
      } else if (intelligence && typeof intelligence.detectPlanConflicts === 'function') {
        conflicts = intelligence.detectPlanConflicts(existingList, validated.tasks) || [];
      }

      if (conflicts.length > 0 && modeOpt !== 'add' && modeOpt !== 'replace') {
        state.pendingPlanConflict = {
          msgId: msgId,
          signature: cardSig,
          title: planObj.title || 'برنامه مطالعاتی پیشنهادی',
          tasks: validated.tasks,
          conflicts: conflicts,
          targetStart: validated.targetStart || '',
          targetEnd: validated.targetEnd || '',
          targetWeekOffset: typeof validated.targetWeekOffset === 'number' ? validated.targetWeekOffset : 0
        };
        emit();
        return { ok: false, code: 'CONFLICT_CONFIRM_REQUIRED', conflicts: conflicts };
      }

      state.applyingPlanKey = cardSig;
      emit();
      try {
        var propRes = await aiCore.gateway.proposePlanBatch({
          conversationId: state.activeConversationId || '',
          title: planObj.title || 'برنامه مطالعاتی پیشنهادی',
          proposedTasks: validated.tasks
        });
        if (!propRes || !propRes.ok || !propRes.batch) {
          onToast('ثبت بسته برنامه ناموفق بود', 'err');
          return propRes || { ok: false, code: 'PROPOSE_FAILED' };
        }
        var replaceExisting = modeOpt === 'replace';
        var applyRes = await aiCore.gateway.applyApprovedPlanBatch(propRes.batch.id, true, { replaceExisting: replaceExisting });
        if (!applyRes || !applyRes.ok) {
          state.planStatusMsg = { tone: 'bad', text: 'وارد کردن برنامه ناموفق بود (' + ((applyRes && applyRes.code) || 'ERROR') + ').' };
          onToast(state.planStatusMsg.text, 'err');
          return applyRes || { ok: false, code: 'APPLY_FAILED' };
        }
        var addedCount = applyRes.appliedCount || validated.tasks.length;
        var summaryNotes = [];
        if (dupSkipped > 0) summaryNotes.push(toFa(dupSkipped) + ' مورد تکراری رد شد');
        if (totalInvalidSkipped > 0) summaryNotes.push(toFa(totalInvalidSkipped) + ' مورد نامعتبر نادیده گرفته شد');
        var targetWeekOffset = typeof validated.targetWeekOffset === 'number'
          ? validated.targetWeekOffset
          : (typeof planObj.targetWeekOffset === 'number' ? planObj.targetWeekOffset : 1);
        var successMsg = targetWeekOffset === 1 && !summaryNotes.length
          ? 'برنامه با موفقیت به هفته آینده اضافه شد.'
          : (toFa(addedCount) + ' تسک با موفقیت به برنامه‌های درسی وارد شد.' + (summaryNotes.length ? ' (' + summaryNotes.join(' • ') + ')' : ''));

        state.pendingPlanConflict = null;
        state.lastAppliedPlanBanner = {
          batchId: propRes.batch.id,
          signature: cardSig,
          batchSignature: batchSig,
          text: successMsg,
          targetWeekStart: validated.targetStart || '',
          targetWeekEnd: validated.targetEnd || '',
          targetWeekOffset: targetWeekOffset,
          addedCount: addedCount,
          duplicateSkipped: dupSkipped,
          invalidSkipped: totalInvalidSkipped
        };
        state.planStatusMsg = { tone: 'ok', text: successMsg };
        onToast(successMsg, 'ok');
        await refreshPlanBatches();
        return {
          ok: true,
          batchId: propRes.batch.id,
          signature: batchSig,
          appliedCount: addedCount,
          duplicateSkipped: dupSkipped,
          invalidSkipped: totalInvalidSkipped,
          targetWeekOffset: targetWeekOffset
        };
      } finally {
        state.applyingPlanKey = '';
        emit();
      }
    }

    function startEditBatch(batchId) {
      var batch = state.planBatches.find(function (b) { return b.id === batchId; });
      if (!batch || batch.status !== 'proposed') return;
      state.editingBatchId = batchId;
      state.editingBatchTasks = JSON.parse(JSON.stringify(batch.proposedTasks || []));
      emit();
    }

    function cancelEditBatch() {
      state.editingBatchId = '';
      state.editingBatchTasks = null;
      emit();
    }

    async function saveEditedBatch(batchId, updatedTasks) {
      if (!aiCore || !aiCore.gateway || typeof aiCore.gateway.editProposedPlanBatch !== 'function') {
        return { ok: false, code: 'UNAVAILABLE' };
      }
      var res = await aiCore.gateway.editProposedPlanBatch(batchId, updatedTasks);
      if (!res || !res.ok) {
        state.planStatusMsg = { tone: 'bad', text: 'ویرایش برنامه معتبر نبود؛ لطفاً تاریخ و بازه ساعت را بررسی کن.' };
        emit();
        return res;
      }
      state.editingBatchId = '';
      state.editingBatchTasks = null;
      state.planStatusMsg = { tone: 'ok', text: 'ویرایش پیش‌نمایش برنامه ذخیره شد.' };
      await refreshIntelligence();
      return res;
    }

    async function rejectPlanBatch(batchId) {
      if (!aiCore || !aiCore.gateway || typeof aiCore.gateway.rejectPlanBatch !== 'function') return { ok: false };
      var res = await aiCore.gateway.rejectPlanBatch(batchId);
      if (res && res.ok) {
        state.planStatusMsg = { tone: 'ok', text: 'برنامه پیشنهادی رد شد و هیچ تغییری در برنامه شما ایجاد نشد.' };
        onToast('برنامه پیشنهادی رد شد', 'ok');
        await refreshIntelligence();
      }
      return res;
    }

    async function applyPlanBatch(batchId, optsApply) {
      if (!aiCore || !aiCore.gateway) return { ok: false };
      var approved = Boolean(optsApply && optsApply.userApproved === true);
      var replaceExisting = Boolean(optsApply && optsApply.replaceExisting === true);
      var batch = state.planBatches.find(function (b) { return b.id === batchId; });
      var sig = batch ? computeBatchSig(batch.proposedTasks) : '';
      if (sig && isPlanSignatureApplied(sig)) {
        onToast('این برنامه قبلاً به هفته آینده اضافه شده است.', 'warn');
        return { ok: false, code: 'ALREADY_APPLIED' };
      }
      var res = await aiCore.gateway.applyApprovedPlanBatch(batchId, approved, { replaceExisting: replaceExisting });
      if (!res || !res.ok) {
        state.planStatusMsg = { tone: 'bad', text: 'اعمال برنامه انجام نشد (' + ((res && res.code) || 'ERROR') + ').' };
        emit();
        return res;
      }
      state.lastAppliedPlanBanner = {
        batchId: batchId,
        signature: sig,
        text: 'برنامه با موفقیت به هفته آینده اضافه شد.'
      };
      state.planStatusMsg = {
        tone: 'ok',
        text: replaceExisting
          ? 'برنامه جایگزین شد. در صورت نیاز می‌توانی از دکمه بازگردانی (Undo) استفاده کنی.'
          : 'برنامه با موفقیت به هفته آینده اضافه شد. امکان بازگردانی (Undo) فعال است.'
      };
      onToast('برنامه با موفقیت به هفته آینده اضافه شد.', 'ok');
      await refreshIntelligence();
      return res;
    }

    async function undoPlanBatch(batchId, userApproved) {
      if (!aiCore || !aiCore.gateway) return { ok: false };
      var res = await aiCore.gateway.undoPlanBatch(batchId, userApproved === true);
      if (!res || !res.ok) {
        state.planStatusMsg = { tone: 'bad', text: 'بازگردانی برنامه انجام نشد (' + ((res && res.code) || 'ERROR') + ').' };
        emit();
        return res;
      }
      if (state.lastAppliedPlanBanner && state.lastAppliedPlanBanner.batchId === batchId) {
        state.lastAppliedPlanBanner = null;
      }
      state.planStatusMsg = { tone: 'ok', text: 'تغییرات برنامه با موفقیت بازگردانی شد.' };
      onToast('برنامه بازگردانی شد', 'ok');
      await refreshIntelligence();
      return res;
    }
  }

  /* ==================== SCOPED THEME-AWARE CSS (COMPACT PHASE 4A) ==================== */
  var AI_UI_CSS = [
    '.sai-shell{display:flex;flex-direction:column;height:calc(100dvh - var(--top-h,60px) - var(--nav-h,64px) - env(safe-area-inset-bottom,0px) - 10px);min-height:240px;max-width:1120px;margin:0 auto;color:var(--text);font-family:var(--font-main);direction:rtl;}',
    '.sai-topbar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 0 6px;border-bottom:1px solid var(--border-soft);flex-shrink:0;flex-wrap:wrap;}',
    '.sai-topbar-right,.sai-topbar-left{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}',
    '.sai-title{font-size:14.5px;font-weight:900;display:flex;align-items:center;gap:6px;line-height:1.2;}',
    '.sai-badge{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid var(--border);background:var(--surface-2);color:var(--text-2);white-space:nowrap;}',
    '.sai-badge.ok{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sai-badge.warn{background:var(--warn-soft);color:var(--warn-text);border-color:transparent;}',
    '.sai-badge.bad{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sai-seg{display:inline-flex;max-width:100%;overflow-x:auto;scrollbar-width:none;background:var(--surface-2);border:1px solid var(--border-soft);border-radius:var(--radius-sm-eff,12px);padding:2px;gap:2px;}',
    '.sai-seg::-webkit-scrollbar{display:none;}',
    '.sai-seg-btn{min-height:34px;padding:0 10px;border:0;border-radius:calc(var(--radius-sm-eff,12px) - 3px);background:transparent;color:var(--text-2);font-family:inherit;font-size:11.5px;font-weight:800;cursor:pointer;white-space:nowrap;flex-shrink:0;transition:background .15s,color .15s;}',
    '.sai-seg-btn.active{background:var(--surface-elevated,var(--surface));color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.08);}',
    '.sai-icon-btn{min-width:44px;min-height:44px;display:inline-flex;align-items:center;justify-content:center;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface);color:var(--text);cursor:pointer;font-size:15px;font-family:inherit;transition:background .15s;}',
    '.sai-icon-btn:hover{background:var(--surface-2);}',
    '.sai-btn{min-height:40px;padding:0 12px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface);color:var(--text);font-family:inherit;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;transition:opacity .15s,background .15s;max-width:100%;}',
    '.sai-btn:disabled{opacity:.5;cursor:not-allowed;}',
    '.sai-btn-primary{background:var(--accent-bg,var(--accent));color:var(--accent-text);border-color:transparent;}',
    '.sai-btn-danger{background:var(--bad-soft);color:var(--bad-text);border-color:var(--bad);}',
    '.sai-btn-soft{background:var(--surface-2);color:var(--text);border-color:var(--border-soft);}',
    '.sai-btn-sm{min-height:36px;padding:0 10px;font-size:11.5px;}',
    '.sai-workspace{display:flex;flex:1;min-height:0;gap:10px;padding-top:6px;position:relative;}',
    '.sai-sidebar{width:256px;flex-shrink:0;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--border-soft);border-radius:var(--radius-md-eff,14px);overflow:hidden;}',
    '.sai-sidebar-head{padding:8px;border-bottom:1px solid var(--border-soft);display:flex;flex-direction:column;gap:6px;}',
    '.sai-sidebar-list{flex:1;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:4px;}',
    '.sai-conv-item{display:flex;align-items:center;gap:5px;padding:6px 8px;border-radius:var(--radius-sm-eff,10px);border:1px solid transparent;cursor:pointer;transition:background .12s,border-color .12s;}',
    '.sai-conv-item:hover{background:var(--surface-2);}',
    '.sai-conv-item.active{background:var(--accent-soft);border-color:var(--accent);}',
    '.sai-conv-main{flex:1;min-width:0;text-align:right;background:transparent;border:0;color:inherit;font-family:inherit;cursor:pointer;padding:2px 0;}',
    '.sai-conv-title{font-size:12px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text);}',
    '.sai-conv-meta{font-size:10px;color:var(--text-3);margin-top:1px;}',
    '.sai-conv-actions{display:flex;gap:2px;flex-shrink:0;}',
    '.sai-mini-act{min-width:34px;min-height:34px;border:0;background:transparent;color:var(--text-2);border-radius:8px;cursor:pointer;font-size:13px;display:inline-flex;align-items:center;justify-content:center;}',
    '.sai-mini-act:hover{background:var(--surface-2);color:var(--text);}',
    '.sai-chat-pane{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--border-soft);border-radius:var(--radius-md-eff,14px);overflow:hidden;}',
    '.sai-chat-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 10px;border-bottom:1px solid var(--border-soft);background:var(--surface-bar,var(--surface));flex-shrink:0;flex-wrap:wrap;}',
    '.sai-messages{flex:1;min-height:0;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:8px;scroll-behavior:smooth;}',
    '.sai-msg{display:flex;flex-direction:column;gap:3px;max-width:92%;}',
    '.sai-msg.user{align-self:flex-start;}',
    '.sai-msg.assistant{align-self:stretch;max-width:100%;}',
    '.sai-bubble{padding:8px 11px;border-radius:var(--radius-md-eff,13px);line-height:1.68;font-size:13px;word-wrap:break-word;overflow-wrap:anywhere;border:1px solid var(--border-soft);}',
    '.sai-msg.user .sai-bubble{background:var(--accent-soft);border-color:var(--accent);color:var(--text);white-space:pre-wrap;}',
    '.sai-msg.assistant .sai-bubble{background:var(--surface-2);color:var(--text);}',
    '.sai-msg.failed .sai-bubble,.sai-msg.interrupted .sai-bubble{border-color:var(--warn);background:var(--warn-soft);color:var(--text);}',
    '.sai-msg-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--text-3);padding:0 3px;flex-wrap:wrap;}',
    '.sai-msg-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}',
    '.sai-teacher-chips{display:flex;align-items:center;gap:5px;flex-wrap:nowrap;overflow-x:auto;padding:2px 2px 3px;scrollbar-width:thin;}',
    '.sai-teacher-chip{min-height:36px;padding:0 9px;border-radius:999px;border:1px solid var(--border);background:var(--surface);color:var(--text-2);font-family:inherit;font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:4px;flex-shrink:0;white-space:nowrap;transition:border-color .15s,background .15s;}',
    '.sai-teacher-chip:hover{border-color:var(--accent);background:var(--accent-soft);color:var(--text);}',
    '.sai-plan-card{margin-top:8px;padding:10px 11px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--accent);background:var(--surface);display:flex;flex-direction:column;gap:7px;overflow:hidden;}',
    '.sai-plan-task-row{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;padding:5px 0;border-bottom:1px solid var(--border-soft);font-size:11.5px;flex-wrap:wrap;}',
    '.sai-plan-task-row:last-child{border-bottom:0;}',
    '.sai-plan-task-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 160px;}',
    '.sai-plan-task-meta{display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:10.5px;color:var(--text-3);}',
    '.sai-chip-meta{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:var(--surface-2);border:1px solid var(--border-soft);font-size:10px;font-weight:700;color:var(--text-2);}',
    '.sai-chip-meta.prio-high{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sai-offline-card{border-color:var(--accent);}',
    '.sai-progress{width:100%;height:8px;border-radius:999px;background:var(--surface-2);border:1px solid var(--border-soft);overflow:hidden;}',
    '.sai-progress-fill{height:100%;background:var(--accent-bg,var(--accent));transition:width .2s ease;}',
    '.sai-math{display:inline-block;padding:1px 6px;margin:0 2px;border-radius:6px;background:var(--surface);border:1px solid var(--border-soft);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.94em;direction:ltr;unicode-bidi:isolate;}',
    '.sai-math-block{display:block;margin:6px 0;padding:8px 10px;border-radius:10px;background:var(--surface);border:1px solid var(--border);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px;line-height:1.6;overflow-x:auto;direction:ltr;unicode-bidi:isolate;text-align:left;}',
    '.sai-md-p{margin:0 0 6px;}',
    '.sai-md-p:last-child{margin-bottom:0;}',
    '.sai-md-h{margin:8px 0 4px;font-weight:900;line-height:1.4;}',
    '.sai-md-h1{font-size:15px;}',
    '.sai-md-h2{font-size:14px;}',
    '.sai-md-h3,.sai-md-h4{font-size:13.5px;}',
    '.sai-md-list{margin:3px 0 8px;padding-inline-start:18px;line-height:1.7;}',
    '.sai-md-bq{margin:6px 0;padding:5px 10px;border-inline-start:3px solid var(--accent);background:var(--surface);border-radius:6px;color:var(--text-2);}',
    '.sai-md-hr{border:0;border-top:1px solid var(--border);margin:8px 0;}',
    '.sai-inline-code{display:inline-block;padding:1px 5px;border-radius:6px;background:var(--surface);border:1px solid var(--border-soft);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;}',
    '.sai-code-block{margin:6px 0;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--bg-solid,var(--surface));text-align:left;}',
    '.sai-code-head{display:flex;align-items:center;justify-content:space-between;padding:4px 9px;background:var(--surface-2);border-bottom:1px solid var(--border-soft);font-size:11px;color:var(--text-2);}',
    '.sai-code-lang{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-weight:700;}',
    '.sai-code-copy{border:1px solid var(--border);background:var(--surface);color:var(--text);font-family:var(--font-main);font-size:11px;font-weight:700;padding:3px 8px;border-radius:7px;cursor:pointer;min-height:28px;}',
    '.sai-code-block pre{margin:0;padding:8px 10px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.6;color:var(--text);}',
    '.sai-link{color:var(--accent);text-decoration:underline;word-break:break-all;}',
    '.sai-composer{border-top:1px solid var(--border-soft);padding:6px 8px;background:var(--surface-bar,var(--surface));display:flex;flex-direction:column;gap:5px;flex-shrink:0;}',
    '.sai-composer-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--text-2);}',
    '.sai-composer-row{display:flex;align-items:flex-end;gap:6px;}',
    '.sai-textarea{flex:1;min-height:42px;max-height:120px;resize:none;padding:8px 10px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface-input,var(--bg-solid));color:var(--text);font-family:inherit;font-size:13px;line-height:1.5;}',
    '.sai-input,.sai-select{width:100%;min-height:42px;padding:7px 10px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface-input,var(--bg-solid));color:var(--text);font-family:inherit;font-size:12.5px;box-sizing:border-box;}',
    '.sai-field{display:flex;flex-direction:column;gap:4px;}',
    '.sai-label{font-size:11.5px;font-weight:800;color:var(--text-2);}',
    '.sai-check{display:flex;align-items:flex-start;gap:7px;font-size:12px;line-height:1.55;color:var(--text);cursor:pointer;padding:4px 0;}',
    '.sai-check input{width:17px;height:17px;margin-top:2px;flex-shrink:0;accent-color:var(--accent);}',
    '.sai-banner{padding:8px 11px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface-2);font-size:12px;line-height:1.65;display:flex;flex-direction:column;gap:5px;}',
    '.sai-banner.ok{background:var(--ok-soft);color:var(--ok-text);border-color:transparent;}',
    '.sai-banner.warn{background:var(--warn-soft);color:var(--warn-text);border-color:transparent;}',
    '.sai-banner.bad{background:var(--bad-soft);color:var(--bad-text);border-color:transparent;}',
    '.sai-welcome{margin:auto;max-width:560px;width:100%;display:flex;flex-direction:column;gap:10px;padding:6px 2px;}',
    '.sai-welcome-card{padding:12px 14px;border:1px solid var(--border-soft);border-radius:var(--radius-lg-eff,16px);background:var(--surface-2);display:flex;flex-direction:column;gap:7px;}',
    '.sai-prompts{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:6px;}',
    '.sai-prompt-card{text-align:right;padding:8px 10px;border-radius:var(--radius-sm-eff,12px);border:1px solid var(--border);background:var(--surface);color:var(--text);font-family:inherit;cursor:pointer;display:flex;flex-direction:column;gap:3px;min-height:46px;transition:border-color .15s,background .15s;}',
    '.sai-prompt-card:hover{border-color:var(--accent);background:var(--accent-soft);}',
    '.sai-scroll-pane{flex:1;min-height:0;overflow-y:auto;padding-top:8px;display:flex;flex-direction:column;gap:10px;}',
    '.sai-card{background:var(--surface);border:1px solid var(--border-soft);border-radius:var(--radius-md-eff,14px);padding:11px 12px;display:flex;flex-direction:column;gap:8px;}',
    '.sai-grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;}',
    '.sai-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
    '.sai-between{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}',
    '.sai-muted{color:var(--text-3);font-size:11px;line-height:1.55;}',
    '.sai-drawer-bg{display:none;}',
    '.sai-typing{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--text-2);}',
    '.sai-dot{width:6px;height:6px;border-radius:50%;background:var(--accent);animation:saiPulse 1s infinite ease-in-out;}',
    '.sai-dot:nth-child(2){animation-delay:.18s;}',
    '.sai-dot:nth-child(3){animation-delay:.36s;}',
    '@keyframes saiPulse{0%,80%,100%{opacity:.35;transform:scale(.85)}40%{opacity:1;transform:scale(1.1)}}',
    '@media (prefers-reduced-motion: reduce){.sai-dot{animation:none;opacity:.8}.sai-messages{scroll-behavior:auto;}}',
    '.sai-hist-toggle{display:none;}',
    '@media (max-width: 919px){',
    '  .sai-hist-toggle{display:inline-flex;}',
    '  .sai-sidebar{position:fixed;top:var(--top-h,60px);bottom:calc(var(--nav-h,64px) + env(safe-area-inset-bottom,0px));right:0;width:min(86vw,320px);z-index:110;border-radius:0;border-left:1px solid var(--border);box-shadow:var(--shadow);transform:translateX(105%);transition:transform .2s ease;}',
    '  .sai-sidebar.open{transform:translateX(0);}',
    '  .sai-drawer-bg.open{display:block;position:fixed;inset:0;background:rgba(0,0,0,.38);z-index:105;}',
    '  .sai-msg{max-width:97%;}',
    '}',
    '@media (max-width: 480px){',
    '  .sai-topbar-left{width:100%;}',
    '  .sai-seg{width:100%;justify-content:space-between;}',
    '  .sai-seg-btn{padding:0 8px;font-size:11px;}',
    '  .sai-plan-card .sai-btn-sm{width:100%;}',
    '}',
    '@media (max-height: 520px){',
    '  .sai-shell{min-height:180px;}',
    '  .sai-topbar{padding:2px 0 4px;}',
    '  .sai-chat-head{padding:4px 8px;}',
    '  .sai-composer{padding:4px 6px;gap:3px;}',
    '  .sai-textarea{max-height:76px;padding:6px 8px;}',
    '}'
  ].join('\n');

  function ensureStylesInjected() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('smartAiUiCss')) return;
    var style = document.createElement('style');
    style.id = 'smartAiUiCss';
    style.textContent = AI_UI_CSS;
    document.head.appendChild(style);
  }

  /* ==================== BROWSER UI ADAPTER ==================== */
  var hostDeps = {
    toast: function () {},
    confirmBox: null,
    openScheduledWeek: null,
    fa: function (v) { return String(v); },
    esc: escapeHtml
  };
  var controller = null;
  var listenersBound = false;

  function toFa(v) {
    return hostDeps && typeof hostDeps.fa === 'function' ? hostDeps.fa(v) : String(v);
  }

  function showConfirm(title, body, onYes, yesLabel, danger) {
    if (hostDeps && typeof hostDeps.confirmBox === 'function') {
      hostDeps.confirmBox(title, body, onYes, yesLabel || 'تأیید', danger !== false);
      return;
    }
    if (typeof global.confirm === 'function' && global.confirm(title + '\n\n' + body)) {
      onYes();
    }
  }

  function renderErrorBanner(info, extraClass) {
    if (!info) return '';
    var toneClass = info.tone === 'ok' ? 'ok' : info.tone === 'warn' ? 'warn' : info.tone === 'neutral' ? '' : 'bad';
    var actBtn = '';
    if (info.actionType === 'open-providers' && info.actionLabel) {
      actBtn = '<button type="button" class="sai-btn sai-btn-sm sai-btn-primary" data-sai-action="nav-providers" data-testid="sai_error_action_btn">' + escapeHtml(info.actionLabel) + '</button>';
    } else if (info.actionType === 'retry' && info.actionLabel) {
      actBtn = '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="retry-last" data-testid="sai_error_retry_btn">' + escapeHtml(info.actionLabel) + '</button>';
    }
    return (
      '<div class="sai-banner ' + toneClass + ' ' + (extraClass || '') + '" role="alert">' +
        '<b>' + escapeHtml(info.title || '') + '</b>' +
        '<div>' + escapeHtml(info.detail || '') + '</div>' +
        (actBtn ? '<div class="sai-row">' + actBtn + '</div>' : '') +
      '</div>'
    );
  }

  function renderWelcomePane(st) {
    var cfg = controller.getActiveConfig();
    var ks = controller.getActiveKeyStatus();
    var offSt = st.offlineStatus || controller.refreshOfflineStatus(true);
    var isOfflineAct = st.activeProviderId === 'offline_local' || Boolean(cfg && (cfg.id === 'offline_local' || cfg.preset === 'offline_local'));
    var isReady = isOfflineAct
      ? Boolean(offSt && offSt.supported && offSt.downloaded && offSt.verified)
      : Boolean(cfg && cfg.enabled && cfg.model && ks.hasKey);
    var platform = controller.getPlatform();
    var setupNotice = !isReady
      ? '<div class="sai-banner warn">' +
          '<b>برای شروع گفتگو نیاز به اتصال سرویس‌دهنده یا مدل آفلاین است</b>' +
          '<div>می‌توانی یکی از سرویس‌دهنده‌های API آنلاین را تنظیم کنی' + (platform === 'android' ? ' یا مدل آفلاین (Qwen3-0.6B) را در بخش سرویس‌ها دانلود و فعال کنی.' : '.') + '</div>' +
          '<div class="sai-row">' +
            '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="nav-providers" data-testid="sai_welcome_setup_btn">تنظیم سرویس‌دهنده هوش مصنوعی</button>' +
            '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="nav-memory" data-testid="sai_welcome_memory_btn">مدیریت حافظه</button>' +
          '</div>' +
        '</div>'
      : '<div class="sai-banner ok">' +
          '<b>سرویس‌دهنده آماده گفتگو است: ' + escapeHtml((cfg && cfg.label) || 'مدل آفلاین') + '</b>' +
          '<div>مدل فعال: <span dir="ltr">' + escapeHtml((cfg && cfg.model) || 'qwen3-0.6b-litertlm') + '</span></div>' +
        '</div>';

    var pwaNotice = platform === 'pwa'
      ? '<div class="sai-banner">' +
          '<b>نکته نسخه وب (PWA)</b>' +
          '<div>در مرورگر، کلید API فقط در حافظه موقت همین تب نگه داشته می‌شود و با رفرش صفحه پاک می‌شود.</div>' +
        '</div>'
      : '';

    var promptCards = STARTER_PROMPTS.map(function (sp) {
      return (
        '<button type="button" class="sai-prompt-card" data-sai-action="starter-prompt" data-sai-id="' + escapeHtml(sp.id) + '" data-testid="sai_starter_' + escapeHtml(sp.id) + '">' +
          '<b style="font-size:12px">' + escapeHtml(sp.title) + '</b>' +
          '<span class="sai-muted">' + escapeHtml(sp.prompt) + '</span>' +
        '</button>'
      );
    }).join('');

    return (
      '<div class="sai-welcome">' +
        '<div class="sai-welcome-card">' +
          '<div class="sai-between">' +
            '<b style="font-size:15.5px">دستیار آموزشی هوشمند</b>' +
            '<span class="sai-badge">تحلیل، برنامه هفته آینده و تمرین</span>' +
          '</div>' +
          '<div style="font-size:12.5px;line-height:1.7;color:var(--text-2)">' +
            'بررسی مطالعه و آزمون‌ها، ساخت برنامه هفته آینده با تأیید شما، مرور سوال‌های سخت و تدریس مرحله‌به‌مرحله.' +
          '</div>' +
          setupNotice +
          pwaNotice +
        '</div>' +
        '<div>' +
          '<div class="sai-muted" style="margin-bottom:6px;font-weight:700">شروع سریع با یک پرسش پیشنهادی:</div>' +
          '<div class="sai-prompts">' + promptCards + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderProposedPlanCard(msg, plan, st) {
    if (!plan || (!Array.isArray(plan.tasks) || !plan.tasks.length) && !(Array.isArray(plan.skippedInvalid) && plan.skippedInvalid.length)) return '';
    var alreadyApplied = Boolean(plan.signature && controller.isPlanSignatureApplied(plan.signature))
      || Boolean(st.lastAppliedPlanBanner && st.lastAppliedPlanBanner.signature === plan.signature);
    var isApplying = Boolean(st.applyingPlanKey && plan.signature && st.applyingPlanKey === plan.signature);
    var pendingConflict = (st.pendingPlanConflict && plan.signature && st.pendingPlanConflict.signature === plan.signature)
      ? st.pendingPlanConflict
      : null;

    var actTypeLabels = { study: 'مطالعه', test: 'تست', review: 'مرور', class: 'کلاس', other: 'سایر' };
    var prioLabels = { high: 'اولویت بالا', medium: 'متوسط', low: 'کم' };

    var rowsHtml = (plan.tasks || []).slice(0, 16).map(function (t) {
      var metaChips = [];
      if (t.catName) metaChips.push('<span class="sai-chip-meta">' + escapeHtml(t.catName) + '</span>');
      if (t.topic) metaChips.push('<span class="sai-chip-meta">' + escapeHtml(t.topic) + '</span>');
      if (t.actType && actTypeLabels[t.actType]) metaChips.push('<span class="sai-chip-meta">' + escapeHtml(actTypeLabels[t.actType]) + '</span>');
      if (t.testCount > 0) metaChips.push('<span class="sai-chip-meta">' + toFa(t.testCount) + ' تست</span>');
      if (t.priority === 'high') metaChips.push('<span class="sai-chip-meta prio-high">' + escapeHtml(prioLabels.high) + '</span>');
      var dateClock = (t.weekdayName ? t.weekdayName + ' ' : '') + (t.date || '') + ' • ' + (t.from || '') + '–' + (t.to || '');
      return (
        '<div class="sai-plan-task-row">' +
          '<div class="sai-plan-task-main">' +
            '<b>' + escapeHtml(t.title || '') + '</b>' +
            (metaChips.length ? '<div class="sai-plan-task-meta">' + metaChips.join('') + '</div>' : '') +
            (t.desc ? '<div class="sai-muted">' + escapeHtml(t.desc) + '</div>' : '') +
          '</div>' +
          '<span class="sai-muted" dir="ltr" style="white-space:nowrap">' + escapeHtml(dateClock) + '</span>' +
        '</div>'
      );
    }).join('');
    if ((plan.tasks || []).length > 16) {
      rowsHtml += '<div class="sai-muted">+ ' + toFa(plan.tasks.length - 16) + ' جلسه دیگر</div>';
    }

    var notesHtml = '';
    if (plan.skippedInvalid && plan.skippedInvalid.length) {
      notesHtml += '<div class="sai-banner warn">⚠ ' + toFa(plan.skippedInvalid.length) + ' مورد نامعتبر از این پیشنهاد نادیده گرفته شد (' + escapeHtml(plan.skippedInvalid[0].reason || '') + ').</div>';
    }
    if (plan.duplicateCount > 0 && !alreadyApplied) {
      notesHtml += '<div class="sai-muted">ℹ ' + toFa(plan.duplicateCount) + ' تسک تکراری که قبلاً در برنامه شما بود هنگام وارد کردن رد می‌شود.</div>';
    }

    var weekOff = typeof plan.targetWeekOffset === 'number' ? plan.targetWeekOffset : 1;
    var footerHtml = '';
    if (!plan.valid || !(plan.tasks && plan.tasks.length)) {
      var errs = Array.isArray(plan.errors) && plan.errors.length ? plan.errors.slice(0, 2).join(' — ') : 'ساختار یا تاریخ برنامه معتبر نیست.';
      footerHtml = '<div class="sai-banner warn">' + escapeHtml(errs) + '</div>';
    } else if (alreadyApplied) {
      footerHtml =
        '<div class="sai-row">' +
          '<span class="sai-badge ok">به برنامه‌های درسی اضافه شد ✓</span>' +
          '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="open-next-week" data-sai-week-offset="' + weekOff + '" data-testid="sai_open_next_week_btn">مشاهده در برنامه‌های درسی</button>' +
        '</div>';
    } else if (pendingConflict) {
      footerHtml =
        '<div class="sai-banner warn">' +
          '<b>تداخل زمانی با برنامه فعلی (' + toFa(pendingConflict.conflicts.length) + ' مورد)</b>' +
          '<div>برخی از بازه‌های پیشنهادی با تسک‌های موجود هم‌پوشانی دارند. چه کاری انجام دهم؟</div>' +
          '<div class="sai-row">' +
            '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="apply-chat-plan-add" data-sai-id="' + escapeHtml(msg.id) + '" ' + (isApplying ? 'disabled' : '') + '>افزودن کنار تسک‌های فعلی</button>' +
            '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="apply-chat-plan-replace" data-sai-id="' + escapeHtml(msg.id) + '" ' + (isApplying ? 'disabled' : '') + '>جایگزینی روزهای تداخل‌دار</button>' +
            '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="cancel-plan-conflict">انصراف</button>' +
          '</div>' +
        '</div>';
    } else {
      footerHtml =
        '<div class="sai-row">' +
          '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="apply-chat-plan" data-sai-id="' + escapeHtml(msg.id) + '" ' + (isApplying ? 'disabled' : '') + ' data-testid="sai_add_next_week_btn">' +
            (isApplying ? 'در حال وارد کردن…' : 'وارد کردن برنامه به برنامه‌های درسی') +
          '</button>' +
        '</div>';
    }

    var startD = plan.targetStart || plan.targetWeekStart || '';
    var endD = plan.targetEnd || plan.targetWeekEnd || '';
    var weekRange = startD
      ? '<span class="sai-badge" dir="ltr">' + escapeHtml(endD && endD !== startD ? (startD + ' → ' + endD) : startD) + '</span>'
      : '';

    return (
      '<div class="sai-plan-card" data-testid="sai_chat_plan_card">' +
        '<div class="sai-between">' +
          '<b style="font-size:12.5px">📅 ' + escapeHtml(plan.title || 'برنامه مطالعاتی پیشنهادی') + '</b>' +
          '<div class="sai-row">' +
            '<span class="sai-badge ok">' + toFa((plan.tasks || []).length) + ' جلسه</span>' +
            weekRange +
          '</div>' +
        '</div>' +
        rowsHtml +
        notesHtml +
        footerHtml +
      '</div>'
    );
  }

  function renderMessageItem(msg, st) {
    var meta = msg.metadata || {};
    var isUser = msg.role === 'user';
    var status = meta.status || 'complete';
    var statusCls = status === 'failed' ? 'failed' : status === 'interrupted' ? 'interrupted' : '';
    var timeLabel = formatClockOrDate(msg.createdAt, toFa);
    var bodyHtml = '';

    if (isUser) {
      bodyHtml = escapeHtml(msg.content || '');
    } else if (status === 'failed') {
      bodyHtml =
        '<b>' + escapeHtml(meta.errorTitle || 'خطا در دریافت پاسخ') + '</b>' +
        '<div style="margin-top:4px;font-size:12.5px">' + escapeHtml(meta.errorDetail || 'ارتباط با سرویس‌دهنده انجام نشد.') + '</div>';
    } else if (status === 'interrupted') {
      bodyHtml =
        (msg.content ? renderSafeMarkdown(msg.content) : '') +
        '<div class="sai-muted" style="margin-top:8px;font-weight:700">⚠ ' + escapeHtml(meta.errorTitle || 'پاسخ ناقص ماند یا متوقف شد') +
        (meta.backgroundInterrupted ? ' (قطع ارتباط هنگام رفتن به پس‌زمینه)' : '') + '</div>';
    } else {
      bodyHtml = renderSafeMarkdown(msg.content || '');
    }

    var planCardHtml = (!isUser && status === 'complete' && meta.proposedPlan)
      ? renderProposedPlanCard(msg, meta.proposedPlan, st || {})
      : '';

    var actionsHtml = '';
    if (!isUser) {
      if (msg.content) {
        actionsHtml += '<button type="button" class="sai-mini-act" data-sai-action="copy-msg" data-sai-id="' + escapeHtml(msg.id) + '" title="کپی پاسخ" aria-label="کپی پاسخ">📋</button>';
      }
      if (status === 'failed' || status === 'interrupted') {
        actionsHtml += '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="retry-msg" data-sai-id="' + escapeHtml(msg.id) + '" data-testid="sai_retry_msg_btn">تلاش مجدد</button>';
      }
    }

    var modelLabel = !isUser && (meta.model || msg.modelId)
      ? ' • <span dir="ltr">' + escapeHtml(meta.model || msg.modelId) + '</span>'
      : '';

    var teacherChipsHtml = '';
    if (!isUser && status !== 'failed' && msg.content) {
      var mid = escapeHtml(msg.id);
      teacherChipsHtml =
        '<div class="sai-teacher-chips" aria-label="اقدامات سریع معلم هوشمند">' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="explain_concept" data-sai-id="' + mid + '">توضیح مفهوم</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="why_wrong" data-sai-id="' + mid + '">چرا جوابم اشتباه بود؟</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="another_example" data-sai-id="' + mid + '">مثال دیگر</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="similar_question" data-sai-id="' + mid + '">سوال مشابه</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="step_by_step" data-sai-id="' + mid + '">تدریس گام‌به‌گام</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="short_quiz" data-sai-id="' + mid + '">کوییز کوتاه</button>' +
          '<button type="button" class="sai-teacher-chip" data-sai-action="teacher-chip" data-sai-teacher="to_flashcards" data-sai-id="' + mid + '">تبدیل به فلش‌کارت</button>' +
        '</div>';
    }

    return (
      '<article class="sai-msg ' + (isUser ? 'user' : 'assistant') + ' ' + statusCls + '" data-msg-id="' + escapeHtml(msg.id) + '">' +
        '<div class="sai-bubble">' + bodyHtml + planCardHtml + '</div>' +
        '<div class="sai-msg-meta">' +
          '<span>' + (isUser ? 'شما' : 'دستیار') + (timeLabel ? ' • ' + timeLabel : '') + modelLabel + '</span>' +
          '<div class="sai-msg-actions">' + actionsHtml + '</div>' +
        '</div>' +
        teacherChipsHtml +
      '</article>'
    );
  }

  function renderSidebar(st) {
    var list = controller.getFilteredConversations();
    var itemsHtml = list.length
      ? list.map(function (c) {
          var isAct = c.id === st.activeConversationId;
          if (st.renameConvId === c.id) {
            return (
              '<div class="sai-conv-item active">' +
                '<input type="text" class="sai-input" style="min-height:36px;padding:4px 8px" id="saiRenameInput" value="' + escapeHtml(st.renameTitleDraft || c.title) + '" data-sai-rename-id="' + escapeHtml(c.id) + '" />' +
                '<button type="button" class="sai-mini-act" data-sai-action="save-rename" data-sai-id="' + escapeHtml(c.id) + '" aria-label="ذخیره نام">✓</button>' +
                '<button type="button" class="sai-mini-act" data-sai-action="cancel-rename" aria-label="انصراف">✕</button>' +
              '</div>'
            );
          }
          return (
            '<div class="sai-conv-item ' + (isAct ? 'active' : '') + '">' +
              '<button type="button" class="sai-conv-main" data-sai-action="select-conv" data-sai-id="' + escapeHtml(c.id) + '" data-testid="sai_conv_item_' + escapeHtml(c.id) + '">' +
                '<div class="sai-conv-title">' + escapeHtml(c.title || 'گفتگوی جدید') + '</div>' +
                '<div class="sai-conv-meta">' + formatClockOrDate(c.updatedAt, toFa) + '</div>' +
              '</button>' +
              '<div class="sai-conv-actions">' +
                '<button type="button" class="sai-mini-act" data-sai-action="start-rename" data-sai-id="' + escapeHtml(c.id) + '" title="تغییر نام" aria-label="تغییر نام">✎</button>' +
                '<button type="button" class="sai-mini-act" data-sai-action="delete-conv" data-sai-id="' + escapeHtml(c.id) + '" title="حذف" aria-label="حذف گفتگو">🗑</button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<div class="sai-muted" style="padding:18px 8px;text-align:center">' +
          (st.searchQuery ? 'گفتگویی با این عبارت پیدا نشد.' : 'هنوز گفتگویی ذخیره نشده است.') +
        '</div>';

    return (
      '<div class="sai-drawer-bg ' + (st.historyDrawerOpen ? 'open' : '') + '" data-sai-action="close-history"></div>' +
      '<aside class="sai-sidebar ' + (st.historyDrawerOpen ? 'open' : '') + '" aria-label="تاریخچه گفتگوها">' +
        '<div class="sai-sidebar-head">' +
          '<div class="sai-between">' +
            '<b style="font-size:13px">گفتگوهای من</b>' +
            '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="new-conv" data-testid="sai_new_conv_btn">+ جدید</button>' +
          '</div>' +
          '<input type="search" class="sai-input" style="min-height:36px" id="saiSearchInput" placeholder="جستجو در عنوان گفتگوها…" value="' + escapeHtml(st.searchQuery) + '" aria-label="جستجو در گفتگوها" />' +
        '</div>' +
        '<div class="sai-sidebar-list">' + itemsHtml + '</div>' +
      '</aside>'
    );
  }

  function renderChatView(st) {
    var cfg = controller.getActiveConfig();
    var ks = controller.getActiveKeyStatus();
    var offSt = st.offlineStatus || controller.refreshOfflineStatus(true);
    var isOfflineAct = st.activeProviderId === 'offline_local' || Boolean(cfg && (cfg.id === 'offline_local' || cfg.preset === 'offline_local'));
    var activeConv = st.conversations.find(function (c) { return c.id === st.activeConversationId; });
    var statusBadge = isOfflineAct
      ? (!offSt.supported
          ? '<button type="button" class="sai-badge warn" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">در این نسخه پشتیبانی نمی‌شود</button>'
          : (!offSt.downloaded || !offSt.verified)
            ? '<button type="button" class="sai-badge warn" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">مدل آفلاین دانلود نشده</button>'
            : '<button type="button" class="sai-badge ok" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">مدل آفلاین • Qwen3-0.6B</button>')
      : !cfg
        ? '<button type="button" class="sai-badge warn" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">سرویس‌دهنده تنظیم نشده</button>'
        : !ks.hasKey
          ? '<button type="button" class="sai-badge warn" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">نیازمند کلید API</button>'
          : !cfg.model
            ? '<button type="button" class="sai-badge warn" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">مدل انتخاب نشده</button>'
            : '<button type="button" class="sai-badge ok" style="cursor:pointer" data-sai-action="nav-providers" data-testid="sai_status_badge">' + escapeHtml(cfg.label) + ' • <span dir="ltr">' + escapeHtml(cfg.model) + '</span></button>';

    var messagesHtml = st.messages.length || st.streaming
      ? st.messages.map(function (m) { return renderMessageItem(m, st); }).join('') +
        (st.streaming
          ? '<article class="sai-msg assistant" id="saiStreamingMsg">' +
              '<div class="sai-bubble" id="saiStreamingBody">' +
                (st.streamText
                  ? renderSafeMarkdown(st.streamText)
                  : '<span class="sai-typing"><span class="sai-dot"></span><span class="sai-dot"></span><span class="sai-dot"></span><span>' + escapeHtml(st.streamToolHint || 'در حال دریافت پاسخ…') + '</span></span>') +
              '</div>' +
              '<div class="sai-msg-meta"><span>' + escapeHtml(st.streamToolHint || 'در حال تولید پاسخ…') + '</span></div>' +
            '</article>'
          : '')
      : renderWelcomePane(st);

    var bannerWeekOff = (st.lastAppliedPlanBanner && typeof st.lastAppliedPlanBanner.targetWeekOffset === 'number')
      ? st.lastAppliedPlanBanner.targetWeekOffset
      : 1;
    var appliedBannerHtml = st.lastAppliedPlanBanner
      ? '<div class="sai-banner ok" data-testid="sai_applied_plan_banner">' +
          '<div class="sai-between">' +
            '<b>' + escapeHtml(st.lastAppliedPlanBanner.text || 'برنامه با موفقیت به برنامه‌های درسی وارد شد.') + '</b>' +
            '<div class="sai-row">' +
              '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="open-next-week" data-sai-week-offset="' + bannerWeekOff + '" data-testid="sai_view_next_week_btn">مشاهده در برنامه‌های درسی</button>' +
              (st.lastAppliedPlanBanner.batchId ? '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="undo-batch" data-sai-id="' + escapeHtml(st.lastAppliedPlanBanner.batchId) + '">بازگردانی</button>' : '') +
            '</div>' +
          '</div>' +
        '</div>'
      : '';

    var ctxHint = st.includeContext
      ? 'آمار و وضعیت تحصیلی' + (st.memoryEnabled ? ' + حافظه فعال' : '')
      : 'فقط متن همین گفتگو';

    return (
      '<div class="sai-workspace">' +
        renderSidebar(st) +
        '<section class="sai-chat-pane" aria-label="فضای گفتگو">' +
          '<div class="sai-chat-head">' +
            '<div class="sai-row">' +
              '<button type="button" class="sai-icon-btn sai-hist-toggle" data-sai-action="open-history" aria-label="تاریخچه گفتگوها" data-testid="sai_history_btn">☰</button>' +
              '<b style="font-size:13px;max-width:170px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escapeHtml(activeConv ? activeConv.title : 'گفتگوی جدید') + '</b>' +
            '</div>' +
            '<div class="sai-row">' +
              statusBadge +
              '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="new-conv" aria-label="گفتگوی جدید">+ جدید</button>' +
            '</div>' +
          '</div>' +
          '<div class="sai-messages" id="saiMessages">' +
            (st.streamInterruptedNotice ? '<div class="sai-banner warn">' + escapeHtml(st.streamInterruptedNotice) + '</div>' : '') +
            messagesHtml +
            appliedBannerHtml +
            (st.chatError ? renderErrorBanner(st.chatError) : '') +
          '</div>' +
          '<div class="sai-composer">' +
            '<div class="sai-composer-bar">' +
              '<label class="sai-check" style="padding:0;gap:5px;font-size:11px">' +
                '<input type="checkbox" id="saiIncludeContextChk" ' + (st.includeContext ? 'checked' : '') + ' />' +
                '<span>ارسال خلاصه عملکرد تحصیلی</span>' +
              '</label>' +
              '<span class="sai-muted">' + escapeHtml(ctxHint) + '</span>' +
            '</div>' +
            '<div class="sai-composer-row">' +
              '<textarea id="saiComposerInput" class="sai-textarea" rows="1" placeholder="سؤال درسی، تحلیل آزمون یا درخواست برنامه مطالعاتی (امروز، فردا یا هفتگی) بنویس…" aria-label="متن پیام" data-testid="sai_composer_input">' + escapeHtml(st.draftText) + '</textarea>' +
              (st.streaming
                ? '<button type="button" class="sai-btn sai-btn-danger" data-sai-action="stop-stream" data-testid="sai_stop_btn">توقف</button>'
                : '<button type="button" class="sai-btn sai-btn-primary" data-sai-action="send-msg" data-testid="sai_send_btn">ارسال</button>') +
            '</div>' +
          '</div>' +
        '</section>' +
      '</div>'
    );
  }

  function renderOfflineModelCard(st) {
    var offSt = st.offlineStatus || controller.refreshOfflineStatus(true);
    var isActiveOffline = st.activeProviderId === 'offline_local';
    if (!offSt || !offSt.supported) {
      return (
        '<div class="sai-card sai-offline-card" data-testid="sai_offline_model_card">' +
          '<div class="sai-between">' +
            '<b>🤖 مدل هوش مصنوعی آفلاین</b>' +
            '<span class="sai-badge warn">در این نسخه پشتیبانی نمی‌شود</span>' +
          '</div>' +
          '<div class="sai-muted">اجرای مدل هوش مصنوعی آفلاین روی دستگاه (Qwen3-0.6B • LiteRT-LM) فقط در اپلیکیشن اندروید پشتیبانی می‌شود. در نسخه وب و دسکتاپ می‌توانی از سرویس‌دهنده‌های آنلاین زیر استفاده کنی.</div>' +
        '</div>'
      );
    }

    var dlState = String(offSt.state || 'idle');
    var expectedBytesNum = Number(offSt.expectedBytes) || 613722264;
    var expectedMb = Math.round(expectedBytesNum / (1024 * 1024));
    var requiredWithHeadroomMb = Math.round((expectedBytesNum + 128 * 1024 * 1024) / (1024 * 1024));
    var downloadedMb = Math.round((Number(offSt.downloadedBytes) || 0) / (1024 * 1024));
    var pct = Math.max(0, Math.min(100, Number(offSt.progressPct) || 0));
    var speedBps = Number(offSt.speedBytesPerSec) || 0;
    var speedLabel = '';
    if (dlState === 'downloading' && speedBps > 0) {
      if (speedBps >= 1024 * 1024) {
        speedLabel = toFa((speedBps / (1024 * 1024)).toFixed(1)) + ' مگابایت/ثانیه';
      } else {
        speedLabel = toFa(Math.max(1, Math.round(speedBps / 1024))) + ' کیلوبایت/ثانیه';
      }
    }
    var stateBadgeMap = {
      ready: { cls: 'ok', text: 'آماده و تأییدشده ✓' },
      downloading: { cls: 'warn', text: 'در حال دانلود… ' + toFa(pct) + '٪' },
      verifying: { cls: 'warn', text: 'در حال بررسی SHA-256…' },
      paused: { cls: 'warn', text: 'متوقف‌شده (' + toFa(pct) + '٪)' },
      error: { cls: 'bad', text: 'خطا' },
      idle: { cls: '', text: 'دانلود نشده' }
    };
    var badgeInfo = stateBadgeMap[dlState] || stateBadgeMap.idle;

    var progressHtml = (dlState === 'downloading' || dlState === 'paused' || dlState === 'verifying' || (downloadedMb > 0 && dlState !== 'ready'))
      ? '<div class="sai-field">' +
          '<div class="sai-progress"><div class="sai-progress-fill" style="width:' + pct + '%"></div></div>' +
          '<div class="sai-between sai-muted"><span>' + toFa(downloadedMb) + ' از ' + toFa(expectedMb) + ' مگابایت' + (speedLabel ? ' • ' + escapeHtml(speedLabel) : '') + '</span><span>' + toFa(pct) + '٪</span></div>' +
        '</div>'
      : '';

    var ramNote = '';
    if (offSt.abiSupported === false) {
      ramNote = '<div class="sai-banner bad">معماری پردازنده این دستگاه (۶۴ بیتی arm64-v8a / x86_64) برای اجرای مدل آفلاین پشتیبانی نمی‌شود.</div>';
    } else if (offSt.isLowMemory) {
      ramNote = '<div class="sai-banner warn">حافظه رم آزاد دستگاه کم است (' + toFa(offSt.availRamMb || 0) + ' مگابایت آزاد). پیش از اجرا چند برنامه پس‌زمینه را ببند.</div>';
    } else if (offSt.belowRecommendedRam) {
      ramNote = '<div class="sai-banner warn">توجه: رم کل دستگاه (' + toFa(offSt.totalRamMb || 0) + ' مگابایت) کمتر از ۲.۸ گیگابایت است؛ مدل اجرا می‌شود اما ممکن است کندتر باشد.</div>';
    }

    var spaceNote = (offSt.hasEnoughSpace === false && dlState !== 'ready')
      ? '<div class="sai-banner bad">فضای ذخیره‌سازی داخلی کافی نیست (نیاز: ~' + toFa(requiredWithHeadroomMb) + ' مگابایت • فضای آزاد: ' + toFa(offSt.freeSpaceMb || 0) + ' مگابایت).</div>'
      : '';

    var errBanner = (dlState === 'error' && offSt.errorMessage)
      ? '<div class="sai-banner bad">' + escapeHtml(offSt.errorMessage) + '</div>'
      : (st.offlineStatusMsg ? '<div class="sai-banner ' + (st.offlineStatusMsg.tone || '') + '">' + escapeHtml(st.offlineStatusMsg.text) + '</div>' : '');

    var backendVal = offSt.backend === 'gpu' ? 'gpu' : 'cpu';
    var backendHtml =
      '<div class="sai-field">' +
        '<label class="sai-label" for="saiOfflineBackend">پردازشگر اجرا (Backend)</label>' +
        '<select id="saiOfflineBackend" class="sai-select" data-testid="sai_offline_backend_select">' +
          '<option value="cpu" ' + (backendVal === 'cpu' ? 'selected' : '') + '>CPU (پایدارتر — پیش‌فرض)</option>' +
          '<option value="gpu" ' + (backendVal === 'gpu' ? 'selected' : '') + '>GPU (آزمایشی — در صورت پشتیبانی دستگاه، با بازگشت خودکار به CPU)</option>' +
        '</select>' +
      '</div>';

    var actHtml = '';
    if (dlState === 'downloading' || dlState === 'verifying') {
      actHtml =
        '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="offline-pause" ' + (dlState === 'verifying' ? 'disabled' : '') + '>توقف موقت</button>' +
        '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="offline-cancel">لغو</button>';
    } else if (dlState === 'paused') {
      actHtml =
        '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="offline-resume">ادامه دانلود</button>' +
        '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="offline-cancel">لغو</button>';
    } else if (dlState === 'ready' && offSt.downloaded && offSt.verified) {
      actHtml =
        (!isActiveOffline
          ? '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="offline-activate" data-testid="sai_offline_activate_btn">فعال‌سازی به‌عنوان سرویس‌دهنده</button>'
          : '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="test-provider" data-sai-id="offline_local" ' + (st.providerTestingId === 'offline_local' ? 'disabled' : '') + '>' + (st.providerTestingId === 'offline_local' ? 'در حال تست…' : 'تست اجرای آفلاین') + '</button>') +
        '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="offline-delete" data-testid="sai_offline_delete_btn">حذف مدل و آزادسازی فضا</button>';
    } else if (dlState === 'error') {
      actHtml =
        '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="offline-retry">تلاش مجدد</button>' +
        '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="offline-cancel">لغو</button>';
    } else {
      actHtml = '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="offline-start" data-testid="sai_offline_download_btn">دانلود مدل آفلاین (~' + toFa(expectedMb) + ' مگابایت)</button>';
    }

    return (
      '<div class="sai-card sai-offline-card" data-testid="sai_offline_model_card">' +
        '<div class="sai-between">' +
          '<div class="sai-row">' +
            '<b style="font-size:13.5px">🤖 مدل هوش مصنوعی آفلاین</b>' +
            (isActiveOffline ? '<span class="sai-badge ok">سرویس‌دهنده فعال</span>' : '') +
            '<span class="sai-badge ' + badgeInfo.cls + '">' + escapeHtml(badgeInfo.text) + '</span>' +
          '</div>' +
          '<span class="sai-muted" dir="ltr">Qwen3-0.6B (LiteRT-LM)</span>' +
        '</div>' +
        '<div class="sai-muted">اجرای محلی بدون نیاز به اینترنت و بدون ارسال داده به سرور خارجی (ذخیره در فضای خصوصی اپلیکیشن • ' + toFa(expectedMb) + ' مگابایت • نیاز به ~' + toFa(requiredWithHeadroomMb) + ' مگابایت فضای آزاد • مجوز ' + escapeHtml(offSt.modelLicense || 'Apache-2.0') + ').</div>' +
        ramNote +
        spaceNote +
        errBanner +
        progressHtml +
        backendHtml +
        '<div class="sai-row">' + actHtml + '</div>' +
      '</div>'
    );
  }

  function renderProvidersView(st) {
    var platform = controller.getPlatform();
    var presets = (global.SMART_AI_PROVIDERS && global.SMART_AI_PROVIDERS.presets) || {};
    var isPwa = platform === 'pwa';

    var securityBanner = isPwa
      ? '<div class="sai-banner warn">' +
          '<b>هشدار امنیتی نسخه وب (PWA)</b>' +
          '<div>کلید API در مرورگر فقط در حافظه موقت همین تب (volatile memory) نگهداری می‌شود، در localStorage یا IndexedDB ذخیره نمی‌شود و پس از رفرش یا بستن تب پاک می‌شود.</div>' +
        '</div>'
      : '<div class="sai-banner ok">' +
          '<b>ذخیره‌سازی امن کلید در سیستم‌عامل</b>' +
          '<div>' + (platform === 'android'
            ? 'کلیدهای API با رمزنگاری سخت‌افزاری Android Keystore (AES-256-GCM) ذخیره می‌شوند و هرگز به‌صورت متن خام به رابط کاربری برگردانده نمی‌شوند.'
            : 'کلیدهای API از طریق ذخیره‌سازی امن سیستم‌عامل (Electron safeStorage) در پردازش اصلی ذخیره می‌شوند و به صفحه نمایش برگردانده نمی‌شوند.') + '</div>' +
        '</div>';

    var statusBanner = st.providerStatusMsg
      ? '<div class="sai-banner ' + (st.providerStatusMsg.tone || '') + '">' + escapeHtml(st.providerStatusMsg.text) + '</div>'
      : '';

    var testBanner = st.providerTestResult
      ? '<div class="sai-banner ' + (st.providerTestResult.ok ? 'ok' : 'bad') + '">' +
          '<b>' + escapeHtml(st.providerTestResult.title) + '</b>' +
          '<div>' + (st.providerTestResult.ok
            ? 'زمان پاسخ: ' + toFa(st.providerTestResult.latencyMs) + ' میلی‌ثانیه' + (st.providerTestResult.modelCount ? ' • ' + toFa(st.providerTestResult.modelCount) + ' مدل شناسایی شد' : '')
            : escapeHtml(st.providerTestResult.detail || '')) + '</div>' +
        '</div>'
      : '';

    var formHtml = '';
    if (st.providerForm) {
      var pf = st.providerForm;
      var presetObj = presets[pf.preset] || {};
      var presetOpts = PRESET_ORDER.map(function (pk) {
        var po = presets[pk] || {};
        return '<option value="' + escapeHtml(pk) + '" ' + (pf.preset === pk ? 'selected' : '') + '>' + escapeHtml(po.label || pk) + '</option>';
      }).join('');
      var corsNote = isPwa
        ? '<div class="sai-muted">وضعیت CORS مرورگر: ' + escapeHtml(CORS_STATUS_LABELS[presetObj.corsSupport || 'unknown'] || 'بسته به سرویس‌دهنده') + '</div>'
        : '';
      var proxyBox = isPwa && pf.preset === 'custom'
        ? '<div class="sai-banner warn">' +
            '<b>تأیید امنیتی پراکسی یا سرور سفارشی</b>' +
            '<div>در صورت استفاده از پراکسی یا سرور سفارشی، کلید API و پیام‌های شما برای آن سرور ارسال می‌شود. فقط از سروری استفاده کن که کاملاً به آن اعتماد داری.</div>' +
            '<label class="sai-check">' +
              '<input type="checkbox" id="saiPfProxyAck" ' + (pf.proxyDisclosureAccepted ? 'checked' : '') + ' data-testid="sai_proxy_ack_chk" />' +
              '<span>متوجهم و مسئولیت ارسال درخواست به این سرور HTTPS سفارشی را می‌پذیرم.</span>' +
            '</label>' +
          '</div>'
        : '';

      var modelButtons = st.discoveredModels.length
        ? '<div class="sai-row" style="max-height:160px;overflow-y:auto;padding:4px 0">' +
            st.discoveredModels.slice(0, 60).map(function (m) {
              var active = pf.model === m.id;
              return '<button type="button" class="sai-btn sai-btn-sm ' + (active ? 'sai-btn-primary' : 'sai-btn-soft') + '" dir="ltr" data-sai-action="pick-discovered-model" data-sai-id="' + escapeHtml(m.id) + '">' + escapeHtml(m.id) + '</button>';
            }).join('') +
          '</div>'
        : '';

      var keyHintExisting = pf.mode === 'edit' && st.keyStatuses[pf.id] && st.keyStatuses[pf.id].hasKey
        ? '<div class="sai-muted">کلید فعلی ثبت‌شده: <span dir="ltr">' + escapeHtml(st.keyStatuses[pf.id].keyHint || '••••') + '</span> (برای حفظ کلید فعلی، فیلد را خالی بگذار)</div>'
        : '';

      formHtml =
        '<div class="sai-card" id="saiProviderFormCard">' +
          '<div class="sai-between">' +
            '<b>' + (pf.mode === 'edit' ? 'ویرایش سرویس‌دهنده' : 'افزودن سرویس‌دهنده جدید') + '</b>' +
            '<button type="button" class="sai-btn sai-btn-sm sai-btn-soft" data-sai-action="close-provider-form">انصراف</button>' +
          '</div>' +
          '<div class="sai-grid-2">' +
            '<div class="sai-field">' +
              '<label class="sai-label" for="saiPfPreset">نوع سرویس‌دهنده (Preset)</label>' +
              '<select id="saiPfPreset" class="sai-select" ' + (pf.mode === 'edit' ? 'disabled' : '') + ' data-testid="sai_pf_preset">' + presetOpts + '</select>' +
              corsNote +
            '</div>' +
            '<div class="sai-field">' +
              '<label class="sai-label" for="saiPfLabel">نام نمایشی</label>' +
              '<input id="saiPfLabel" class="sai-input" value="' + escapeHtml(pf.label) + '" placeholder="مثلاً OpenAI شخصی" />' +
            '</div>' +
          '</div>' +
          '<div class="sai-field">' +
            '<label class="sai-label" for="saiPfBaseUrl">آدرس Base URL (فقط HTTPS عمومی)</label>' +
            '<input id="saiPfBaseUrl" class="sai-input" dir="ltr" value="' + escapeHtml(pf.baseUrl) + '" placeholder="https://api.openai.com/v1" data-testid="sai_pf_baseurl" />' +
          '</div>' +
          '<div class="sai-field">' +
            '<div class="sai-between">' +
              '<label class="sai-label" for="saiPfModel">شناسه مدل (ورود دستی یا انتخاب از فهرست)</label>' +
              (pf.supportsModelDiscovery
                ? '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="discover-models" data-sai-id="' + escapeHtml(pf.id) + '" ' + (st.discoveringModels ? 'disabled' : '') + ' data-testid="sai_discover_models_btn">' + (st.discoveringModels ? 'در حال دریافت…' : 'دریافت فهرست مدل‌ها') + '</button>'
                : '') +
            '</div>' +
            '<input id="saiPfModel" class="sai-input" dir="ltr" value="' + escapeHtml(pf.model) + '" placeholder="شناسه دقیق مدل (مثلاً gemini-2.5-flash)" data-testid="sai_pf_model" />' +
            '<div class="sai-muted">مدل‌ها بین سرویس‌دهندگان مختلف یکسان نیستند؛ می‌توانی فهرست مدل‌های در دسترس را دریافت کنی یا شناسه دقیق را دستی بنویسی.</div>' +
            (st.discoverError ? '<div class="sai-banner warn"><b>' + escapeHtml(st.discoverError.title) + '</b><div>' + escapeHtml(st.discoverError.detail) + '</div></div>' : '') +
            modelButtons +
          '</div>' +
          '<div class="sai-field">' +
            '<label class="sai-label" for="saiPfApiKey">کلید API (به‌صورت امن ذخیره می‌شود و در چت ذخیره نمی‌شود)</label>' +
            '<input id="saiPfApiKey" type="password" class="sai-input" dir="ltr" autocomplete="off" spellcheck="false" placeholder="' + (pf.authScheme === 'x-goog-api-key' ? 'کلید Google AI Studio / Gemini (ارسال با هدر x-goog-api-key)' : 'کلید API را وارد کن') + '" data-testid="sai_pf_apikey" />' +
            keyHintExisting +
          '</div>' +
          proxyBox +
          '<div class="sai-grid-2">' +
            '<label class="sai-check"><input type="checkbox" id="saiPfStream" ' + (pf.supportsStreaming ? 'checked' : '') + ' /><span>پشتیبانی از پخش جریانی (Streaming)</span></label>' +
            '<label class="sai-check"><input type="checkbox" id="saiPfDiscovery" ' + (pf.supportsModelDiscovery ? 'checked' : '') + ' /><span>پشتیبانی از دریافت فهرست مدل‌ها</span></label>' +
            '<label class="sai-check"><input type="checkbox" id="saiPfJson" ' + (pf.supportsJsonMode ? 'checked' : '') + ' /><span>پشتیبانی از حالت JSON</span></label>' +
            '<label class="sai-check"><input type="checkbox" id="saiPfEnabled" ' + (pf.enabled ? 'checked' : '') + ' /><span>فعال</span></label>' +
          '</div>' +
          (pf.authScheme !== 'x-goog-api-key'
            ? '<details style="border-top:1px solid var(--border-soft);padding-top:8px">' +
                '<summary style="cursor:pointer;font-size:12px;font-weight:800;color:var(--text-2)">هدرهای مجاز اختیاری (OpenRouter / OpenAI)</summary>' +
                '<div class="sai-grid-2" style="margin-top:8px">' +
                  '<div class="sai-field"><label class="sai-label" for="saiPfReferer">HTTP-Referer</label><input id="saiPfReferer" class="sai-input" dir="ltr" value="' + escapeHtml(pf.httpReferer) + '" /></div>' +
                  '<div class="sai-field"><label class="sai-label" for="saiPfXTitle">X-Title</label><input id="saiPfXTitle" class="sai-input" dir="ltr" value="' + escapeHtml(pf.xTitle) + '" /></div>' +
                  '<div class="sai-field"><label class="sai-label" for="saiPfOrg">OpenAI-Organization</label><input id="saiPfOrg" class="sai-input" dir="ltr" value="' + escapeHtml(pf.openaiOrg) + '" /></div>' +
                  '<div class="sai-field"><label class="sai-label" for="saiPfProj">OpenAI-Project</label><input id="saiPfProj" class="sai-input" dir="ltr" value="' + escapeHtml(pf.openaiProject) + '" /></div>' +
                '</div>' +
              '</details>'
            : '<div class="sai-muted">احراز هویت این سرویس‌دهنده به‌صورت بومی با هدر <span dir="ltr">x-goog-api-key</span> روی Interactions API انجام می‌شود.</div>') +
          '<div class="sai-row">' +
            '<button type="button" class="sai-btn sai-btn-primary" data-sai-action="save-provider-form" data-testid="sai_pf_save_btn">ذخیره سرویس‌دهنده</button>' +
            (pf.mode === 'edit' && st.keyStatuses[pf.id] && st.keyStatuses[pf.id].hasKey
              ? '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="remove-provider-key" data-sai-id="' + escapeHtml(pf.id) + '">حذف کلید API</button>'
              : '') +
          '</div>' +
        '</div>';
    }

    var remoteConfigs = (st.providerConfigs || []).filter(function (c) {
      return c && c.id !== 'offline_local' && c.preset !== 'offline_local';
    });
    var cardsHtml = remoteConfigs.length
      ? remoteConfigs.map(function (c) {
          var isAct = c.id === st.activeProviderId;
          var ks = st.keyStatuses[c.id] || { hasKey: false, keyHint: '' };
          return (
            '<div class="sai-card" data-testid="sai_provider_card_' + escapeHtml(c.id) + '">' +
              '<div class="sai-between">' +
                '<div class="sai-row">' +
                  '<b style="font-size:14px">' + escapeHtml(c.label) + '</b>' +
                  (isAct ? '<span class="sai-badge ok">فعال</span>' : '') +
                  (c.authScheme === 'x-goog-api-key' ? '<span class="sai-badge">Gemini Native</span>' : '') +
                  (ks.hasKey ? '<span class="sai-badge ok">کلید ثبت شده</span>' : '<span class="sai-badge warn">بدون کلید</span>') +
                  (isPwa && c.preset === 'custom' && !c.proxyDisclosureAccepted ? '<span class="sai-badge warn">نیاز به تأیید پراکسی</span>' : '') +
                '</div>' +
                '<span class="sai-muted" dir="ltr">' + escapeHtml(c.preset) + '</span>' +
              '</div>' +
              '<div class="sai-muted" dir="ltr" style="text-align:right">' + escapeHtml(c.baseUrl) + '</div>' +
              '<div class="sai-muted">' +
                'مدل: <b dir="ltr">' + escapeHtml(c.model || 'انتخاب نشده') + '</b>' +
                (ks.hasKey && ks.keyHint ? ' • کلید: <span dir="ltr">' + escapeHtml(ks.keyHint) + '</span>' : '') +
              '</div>' +
              (isPwa ? '<div class="sai-muted">وضعیت CORS: ' + escapeHtml(CORS_STATUS_LABELS[c.corsSupport || 'unknown'] || 'بسته به سرور') + '</div>' : '') +
              '<div class="sai-row">' +
                (!isAct ? '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="activate-provider" data-sai-id="' + escapeHtml(c.id) + '">فعال‌سازی</button>' : '') +
                '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="test-provider" data-sai-id="' + escapeHtml(c.id) + '" ' + (st.providerTestingId === c.id ? 'disabled' : '') + ' data-testid="sai_test_provider_btn">' + (st.providerTestingId === c.id ? 'در حال بررسی…' : 'تست اتصال') + '</button>' +
                '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="edit-provider" data-sai-id="' + escapeHtml(c.id) + '">ویرایش / مدل</button>' +
                '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="delete-provider" data-sai-id="' + escapeHtml(c.id) + '">حذف</button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<div class="sai-card"><div class="sai-muted" style="text-align:center;padding:10px">هنوز سرویس‌دهنده آنلاینی اضافه نشده است.</div></div>';

    var quickAddBtns = PRESET_ORDER.map(function (pk) {
      var po = presets[pk] || {};
      return '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="add-preset" data-sai-id="' + escapeHtml(pk) + '" data-testid="sai_add_preset_' + escapeHtml(pk) + '">+ ' + escapeHtml(po.label || pk) + '</button>';
    }).join('');

    return (
      '<div class="sai-scroll-pane">' +
        renderOfflineModelCard(st) +
        securityBanner +
        statusBanner +
        testBanner +
        '<div class="sai-card">' +
          '<div class="sai-between">' +
            '<b>افزودن سریع سرویس‌دهنده آنلاین</b>' +
            '<span class="sai-muted">Gemini Interactions API و سرویس‌های سازگار با OpenAI</span>' +
          '</div>' +
          '<div class="sai-row">' + quickAddBtns + '</div>' +
        '</div>' +
        formHtml +
        cardsHtml +
      '</div>'
    );
  }

  function renderMemoryView(st) {
    var filterOpts = '<option value="">همه دسته‌ها</option>' +
      Object.keys(MEMORY_CATEGORY_LABELS).map(function (cat) {
        return '<option value="' + escapeHtml(cat) + '" ' + (st.memoryFilterCategory === cat ? 'selected' : '') + '>' + escapeHtml(MEMORY_CATEGORY_LABELS[cat]) + '</option>';
      }).join('');

    var formHtml = '';
    if (st.memoryForm) {
      var mf = st.memoryForm;
      var catOpts = Object.keys(MEMORY_CATEGORY_LABELS).map(function (cat) {
        return '<option value="' + escapeHtml(cat) + '" ' + (mf.category === cat ? 'selected' : '') + '>' + escapeHtml(MEMORY_CATEGORY_LABELS[cat]) + '</option>';
      }).join('');
      formHtml =
        '<div class="sai-card">' +
          '<div class="sai-between">' +
            '<b>' + (mf.mode === 'edit' ? 'ویرایش حافظه' : 'افزودن حافظه جدید') + '</b>' +
            '<button type="button" class="sai-btn sai-btn-sm sai-btn-soft" data-sai-action="close-memory-form">انصراف</button>' +
          '</div>' +
          (st.memoryError ? renderErrorBanner(st.memoryError) : '') +
          '<div class="sai-grid-2">' +
            '<div class="sai-field"><label class="sai-label" for="saiMfCat">دسته‌بندی</label><select id="saiMfCat" class="sai-select">' + catOpts + '</select></div>' +
            '<div class="sai-field"><label class="sai-label" for="saiMfKey">کلید کوتاه (اختیاری)</label><input id="saiMfKey" class="sai-input" value="' + escapeHtml(mf.memoryKey) + '" placeholder="مثلاً هدف هفته" /></div>' +
          '</div>' +
          '<div class="sai-field">' +
            '<label class="sai-label" for="saiMfContent">محتوای حافظه (بدون رمز عبور یا کلید API)</label>' +
            '<textarea id="saiMfContent" class="sai-textarea" rows="3" placeholder="مثلاً: عصرها از ساعت ۱۷ تا ۲۰ بهترین بازدهی را دارم." data-testid="sai_mf_content">' + escapeHtml(mf.content) + '</textarea>' +
          '</div>' +
          '<label class="sai-check"><input type="checkbox" id="saiMfActive" ' + (mf.isActive ? 'checked' : '') + ' /><span>این مورد در پاسخ‌های بعدی دستیار فعال باشد</span></label>' +
          '<label class="sai-check"><input type="checkbox" id="saiMfConsent" ' + (mf.consentGranted ? 'checked' : '') + ' data-testid="sai_mf_consent_chk" /><span>تأیید می‌کنم این اطلاعات با رضایت من در حافظه دستیار ذخیره شود.</span></label>' +
          '<div class="sai-row"><button type="button" class="sai-btn sai-btn-primary" data-sai-action="save-memory-form" data-testid="sai_mf_save_btn">ذخیره در حافظه</button></div>' +
        '</div>';
    }

    var filtered = controller.getFilteredMemories();
    var listHtml = filtered.length
      ? filtered.map(function (m) {
          var label = MEMORY_CATEGORY_LABELS[m.category] || m.category;
          return (
            '<div class="sai-card" data-testid="sai_memory_item_' + escapeHtml(m.id) + '">' +
              '<div class="sai-between">' +
                '<div class="sai-row">' +
                  '<span class="sai-badge">' + escapeHtml(label) + '</span>' +
                  (m.memoryKey ? '<b style="font-size:12.5px">' + escapeHtml(m.memoryKey) + '</b>' : '') +
                  (m.isActive ? '<span class="sai-badge ok">فعال</span>' : '<span class="sai-badge">غیرفعال</span>') +
                '</div>' +
                '<span class="sai-muted">' + formatClockOrDate(m.updatedAt, toFa) + '</span>' +
              '</div>' +
              '<div style="font-size:13px;line-height:1.75;white-space:pre-wrap">' + escapeHtml(m.content) + '</div>' +
              '<div class="sai-row">' +
                '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="toggle-memory-item" data-sai-id="' + escapeHtml(m.id) + '">' + (m.isActive ? 'غیرفعال‌سازی' : 'فعال‌سازی') + '</button>' +
                '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="edit-memory" data-sai-id="' + escapeHtml(m.id) + '">ویرایش</button>' +
                '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="delete-memory" data-sai-id="' + escapeHtml(m.id) + '">حذف</button>' +
              '</div>' +
            '</div>'
          );
        }).join('')
      : '<div class="sai-card"><div class="sai-muted" style="text-align:center;padding:12px">هیچ موردی در حافظه دستیار ذخیره نشده است. تاریخچه گفتگوها به‌صورت خودکار وارد حافظه نمی‌شود.</div></div>';

    return (
      '<div class="sai-scroll-pane">' +
        '<div class="sai-card">' +
          '<div class="sai-between">' +
            '<div><b>حافظه آموزشی دستیار</b><div class="sai-muted">کاملاً جدا از تاریخچه گفتگوها • اطلاعات محرمانه رد می‌شوند</div></div>' +
            '<label class="sai-check" style="padding:0"><input type="checkbox" id="saiMemoryGlobalChk" ' + (st.memoryEnabled ? 'checked' : '') + ' data-testid="sai_memory_global_chk" /><span>استفاده از حافظه در گفتگوها</span></label>' +
          '</div>' +
          '<div class="sai-between">' +
            '<div class="sai-row" style="flex:1;min-width:180px">' +
              '<select id="saiMemoryFilter" class="sai-select" style="max-width:220px" aria-label="فیلتر دسته حافظه">' + filterOpts + '</select>' +
            '</div>' +
            '<div class="sai-row">' +
              '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="add-memory" data-testid="sai_add_memory_btn">+ افزودن مورد</button>' +
              (st.memories.length ? '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="clear-all-memories" data-testid="sai_clear_memories_btn">پاک کردن همه</button>' : '') +
            '</div>' +
          '</div>' +
        '</div>' +
        formHtml +
        listHtml +
      '</div>'
    );
  }

  function renderInsightsView(st) {
    if (!global.SMART_AI_INTELLIGENCE) {
      return '<div class="sai-scroll-pane"><div class="sai-banner warn">موتور تحلیل آموزشی بارگذاری نشده است.</div></div>';
    }
    var intel = st.intelReport;
    var study = intel && intel.studyReport;
    var exam = intel && intel.examReport;
    var rev = intel && intel.reviewPlan;
    var f = study && study.verifiedFacts;

    var studyCard = f
      ? '<div class="sai-card">' +
          '<div class="sai-between"><b>📊 آمار تأییدشده مطالعه</b><span class="sai-badge ok">محاسبه قطعی (بدون حدس AI)</span></div>' +
          '<div class="sai-grid-2">' +
            '<div class="sai-muted">هفته اخیر: <b>' + toFa(f.weekHours) + ' ساعت</b> (' + toFa(f.activeDays7) + ' روز فعال)</div>' +
            '<div class="sai-muted">ماه اخیر: <b>' + toFa(f.monthHours) + ' ساعت</b> (' + toFa(f.activeDays30) + ' روز فعال)</div>' +
            '<div class="sai-muted">پیوستگی مطالعه: <b>' + toFa(f.consistencyScore) + '/۱۰۰</b></div>' +
            '<div class="sai-muted">استریک فعلی: <b>' + toFa(f.streakDays) + ' روز</b></div>' +
          '</div>' +
          (study.classifications.weak.length ? '<div class="sai-muted">نیازمند تقویت (بر اساس آزمون کامل): <b>' + study.classifications.weak.map(function (x) { return escapeHtml(x.name + ' (' + x.avgPercent + '٪)'); }).join('، ') + '</b></div>' : '') +
          (study.classifications.underAttended.length ? '<div class="sai-muted">کم‌توجه (به معنی ضعف علمی نیست): <b>' + study.classifications.underAttended.map(function (x) { return escapeHtml(x.name); }).join('، ') + '</b></div>' : '') +
          (study.warnings.length ? '<div class="sai-banner warn">' + study.warnings.map(function (w) { return '<div>• ' + escapeHtml(w) + '</div>'; }).join('') + '</div>' : '') +
        '</div>'
      : '<div class="sai-card"><div class="sai-muted">برای مشاهده آمار تحلیلی روی «بروزرسانی تحلیل» بزن.</div></div>';

    var examCard = exam
      ? '<div class="sai-card">' +
          '<div class="sai-between"><b>📝 تحلیل پیشرفته آزمون‌ها</b><span class="sai-badge">' + toFa(exam.detailedExams) + ' با جزئیات / ' + toFa(exam.legacyExams) + ' قدیمی</span></div>' +
          '<div class="sai-muted">کل آزمون‌ها: <b>' + toFa(exam.totalExams) + '</b> • کلید ناقص: <b>' + toFa(exam.incompleteKeyExams) + '</b> • غلط‌های زمان‌بر: <b>' + toFa(exam.aggregate.slowWrong.length) + '</b> • صحیح‌های زمان‌بر: <b>' + toFa(exam.aggregate.slowCorrect.length) + '</b></div>' +
          (exam.limitations.length ? '<div class="sai-banner">' + exam.limitations.map(function (l) { return '<div>• ' + escapeHtml(l) + '</div>'; }).join('') + '</div>' : '') +
        '</div>'
      : '';

    var revItems = rev && rev.recommendations && rev.recommendations.length
      ? rev.recommendations.slice(0, 6).map(function (r) {
          return '<div style="padding:7px 0;border-bottom:1px solid var(--border-soft)">' +
            '<b style="font-size:12.5px">' + escapeHtml(r.title) + '</b>' +
            '<div class="sai-muted">' + escapeHtml(r.reason) + '</div>' +
          '</div>';
        }).join('')
      : '<div class="sai-muted">در حال حاضر مورد مروری سررسیدشده‌ای وجود ندارد.</div>';

    var revCard =
      '<div class="sai-card">' +
        '<div class="sai-between"><b>🧠 پیشنهادهای هوشمند مرور</b><span class="sai-badge">جدا از ساخت خودکار تسک</span></div>' +
        revItems +
        (rev && rev.algorithmNote ? '<div class="sai-muted">' + escapeHtml(rev.algorithmNote) + '</div>' : '') +
      '</div>';

    var batchesHtml = (st.planBatches || []).slice(0, 5).map(function (b) {
      var stLabel = b.status === 'proposed' ? 'در انتظار تأیید' : b.status === 'applied' ? 'اعمال‌شده' : b.status === 'undone' ? 'بازگردانی‌شده' : 'ردشده';
      var isEditing = st.editingBatchId === b.id;
      var tasksHtml = (isEditing ? (st.editingBatchTasks || []) : (b.proposedTasks || [])).map(function (t, idx) {
        if (isEditing) {
          return '<div class="sai-grid-2" style="padding:6px 0;border-bottom:1px solid var(--border-soft)">' +
            '<input class="sai-input" data-sai-edit-idx="' + idx + '" data-sai-edit-field="title" value="' + escapeHtml(t.title || '') + '" />' +
            '<div class="sai-row">' +
              '<input class="sai-input" style="flex:1" dir="ltr" data-sai-edit-idx="' + idx + '" data-sai-edit-field="from" value="' + escapeHtml(t.from || '') + '" />' +
              '<input class="sai-input" style="flex:1" dir="ltr" data-sai-edit-idx="' + idx + '" data-sai-edit-field="to" value="' + escapeHtml(t.to || '') + '" />' +
            '</div>' +
          '</div>';
        }
        return '<div style="padding:5px 0;border-bottom:1px solid var(--border-soft);font-size:12px">' +
          '<b>' + escapeHtml(t.title) + '</b> — <span dir="ltr">' + escapeHtml(t.date + ' ' + t.from + '–' + t.to) + '</span>' +
          (t.desc ? '<div class="sai-muted">' + escapeHtml(t.desc) + '</div>' : '') +
        '</div>';
      }).join('');

      var actBtns = '';
      if (b.status === 'proposed' && !isEditing) {
        actBtns =
          '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="apply-batch-add" data-sai-id="' + escapeHtml(b.id) + '" data-testid="sai_apply_batch_btn">افزودن به برنامه هفته آینده</button>' +
          '<button type="button" class="sai-btn sai-btn-sm" data-sai-action="apply-batch-replace" data-sai-id="' + escapeHtml(b.id) + '">جایگزینی این روزها</button>' +
          '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="edit-batch" data-sai-id="' + escapeHtml(b.id) + '">ویرایش</button>' +
          '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="reject-batch" data-sai-id="' + escapeHtml(b.id) + '">رد</button>';
      } else if (isEditing) {
        actBtns =
          '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="save-edit-batch" data-sai-id="' + escapeHtml(b.id) + '">ذخیره ویرایش</button>' +
          '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="cancel-edit-batch">انصراف</button>';
      } else if (b.status === 'applied') {
        actBtns =
          '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="open-next-week">مشاهده در برنامه هفته آینده</button>' +
          '<button type="button" class="sai-btn sai-btn-danger sai-btn-sm" data-sai-action="undo-batch" data-sai-id="' + escapeHtml(b.id) + '" data-testid="sai_undo_batch_btn">بازگردانی (Undo)</button>';
      }

      return '<div class="sai-card">' +
        '<div class="sai-between"><b>' + escapeHtml(b.title || 'برنامه پیشنهادی') + '</b><span class="sai-badge">' + escapeHtml(stLabel) + '</span></div>' +
        tasksHtml +
        '<div class="sai-row">' + actBtns + '</div>' +
      '</div>';
    }).join('');

    return (
      '<div class="sai-scroll-pane">' +
        (st.lastAppliedPlanBanner
          ? '<div class="sai-banner ok"><div class="sai-between"><b>' + escapeHtml(st.lastAppliedPlanBanner.text) + '</b><button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="open-next-week">مشاهده در برنامه هفته آینده</button></div></div>'
          : (st.planStatusMsg ? '<div class="sai-banner ' + (st.planStatusMsg.tone || '') + '">' + escapeHtml(st.planStatusMsg.text) + '</div>' : '')) +
        '<div class="sai-row">' +
          '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="refresh-intel" data-testid="sai_refresh_intel_btn">بروزرسانی تحلیل</button>' +
          '<button type="button" class="sai-btn sai-btn-primary sai-btn-sm" data-sai-action="generate-plan-preview" data-testid="sai_generate_plan_btn">ساخت پیش‌نمایش برنامه هفته آینده</button>' +
        '</div>' +
        studyCard +
        examCard +
        revCard +
        (batchesHtml ? '<div><b style="font-size:13px">پیش‌نمایش و تاریخچه برنامه‌های پیشنهادی</b></div>' + batchesHtml : '') +
      '</div>'
    );
  }

  function renderHtml() {
    ensureStylesInjected();
    if (!controller) return '<div class="sai-shell"><div class="sai-banner bad">ماژول هوش مصنوعی بارگذاری نشد.</div></div>';
    var st = controller.state;
    var body = st.subView === 'learning'
      ? (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.render === 'function'
          ? '<div class="sai-scroll-pane">' + global.SMART_AI_LEARNING.render() + '</div>'
          : '<div class="sai-banner warn">ماژول تمرین هوشمند بارگذاری نشد.</div>')
      : st.subView === 'insights'
        ? renderInsightsView(st)
        : st.subView === 'providers'
          ? renderProvidersView(st)
          : st.subView === 'memory'
            ? renderMemoryView(st)
            : renderChatView(st);

    return (
      '<div id="saiRoot" class="sai-shell" data-testid="sai_root">' +
        '<div class="sai-topbar">' +
          '<div class="sai-topbar-right">' +
            '<button type="button" class="sai-btn sai-btn-soft sai-btn-sm" data-sai-action="back-hub" aria-label="بازگشت">› بازگشت</button>' +
            '<span class="sai-title">✨ دستیار هوشمند</span>' +
          '</div>' +
          '<div class="sai-topbar-left">' +
            '<div class="sai-seg" role="tablist" aria-label="بخش‌های دستیار">' +
              '<button type="button" class="sai-seg-btn ' + (st.subView === 'chat' ? 'active' : '') + '" data-sai-action="nav-chat" data-testid="sai_tab_chat" role="tab">گفتگو</button>' +
              '<button type="button" class="sai-seg-btn ' + (st.subView === 'learning' ? 'active' : '') + '" data-sai-action="nav-learning" data-testid="sai_tab_learning" role="tab">تمرین</button>' +
              '<button type="button" class="sai-seg-btn ' + (st.subView === 'insights' ? 'active' : '') + '" data-sai-action="nav-insights" data-testid="sai_tab_insights" role="tab">تحلیل</button>' +
              '<button type="button" class="sai-seg-btn ' + (st.subView === 'providers' ? 'active' : '') + '" data-sai-action="nav-providers" data-testid="sai_tab_providers" role="tab">سرویس‌ها</button>' +
              '<button type="button" class="sai-seg-btn ' + (st.subView === 'memory' ? 'active' : '') + '" data-sai-action="nav-memory" data-testid="sai_tab_memory" role="tab">حافظه</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        body +
      '</div>'
    );
  }

  var streamDomTimer = null;
  var streamPendingText = '';
  var lastStreamDomAt = 0;

  function flushStreamingDomTimer() {
    if (streamDomTimer) {
      clearTimeout(streamDomTimer);
      streamDomTimer = null;
    }
    streamPendingText = '';
  }

  function paintInPlace() {
    flushStreamingDomTimer();
    var root = typeof document !== 'undefined' ? document.getElementById('saiRoot') : null;
    if (!root) return;
    var msgScroll = document.getElementById('saiMessages');
    var nearBottom = msgScroll ? (msgScroll.scrollHeight - msgScroll.scrollTop - msgScroll.clientHeight < 120) : true;
    var activeId = document.activeElement ? document.activeElement.id : '';
    var selStart = (document.activeElement && typeof document.activeElement.selectionStart === 'number') ? document.activeElement.selectionStart : null;
    var selEnd = (document.activeElement && typeof document.activeElement.selectionEnd === 'number') ? document.activeElement.selectionEnd : null;

    var wrapper = document.createElement('div');
    wrapper.innerHTML = renderHtml();
    var nextRoot = wrapper.firstElementChild;
    if (nextRoot && root.parentNode) {
      root.parentNode.replaceChild(nextRoot, root);
    }

    if (activeId) {
      var restored = document.getElementById(activeId);
      if (restored && typeof restored.focus === 'function') {
        restored.focus();
        if (selStart !== null && typeof restored.setSelectionRange === 'function') {
          try { restored.setSelectionRange(selStart, selEnd); } catch (e) {}
        }
      }
    }
    if (nearBottom) {
      var nextScroll = document.getElementById('saiMessages');
      if (nextScroll) nextScroll.scrollTop = nextScroll.scrollHeight;
    }
  }

  function applyStreamingBubbleDom(fullText) {
    var body = typeof document !== 'undefined' ? document.getElementById('saiStreamingBody') : null;
    var scroll = typeof document !== 'undefined' ? document.getElementById('saiMessages') : null;
    if (!body) return;
    var stick = scroll ? (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140) : false;
    body.innerHTML = renderSafeMarkdown(fullText);
    if (stick && scroll) scroll.scrollTop = scroll.scrollHeight;
    lastStreamDomAt = Date.now();
  }

  function updateStreamingBubbleInPlace(fullText) {
    if (typeof document === 'undefined') return;
    streamPendingText = String(fullText || '');
    var elapsed = Date.now() - lastStreamDomAt;
    if (elapsed >= 40) {
      if (streamDomTimer) {
        clearTimeout(streamDomTimer);
        streamDomTimer = null;
      }
      var nextTxt = streamPendingText;
      streamPendingText = '';
      applyStreamingBubbleDom(nextTxt);
      return;
    }
    if (!streamDomTimer) {
      streamDomTimer = setTimeout(function () {
        streamDomTimer = null;
        if (!controller || !controller.state || !controller.state.streaming) {
          streamPendingText = '';
          return;
        }
        var txt = streamPendingText;
        streamPendingText = '';
        applyStreamingBubbleDom(txt);
      }, Math.max(8, 40 - elapsed));
    }
  }

  function updateQuizTimerInPlace(elapsedSec) {
    if (typeof document === 'undefined') return;
    var timerEl = document.querySelector('#saiRoot [data-testid="sal_quiz_timer"]');
    if (!timerEl) return;
    var s = Math.max(0, Math.round(Number(elapsedSec) || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    timerEl.textContent = '⏱ ' + toFa((m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r);
  }

  function readProviderFormFromDom() {
    if (typeof document === 'undefined') return { patch: {}, rawKey: '' };
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var chk = function (id) { var el = document.getElementById(id); return el ? Boolean(el.checked) : false; };
    var rawKeyEl = document.getElementById('saiPfApiKey');
    var rawKey = rawKeyEl ? rawKeyEl.value : '';
    if (rawKeyEl) rawKeyEl.value = '';
    return {
      patch: {
        preset: val('saiPfPreset') || (controller && controller.state.providerForm && controller.state.providerForm.preset) || 'custom',
        label: val('saiPfLabel'),
        baseUrl: val('saiPfBaseUrl'),
        model: val('saiPfModel'),
        supportsStreaming: chk('saiPfStream'),
        supportsModelDiscovery: chk('saiPfDiscovery'),
        supportsJsonMode: chk('saiPfJson'),
        enabled: chk('saiPfEnabled'),
        proxyDisclosureAccepted: chk('saiPfProxyAck'),
        httpReferer: val('saiPfReferer'),
        xTitle: val('saiPfXTitle'),
        openaiOrg: val('saiPfOrg'),
        openaiProject: val('saiPfProj')
      },
      rawKey: rawKey
    };
  }

  function readMemoryFormFromDom() {
    if (typeof document === 'undefined') return {};
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var chk = function (id) { var el = document.getElementById(id); return el ? Boolean(el.checked) : false; };
    return {
      category: val('saiMfCat'),
      memoryKey: val('saiMfKey'),
      content: val('saiMfContent'),
      isActive: chk('saiMfActive'),
      consentGranted: chk('saiMfConsent')
    };
  }

  function bindGlobalListeners() {
    if (listenersBound || typeof document === 'undefined') return;
    listenersBound = true;

    document.addEventListener('click', function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest('[data-sai-action]') : null;
      if (!target || !controller) return;
      var root = document.getElementById('saiRoot');
      if (!root || !root.contains(target)) return;

      var action = target.getAttribute('data-sai-action');
      var id = target.getAttribute('data-sai-id') || '';

      switch (action) {
        case 'back-hub':
          if (global.APP && typeof global.APP.openMore === 'function') global.APP.openMore('hub');
          break;
        case 'nav-chat': controller.setSubView('chat'); break;
        case 'nav-learning': controller.setSubView('learning'); break;
        case 'nav-insights': controller.setSubView('insights'); break;
        case 'nav-providers': controller.setSubView('providers'); break;
        case 'nav-memory': controller.setSubView('memory'); break;
        case 'teacher-chip': {
          var tKind = target.getAttribute('data-sai-teacher') || '';
          var tMsg = controller.state.messages.find(function (m) { return m.id === id; });
          var snippet = tMsg && tMsg.content ? String(tMsg.content).slice(0, 700) : '';
          if (tKind === 'short_quiz' || tKind === 'to_flashcards') {
            if (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.onTeacherAction === 'function') {
              global.SMART_AI_LEARNING.onTeacherAction(tKind, snippet);
              controller.setSubView('learning');
            }
          } else {
            var promptsMap = {
              explain_concept: 'لطفاً مفهوم اصلی این بخش را ساده‌تر و شفاف‌تر توضیح بده:\n\n' + snippet,
              why_wrong: 'لطفاً توضیح بده اشتباهات رایج در این موضوع چه هستند و چرا ممکن است پاسخ من اشتباه باشد:\n\n' + snippet,
              another_example: 'لطفاً یک مثال متفاوت و کاربردی برای این مفهوم بزن:\n\n' + snippet,
              similar_question: 'لطفاً یک سوال مشابه برای تمرین من طرح کن (پاسخ را تا نخواسته‌ام نگو):\n\n' + snippet,
              step_by_step: 'لطفاً این موضوع را گام‌به‌گام و شماره‌گذاری‌شده تدریس کن:\n\n' + snippet
            };
            var promptText = promptsMap[tKind];
            if (promptText && !controller.state.streaming) {
              controller.sendMessage(promptText);
            }
          }
          break;
        }
        case 'refresh-intel': controller.refreshIntelligence(); break;
        case 'generate-plan-preview': controller.generateStudyPlanPreview(); break;
        case 'apply-chat-plan': controller.applyChatPlan(id); break;
        case 'apply-chat-plan-add': controller.applyChatPlan(id, 'add'); break;
        case 'apply-chat-plan-replace': controller.applyChatPlan(id, 'replace'); break;
        case 'cancel-plan-conflict': controller.cancelPendingPlanConflict(); break;
        case 'open-next-week': {
          var offAttr = target.getAttribute('data-sai-week-offset');
          var offVal = offAttr !== null && offAttr !== '' ? Number(offAttr) : undefined;
          if (!controller.openNextWeekSchedule(offVal)) {
            if (global.APP && typeof global.APP.goTab === 'function') global.APP.goTab('plan');
          }
          break;
        }
        case 'offline-start':
        case 'offline-resume':
        case 'offline-retry':
          controller.startOfflineDownload();
          break;
        case 'offline-pause':
          controller.pauseOfflineDownload();
          break;
        case 'offline-cancel':
          controller.cancelOfflineDownload();
          break;
        case 'offline-activate':
          controller.activateOfflineProvider();
          break;
        case 'offline-delete':
          showConfirm('حذف مدل آفلاین', 'فایل مدل (~۵۸۶ مگابایت) از حافظه داخلی حذف شود؟ بعداً می‌توانی دوباره دانلودش کنی.', function () {
            controller.deleteOfflineModel();
          }, 'حذف مدل', true);
          break;
        case 'edit-batch': controller.startEditBatch(id); break;
        case 'cancel-edit-batch': controller.cancelEditBatch(); break;
        case 'save-edit-batch':
          var edited = JSON.parse(JSON.stringify(controller.state.editingBatchTasks || []));
          var rootEl = document.getElementById('saiRoot');
          if (rootEl) {
            var inputs = rootEl.querySelectorAll('[data-sai-edit-idx]');
            for (var ei = 0; ei < inputs.length; ei++) {
              var inp = inputs[ei];
              var eIdx = Number(inp.getAttribute('data-sai-edit-idx'));
              var eField = inp.getAttribute('data-sai-edit-field');
              if (edited[eIdx] && eField) edited[eIdx][eField] = inp.value;
            }
          }
          controller.saveEditedBatch(id, edited);
          break;
        case 'reject-batch': controller.rejectPlanBatch(id); break;
        case 'apply-batch-add':
          showConfirm('افزودن برنامه به هفته آینده', 'آیا این جلسه‌ها به برنامه هفته آینده اضافه شوند؟ تسک‌های قبلی شما حفظ می‌شوند.', function () {
            controller.applyPlanBatch(id, { userApproved: true, replaceExisting: false });
          }, 'افزودن', false);
          break;
        case 'apply-batch-replace':
          showConfirm('جایگزینی برنامه روزهای هفته آینده', 'تسک‌های موجود در همان روزها موقتاً جایگزین می‌شوند و امکان بازگردانی (Undo) وجود دارد. ادامه می‌دهی؟', function () {
            controller.applyPlanBatch(id, { userApproved: true, replaceExisting: true });
          }, 'جایگزینی با تأیید', true);
          break;
        case 'undo-batch':
          showConfirm('بازگردانی برنامه', 'تغییرات اعمال‌شده این بسته برنامه بازگردانی شوند؟', function () {
            controller.undoPlanBatch(id, true);
          }, 'بازگردانی', true);
          break;
        case 'open-history': controller.setHistoryDrawerOpen(true); break;
        case 'close-history': controller.setHistoryDrawerOpen(false); break;
        case 'new-conv': controller.createConversation(); break;
        case 'select-conv': controller.selectConversation(id); break;
        case 'start-rename':
          var cItem = controller.state.conversations.find(function (c) { return c.id === id; });
          controller.state.renameConvId = id;
          controller.state.renameTitleDraft = cItem ? cItem.title : '';
          paintInPlace();
          break;
        case 'save-rename':
          var rInput = document.getElementById('saiRenameInput');
          controller.renameConversation(id, rInput ? rInput.value : '');
          break;
        case 'cancel-rename':
          controller.state.renameConvId = '';
          paintInPlace();
          break;
        case 'delete-conv':
          showConfirm('حذف گفتگو', 'آیا مطمئن هستی این گفتگو حذف شود؟ حافظه‌های ذخیره‌شده دست‌نخورده باقی می‌مانند.', function () {
            controller.deleteConversation(id);
          }, 'حذف گفتگو', true);
          break;
        case 'starter-prompt':
          var sp = STARTER_PROMPTS.find(function (x) { return x.id === id; });
          if (sp) {
            var ci = document.getElementById('saiComposerInput');
            if (ci) ci.value = sp.prompt;
            controller.setDraftText(sp.prompt);
            controller.sendMessage(sp.prompt);
          }
          break;
        case 'send-msg':
          var composer = document.getElementById('saiComposerInput');
          controller.sendMessage(composer ? composer.value : controller.state.draftText);
          break;
        case 'stop-stream': controller.cancelStream('user'); break;
        case 'retry-msg': controller.retryMessage(id); break;
        case 'retry-last':
          var lastBad = controller.state.messages.slice().reverse().find(function (m) {
            return m.role === 'assistant' && m.metadata && (m.metadata.status === 'failed' || m.metadata.status === 'interrupted');
          });
          if (lastBad) controller.retryMessage(lastBad.id);
          break;
        case 'copy-msg':
          var msg = controller.state.messages.find(function (m) { return m.id === id; });
          if (msg && msg.content) {
            copyTextToClipboard(msg.content).then(function (ok) {
              hostDeps.toast(ok ? 'پاسخ کپی شد' : 'کپی انجام نشد', ok ? 'ok' : 'warn');
            });
          }
          break;
        case 'copy-code':
          var block = target.closest ? target.closest('.sai-code-block') : null;
          var rawTa = block ? block.querySelector('[data-sai-code-raw]') : null;
          if (rawTa) {
            copyTextToClipboard(rawTa.value).then(function (ok) {
              hostDeps.toast(ok ? 'کد کپی شد' : 'کپی انجام نشد', ok ? 'ok' : 'warn');
            });
          }
          break;
        case 'add-preset': controller.openProviderForm(id); break;
        case 'edit-provider': controller.openProviderForm(id); break;
        case 'close-provider-form': controller.closeProviderForm(); break;
        case 'save-provider-form':
          var pfData = readProviderFormFromDom();
          controller.saveProviderForm(pfData.patch, pfData.rawKey);
          break;
        case 'activate-provider': controller.setActiveProvider(id); break;
        case 'test-provider': controller.testProviderConnection(id); break;
        case 'discover-models': {
          var discForm = readProviderFormFromDom();
          controller.discoverModelsFor(id, discForm.patch, discForm.rawKey);
          break;
        }
        case 'pick-discovered-model':
          var mInput = document.getElementById('saiPfModel');
          if (mInput) mInput.value = id;
          if (controller.state.providerForm) controller.state.providerForm.model = id;
          paintInPlace();
          break;
        case 'remove-provider-key':
          showConfirm('حذف کلید API', 'کلید API ذخیره‌شده برای این سرویس‌دهنده حذف شود؟', function () {
            controller.removeProviderKey(id);
          }, 'حذف کلید', true);
          break;
        case 'delete-provider':
          showConfirm('حذف سرویس‌دهنده', 'این سرویس‌دهنده و کلید API مربوط به آن حذف شود؟', function () {
            controller.removeProviderConfig(id);
          }, 'حذف', true);
          break;
        case 'add-memory': controller.openMemoryForm(''); break;
        case 'edit-memory': controller.openMemoryForm(id); break;
        case 'close-memory-form': controller.closeMemoryForm(); break;
        case 'save-memory-form':
          controller.saveMemoryForm(readMemoryFormFromDom());
          break;
        case 'toggle-memory-item': controller.toggleMemoryItemActive(id); break;
        case 'delete-memory':
          showConfirm('حذف مورد حافظه', 'آیا این مورد از حافظه دستیار حذف شود؟', function () {
            controller.deleteMemoryItem(id);
          }, 'حذف', true);
          break;
        case 'clear-all-memories':
          showConfirm('پاک کردن تمام حافظه‌ها', 'همه موارد ذخیره‌شده در حافظه دستیار حذف می‌شوند. تاریخچه گفتگوها حفظ خواهد شد.', function () {
            controller.clearAllMemories();
          }, 'پاک کردن همه', true);
          break;
      }
    });

    document.addEventListener('input', function (ev) {
      if (!controller || !ev.target) return;
      if (ev.target.id === 'saiComposerInput') {
        controller.setDraftText(ev.target.value);
        ev.target.style.height = 'auto';
        ev.target.style.height = Math.min(120, Math.max(42, ev.target.scrollHeight)) + 'px';
      } else if (ev.target.id === 'saiSearchInput') {
        controller.setSearchQuery(ev.target.value);
      } else if (ev.target.id === 'saiRenameInput') {
        controller.state.renameTitleDraft = ev.target.value;
      }
    });

    document.addEventListener('change', function (ev) {
      if (!controller || !ev.target) return;
      if (ev.target.id === 'saiIncludeContextChk') {
        controller.setIncludeContext(ev.target.checked);
      } else if (ev.target.id === 'saiMemoryGlobalChk') {
        controller.setMemoryEnabled(ev.target.checked);
      } else if (ev.target.id === 'saiMemoryFilter') {
        controller.setMemoryFilter(ev.target.value);
      } else if (ev.target.id === 'saiPfPreset') {
        controller.changeProviderPreset(ev.target.value);
      } else if (ev.target.id === 'saiOfflineBackend') {
        controller.setOfflineBackend(ev.target.value);
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (!controller || !ev.target) return;
      if (ev.target.id === 'saiComposerInput' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        if (!controller.state.streaming) {
          controller.sendMessage(ev.target.value);
        }
      } else if (ev.target.id === 'saiRenameInput' && ev.key === 'Enter') {
        ev.preventDefault();
        var rid = ev.target.getAttribute('data-sai-rename-id');
        if (rid) controller.renameConversation(rid, ev.target.value);
      }
    });
  }

  function init(deps) {
    if (deps && deps.reset === true) {
      controller = null;
    }
    hostDeps = Object.assign({}, hostDeps, deps || {});
    ensureStylesInjected();
    if (!controller) {
      controller = createAiUiController({
        aiCore: global.SMART_AI || null,
        providers: global.SMART_AI_PROVIDERS || null,
        intelligence: global.SMART_AI_INTELLIGENCE || null,
        getIntelligenceInput: hostDeps.getIntelligenceInput || null,
        onChange: paintInPlace,
        onStreamDelta: function (fullText) { updateStreamingBubbleInPlace(fullText); },
        onToast: function (msg, type) {
          if (hostDeps && typeof hostDeps.toast === 'function') hostDeps.toast(msg, type || '');
        },
        onOpenNextWeek: function (offset) {
          var off = Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 1;
          if (hostDeps && typeof hostDeps.openScheduledWeek === 'function') {
            hostDeps.openScheduledWeek(off);
          } else if (global.SMART_AI && global.SMART_AI.host && typeof global.SMART_AI.host.openScheduledWeek === 'function') {
            global.SMART_AI.host.openScheduledWeek(off);
          } else if (global.APP && typeof global.APP.goTab === 'function') {
            global.APP.goTab('plan');
          }
        }
      });
    }
    bindGlobalListeners();
    if (global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.init === 'function') {
      global.SMART_AI_LEARNING.init({
        toast: hostDeps.toast,
        confirmBox: hostDeps.confirmBox,
        readCategories: hostDeps.readCategories,
        readExistingCardFronts: hostDeps.readExistingCardFronts,
        readCards: hostDeps.readCards,
        readExams: hostDeps.readExams,
        readRecentMistakes: hostDeps.readRecentMistakes,
        saveApprovedFlashcards: hostDeps.saveApprovedFlashcards,
        updateHostCardStatus: hostDeps.updateHostCardStatus,
        saveCompletedQuizToExamHistory: hostDeps.saveCompletedQuizToExamHistory,
        getStudySummarySnippet: hostDeps.getStudySummarySnippet,
        onTick: updateQuizTimerInPlace,
        onChange: paintInPlace
      });
    }
    controller.init();
    return controller;
  }

  function onEnter() {
    if (!controller) init(hostDeps);
    else {
      controller.refreshProviders().then(paintInPlace);
      controller.refreshConversations().then(paintInPlace);
    }
  }

  function handleBack() {
    if (!controller) return false;
    if (controller.state.historyDrawerOpen) {
      controller.setHistoryDrawerOpen(false);
      return true;
    }
    if (controller.state.providerForm) {
      controller.closeProviderForm();
      return true;
    }
    if (controller.state.memoryForm) {
      controller.closeMemoryForm();
      return true;
    }
    if (controller.state.subView === 'learning' && global.SMART_AI_LEARNING && typeof global.SMART_AI_LEARNING.handleBack === 'function' && global.SMART_AI_LEARNING.handleBack()) {
      return true;
    }
    if (controller.state.subView !== 'chat') {
      controller.setSubView('chat');
      return true;
    }
    return false;
  }

  var api = {
    version: '3.0.0-ai-ui',
    MEMORY_CATEGORY_LABELS: MEMORY_CATEGORY_LABELS,
    STARTER_PROMPTS: STARTER_PROMPTS,
    PREF_KEYS: {
      MEMORY_ENABLED: PREF_MEMORY_ENABLED,
      INCLUDE_CONTEXT: PREF_INCLUDE_CONTEXT,
      ACTIVE_CONV_ID: PREF_ACTIVE_CONV_ID,
      INTRO_DISMISSED: PREF_INTRO_DISMISSED
    },
    AI_UI_CSS: AI_UI_CSS,
    escapeHtml: escapeHtml,
    sanitizeSafeUrl: sanitizeSafeUrl,
    renderSafeMarkdown: renderSafeMarkdown,
    mapErrorPresentation: mapErrorPresentation,
    formatClockOrDate: formatClockOrDate,
    deriveConversationTitle: deriveConversationTitle,
    createAiUiController: createAiUiController,
    init: init,
    render: function () { return renderHtml(); },
    onEnter: onEnter,
    onAppHidden: function () { if (controller) controller.onAppHidden(); },
    onAppResume: function () { if (controller) controller.onAppResume(); },
    handleBack: handleBack,
    getController: function () { return controller; }
  };

  global.SMART_AI_UI = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
