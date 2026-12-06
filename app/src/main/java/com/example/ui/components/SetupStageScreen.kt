package com.example.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.EditNote
import androidx.compose.material.icons.rounded.HourglassBottom
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.example.model.ExamUiState
import com.example.model.TimerMode
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SetupStageScreen(
  state: ExamUiState,
  onTitleChange: (String) -> Unit,
  onQuestionCountChange: (Int) -> Unit,
  onAdjustQuestionCount: (Int) -> Unit,
  onUpdateTestRange: (Int?, Int?) -> String?,
  onTimerModeSelect: (TimerMode) -> Unit,
  onCountdownMinutesChange: (Int) -> Unit,
  onStartExam: () -> Unit,
  onNewExam: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  val hasProgress = state.hasProgress()

  var firstText by remember(state.startNumber) { mutableStateOf(state.startNumber.toString()) }
  var lastText by remember(state.startNumber, state.questionCount) {
    mutableStateOf((state.startNumber + state.questionCount - 1).toString())
  }
  var countText by remember(state.questionCount) { mutableStateOf(state.questionCount.toString()) }
  var minsText by remember(state.countdownMinutes) { mutableStateOf(state.countdownMinutes.toString()) }
  var rangeError by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(state.questionCount, state.startNumber) {
    countText = state.questionCount.toString()
    firstText = state.startNumber.toString()
    lastText = (state.startNumber + state.questionCount - 1).toString()
  }

  Column(
    modifier =
      modifier
        .fillMaxSize()
        .verticalScroll(rememberScrollState())
        .imePadding()
        .navigationBarsPadding()
        .padding(horizontal = 14.dp, vertical = 16.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    SmartGlassCard(
      modifier = Modifier.fillMaxWidth().widthIn(max = 660.dp),
      cornerRadius = 28.dp,
    ) {
      Column(
        modifier = Modifier.padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
      ) {
        // Intro Hero Header
        SmartGlassCard(cornerRadius = 20.dp, elevated = true) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.Top,
          ) {
            Box(
              modifier =
                Modifier
                  .size(46.dp)
                  .clip(RoundedCornerShape(16.dp))
                  .background(palette.accentBg),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                imageVector = Icons.Rounded.EditNote,
                contentDescription = null,
                tint = palette.accentText,
                modifier = Modifier.size(26.dp),
              )
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(
                text = "تنظیمات اولیه آزمون",
                style = MaterialTheme.typography.titleLarge,
                color = palette.textPrimary,
              )
              Text(
                text =
                  "تعداد سوالات را مشخص کنید تا پاسخ‌برگ چهارگزینه‌ای هوشمند برای شما ساخته شود. پس از پایان تست‌زنی می‌توانید کلید درست را وارد کرده و کارنامه دقیق بگیرید.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.textSecondary,
              )
            }
          }
        }

        // Resume Banner if there is an active exam
        AnimatedVisibility(visible = hasProgress) {
          SmartGlassCard(cornerRadius = 18.dp, elevated = true) {
            Column(
              modifier = Modifier.fillMaxWidth().padding(14.dp),
              verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              Text(
                text =
                  "یک آزمون نیمه‌تمام داری (${PersianUtils.toPersianDigits(state.userAnswers.size)} پاسخ ثبت‌شده)",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textPrimary,
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SmartPrimaryButton(
                  text = "ادامه همان آزمون",
                  onClick = onStartExam,
                  modifier = Modifier.weight(1f).testTag("resume_exam_button"),
                )
                SmartSecondaryButton(
                  text = "آزمون جدید",
                  isDanger = true,
                  onClick = onNewExam,
                  modifier = Modifier.testTag("resume_new_exam_button"),
                )
              }
            }
          }
        }

        // Exam Title
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = "نام آزمون یا درس",
              style = MaterialTheme.typography.titleSmall,
              color = palette.textPrimary,
            )
            Text(
              text = "(اختیاری)",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
            )
          }
          SmartTextField(
            value = state.examTitle,
            onValueChange = onTitleChange,
            placeholder = "مثلاً: آزمون جامع ریاضی و فیزیک",
            modifier = Modifier.fillMaxWidth().testTag("exam_title_input"),
          )
        }

        // Book Test Number Range
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = "شماره تست‌های کتاب",
              style = MaterialTheme.typography.titleSmall,
              color = palette.textPrimary,
            )
            Text(
              text = "(اختیاری؛ مثلاً ۱۷۹۸ تا ۱۸۳۲)",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
            )
          }
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(
                text = "از تست شماره",
                style = MaterialTheme.typography.labelSmall,
                color = palette.textMuted,
              )
              SmartTextField(
                value = firstText,
                onValueChange = { raw ->
                  val digits = PersianUtils.toEnglishDigits(raw).filter { it.isDigit() }
                  firstText = digits
                  val a = digits.toIntOrNull()
                  if (a != null && a >= 0) {
                    val computedLast = a + state.questionCount - 1
                    lastText = computedLast.toString()
                    rangeError = onUpdateTestRange(a, computedLast)
                  }
                },
                placeholder = "۱۷۹۸",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                textStyle =
                  MaterialTheme.typography.titleMedium.copy(
                    fontWeight = FontWeight.ExtraBold,
                    textAlign = TextAlign.Center,
                  ),
                modifier = Modifier.fillMaxWidth().testTag("first_test_input"),
              )
            }

            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(
                text = "تا تست شماره",
                style = MaterialTheme.typography.labelSmall,
                color = palette.textMuted,
              )
              SmartTextField(
                value = lastText,
                onValueChange = { raw ->
                  val digits = PersianUtils.toEnglishDigits(raw).filter { it.isDigit() }
                  lastText = digits
                  val a = firstText.toIntOrNull()
                  val b = digits.toIntOrNull()
                  if (a != null && b != null) {
                    rangeError = onUpdateTestRange(a, b)
                  }
                },
                placeholder = "۱۸۳۲",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                textStyle =
                  MaterialTheme.typography.titleMedium.copy(
                    fontWeight = FontWeight.ExtraBold,
                    textAlign = TextAlign.Center,
                  ),
                modifier = Modifier.fillMaxWidth().testTag("last_test_input"),
              )
            }
          }

          val rangeText =
            rangeError
              ?: "${PersianUtils.toPersianDigits(state.questionCount)} تست: از ${
                PersianUtils.toPersianDigits(state.startNumber)
              } تا ${PersianUtils.toPersianDigits(state.startNumber + state.questionCount - 1)}"
          Text(
            text = if (rangeError != null) "⚠ $rangeText" else rangeText,
            style = MaterialTheme.typography.labelMedium,
            color = if (rangeError != null) palette.errorColor else palette.textSecondary,
          )
        }

        // Question Count Stepper + Presets
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              Text(
                text = "تعداد کل تست‌ها",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textPrimary,
              )
              Text(
                text = "(۱ تا ۵۰۰ سوال)",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textMuted,
              )
            }

            Surface(
              shape = RoundedCornerShape(10.dp),
              color = palette.surfaceBubble,
            ) {
              Text(
                text = "${PersianUtils.toPersianDigits(state.questionCount)} سوال",
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.ExtraBold),
                color = palette.textPrimary,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
              )
            }
          }

          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            SmartSecondaryButton(
              text = "−",
              onClick = {
                rangeError = null
                onAdjustQuestionCount(-5)
              },
              modifier = Modifier.size(52.dp).testTag("decrease_count_button"),
              contentPadding = PaddingValues(0.dp),
            )
            SmartTextField(
              value = countText,
              onValueChange = { raw ->
                val digits = PersianUtils.toEnglishDigits(raw).filter { it.isDigit() }
                countText = digits
                val parsed = digits.toIntOrNull()
                if (parsed != null && parsed in 1..500) {
                  rangeError = null
                  onQuestionCountChange(parsed)
                }
              },
              placeholder = "۳۰",
              keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
              textStyle =
                MaterialTheme.typography.titleLarge.copy(
                  fontWeight = FontWeight.Black,
                  textAlign = TextAlign.Center,
                ),
              modifier = Modifier.weight(1f).testTag("question_count_input"),
            )
            SmartSecondaryButton(
              text = "+",
              onClick = {
                rangeError = null
                onAdjustQuestionCount(5)
              },
              modifier = Modifier.size(52.dp).testTag("increase_count_button"),
              contentPadding = PaddingValues(0.dp),
            )
          }

          FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = "انتخاب سریع:",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
              modifier = Modifier.align(Alignment.CenterVertically),
            )
            listOf(10, 20, 30, 50, 75, 100, 120).forEach { preset ->
              val selected = state.questionCount == preset
              Surface(
                onClick = {
                  rangeError = null
                  onQuestionCountChange(preset)
                },
                shape = RoundedCornerShape(12.dp),
                color = if (selected) palette.accentBg else palette.surfaceBubble,
                border =
                  BorderStroke(
                    1.dp,
                    if (selected) Color.Transparent else palette.borderCard,
                  ),
                modifier = Modifier.height(38.dp).testTag("preset_count_$preset"),
              ) {
                Box(
                  modifier = Modifier.padding(horizontal = 14.dp),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = PersianUtils.toPersianDigits(preset),
                    style = MaterialTheme.typography.labelLarge,
                    color = if (selected) palette.accentText else palette.textPrimary,
                  )
                }
              }
            }
          }
        }

        // Timer Mode Selection
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = "زمان‌سنج آزمون",
              style = MaterialTheme.typography.titleSmall,
              color = palette.textPrimary,
            )
            Text(
              text = "(اختیاری)",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
            )
          }

          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            TimerMode.entries.forEach { mode ->
              val selected = state.timerMode == mode
              SmartSecondaryButton(
                text = mode.label,
                selected = selected,
                onClick = { onTimerModeSelect(mode) },
                modifier = Modifier.weight(1f).testTag("timer_mode_${mode.key}"),
                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                leadingIcon =
                  when (mode) {
                    TimerMode.NONE -> null
                    TimerMode.STOPWATCH -> {
                      {
                        Icon(
                          imageVector = Icons.Rounded.Timer,
                          contentDescription = null,
                          tint = if (selected) palette.accentText else palette.textPrimary,
                          modifier = Modifier.size(16.dp),
                        )
                      }
                    }
                    TimerMode.COUNTDOWN -> {
                      {
                        Icon(
                          imageVector = Icons.Rounded.HourglassBottom,
                          contentDescription = null,
                          tint = if (selected) palette.accentText else palette.textPrimary,
                          modifier = Modifier.size(16.dp),
                        )
                      }
                    }
                  },
              )
            }
          }

          AnimatedVisibility(visible = state.timerMode == TimerMode.COUNTDOWN) {
            Surface(
              shape = RoundedCornerShape(18.dp),
              color = palette.surfaceInput,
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
                    text = "مدت زمان آزمون (به دقیقه):",
                    style = MaterialTheme.typography.labelLarge,
                    color = palette.textPrimary,
                  )
                  Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    SmartTextField(
                      value = minsText,
                      onValueChange = { raw ->
                        val digits = PersianUtils.toEnglishDigits(raw).filter { it.isDigit() }
                        minsText = digits
                        val parsed = digits.toIntOrNull()
                        if (parsed != null && parsed in 1..300) {
                          onCountdownMinutesChange(parsed)
                        }
                      },
                      placeholder = "۴۵",
                      keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                      textStyle =
                        MaterialTheme.typography.titleMedium.copy(
                          fontWeight = FontWeight.ExtraBold,
                          textAlign = TextAlign.Center,
                        ),
                      modifier = Modifier.size(width = 88.dp, height = 52.dp).testTag("countdown_minutes_input"),
                    )
                    Text(
                      text = "دقیقه",
                      style = MaterialTheme.typography.labelMedium,
                      color = palette.textSecondary,
                    )
                  }
                }

                FlowRow(
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                  verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  listOf(15, 30, 45, 60, 90).forEach { mins ->
                    val selected = state.countdownMinutes == mins
                    Surface(
                      onClick = {
                        minsText = mins.toString()
                        onCountdownMinutesChange(mins)
                      },
                      shape = RoundedCornerShape(10.dp),
                      color = if (selected) palette.accentBg else palette.surfaceBubble,
                      border =
                        BorderStroke(
                          1.dp,
                          if (selected) Color.Transparent else palette.borderCard,
                        ),
                      modifier = Modifier.height(34.dp),
                    ) {
                      Box(
                        modifier = Modifier.padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center,
                      ) {
                        Text(
                          text = "${PersianUtils.toPersianDigits(mins)} دقیقه",
                          style = MaterialTheme.typography.labelMedium,
                          color = if (selected) palette.accentText else palette.textPrimary,
                        )
                      }
                    }
                  }
                }
              }
            }
          }
        }

        Spacer(Modifier.height(4.dp))

        // Start CTA
        SmartPrimaryButton(
          text = if (hasProgress) "اعمال تنظیمات و ادامه آزمون" else "شروع آزمون و ساخت پاسخ‌برگ",
          onClick = onStartExam,
          modifier = Modifier.fillMaxWidth().height(56.dp).testTag("start_exam_button"),
          trailingIcon = {
            Icon(
              imageVector = Icons.AutoMirrored.Rounded.ArrowForward,
              contentDescription = null,
              tint = palette.accentText,
              modifier = Modifier.size(20.dp),
            )
          },
        )
      }
    }
  }
}
