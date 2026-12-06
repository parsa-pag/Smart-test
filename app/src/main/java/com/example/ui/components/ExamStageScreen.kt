package com.example.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.model.ExamFilter
import com.example.model.ExamUiState
import com.example.model.TimerMode
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@Composable
fun ExamStageScreen(
  state: ExamUiState,
  onSelectOption: (Int, Int) -> Unit,
  onToggleFlag: (Int) -> Unit,
  onSetActiveQuestion: (Int) -> Unit,
  onSetFilter: (ExamFilter) -> Unit,
  onToggleTimerPause: () -> Unit,
  onBackToSetup: () -> Unit,
  onClearAllAnswers: () -> Unit,
  onGoToKeyEntry: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = LocalSmartSheetColors.current
  val gridState = rememberLazyGridState()

  val answeredCount by remember(state.userAnswers, state.questionCount) {
    derivedStateOf {
      (1..state.questionCount).count { state.userAnswers.containsKey(it) }
    }
  }
  val flaggedCount by remember(state.flaggedQuestions, state.questionCount) {
    derivedStateOf {
      (1..state.questionCount).count { state.flaggedQuestions.contains(it) }
    }
  }
  val blankCount = state.questionCount - answeredCount

  val visibleQuestions by remember(
    state.questionCount,
    state.userAnswers,
    state.flaggedQuestions,
    state.examFilter,
  ) {
    derivedStateOf {
      (1..state.questionCount).filter { q ->
        when (state.examFilter) {
          ExamFilter.ALL -> true
          ExamFilter.BLANK -> !state.userAnswers.containsKey(q)
          ExamFilter.FLAGGED -> state.flaggedQuestions.contains(q)
        }
      }
    }
  }

  LaunchedEffect(state.activeQuestion, visibleQuestions) {
    val idx = visibleQuestions.indexOf(state.activeQuestion)
    if (idx >= 0) {
      val visible = gridState.layoutInfo.visibleItemsInfo.any { it.index == idx }
      if (!visible) {
        gridState.animateScrollToItem(idx)
      }
    }
  }

  Box(modifier = modifier.fillMaxSize()) {
    Column(modifier = Modifier.fillMaxSize()) {
      // Sticky Top Exam Status Bar
      SmartGlassCard(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        cornerRadius = 22.dp,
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
              text = state.displayTitle(),
              style = MaterialTheme.typography.titleMedium,
              color = palette.textPrimary,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )

            if (state.timerMode != TimerMode.NONE) {
              LiveTimerPill(
                timerMode = state.timerMode,
                elapsedSeconds = state.elapsedSeconds,
                remainingSeconds = state.remainingSeconds,
                paused = state.timerPaused,
                onTogglePause = onToggleTimerPause,
              )
            }
          }

          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            // Stats Badges
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              StatChip(label = "زده", value = answeredCount, valueColor = palette.successColor)
              StatChip(label = "نزده", value = blankCount, valueColor = palette.textPrimary)
              StatChip(label = "نشان", value = flaggedCount, valueColor = palette.warningColor)
            }

            // Filter Pills
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = palette.surfaceInput,
              border = BorderStroke(1.dp, palette.borderSubtle),
            ) {
              Row(modifier = Modifier.padding(3.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                ExamFilter.entries.forEach { filter ->
                  val selected = state.examFilter == filter
                  Surface(
                    onClick = { onSetFilter(filter) },
                    shape = RoundedCornerShape(11.dp),
                    color = if (selected) palette.accentBg else Color.Transparent,
                    modifier = Modifier.height(32.dp).testTag("exam_filter_${filter.name.lowercase()}"),
                  ) {
                    Box(
                      modifier = Modifier.padding(horizontal = 10.dp),
                      contentAlignment = Alignment.Center,
                    ) {
                      Text(
                        text = filter.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (selected) palette.accentText else palette.textSecondary,
                      )
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (visibleQuestions.isEmpty()) {
        Box(
          modifier = Modifier.weight(1f).fillMaxWidth().padding(20.dp),
          contentAlignment = Alignment.Center,
        ) {
          SmartGlassCard(cornerRadius = 24.dp) {
            Column(
              modifier = Modifier.padding(28.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              Text(
                text = "سوالی در این فیلتر وجود ندارد!",
                style = MaterialTheme.typography.titleMedium,
                color = palette.textPrimary,
              )
              SmartSecondaryButton(
                text = "نمایش همه سوالات",
                onClick = { onSetFilter(ExamFilter.ALL) },
              )
            }
          }
        }
      } else {
        LazyVerticalGrid(
          state = gridState,
          columns = GridCells.Adaptive(minSize = 310.dp),
          contentPadding =
            PaddingValues(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 100.dp),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
          modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
          items(items = visibleQuestions, key = { it }) { qIndex ->
            AnswerQuestionRow(
              questionNumberLabel = state.questionLabel(qIndex),
              selectedOption = state.userAnswers[qIndex],
              isFlagged = state.flaggedQuestions.contains(qIndex),
              isFocused = state.activeQuestion == qIndex,
              onRowClick = { onSetActiveQuestion(qIndex) },
              onSelectOption = { opt -> onSelectOption(qIndex, opt) },
              onToggleFlag = { onToggleFlag(qIndex) },
              questionIndex = qIndex,
            )
          }
        }
      }
    }

    // Sticky Bottom Action Bar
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
          text = "تنظیمات",
          onClick = onBackToSetup,
          modifier = Modifier.testTag("exam_settings_button"),
        )
        SmartSecondaryButton(
          text = "پاک کردن",
          isDanger = true,
          onClick = onClearAllAnswers,
          modifier = Modifier.testTag("exam_clear_all_button"),
        )
        SmartPrimaryButton(
          text = "اتمام و ورود کلید",
          onClick = onGoToKeyEntry,
          modifier = Modifier.weight(1f).testTag("go_to_key_button"),
          trailingIcon = {
            Icon(
              imageVector = Icons.Rounded.Check,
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
private fun LiveTimerPill(
  timerMode: TimerMode,
  elapsedSeconds: Int,
  remainingSeconds: Int,
  paused: Boolean,
  onTogglePause: () -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  val displaySec = if (timerMode == TimerMode.COUNTDOWN) remainingSeconds else elapsedSeconds
  val isUrgent = timerMode == TimerMode.COUNTDOWN && remainingSeconds <= 60

  val pulse = rememberInfiniteTransition(label = "timerDot")
  val alpha by
    pulse.animateFloat(
      initialValue = 1f,
      targetValue = 0.25f,
      animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
      label = "dotAlpha",
    )

  Surface(
    shape = RoundedCornerShape(14.dp),
    color = palette.surfaceInput,
    border = BorderStroke(1.dp, palette.borderCard),
  ) {
    Row(
      modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Box(
        modifier =
          Modifier
            .size(8.dp)
            .clip(CircleShape)
            .alpha(if (paused) 1f else alpha)
            .background(if (paused) palette.warningColor else palette.successColor)
      )
      Text(
        text = PersianUtils.formatTimeMMSS(displaySec),
        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
        color = if (isUrgent) palette.errorColor else palette.textPrimary,
      )
      IconButton(
        onClick = onTogglePause,
        modifier = Modifier.size(34.dp).testTag("timer_pause_toggle"),
      ) {
        Icon(
          imageVector = if (paused) Icons.Rounded.PlayArrow else Icons.Rounded.Pause,
          contentDescription = if (paused) "ادامه زمان" else "توقف زمان",
          tint = palette.textSecondary,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@Composable
private fun StatChip(label: String, value: Int, valueColor: Color) {
  val palette = LocalSmartSheetColors.current
  Surface(
    shape = RoundedCornerShape(10.dp),
    color = palette.surfaceBubble,
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
      horizontalArrangement = Arrangement.spacedBy(4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = "$label:",
        style = MaterialTheme.typography.labelSmall,
        color = palette.textSecondary,
      )
      Text(
        text = PersianUtils.toPersianDigits(value),
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Black),
        color = valueColor,
      )
    }
  }
}

@Composable
private fun AnswerQuestionRow(
  questionIndex: Int,
  questionNumberLabel: String,
  selectedOption: Int?,
  isFlagged: Boolean,
  isFocused: Boolean,
  onRowClick: () -> Unit,
  onSelectOption: (Int) -> Unit,
  onToggleFlag: () -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  val warningColor = palette.warningColor

  Surface(
    shape = RoundedCornerShape(18.dp),
    color = palette.surfaceCard,
    border =
      BorderStroke(
        width = if (isFocused) 1.5.dp else 1.dp,
        color = if (isFocused) palette.accentBg else palette.borderSubtle,
      ),
    modifier =
      Modifier
        .fillMaxWidth()
        .clip(RoundedCornerShape(18.dp))
        .drawBehind {
          if (isFlagged) {
            drawRect(
              color = warningColor,
              topLeft = Offset(size.width - 4.dp.toPx(), 0f),
              size = Size(4.dp.toPx(), size.height),
            )
          }
        }
        .clickable(onClick = onRowClick)
        .testTag("exam_row_$questionIndex"),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Surface(
          shape = RoundedCornerShape(10.dp),
          color = if (selectedOption != null) palette.surfaceElevated else palette.surfaceBubble,
        ) {
          Box(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = questionNumberLabel,
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
              color = palette.textPrimary,
            )
          }
        }

        IconButton(
          onClick = onToggleFlag,
          modifier = Modifier.size(48.dp).testTag("flag_btn_$questionIndex"),
        ) {
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = if (isFlagged) palette.warningContainer else Color.Transparent,
            modifier = Modifier.size(34.dp),
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(
                imageVector = if (isFlagged) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                contentDescription = if (isFlagged) "حذف نشان سوال" else "نشان‌دار کردن سوال",
                tint = if (isFlagged) palette.warningColor else palette.textMuted,
                modifier = Modifier.size(18.dp),
              )
            }
          }
        }
      }

      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        for (opt in 1..4) {
          OptionBubbleButton(
            optionNumber = opt,
            selected = selectedOption == opt,
            onClick = { onSelectOption(opt) },
            modifier = Modifier.testTag("exam_q${questionIndex}_opt$opt"),
          )
        }
      }
    }
  }
}
