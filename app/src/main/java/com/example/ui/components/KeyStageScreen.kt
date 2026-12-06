package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.CheckCircleOutline
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.model.ExamUiState
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@Composable
fun KeyStageScreen(
  state: ExamUiState,
  onToggleNegativeMarking: (Boolean) -> Unit,
  onBulkKeyTextChange: (String) -> Unit,
  onApplyBulkKeyText: () -> Unit,
  onSelectKeyOption: (Int, Int) -> Unit,
  onSetActiveQuestion: (Int) -> Unit,
  onReturnToExam: () -> Unit,
  onGradeAndShowReport: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  val gridState = rememberLazyGridState()

  val enteredCount by remember(state.answerKey, state.questionCount) {
    derivedStateOf {
      (1..state.questionCount).count { state.answerKey.containsKey(it) }
    }
  }

  val questions = remember(state.questionCount) { (1..state.questionCount).toList() }

  LaunchedEffect(state.activeQuestion) {
    val idx = state.activeQuestion // +1 because header spans full width at index 0
    val visible = gridState.layoutInfo.visibleItemsInfo.any { it.index == idx }
    if (!visible && idx <= state.questionCount) {
      gridState.animateScrollToItem(idx)
    }
  }

  Box(modifier = modifier.fillMaxSize()) {
    LazyVerticalGrid(
      state = gridState,
      columns = GridCells.Adaptive(minSize = 290.dp),
      contentPadding =
        PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 104.dp),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      modifier = Modifier.fillMaxSize().imePadding(),
    ) {
      // Top Card: Negative Marking + Bulk Text Paste
      item(span = { GridItemSpan(maxLineSpan) }) {
        SmartGlassCard(cornerRadius = 24.dp, modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
          Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
          ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(
                text = "وارد کردن کلید آزمون (گزینه‌های درست)",
                style = MaterialTheme.typography.titleLarge,
                color = palette.textPrimary,
              )
              Text(
                text =
                  "گزینه‌های صحیح هر سوال را به صورت دیداری انتخاب کنید یا رشته اعداد کلید را یکجا در کادر زیر وارد نمایید.",
                style = MaterialTheme.typography.bodyMedium,
                color = palette.textSecondary,
              )
            }

            // Negative Marking Toggle Card
            SmartGlassCard(cornerRadius = 18.dp, elevated = true) {
              Row(
                modifier =
                  Modifier
                    .fillMaxWidth()
                    .clickable { onToggleNegativeMarking(!state.negativeMarking) }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(
                    text = "محاسبه نمره منفی استاندارد",
                    style = MaterialTheme.typography.titleSmall,
                    color = palette.textPrimary,
                  )
                  Text(
                    text = "هر ۳ پاسخ غلط = حذف ۱ پاسخ صحیح",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textMuted,
                  )
                }
                Switch(
                  checked = state.negativeMarking,
                  onCheckedChange = onToggleNegativeMarking,
                  colors =
                    SwitchDefaults.colors(
                      checkedThumbColor = Color.White,
                      checkedTrackColor = palette.successColor,
                      uncheckedThumbColor = Color.White,
                      uncheckedTrackColor = palette.surfaceBubble,
                    ),
                  modifier = Modifier.testTag("negative_marking_switch"),
                )
              }
            }

            HorizontalDivider(color = palette.borderSubtle)

            // Bulk Key Paste
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                  Icon(
                    imageVector = Icons.Rounded.Bolt,
                    contentDescription = null,
                    tint = palette.warningColor,
                    modifier = Modifier.size(18.dp),
                  )
                  Text(
                    text = "ورود سریع متنی کلید:",
                    style = MaterialTheme.typography.titleSmall,
                    color = palette.textPrimary,
                  )
                }

                Surface(shape = RoundedCornerShape(10.dp), color = palette.surfaceBubble) {
                  Text(
                    text =
                      "کلید وارد شده: ${PersianUtils.toPersianDigits(enteredCount)} از ${
                        PersianUtils.toPersianDigits(state.questionCount)
                      }",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.ExtraBold),
                    color = palette.textPrimary,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                  )
                }
              }

              CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                SmartTextField(
                  value = state.bulkKeyText,
                  onValueChange = onBulkKeyTextChange,
                  placeholder = "12341234... (0 = حذفی)",
                  keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                  textStyle =
                    MaterialTheme.typography.bodyLarge.copy(
                      fontFamily = FontFamily.Monospace,
                      letterSpacing = 2.sp,
                      textAlign = TextAlign.Left,
                    ),
                  modifier = Modifier.fillMaxWidth().testTag("bulk_key_input"),
                )
              }

              SmartSecondaryButton(
                text = "اعمال کلید متنی",
                onClick = onApplyBulkKeyText,
                modifier = Modifier.fillMaxWidth().testTag("apply_bulk_key_button"),
              )

              Text(
                text =
                  "نکته: اعداد فارسی و انگلیسی، فاصله یا خط تیره به صورت خودکار تشخیص داده می‌شوند. عدد 0 سوال را به عنوان «حذفی» ثبت می‌کند.",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textMuted,
              )
            }
          }
        }
      }

      // Visual Key Grid
      items(items = questions, key = { it }) { qIndex ->
        KeyQuestionRow(
          questionIndex = qIndex,
          questionLabel = state.questionLabel(qIndex),
          userAnswer = state.userAnswers[qIndex],
          keyAnswer = state.answerKey[qIndex],
          isFocused = state.activeQuestion == qIndex,
          onRowClick = { onSetActiveQuestion(qIndex) },
          onSelectKey = { valOrZero -> onSelectKeyOption(qIndex, valOrZero) },
        )
      }
    }

    // Sticky Bottom Bar
    Surface(
      color = palette.surfaceHeader,
      border = BorderStroke(1.dp, palette.borderCard),
      modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
    ) {
      Row(
        modifier =
          Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        SmartSecondaryButton(
          text = "بازگشت به پاسخ‌برگ",
          onClick = onReturnToExam,
          modifier = Modifier.testTag("back_to_exam_button"),
          leadingIcon = {
            Icon(
              imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
              contentDescription = null,
              tint = palette.textPrimary,
              modifier = Modifier.size(16.dp),
            )
          },
        )
        SmartPrimaryButton(
          text = "تصحیح و کارنامه",
          onClick = onGradeAndShowReport,
          modifier = Modifier.weight(1f).testTag("grade_report_button"),
          trailingIcon = {
            Icon(
              imageVector = Icons.Rounded.CheckCircleOutline,
              contentDescription = null,
              tint = palette.accentText,
              modifier = Modifier.size(18.dp),
            )
          },
        )
      }
    }
  }
}

@Composable
private fun KeyQuestionRow(
  questionIndex: Int,
  questionLabel: String,
  userAnswer: Int?,
  keyAnswer: Int?,
  isFocused: Boolean,
  onRowClick: () -> Unit,
  onSelectKey: (Int) -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  val isDeleted = keyAnswer == 0

  Surface(
    shape = RoundedCornerShape(16.dp),
    color = palette.surfaceCard,
    border =
      BorderStroke(
        width = if (isFocused) 1.5.dp else 1.dp,
        color = if (isFocused) palette.accentBg else palette.borderSubtle,
      ),
    modifier =
      Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(16.dp))
        .clickable(onClick = onRowClick)
        .testTag("key_row_$questionIndex"),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Column(modifier = Modifier.padding(end = 4.dp)) {
        Text(
          text = questionLabel,
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
          color = palette.textPrimary,
        )
        Text(
          text =
            if (userAnswer != null) "شما: ${PersianUtils.toPersianDigits(userAnswer)}"
            else "نزده",
          style = MaterialTheme.typography.labelSmall,
          color = if (userAnswer != null) palette.textSecondary else palette.textMuted,
        )
      }

      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        for (opt in 1..4) {
          OptionBubbleButton(
            optionNumber = opt,
            selected = keyAnswer == opt,
            compact = true,
            onClick = { onSelectKey(opt) },
            modifier = Modifier.testTag("key_q${questionIndex}_opt$opt"),
          )
        }

        Spacer(Modifier.width(2.dp))

        // Deleted ("حذفی") toggle button
        Box(
          modifier = Modifier.height(48.dp),
          contentAlignment = Alignment.Center,
        ) {
          Surface(
            onClick = { onSelectKey(0) },
            shape = RoundedCornerShape(10.dp),
            color = if (isDeleted) palette.warningColor else palette.surfaceBubble,
            border =
              BorderStroke(
                1.dp,
                if (isDeleted) palette.warningBorder else palette.borderCard,
              ),
            modifier = Modifier.height(34.dp).testTag("key_q${questionIndex}_deleted"),
          ) {
            Box(
              modifier = Modifier.padding(horizontal = 8.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = "حذفی",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.ExtraBold),
                color = if (isDeleted) Color(0xFF1E1E1E) else palette.textSecondary,
              )
            }
          }
        }
      }
    }
  }
}
