package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.example.data.ExamHistoryEntity
import com.example.ui.theme.LocalSmartSheetColors
import com.example.util.PersianUtils

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistorySheet(
  visible: Boolean,
  history: List<ExamHistoryEntity>,
  onDismiss: () -> Unit,
  onLoadReport: (ExamHistoryEntity) -> Unit,
  onRetake: (ExamHistoryEntity) -> Unit,
  onDeleteItem: (Long) -> Unit,
  onClearAll: () -> Unit,
) {
  if (!visible) return
  val palette = LocalSmartSheetColors.current
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = if (palette.isDark) Color(0xFF1A1F33) else Color(0xFFFFFFFF),
    contentColor = palette.textPrimary,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            imageVector = Icons.Rounded.History,
            contentDescription = null,
            tint = palette.accentBg,
            modifier = Modifier.size(22.dp),
          )
          Text(
            text = "تاریخچه کارنامه‌های ذخیره‌شده",
            style = MaterialTheme.typography.titleLarge,
            color = palette.textPrimary,
          )
        }

        if (history.isNotEmpty()) {
          TextButton(onClick = onClearAll, modifier = Modifier.testTag("clear_history_button")) {
            Text(
              text = "پاک کردن همه",
              style = MaterialTheme.typography.labelLarge,
              color = palette.errorColor,
            )
          }
        }
      }

      if (history.isEmpty()) {
        Box(
          modifier = Modifier.fillMaxWidth().padding(vertical = 36.dp),
          contentAlignment = Alignment.Center,
        ) {
          Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Icon(
              imageVector = Icons.Rounded.History,
              contentDescription = null,
              tint = palette.textMuted,
              modifier = Modifier.size(48.dp),
            )
            Text(
              text = "هنوز هیچ کارنامه‌ای ذخیره نشده است",
              style = MaterialTheme.typography.titleSmall,
              color = palette.textSecondary,
            )
            Text(
              text = "پس از تصحیح هر آزمون، کارنامه شما به صورت خودکار اینجا ثبت می‌شود.",
              style = MaterialTheme.typography.bodySmall,
              color = palette.textMuted,
            )
          }
        }
      } else {
        LazyColumn(
          modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
          contentPadding = PaddingValues(bottom = 12.dp),
        ) {
          items(items = history, key = { it.id }) { item ->
            HistoryRecordCard(
              item = item,
              onLoadReport = { onLoadReport(item) },
              onRetake = { onRetake(item) },
              onDelete = { onDeleteItem(item.id) },
            )
          }
        }
      }
    }
  }
}

@Composable
private fun HistoryRecordCard(
  item: ExamHistoryEntity,
  onLoadReport: () -> Unit,
  onRetake: () -> Unit,
  onDelete: () -> Unit,
) {
  val palette = LocalSmartSheetColors.current
  val percentColor =
    when {
      item.primaryPercent >= 75 -> palette.successColor
      item.primaryPercent >= 50 -> palette.infoColor
      item.primaryPercent >= 25 -> palette.warningColor
      else -> palette.errorColor
    }

  Surface(
    shape = RoundedCornerShape(18.dp),
    color = palette.surfaceCard,
    border = BorderStroke(1.dp, palette.borderCard),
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
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = item.title,
            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.ExtraBold),
            color = palette.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text =
              "${item.completedAtJalali} • ${PersianUtils.toPersianDigits(item.questionCount)} سوال",
            style = MaterialTheme.typography.bodySmall,
            color = palette.textMuted,
          )
        }

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = percentColor.copy(alpha = 0.16f),
          ) {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
              Text(
                text = PersianUtils.formatPercentPersian(item.primaryPercent),
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Black),
                color = percentColor,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
              )
            }
          }
          IconButton(onClick = onDelete, modifier = Modifier.size(48.dp)) {
            Icon(
              imageVector = Icons.Rounded.DeleteOutline,
              contentDescription = "حذف کارنامه",
              tint = palette.textMuted,
              modifier = Modifier.size(20.dp),
            )
          }
        }
      }

      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
          text = "✓ ${PersianUtils.toPersianDigits(item.correctCount)} صحیح",
          style = MaterialTheme.typography.labelSmall,
          color = palette.successColor,
        )
        Text(
          text = "✗ ${PersianUtils.toPersianDigits(item.wrongCount)} غلط",
          style = MaterialTheme.typography.labelSmall,
          color = palette.errorColor,
        )
        Text(
          text = "— ${PersianUtils.toPersianDigits(item.blankCount)} نزده",
          style = MaterialTheme.typography.labelSmall,
          color = palette.textSecondary,
        )
      }

      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SmartSecondaryButton(
          text = "مشاهده کارنامه",
          onClick = onLoadReport,
          modifier = Modifier.weight(1f),
          leadingIcon = {
            Icon(
              imageVector = Icons.Rounded.Visibility,
              contentDescription = null,
              tint = palette.textPrimary,
              modifier = Modifier.size(16.dp),
            )
          },
        )
        SmartSecondaryButton(
          text = "تکرار آزمون",
          onClick = onRetake,
          modifier = Modifier.weight(1f),
          leadingIcon = {
            Icon(
              imageVector = Icons.Rounded.Refresh,
              contentDescription = null,
              tint = palette.textPrimary,
              modifier = Modifier.size(16.dp),
            )
          },
        )
      }
      Spacer(Modifier.height(0.dp))
    }
  }
}
