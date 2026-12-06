package com.example.ui.components

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Print
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.example.data.ReportPrintHelper
import com.example.model.ExamReportSummary
import com.example.model.ExamUiState
import com.example.model.QuestionReviewItem
import com.example.model.QuestionStatus
import com.example.model.ReportFilter
import com.example.model.TimerMode
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ReportStageScreen(
  state: ExamUiState,
  onSetReportFilter: (ReportFilter) -> Unit,
  onEditKey: () -> Unit,
  onRetakeExam: () -> Unit,
  onStartNewExam: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  val context = LocalContext.current
  val summary = remember(state) { state.computeReport() }

  val filteredItems =
    remember(summary.items, state.reportFilter) {
      when (state.reportFilter) {
        ReportFilter.ALL -> summary.items
        ReportFilter.WRONG -> summary.items.filter { it.status == QuestionStatus.WRONG }
        ReportFilter.BLANK -> summary.items.filter { it.status == QuestionStatus.BLANK }
        ReportFilter.CORRECT -> summary.items.filter { it.status == QuestionStatus.CORRECT }
      }
    }

  LazyVerticalGrid(
    columns = GridCells.Adaptive(minSize = 270.dp),
    contentPadding =
      PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 36.dp),
    horizontalArrangement = Arrangement.spacedBy(10.dp),
    verticalArrangement = Arrangement.spacedBy(10.dp),
    modifier = modifier.fillMaxSize().navigationBarsPadding(),
  ) {
    // Summary & Gauge Header Card
    item(span = { GridItemSpan(maxLineSpan) }) {
      SmartGlassCard(cornerRadius = 26.dp, modifier = Modifier.fillMaxWidth()) {
        Column(
          modifier = Modifier.padding(18.dp),
          verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
          // Top Official Header
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Surface(shape = CircleShape, color = palette.accentBg) {
              Text(
                text = "کارنامه تحلیلی آزمون",
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.ExtraBold),
                color = palette.accentText,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
              )
            }
            Text(
              text = state.displayTitle(),
              style = MaterialTheme.typography.headlineSmall,
              color = palette.textPrimary,
            )
            FlowRow(
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              InfoPill("تاریخ: ${state.completedAt.ifEmpty { "امروز" }}")
              val timeStr =
                if (state.timerMode != TimerMode.NONE && state.elapsedSeconds > 0) {
                  "زمان سپری‌شده: ${PersianUtils.formatTimeMMSS(state.elapsedSeconds)}"
                } else {
                  "زمان: بدون محدودیت"
                }
              InfoPill(timeStr)
              InfoPill(
                if (state.negativeMarking) "نمره منفی: فعال (۳ غلط = ۱ صحیح)"
                else "نمره منفی: غیرفعال"
              )
            }
          }

          HorizontalDivider(color = palette.borderSubtle)

          // Responsive Gauge + Metrics
          BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
            val isWide = maxWidth >= 680.dp
            if (isWide) {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ReportGaugePanel(
                  state = state,
                  summary = summary,
                  modifier = Modifier.weight(0.42f),
                )
                ReportMetricsPanel(
                  summary = summary,
                  onPrint = { ReportPrintHelper.printReport(context, state, summary) },
                  onRetake = onRetakeExam,
                  onEditKey = onEditKey,
                  onNewExam = onStartNewExam,
                  modifier = Modifier.weight(0.58f),
                )
              }
            } else {
              Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(16.dp),
              ) {
                ReportGaugePanel(
                  state = state,
                  summary = summary,
                  modifier = Modifier.fillMaxWidth(),
                )
                ReportMetricsPanel(
                  summary = summary,
                  onPrint = { ReportPrintHelper.printReport(context, state, summary) },
                  onRetake = onRetakeExam,
                  onEditKey = onEditKey,
                  onNewExam = onStartNewExam,
                  modifier = Modifier.fillMaxWidth(),
                )
              }
            }
          }
        }
      }
    }

    // Question Review Header + Filter Tabs
    item(span = { GridItemSpan(maxLineSpan) }) {
      SmartGlassCard(
        cornerRadius = 22.dp,
        modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
      ) {
        Column(
          modifier = Modifier.padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = "تحلیل و بررسی تک‌به‌تک سوالات",
              style = MaterialTheme.typography.titleMedium,
              color = palette.textPrimary,
            )
            Text(
              text = "مقایسه گزینه انتخابی شما با کلید صحیح آزمون",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
            )
          }

          Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surfaceInput,
            border = BorderStroke(1.dp, palette.borderSubtle),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(4.dp),
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              val counts =
                mapOf(
                  ReportFilter.ALL to summary.items.size,
                  ReportFilter.WRONG to summary.wrong,
                  ReportFilter.BLANK to summary.blank,
                  ReportFilter.CORRECT to summary.correct,
                )
              ReportFilter.entries.forEach { filter ->
                val selected = state.reportFilter == filter
                Surface(
                  onClick = { onSetReportFilter(filter) },
                  shape = RoundedCornerShape(12.dp),
                  color = if (selected) palette.accentBg else Color.Transparent,
                  modifier = Modifier.height(36.dp).testTag("report_filter_${filter.name.lowercase()}"),
                ) {
                  Box(
                    modifier = Modifier.padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(
                      text =
                        "${filter.labelPrefix} (${PersianUtils.toPersianDigits(counts[filter] ?: 0)})",
                      style = MaterialTheme.typography.labelMedium,
                      color = if (selected) palette.accentText else palette.textSecondary,
                    )
                  }
                }
              }
            }
          }

          if (filteredItems.isEmpty()) {
            Box(
              modifier = Modifier.fillMaxWidth().padding(vertical = 20.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = "موردی در این دسته‌بندی وجود ندارد.",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textSecondary,
              )
            }
          }
        }
      }
    }

    // Question Review Cards
    items(items = filteredItems, key = { it.questionIndex }) { item ->
      ReviewItemCard(item = item)
    }
  }
}

@Composable
private fun InfoPill(text: String) {
  val palette = LocalSmartSheetColors.current
  Surface(
    shape = RoundedCornerShape(10.dp),
    color = palette.surfaceBubble,
  ) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelMedium,
      color = palette.textSecondary,
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
    )
  }
}

@Composable
private fun ReportGaugePanel(
  state: ExamUiState,
  summary: ExamReportSummary,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  var startAnim by remember { mutableStateOf(false) }
  LaunchedEffect(summary.primaryPercent) { startAnim = true }

  val targetFraction = (summary.primaryPercent / 100.0).toFloat().coerceIn(0f, 1f)
  val animatedFraction by
    animateFloatAsState(
      targetValue = if (startAnim) targetFraction else 0f,
      animationSpec = tween(durationMillis = 900, easing = FastOutSlowInEasing),
      label = "gaugeSweep",
    )

  val (arcColor, verdict, verdictBg) =
    when {
      summary.primaryPercent >= 75 ->
        Triple(palette.successColor, "درخشان و عالی", palette.successContainer)
      summary.primaryPercent >= 50 ->
        Triple(palette.infoColor, "عملکرد خوب", palette.infoContainer)
      summary.primaryPercent >= 25 ->
        Triple(palette.warningColor, "نیازمند مرور", palette.warningContainer)
      else ->
        Triple(palette.errorColor, "نیاز به تمرین بیشتر", palette.errorContainer)
    }

  SmartGlassCard(cornerRadius = 22.dp, elevated = true, modifier = modifier) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(16.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      Box(
        modifier = Modifier.size(190.dp),
        contentAlignment = Alignment.Center,
      ) {
        Canvas(modifier = Modifier.fillMaxSize().padding(10.dp)) {
          val stroke = Stroke(width = 14.dp.toPx(), cap = StrokeCap.Round)
          drawArc(
            color = palette.ringTrack,
            startAngle = -90f,
            sweepAngle = 360f,
            useCenter = false,
            style = stroke,
          )
          drawArc(
            color = arcColor,
            startAngle = -90f,
            sweepAngle = animatedFraction * 360f,
            useCenter = false,
            style = stroke,
          )
        }
        Column(
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text =
              if (state.negativeMarking) "درصد کل (با نمره منفی)"
              else "درصد کل (بدون نمره منفی)",
            style = MaterialTheme.typography.labelSmall,
            color = palette.textMuted,
            textAlign = TextAlign.Center,
          )
          CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
            Text(
              text = PersianUtils.formatPercentPersian(summary.primaryPercent),
              style = MaterialTheme.typography.displaySmall,
              color = palette.textPrimary,
              modifier = Modifier.testTag("report_primary_percent"),
            )
          }
          Surface(shape = CircleShape, color = verdictBg) {
            Text(
              text = verdict,
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.ExtraBold),
              color = arcColor,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
          }
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        PercentComparisonCard(
          label = "درصد با نمره منفی",
          percent = summary.negPercent,
          modifier = Modifier.weight(1f),
        )
        PercentComparisonCard(
          label = "درصد خام (بدون منفی)",
          percent = summary.rawPercent,
          modifier = Modifier.weight(1f),
        )
      }
    }
  }
}

@Composable
private fun PercentComparisonCard(label: String, percent: Double, modifier: Modifier = Modifier) {
  val palette = LocalSmartSheetColors.current
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = palette.surfaceCard,
    border = BorderStroke(1.dp, palette.borderSubtle),
    modifier = modifier,
  ) {
    Column(
      modifier = Modifier.padding(10.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelSmall,
        color = palette.textMuted,
        textAlign = TextAlign.Center,
      )
      CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Text(
          text = PersianUtils.formatPercentPersian(percent),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Black),
          color = palette.textPrimary,
        )
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReportMetricsPanel(
  summary: ExamReportSummary,
  onPrint: () -> Unit,
  onRetake: () -> Unit,
  onEditKey: () -> Unit,
  onNewExam: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(14.dp)) {
    // 4 Metric Cards
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      MetricCard(
        title = "کل سوالات",
        count = summary.totalQuestions,
        sub =
          if (summary.deletedCount > 0) "${PersianUtils.toPersianDigits(summary.deletedCount)} حذفی"
          else "تست",
        bg = palette.surfaceBubble,
        border = palette.borderSubtle,
        accent = palette.textPrimary,
        modifier = Modifier.weight(1f),
      )
      MetricCard(
        title = "صحیح",
        count = summary.correct,
        sub = "✓ درست",
        bg = palette.successContainer,
        border = palette.successBorder,
        accent = palette.successColor,
        modifier = Modifier.weight(1f),
      )
      MetricCard(
        title = "غلط",
        count = summary.wrong,
        sub = "✗ نادرست",
        bg = palette.errorContainer,
        border = palette.errorBorder,
        accent = palette.errorColor,
        modifier = Modifier.weight(1f),
      )
      MetricCard(
        title = "نزده",
        count = summary.blank,
        sub = "— بی‌پاسخ",
        bg = palette.surfaceBubble,
        border = palette.borderSubtle,
        accent = palette.textSecondary,
        modifier = Modifier.weight(1f),
      )
    }

    // Horizontal Breakdown Bar
    Surface(
      shape = RoundedCornerShape(18.dp),
      color = palette.surfaceBubble,
      border = BorderStroke(1.dp, palette.borderSubtle),
      modifier = Modifier.fillMaxWidth(),
    ) {
      Column(
        modifier = Modifier.padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = "نمودار تفکیک عملکرد",
            style = MaterialTheme.typography.labelLarge,
            color = palette.textPrimary,
          )
          Text(
            text =
              "${PersianUtils.toPersianDigits(summary.correct)} صحیح • ${
                PersianUtils.toPersianDigits(summary.wrong)
              } غلط • ${PersianUtils.toPersianDigits(summary.blank)} نزده",
            style = MaterialTheme.typography.labelSmall,
            color = palette.textSecondary,
          )
        }

        val denom = summary.validTotal.coerceAtLeast(1).toFloat()
        val fCorrect = (summary.correct / denom).coerceIn(0f, 1f)
        val fWrong = (summary.wrong / denom).coerceIn(0f, 1f)
        val fBlank = (summary.blank / denom).coerceIn(0f, 1f)

        Row(
          modifier =
            Modifier
              .fillMaxWidth()
              .height(14.dp)
              .clip(CircleShape)
              .background(palette.surfaceInput),
        ) {
          if (fCorrect > 0f) {
            Box(
              modifier = Modifier.weight(fCorrect).fillMaxHeight().background(palette.successColor)
            )
          }
          if (fWrong > 0f) {
            Box(
              modifier = Modifier.weight(fWrong).fillMaxHeight().background(palette.errorColor)
            )
          }
          if (fBlank > 0f) {
            Box(
              modifier = Modifier.weight(fBlank).fillMaxHeight().background(palette.textMuted)
            )
          }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
          LegendDot("صحیح", palette.successColor)
          LegendDot("غلط", palette.errorColor)
          LegendDot("نزده", palette.textMuted)
        }
      }
    }

    // Action Buttons
    FlowRow(
      horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      SmartPrimaryButton(
        text = "چاپ / ذخیره PDF کارنامه",
        onClick = onPrint,
        leadingIcon = {
          Icon(
            imageVector = Icons.Rounded.Print,
            contentDescription = null,
            tint = palette.accentText,
            modifier = Modifier.size(18.dp),
          )
        },
        modifier = Modifier.testTag("print_report_button"),
      )
      SmartSecondaryButton(
        text = "تکرار همین آزمون",
        onClick = onRetake,
        leadingIcon = {
          Icon(
            imageVector = Icons.Rounded.Refresh,
            contentDescription = null,
            tint = palette.textPrimary,
            modifier = Modifier.size(16.dp),
          )
        },
        modifier = Modifier.testTag("retake_exam_button"),
      )
      SmartSecondaryButton(
        text = "ویرایش کلید آزمون",
        onClick = onEditKey,
        leadingIcon = {
          Icon(
            imageVector = Icons.Rounded.Edit,
            contentDescription = null,
            tint = palette.textPrimary,
            modifier = Modifier.size(16.dp),
          )
        },
        modifier = Modifier.testTag("edit_key_from_report_button"),
      )
      SmartSecondaryButton(
        text = "شروع آزمون جدید",
        isDanger = true,
        onClick = onNewExam,
        leadingIcon = {
          Icon(
            imageVector = Icons.Rounded.RestartAlt,
            contentDescription = null,
            tint = palette.errorColor,
            modifier = Modifier.size(16.dp),
          )
        },
        modifier = Modifier.testTag("new_exam_from_report_button"),
      )
    }
  }
}

@Composable
private fun MetricCard(
  title: String,
  count: Int,
  sub: String,
  bg: Color,
  border: Color,
  accent: Color,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = bg,
    border = BorderStroke(1.dp, border),
    modifier = modifier,
  ) {
    Column(
      modifier = Modifier.padding(vertical = 12.dp, horizontal = 6.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
      Text(
        text = title,
        style = MaterialTheme.typography.labelSmall,
        color = if (accent == palette.textPrimary || accent == palette.textSecondary) palette.textSecondary else accent,
        maxLines = 1,
      )
      Text(
        text = PersianUtils.toPersianDigits(count),
        style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Black),
        color = accent,
      )
      Text(
        text = sub,
        style = MaterialTheme.typography.labelSmall,
        color = palette.textMuted,
        maxLines = 1,
      )
    }
  }
}

@Composable
private fun LegendDot(label: String, color: Color) {
  val palette = LocalSmartSheetColors.current
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(5.dp),
  ) {
    Box(modifier = Modifier.size(10.dp).clip(CircleShape).background(color))
    Text(text = label, style = MaterialTheme.typography.labelSmall, color = palette.textPrimary)
  }
}

@Composable
private fun ReviewItemCard(item: QuestionReviewItem) {
  val palette = LocalSmartSheetColors.current
  val (bg, border, badgeText, badgeColor, badgeBg) =
    when (item.status) {
      QuestionStatus.CORRECT ->
        Quint(
          palette.successContainer,
          palette.successBorder,
          "صحیح ✓",
          palette.successColor,
          palette.successContainer,
        )
      QuestionStatus.WRONG ->
        Quint(
          palette.errorContainer,
          palette.errorBorder,
          "غلط ✗",
          palette.errorColor,
          palette.errorContainer,
        )
      QuestionStatus.BLANK ->
        Quint(
          palette.surfaceBubble,
          palette.borderSubtle,
          "نزده —",
          palette.textSecondary,
          palette.surfaceInput,
        )
      QuestionStatus.DELETED ->
        Quint(
          palette.warningContainer,
          palette.warningBorder,
          "حذفی",
          palette.warningColor,
          palette.warningContainer,
        )
    }

  Surface(
    shape = RoundedCornerShape(18.dp),
    color = bg,
    border = BorderStroke(1.dp, border),
    modifier = Modifier.fillMaxWidth().testTag("review_card_${item.questionIndex}"),
  ) {
    Column(
      modifier = Modifier.padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text = "سوال ${PersianUtils.toPersianDigits(item.displayNumber)}",
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
            color = palette.textPrimary,
          )
          if (item.isFlagged) {
            Icon(
              imageVector = Icons.Rounded.Star,
              contentDescription = "نشان‌دار",
              tint = palette.warningColor,
              modifier = Modifier.size(15.dp),
            )
          }
        }
        Surface(shape = RoundedCornerShape(8.dp), color = badgeBg) {
          Text(
            text = badgeText,
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.ExtraBold),
            color = badgeColor,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
          )
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        val userLabel =
          if (item.userAnswer != null) "گزینه ${PersianUtils.toPersianDigits(item.userAnswer)}"
          else "نزده"
        val keyLabel =
          if (item.keyAnswer != null && item.keyAnswer != 0)
            "گزینه ${PersianUtils.toPersianDigits(item.keyAnswer)}"
          else "حذفی"

        Text(
          text = "پاسخ شما: $userLabel",
          style = MaterialTheme.typography.bodySmall,
          color = palette.textSecondary,
        )
        Text(
          text = "کلید: $keyLabel",
          style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Bold),
          color = palette.successColor,
        )
      }

      HorizontalDivider(color = palette.borderSubtle)

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "نمای گزینه:",
          style = MaterialTheme.typography.labelSmall,
          color = palette.textMuted,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          for (opt in 1..4) {
            val isKey = item.keyAnswer == opt
            val isUser = item.userAnswer == opt
            val (bBg, bFg, bBorder) =
              when {
                isKey && isUser -> Triple(palette.successColor, Color.White, palette.successColor)
                isKey -> Triple(palette.successContainer, palette.successColor, palette.successColor)
                isUser && item.status == QuestionStatus.WRONG ->
                  Triple(palette.errorColor, Color.White, palette.errorColor)
                else -> Triple(Color.Transparent, palette.textMuted, palette.borderSubtle)
              }
            Box(
              modifier =
                Modifier
                  .size(28.dp)
                  .clip(CircleShape)
                  .background(bBg)
                  .border(1.dp, bBorder, CircleShape),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = PersianUtils.toPersianDigits(opt),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                color = bFg,
              )
            }
          }
        }
      }
    }
  }
}

private data class Quint<A, B, C, D, E>(
  val first: A,
  val second: B,
  val third: C,
  val fourth: D,
  val fifth: E,
)
