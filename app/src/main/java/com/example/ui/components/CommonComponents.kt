package com.example.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.History
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.model.AppThemeId
import com.example.model.ConfirmDialogState
import com.example.model.ExamStage
import com.example.model.ToastMessage
import com.example.model.ToastType
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@Composable
fun SmartAmbientBackground(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
  val palette = LocalSmartSheetColors.current
  val topColor by animateColorAsState(palette.bgGradientTop, label = "bgTop")
  val midColor by animateColorAsState(palette.bgGradientMid, label = "bgMid")
  val bottomColor by animateColorAsState(palette.bgGradientBottom, label = "bgBottom")
  val orb1 by animateColorAsState(palette.orbPrimary, label = "orb1")
  val orb2 by animateColorAsState(palette.orbSecondary, label = "orb2")

  Box(
    modifier =
      modifier
        .fillMaxSize()
        .background(Brush.linearGradient(colors = listOf(topColor, midColor, bottomColor)))
  ) {
    Canvas(modifier = Modifier.fillMaxSize()) {
      drawCircle(
        brush =
          Brush.radialGradient(
            colors = listOf(orb1, Color.Transparent),
            center = Offset(size.width * 0.85f, size.height * 0.08f),
            radius = size.minDimension * 0.65f,
          ),
        center = Offset(size.width * 0.85f, size.height * 0.08f),
        radius = size.minDimension * 0.65f,
      )
      drawCircle(
        brush =
          Brush.radialGradient(
            colors = listOf(orb2, Color.Transparent),
            center = Offset(size.width * 0.15f, size.height * 0.9f),
            radius = size.minDimension * 0.7f,
          ),
        center = Offset(size.width * 0.15f, size.height * 0.9f),
        radius = size.minDimension * 0.7f,
      )
    }
    content()
  }
}

@Composable
fun SmartGlassCard(
  modifier: Modifier = Modifier,
  cornerRadius: Dp = 24.dp,
  elevated: Boolean = false,
  borderColor: Color? = null,
  content: @Composable () -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  Surface(
    modifier = modifier,
    shape = RoundedCornerShape(cornerRadius),
    color = if (elevated) palette.surfaceElevated else palette.surfaceCard,
    border = BorderStroke(1.dp, borderColor ?: palette.borderCard),
    shadowElevation = if (palette.isDark) 0.dp else 2.dp,
  ) {
    content()
  }
}

@Composable
fun SmartHeaderBar(
  currentStage: ExamStage,
  currentTheme: AppThemeId,
  historyCount: Int,
  showCompactBadge: Boolean,
  onSelectTheme: (AppThemeId) -> Unit,
  onNewExamClick: () -> Unit,
  onHistoryClick: () -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  Surface(
    color = palette.surfaceHeader,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxWidth()
          .statusBarsPadding()
          .padding(horizontal = 12.dp, vertical = 10.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        // App Logo & Title
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          modifier = Modifier.weight(1f),
        ) {
          Box(
            modifier =
              Modifier
                .size(40.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(palette.accentBg),
            contentAlignment = Alignment.Center,
          ) {
            Canvas(modifier = Modifier.size(20.dp)) {
              val stroke = Stroke(width = 2.dp.toPx())
              drawRoundRect(
                color = palette.accentText,
                topLeft = Offset(1.dp.toPx(), 1.dp.toPx()),
                size = Size(size.width - 2.dp.toPx(), size.height - 2.dp.toPx()),
                cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
                style = stroke,
              )
              drawCircle(
                color = palette.accentText,
                radius = 1.6.dp.toPx(),
                center = Offset(size.width * 0.34f, size.height * 0.36f),
              )
              drawLine(
                color = palette.accentText,
                start = Offset(size.width * 0.52f, size.height * 0.36f),
                end = Offset(size.width * 0.74f, size.height * 0.36f),
                strokeWidth = 2.dp.toPx(),
              )
              drawCircle(
                color = palette.accentText,
                radius = 1.6.dp.toPx(),
                center = Offset(size.width * 0.34f, size.height * 0.64f),
                style = Stroke(width = 1.5.dp.toPx()),
              )
              drawLine(
                color = palette.accentText,
                start = Offset(size.width * 0.52f, size.height * 0.64f),
                end = Offset(size.width * 0.74f, size.height * 0.64f),
                strokeWidth = 2.dp.toPx(),
              )
            }
          }

          Column(modifier = Modifier.weight(1f, fill = false)) {
            Text(
              text = "برگه تست هوشمند",
              style = MaterialTheme.typography.titleMedium,
              color = palette.textPrimary,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            if (!showCompactBadge) {
              Text(
                text = "پاسخ‌برگ الکترونیکی، کلیدزنی و کارنامه تحلیلی",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }

        // Action Pills
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          // History Button
          Surface(
            onClick = onHistoryClick,
            shape = CircleShape,
            color = palette.surfaceBubble,
            border = BorderStroke(1.dp, palette.borderCard),
            modifier = Modifier.height(36.dp).testTag("history_button"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Icon(
                imageVector = Icons.Rounded.History,
                contentDescription = "تاریخچه کارنامه‌ها",
                tint = palette.textPrimary,
                modifier = Modifier.size(16.dp),
              )
              if (historyCount > 0) {
                Text(
                  text = PersianUtils.toPersianDigits(historyCount),
                  style = MaterialTheme.typography.labelMedium,
                  color = palette.textPrimary,
                )
              }
            }
          }

          // New Exam Button
          Surface(
            onClick = onNewExamClick,
            shape = CircleShape,
            color = palette.surfaceBubble,
            border = BorderStroke(1.dp, palette.borderCard),
            modifier = Modifier.height(36.dp).testTag("header_new_exam_button"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
              Icon(
                imageVector = Icons.Rounded.Add,
                contentDescription = "آزمون جدید",
                tint = palette.textPrimary,
                modifier = Modifier.size(16.dp),
              )
              Text(
                text = if (showCompactBadge) "جدید" else "آزمون جدید",
                style = MaterialTheme.typography.labelMedium,
                color = palette.textPrimary,
              )
            }
          }

          if (showCompactBadge) {
            Surface(
              shape = CircleShape,
              color = palette.surfaceBubble,
              border = BorderStroke(1.dp, palette.borderCard),
              modifier = Modifier.height(36.dp),
            ) {
              Box(
                modifier = Modifier.padding(horizontal = 10.dp),
                contentAlignment = Alignment.Center,
              ) {
                Text(
                  text = currentStage.shortLabel,
                  style = MaterialTheme.typography.labelMedium,
                  color = palette.textPrimary,
                )
              }
            }
          }
        }
      }

      // 4-Theme Swatch Selector Strip
      Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (!showCompactBadge) {
          Text(
            text = "تم رنگی:",
            style = MaterialTheme.typography.labelMedium,
            color = palette.textMuted,
          )
        }
        AppThemeId.entries.forEach { themeItem ->
          val selected = themeItem == currentTheme
          Surface(
            onClick = { onSelectTheme(themeItem) },
            shape = CircleShape,
            color = if (selected) palette.accentBg else palette.surfaceBubble,
            border =
              BorderStroke(
                1.dp,
                if (selected) Color.Transparent else palette.borderSubtle,
              ),
            modifier = Modifier.height(34.dp).testTag("theme_btn_${themeItem.storageKey}"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              // Dual-tone Swatch Circle
              Box(
                modifier =
                  Modifier
                    .size(16.dp)
                    .clip(CircleShape)
                    .border(1.dp, palette.borderCard, CircleShape)
              ) {
                Row(modifier = Modifier.fillMaxSize()) {
                  Box(
                    modifier =
                      Modifier.weight(1f).fillMaxHeight().background(themeItem.swatchPrimary)
                  )
                  Box(
                    modifier =
                      Modifier.weight(1f).fillMaxHeight().background(themeItem.swatchSecondary)
                  )
                }
              }
              Text(
                text = themeItem.displayName,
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

@Composable
fun StageStepperRow(currentStage: ExamStage) {
  val palette = LocalSmartSheetColors.current
  Row(
    modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
    horizontalArrangement = Arrangement.Center,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    ExamStage.entries.forEachIndexed { index, stage ->
      val isCurrent = stage == currentStage
      val isDone = stage.stepNumber < currentStage.stepNumber
      val bg =
        when {
          isCurrent -> palette.accentBg
          isDone -> palette.surfaceElevated
          else -> palette.surfaceCard
        }
      val fg =
        when {
          isCurrent -> palette.accentText
          isDone -> palette.textPrimary
          else -> palette.textMuted
        }
      val border =
        when {
          isCurrent -> Color.Transparent
          isDone -> palette.borderCard
          else -> palette.borderSubtle
        }

      Surface(
        shape = CircleShape,
        color = bg,
        border = BorderStroke(1.dp, border),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(
            modifier =
              Modifier
                .size(20.dp)
                .clip(CircleShape)
                .background(
                  if (isCurrent) palette.accentText.copy(alpha = 0.16f)
                  else palette.surfaceBubble
                ),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = PersianUtils.toPersianDigits(stage.stepNumber),
              style = MaterialTheme.typography.labelSmall,
              color = fg,
            )
          }
          Text(
            text = stage.fullLabel,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
          )
        }
      }

      if (index < ExamStage.entries.lastIndex) {
        Icon(
          imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
          contentDescription = null,
          tint = palette.textMuted,
          modifier = Modifier.padding(horizontal = 6.dp).size(16.dp),
        )
      }
    }
  }
}

@Composable
fun OptionBubbleButton(
  optionNumber: Int,
  selected: Boolean,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  compact: Boolean = false,
) {
  val palette = LocalSmartSheetColors.current
  val haptic = LocalHapticFeedback.current
  val scale by
    animateFloatAsState(
      targetValue = if (selected) 1.06f else 1.0f,
      animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
      label = "bubbleScale",
    )
  val bg by
    animateColorAsState(
      targetValue = if (selected) palette.accentBg else palette.surfaceBubble,
      label = "bubbleBg",
    )
  val fg by
    animateColorAsState(
      targetValue = if (selected) palette.accentText else palette.textPrimary,
      label = "bubbleFg",
    )

  val visualSize = if (compact) 38.dp else 44.dp
  Box(
    modifier =
      modifier
        .size(48.dp) // Minimum 48dp accessibility touch target
        .clickable(
          onClickLabel = "گزینه ${PersianUtils.toPersianDigits(optionNumber)}",
          onClick = {
            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onClick()
          },
        ),
    contentAlignment = Alignment.Center,
  ) {
    Surface(
      shape = CircleShape,
      color = bg,
      border =
        BorderStroke(
          1.dp,
          if (selected) Color.Transparent else palette.borderSubtle,
        ),
      shadowElevation = if (selected) 4.dp else 0.dp,
      modifier = Modifier.size(visualSize).scale(scale),
    ) {
      Box(contentAlignment = Alignment.Center) {
        Text(
          text = PersianUtils.toPersianDigits(optionNumber),
          style =
            MaterialTheme.typography.titleSmall.copy(
              fontWeight = if (selected) FontWeight.Black else FontWeight.Bold,
              fontSize = if (compact) 13.sp else 15.sp,
            ),
          color = fg,
        )
      }
    }
  }
}

@Composable
fun SmartPrimaryButton(
  text: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  leadingIcon: (@Composable () -> Unit)? = null,
  trailingIcon: (@Composable () -> Unit)? = null,
) {
  val palette = LocalSmartSheetColors.current
  Button(
    onClick = onClick,
    shape = RoundedCornerShape(16.dp),
    colors =
      ButtonDefaults.buttonColors(
        containerColor = palette.accentBg,
        contentColor = palette.accentText,
      ),
    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 14.dp),
    modifier = modifier.height(52.dp),
  ) {
    if (leadingIcon != null) {
      leadingIcon()
      Spacer(Modifier.width(8.dp))
    }
    Text(
      text = text,
      style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (trailingIcon != null) {
      Spacer(Modifier.width(8.dp))
      trailingIcon()
    }
  }
}

@Composable
fun SmartSecondaryButton(
  text: String,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  selected: Boolean = false,
  isDanger: Boolean = false,
  contentPadding: PaddingValues = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
  leadingIcon: (@Composable () -> Unit)? = null,
) {
  val palette = LocalSmartSheetColors.current
  val bg =
    when {
      isDanger -> palette.errorContainer
      selected -> palette.accentBg
      else -> palette.surfaceBubble
    }
  val fg =
    when {
      isDanger -> palette.errorColor
      selected -> palette.accentText
      else -> palette.textPrimary
    }
  val border =
    when {
      isDanger -> palette.errorBorder
      selected -> Color.Transparent
      else -> palette.borderCard
    }

  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(14.dp),
    color = bg,
    border = BorderStroke(1.dp, border),
    modifier = modifier.height(48.dp),
  ) {
    Row(
      modifier = Modifier.padding(contentPadding),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.Center,
    ) {
      if (leadingIcon != null) {
        leadingIcon()
        Spacer(Modifier.width(6.dp))
      }
      Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        color = fg,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
fun SmartTextField(
  value: String,
  onValueChange: (String) -> Unit,
  placeholder: String,
  modifier: Modifier = Modifier,
  keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
  keyboardActions: KeyboardActions = KeyboardActions.Default,
  textStyle: TextStyle = MaterialTheme.typography.bodyLarge,
  singleLine: Boolean = true,
) {
  val palette = LocalSmartSheetColors.current
  OutlinedTextField(
    value = value,
    onValueChange = onValueChange,
    singleLine = singleLine,
    placeholder = {
      Text(
        text = placeholder,
        style = textStyle,
        color = palette.textMuted,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    },
    textStyle = textStyle.copy(color = palette.textPrimary),
    keyboardOptions = keyboardOptions,
    keyboardActions = keyboardActions,
    shape = RoundedCornerShape(16.dp),
    colors =
      OutlinedTextFieldDefaults.colors(
        focusedContainerColor = palette.surfaceInput,
        unfocusedContainerColor = palette.surfaceInput,
        focusedBorderColor = palette.accentBg,
        unfocusedBorderColor = palette.borderCard,
        cursorColor = palette.accentBg,
      ),
    modifier = modifier,
  )
}

@Composable
fun ConfirmModalDialog(
  state: ConfirmDialogState?,
  onDismiss: () -> Unit,
) {
  if (state == null) return
  val palette = LocalSmartSheetColors.current
  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor =
      if (palette.isDark) Color(0xFF1F2438) else Color(0xFFFFFFFF),
    titleContentColor = palette.textPrimary,
    textContentColor = palette.textSecondary,
    shape = RoundedCornerShape(24.dp),
    title = {
      Text(
        text = state.title,
        style = MaterialTheme.typography.titleLarge,
      )
    },
    text = {
      Text(
        text = state.message,
        style = MaterialTheme.typography.bodyMedium,
      )
    },
    confirmButton = {
      Button(
        onClick = {
          state.onConfirm()
          onDismiss()
        },
        colors =
          ButtonDefaults.buttonColors(
            containerColor = palette.errorColor,
            contentColor = Color.White,
          ),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.testTag("confirm_dialog_accept"),
      ) {
        Text("بله، تایید می‌کنم", style = MaterialTheme.typography.labelLarge)
      }
    },
    dismissButton = {
      TextButton(
        onClick = onDismiss,
        modifier = Modifier.testTag("confirm_dialog_cancel"),
      ) {
        Text(
          "انصراف",
          style = MaterialTheme.typography.labelLarge,
          color = palette.textSecondary,
        )
      }
    },
  )
}

@Composable
fun ToastOverlay(toast: ToastMessage?, modifier: Modifier = Modifier) {
  val palette = LocalSmartSheetColors.current
  AnimatedVisibility(
    visible = toast != null,
    enter = fadeIn() + slideInVertically { -it },
    exit = fadeOut() + slideOutVertically { -it },
    modifier = modifier,
  ) {
    if (toast != null) {
      val (bg, border, textCol) =
        when (toast.type) {
          ToastType.SUCCESS ->
            Triple(palette.successContainer.copy(alpha = 0.94f), palette.successBorder, palette.textPrimary)
          ToastType.WARNING ->
            Triple(palette.warningContainer.copy(alpha = 0.94f), palette.warningBorder, palette.textPrimary)
          ToastType.ERROR ->
            Triple(palette.errorContainer.copy(alpha = 0.94f), palette.errorBorder, palette.textPrimary)
          ToastType.INFO ->
            Triple(palette.surfaceHeader, palette.borderCard, palette.textPrimary)
        }
      Surface(
        shape = RoundedCornerShape(16.dp),
        color = bg,
        border = BorderStroke(1.dp, border),
        shadowElevation = 8.dp,
        modifier = Modifier.padding(horizontal = 20.dp),
      ) {
        Text(
          text = toast.message,
          style = MaterialTheme.typography.labelLarge,
          color = textCol,
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
        )
      }
    }
  }
}
