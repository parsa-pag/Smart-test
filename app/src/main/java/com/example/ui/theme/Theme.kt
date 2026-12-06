package com.example.ui.theme

import android.app.Activity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.LayoutDirection
import androidx.core.view.WindowCompat
import com.example.model.AppThemeId

@Composable
fun SmartTestSheetTheme(
  themeId: AppThemeId,
  content: @Composable () -> Unit,
) {
  val palette = colorsForTheme(themeId)
  val colorScheme =
    if (palette.isDark) {
      darkColorScheme(
        primary = palette.accentBg,
        onPrimary = palette.accentText,
        secondary = palette.accentSecondary,
        onSecondary = palette.textPrimary,
        background = palette.bgGradientMid,
        onBackground = palette.textPrimary,
        surface = palette.surfaceCard,
        onSurface = palette.textPrimary,
        surfaceVariant = palette.surfaceElevated,
        onSurfaceVariant = palette.textSecondary,
        outline = palette.borderCard,
        outlineVariant = palette.borderSubtle,
        error = palette.errorColor,
      )
    } else {
      lightColorScheme(
        primary = palette.accentBg,
        onPrimary = palette.accentText,
        secondary = palette.accentSecondary,
        onSecondary = palette.textPrimary,
        background = palette.bgGradientMid,
        onBackground = palette.textPrimary,
        surface = palette.surfaceCard,
        onSurface = palette.textPrimary,
        surfaceVariant = palette.surfaceElevated,
        onSurfaceVariant = palette.textSecondary,
        outline = palette.borderCard,
        outlineVariant = palette.borderSubtle,
        error = palette.errorColor,
      )
    }

  val view = LocalView.current
  if (!view.isInEditMode) {
    SideEffect {
      val window = (view.context as? Activity)?.window
      if (window != null) {
        val controller = WindowCompat.getInsetsController(window, view)
        controller.isAppearanceLightStatusBars = !palette.isDark
        controller.isAppearanceLightNavigationBars = !palette.isDark
      }
    }
  }

  CompositionLocalProvider(
    LocalSmartSheetColors provides palette,
    LocalLayoutDirection provides LayoutDirection.Rtl,
  ) {
    MaterialTheme(colorScheme = colorScheme, typography = Typography, content = content)
  }
}
