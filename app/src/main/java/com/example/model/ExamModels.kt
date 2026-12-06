package com.example.model

import androidx.compose.ui.graphics.Color
import com.example.util.PersianUtils

enum class AppThemeId(
  val storageKey: String,
  val displayName: String,
  val swatchPrimary: Color,
  val swatchSecondary: Color,
  val isDark: Boolean,
) {
  SPATIAL("spatial", "شیشه‌ای فضایی", Color(0xFF5A5856), Color(0xFFFFFFFF), true),
  LAVENDER("lavender", "یاسی روشن", Color(0xFFF2F3F8), Color(0xFF242038), false),
  MIDNIGHT("midnight", "آبی کهکشانی", Color(0xFF0B1021), Color(0xFF2952FF), true),
  TWILIGHT("twilight", "گرگ‌ومیش و هلو", Color(0xFF2D3250), Color(0xFFF9B17A), true);

  companion object {
    fun fromKey(key: String?): AppThemeId =
      entries.firstOrNull { it.storageKey == key } ?: SPATIAL
  }
}

enum class ExamStage(val stepNumber: Int, val shortLabel: String, val fullLabel: String) {
  SETUP(1, "۱. تنظیمات", "تنظیمات اولیه آزمون"),
  EXAM(2, "۲. پاسخ‌برگ", "پاسخ‌برگ هوشمند"),
  KEY(3, "۳. کلید آزمون", "ورود کلید آزمون"),
  REPORT(4, "۴. کارنامه", "کارنامه تحلیلی");

  companion object {
    fun fromName(name: String?): ExamStage =
      entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: SETUP
  }
}

enum class TimerMode(val key: String, val label: String) {
  NONE("none", "بدون زمان‌سنج"),
  STOPWATCH("stopwatch", "کرنومتر (صعودی)"),
  COUNTDOWN("countdown", "زمان معکوس");

  companion object {
    fun fromKey(key: String?): TimerMode =
      entries.firstOrNull { it.key == key } ?: NONE
  }
}

enum class ExamFilter(val label: String) {
  ALL("همه"),
  BLANK("نزده‌ها"),
  FLAGGED("نشان‌دارها"),
}

enum class ReportFilter(val labelPrefix: String) {
  ALL("همه سوالات"),
  WRONG("فقط غلط‌ها"),
  BLANK("فقط نزده‌ها"),
  CORRECT("فقط صحیح‌ها"),
}

enum class QuestionStatus {
  CORRECT,
  WRONG,
  BLANK,
  DELETED,
}

data class QuestionReviewItem(
  val questionIndex: Int,
  val displayNumber: Int,
  val userAnswer: Int?, // 1..4 or null
  val keyAnswer: Int?, // 1..4, 0 for deleted, or null
  val status: QuestionStatus,
  val isFlagged: Boolean,
)

data class ExamReportSummary(
  val totalQuestions: Int,
  val correct: Int,
  val wrong: Int,
  val blank: Int,
  val deletedCount: Int,
  val validTotal: Int,
  val rawPercent: Double,
  val negPercent: Double,
  val primaryPercent: Double,
  val items: List<QuestionReviewItem>,
)

enum class ToastType {
  INFO,
  SUCCESS,
  WARNING,
  ERROR,
}

data class ToastMessage(
  val id: Long,
  val message: String,
  val type: ToastType = ToastType.INFO,
)

data class ConfirmDialogState(
  val title: String,
  val message: String,
  val onConfirm: () -> Unit,
)

/**
 * Complete application state for Smart Test Sheet.
 * In answerKey map: 1..4 = valid option, 0 = deleted question.
 */
data class ExamUiState(
  val theme: AppThemeId = AppThemeId.SPATIAL,
  val stage: ExamStage = ExamStage.SETUP,
  val examTitle: String = "",
  val questionCount: Int = 30,
  val startNumber: Int = 1,
  val timerMode: TimerMode = TimerMode.NONE,
  val countdownMinutes: Int = 45,
  val elapsedSeconds: Int = 0,
  val remainingSeconds: Int = 45 * 60,
  val timerPaused: Boolean = false,
  val userAnswers: Map<Int, Int> = emptyMap(),
  val flaggedQuestions: Set<Int> = emptySet(),
  val answerKey: Map<Int, Int> = emptyMap(),
  val negativeMarking: Boolean = true,
  val activeQuestion: Int = 1,
  val examFilter: ExamFilter = ExamFilter.ALL,
  val reportFilter: ReportFilter = ReportFilter.ALL,
  val completedAt: String = "",
  val bulkKeyText: String = "",
) {
  fun questionLabel(qIndex: Int): String =
    PersianUtils.toPersianDigits(startNumber + qIndex - 1)

  fun displayTitle(): String {
    val rangeSuffix =
      if (startNumber != 1) {
        " (تست ${questionLabel(1)} تا ${questionLabel(questionCount)})"
      } else {
        ""
      }
    val base =
      examTitle.trim().ifEmpty {
        "آزمون ${PersianUtils.toPersianDigits(questionCount)} سوالی"
      }
    return base + rangeSuffix
  }

  fun hasProgress(): Boolean =
    elapsedSeconds > 0 || userAnswers.isNotEmpty() || answerKey.isNotEmpty()

  fun computeReport(): ExamReportSummary {
    var correct = 0
    var wrong = 0
    var blank = 0
    var deletedCount = 0
    val items = ArrayList<QuestionReviewItem>(questionCount)

    for (q in 1..questionCount) {
      val userAns = userAnswers[q]
      val keyAns = answerKey[q]
      val flagged = flaggedQuestions.contains(q)

      val status =
        when {
          keyAns == null || keyAns == 0 -> {
            deletedCount++
            QuestionStatus.DELETED
          }
          userAns == null -> {
            blank++
            QuestionStatus.BLANK
          }
          userAns == keyAns -> {
            correct++
            QuestionStatus.CORRECT
          }
          else -> {
            wrong++
            QuestionStatus.WRONG
          }
        }

      items.add(
        QuestionReviewItem(
          questionIndex = q,
          displayNumber = startNumber + q - 1,
          userAnswer = userAns,
          keyAnswer = keyAns,
          status = status,
          isFlagged = flagged,
        )
      )
    }

    val validTotal = (questionCount - deletedCount).coerceAtLeast(0)
    val rawPercent = if (validTotal > 0) (correct.toDouble() / validTotal) * 100.0 else 0.0
    val negPercent =
      if (validTotal > 0) {
        (((correct * 3) - wrong).toDouble() / (validTotal * 3.0)) * 100.0
      } else {
        0.0
      }
    val primaryPercent = if (negativeMarking) negPercent else rawPercent

    return ExamReportSummary(
      totalQuestions = questionCount,
      correct = correct,
      wrong = wrong,
      blank = blank,
      deletedCount = deletedCount,
      validTotal = validTotal,
      rawPercent = rawPercent,
      negPercent = negPercent,
      primaryPercent = primaryPercent,
      items = items,
    )
  }
}
