package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.AppDatabase
import com.example.data.ExamRepository
import com.example.model.ExamStage
import com.example.ui.components.ConfirmModalDialog
import com.example.ui.components.ExamStageScreen
import com.example.ui.components.HistorySheet
import com.example.ui.components.KeyStageScreen
import com.example.ui.components.ReportStageScreen
import com.example.ui.components.SetupStageScreen
import com.example.ui.components.SmartAmbientBackground
import com.example.ui.components.SmartHeaderBar
import com.example.ui.components.StageStepperRow
import com.example.ui.components.ToastOverlay
import com.example.ui.theme.SmartTestSheetTheme
import com.example.ui.viewmodel.ExamViewModel

class MainActivity : ComponentActivity() {

  private val viewModel: ExamViewModel by viewModels {
    val db = AppDatabase.getInstance(applicationContext)
    val repo = ExamRepository(applicationContext, db.examHistoryDao())
    ExamViewModel.Factory(repo)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      val uiState by viewModel.uiState.collectAsStateWithLifecycle()
      val toast by viewModel.toast.collectAsStateWithLifecycle()
      val confirmDialog by viewModel.confirmDialog.collectAsStateWithLifecycle()
      val showHistory by viewModel.showHistorySheet.collectAsStateWithLifecycle()
      val historyList by viewModel.examHistory.collectAsStateWithLifecycle()

      // BackHandler for multi-stage navigation
      BackHandler(enabled = uiState.stage != ExamStage.SETUP) {
        when (uiState.stage) {
          ExamStage.EXAM -> viewModel.backToSetup()
          ExamStage.KEY -> viewModel.returnToExamSheet()
          ExamStage.REPORT -> viewModel.editAnswerKeyFromReport()
          ExamStage.SETUP -> Unit
        }
      }

      SmartTestSheetTheme(themeId = uiState.theme) {
        SmartTestSheetRoot(
          uiState = uiState,
          historyCount = historyList.size,
          viewModel = viewModel,
        )

        ConfirmModalDialog(
          state = confirmDialog,
          onDismiss = viewModel::dismissConfirmDialog,
        )

        HistorySheet(
          visible = showHistory,
          history = historyList,
          onDismiss = viewModel::closeHistorySheet,
          onLoadReport = viewModel::loadHistoryReport,
          onRetake = viewModel::retakeFromHistory,
          onDeleteItem = viewModel::deleteHistoryRecord,
          onClearAll = viewModel::confirmClearAllHistory,
        )

        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
          ToastOverlay(
            toast = toast,
            modifier = Modifier.padding(top = 84.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun SmartTestSheetRoot(
  uiState: com.example.model.ExamUiState,
  historyCount: Int,
  viewModel: ExamViewModel,
) {
  SmartAmbientBackground(
    modifier =
      Modifier
        .fillMaxSize()
        .focusable()
        .onPreviewKeyEvent { event ->
          if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
          val action =
            when (event.key) {
              Key.One, Key.NumPad1 -> "1"
              Key.Two, Key.NumPad2 -> "2"
              Key.Three, Key.NumPad3 -> "3"
              Key.Four, Key.NumPad4 -> "4"
              Key.Zero, Key.NumPad0, Key.Backspace, Key.Delete -> "CLEAR"
              Key.F -> "FLAG"
              Key.DirectionDown, Key.DirectionLeft -> "NEXT"
              Key.DirectionUp, Key.DirectionRight -> "PREV"
              else -> null
            }
          if (action != null) viewModel.handleHardwareKey(action) else false
        }
  ) {
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
      val isCompact = maxWidth < 680.dp

      Column(modifier = Modifier.fillMaxSize()) {
        SmartHeaderBar(
          currentStage = uiState.stage,
          currentTheme = uiState.theme,
          historyCount = historyCount,
          showCompactBadge = isCompact,
          onSelectTheme = viewModel::setTheme,
          onNewExamClick = viewModel::confirmStartNewExam,
          onHistoryClick = viewModel::openHistorySheet,
        )

        if (!isCompact) {
          Box(modifier = Modifier.fillMaxWidth().padding(top = 14.dp)) {
            StageStepperRow(currentStage = uiState.stage)
          }
        }

        AnimatedContent(
          targetState = uiState.stage,
          transitionSpec = { fadeIn() togetherWith fadeOut() },
          label = "stageTransition",
          modifier = Modifier.weight(1f).fillMaxWidth(),
        ) { stage ->
          when (stage) {
            ExamStage.SETUP ->
              SetupStageScreen(
                state = uiState,
                onTitleChange = viewModel::updateExamTitle,
                onQuestionCountChange = viewModel::setQuestionCount,
                onAdjustQuestionCount = viewModel::adjustQuestionCount,
                onUpdateTestRange = viewModel::updateTestRange,
                onTimerModeSelect = viewModel::setTimerMode,
                onCountdownMinutesChange = viewModel::setCountdownMinutes,
                onStartExam = viewModel::startExam,
                onNewExam = viewModel::confirmStartNewExam,
              )

            ExamStage.EXAM ->
              ExamStageScreen(
                state = uiState,
                onSelectOption = { q, opt -> viewModel.selectUserOption(q, opt, false) },
                onToggleFlag = viewModel::toggleFlagQuestion,
                onSetActiveQuestion = viewModel::setActiveQuestion,
                onSetFilter = viewModel::setExamFilter,
                onToggleTimerPause = viewModel::toggleTimerPause,
                onBackToSetup = viewModel::backToSetup,
                onClearAllAnswers = viewModel::confirmClearAllAnswers,
                onGoToKeyEntry = viewModel::goToKeyEntry,
              )

            ExamStage.KEY ->
              KeyStageScreen(
                state = uiState,
                onToggleNegativeMarking = viewModel::toggleNegativeMarking,
                onBulkKeyTextChange = viewModel::updateBulkKeyText,
                onApplyBulkKeyText = viewModel::applyBulkKeyText,
                onSelectKeyOption = { q, valOrZero -> viewModel.selectKeyOption(q, valOrZero, true) },
                onSetActiveQuestion = viewModel::setActiveQuestion,
                onReturnToExam = viewModel::returnToExamSheet,
                onGradeAndShowReport = viewModel::gradeAndShowReport,
              )

            ExamStage.REPORT ->
              ReportStageScreen(
                state = uiState,
                onSetReportFilter = viewModel::setReportFilter,
                onEditKey = viewModel::editAnswerKeyFromReport,
                onRetakeExam = viewModel::confirmRetakeExam,
                onStartNewExam = viewModel::confirmStartNewExam,
              )
          }
        }
      }
    }
  }
}
