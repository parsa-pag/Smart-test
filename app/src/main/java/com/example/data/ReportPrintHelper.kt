package com.example.data

import android.content.Context
import android.print.PrintAttributes
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import com.example.model.ExamReportSummary
import com.example.model.ExamUiState
import com.example.model.QuestionStatus
import com.example.model.TimerMode
import com.example.util.PersianUtils
import java.util.Locale

object ReportPrintHelper {
  private var activePrintWebView: WebView? = null

  fun printReport(context: Context, state: ExamUiState, summary: ExamReportSummary) {
    val html = buildPrintableHtml(state, summary)
    val webView = WebView(context)
    activePrintWebView = webView

    webView.webViewClient =
      object : WebViewClient() {
        override fun onPageFinished(view: WebView?, url: String?) {
          val pm = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: return
          val jobName = "کارنامه - ${state.displayTitle()}"
          val adapter = webView.createPrintDocumentAdapter(jobName)
          pm.print(
            jobName,
            adapter,
            PrintAttributes.Builder()
              .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
              .build(),
          )
        }
      }
    webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
  }

  private fun buildPrintableHtml(state: ExamUiState, summary: ExamReportSummary): String {
    val titleEscaped = escapeHtml(state.displayTitle())
    val dateText = escapeHtml(state.completedAt.ifEmpty { PersianUtils.getCurrentJalaliDateString() })
    val timeText =
      if (state.timerMode != TimerMode.NONE && state.elapsedSeconds > 0) {
        "زمان سپری‌شده: ${PersianUtils.formatTimeMMSS(state.elapsedSeconds)}"
      } else {
        "زمان: بدون محدودیت"
      }
    val negLabel =
      if (state.negativeMarking) "نمره منفی: فعال (۳ غلط = ۱ صحیح)" else "نمره منفی: غیرفعال"

    val primaryStr = PersianUtils.formatPercentPersian(summary.primaryPercent)
    val negStr = PersianUtils.formatPercentPersian(summary.negPercent)
    val rawStr = PersianUtils.formatPercentPersian(summary.rawPercent)

    val strokeColor =
      when {
        summary.primaryPercent >= 75 -> "#16a34a"
        summary.primaryPercent >= 50 -> "#2563eb"
        summary.primaryPercent >= 25 -> "#d97706"
        else -> "#dc2626"
      }

    val verdict =
      when {
        summary.primaryPercent >= 75 -> "درخشان و عالی"
        summary.primaryPercent >= 50 -> "عملکرد خوب"
        summary.primaryPercent >= 25 -> "نیازمند مرور"
        else -> "نیاز به تمرین بیشتر"
      }

    val denom = summary.validTotal.coerceAtLeast(1).toDouble()
    val pctCorrect = String.format(Locale.US, "%.2f", (summary.correct / denom) * 100.0)
    val pctWrong = String.format(Locale.US, "%.2f", (summary.wrong / denom) * 100.0)
    val pctBlank = String.format(Locale.US, "%.2f", (summary.blank / denom) * 100.0)

    val circ = 2.0 * Math.PI * 66.0
    val clamped = summary.primaryPercent.coerceIn(0.0, 100.0)
    val offset = String.format(Locale.US, "%.2f", circ - (clamped / 100.0) * circ)
    val circStr = String.format(Locale.US, "%.2f", circ)

    val cardsHtml = StringBuilder()
    for (item in summary.items) {
      val (bg, border, badgeHtml) =
        when (item.status) {
          QuestionStatus.CORRECT ->
            Triple("#f0fdf4", "#86efac", "<span class='b ok'>صحیح ✓</span>")
          QuestionStatus.WRONG ->
            Triple("#fef2f2", "#fca5a5", "<span class='b err'>غلط ✗</span>")
          QuestionStatus.BLANK ->
            Triple("#f8fafc", "#cbd5e1", "<span class='b blk'>نزده —</span>")
          QuestionStatus.DELETED ->
            Triple("#fffbeb", "#fcd34d", "<span class='b del'>حذفی</span>")
        }

      val userText =
        if (item.userAnswer != null) "گزینه ${PersianUtils.toPersianDigits(item.userAnswer)}"
        else "نزده"
      val keyText =
        if (item.keyAnswer != null && item.keyAnswer != 0)
          "گزینه ${PersianUtils.toPersianDigits(item.keyAnswer)}"
        else "حذفی"
      val star = if (item.isFlagged) " ★" else ""

      val bubbles = StringBuilder()
      for (opt in 1..4) {
        val isKey = item.keyAnswer == opt
        val isUser = item.userAnswer == opt
        val cls =
          when {
            isKey && isUser -> "opt ok"
            isKey -> "opt key"
            isUser && item.status == QuestionStatus.WRONG -> "opt err"
            else -> "opt"
          }
        bubbles.append("<span class='$cls'>${PersianUtils.toPersianDigits(opt)}</span>")
      }

      cardsHtml.append(
        """
        <div class='qcard' style='background:$bg;border-color:$border;'>
          <div class='qhead'>
            <strong>سوال ${PersianUtils.toPersianDigits(item.displayNumber)}$star</strong>
            $badgeHtml
          </div>
          <div class='qmeta'>
            <span>شما: <b>$userText</b></span>
            <span>کلید: <b style='color:#15803d;'>$keyText</b></span>
          </div>
          <div class='qopts'>$bubbles</div>
        </div>
        """
          .trimIndent()
      )
    }

    return """
      <!DOCTYPE html>
      <html lang="fa" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <style>
          @page { size: A4 portrait; margin: 12mm; }
          * { box-sizing: border-box; }
          body {
            font-family: Tahoma, Arial, sans-serif;
            background: #ffffff;
            color: #0f172a;
            margin: 0;
            padding: 0;
            font-size: 12px;
          }
          .header {
            border: 1px solid #cbd5e1;
            border-radius: 14px;
            padding: 14px 16px;
            margin-bottom: 14px;
          }
          .badge-top {
            display: inline-block;
            background: #1e293b;
            color: #ffffff;
            padding: 3px 10px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: bold;
            margin-bottom: 6px;
          }
          h1 { margin: 0 0 8px 0; font-size: 18px; }
          .pills { display: flex; flex-wrap: wrap; gap: 8px; color: #334155; font-size: 11px; }
          .pill { background: #f1f5f9; padding: 4px 10px; border-radius: 8px; }
          .summary {
            display: flex;
            gap: 14px;
            align-items: center;
            border: 1px solid #cbd5e1;
            border-radius: 14px;
            padding: 14px;
            margin-bottom: 14px;
          }
          .gauge-box { width: 170px; text-align: center; flex-shrink: 0; }
          .gauge-val { font-size: 20px; font-weight: bold; margin-top: 4px; }
          .verdict { font-size: 11px; font-weight: bold; color: $strokeColor; }
          .metrics { flex: 1; }
          .mgrid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
          .mcard { border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px; text-align: center; background: #f8fafc; }
          .mnum { font-size: 18px; font-weight: bold; margin-top: 2px; }
          .bar { height: 10px; border-radius: 999px; overflow: hidden; display: flex; background: #e2e8f0; margin-top: 6px; }
          .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
          .qcard { border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px; break-inside: avoid; page-break-inside: avoid; }
          .qhead { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
          .qmeta { display: flex; justify-content: space-between; font-size: 10.5px; color: #334155; margin-bottom: 6px; }
          .qopts { display: flex; gap: 4px; justify-content: flex-end; }
          .opt {
            width: 20px; height: 20px; border-radius: 50%; border: 1px solid #cbd5e1;
            display: inline-flex; align-items: center; justify-content: center; font-size: 10px; font-weight: bold;
          }
          .opt.ok { background: #16a34a; color: #fff; border-color: #16a34a; }
          .opt.key { background: #dcfce7; color: #15803d; border-color: #16a34a; }
          .opt.err { background: #dc2626; color: #fff; border-color: #dc2626; }
          .b { padding: 2px 6px; border-radius: 6px; font-size: 10px; font-weight: bold; }
          .b.ok { background: #dcfce7; color: #15803d; }
          .b.err { background: #fee2e2; color: #b91c1c; }
          .b.blk { background: #e2e8f0; color: #475569; }
          .b.del { background: #fef3c7; color: #b45309; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="badge-top">کارنامه تحلیلی آزمون — برگه تست هوشمند</div>
          <h1>$titleEscaped</h1>
          <div class="pills">
            <span class="pill">تاریخ: $dateText</span>
            <span class="pill">$timeText</span>
            <span class="pill">$negLabel</span>
          </div>
        </div>
        <div class="summary">
          <div class="gauge-box">
            <svg width="150" height="150" viewBox="0 0 160 160" style="transform: rotate(-90deg);">
              <circle cx="80" cy="80" r="66" fill="none" stroke="#e2e8f0" stroke-width="12" />
              <circle cx="80" cy="80" r="66" fill="none" stroke="$strokeColor" stroke-width="12"
                      stroke-linecap="round" stroke-dasharray="$circStr" stroke-dashoffset="$offset" />
            </svg>
            <div class="gauge-val" dir="ltr">$primaryStr</div>
            <div class="verdict">$verdict</div>
          </div>
          <div class="metrics">
            <div class="mgrid">
              <div class="mcard"><div>کل سوالات</div><div class="mnum">${PersianUtils.toPersianDigits(summary.totalQuestions)}</div></div>
              <div class="mcard" style="background:#f0fdf4;border-color:#86efac;"><div style="color:#15803d;">صحیح</div><div class="mnum" style="color:#15803d;">${PersianUtils.toPersianDigits(summary.correct)}</div></div>
              <div class="mcard" style="background:#fef2f2;border-color:#fca5a5;"><div style="color:#b91c1c;">غلط</div><div class="mnum" style="color:#b91c1c;">${PersianUtils.toPersianDigits(summary.wrong)}</div></div>
              <div class="mcard"><div>نزده</div><div class="mnum">${PersianUtils.toPersianDigits(summary.blank)}</div></div>
            </div>
            <div style="display:flex;gap:12px;margin-bottom:8px;">
              <div class="pill">درصد با نمره منفی: <strong dir="ltr">$negStr</strong></div>
              <div class="pill">درصد خام: <strong dir="ltr">$rawStr</strong></div>
            </div>
            <div class="bar">
              <div style="width:${pctCorrect}%;background:#16a34a;"></div>
              <div style="width:${pctWrong}%;background:#dc2626;"></div>
              <div style="width:${pctBlank}%;background:#94a3b8;"></div>
            </div>
          </div>
        </div>
        <div class="grid">
          $cardsHtml
        </div>
      </body>
      </html>
    """.trimIndent()
  }

  private fun escapeHtml(text: String): String {
    return text
      .replace("&", "&amp;")
      .replace("<", "&lt;")
      .replace(">", "&gt;")
      .replace("\"", "&quot;")
  }
}
