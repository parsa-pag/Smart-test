package com.example.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.data.ExamHistoryEntity
import com.example.data.ExamRepository
import com.example.model.AppThemeId
import com.example.model.ConfirmDialogState
import com.example.model.ExamFilter
import com.example.model.ExamStage
import com.example.model.ExamUiState
import com.example.model.ReportFilter
import com.example.model.TimerMode
import com.example.model.ToastMessage
import com.example.model.ToastType
import com.example.util.PersianUtils
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class ExamViewModel(private val repository: ExamRepository) : ViewModel() {

  private val _uiState = MutableStateFlow(ExamUiState())
  val uiState: StateFlow<ExamUiState> = _uiState.asStateFlow()

  private val _toast = MutableStateFlow<ToastMessage?>(null)
  val toast: StateFlow<ToastMessage?> = _toast.asStateFlow()

  private val _confirmDialog = MutableStateFlow<ConfirmDialogState?>(null)
  val confirmDialog: StateFlow<ConfirmDialogState?> = _confirmDialog.asStateFlow()

  private val _showHistorySheet = MutableStateFlow(false)
  val showHistorySheet: StateFlow<Boolean> = _showHistorySheet.asStateFlow()

  val examHistory: StateFlow<List<ExamHistoryEntity>> =
    repository.examHistory.stateIn(
      scope = viewModelScope,
      started = SharingStarted.WhileSubscribed(5000),
      initialValue = emptyList(),
    )

  private var timerJob: Job? = null
  private var toastJob: Job? = null

  init {
    viewModelScope.launch {
      val loaded = repository.loadSavedState()
      _uiState.value = loaded
      if (loaded.stage == ExamStage.EXAM) {
        startOrResumeTimer()
      }
    }
  }

  private fun persistCurrentState() {
    val snapshot = _uiState.value
    viewModelScope.launch { repository.saveState(snapshot) }
  }

  fun showToast(message: String, type: ToastType = ToastType.INFO) {
    toastJob?.cancel()
    _toast.value = ToastMessage(System.currentTimeMillis(), message, type)
    toastJob =
      viewModelScope.launch {
        delay(2800)
        _toast.value = null
      }
  }

  fun dismissToast() {
    toastJob?.cancel()
    _toast.value = null
  }

  fun dismissConfirmDialog() {
    _confirmDialog.value = null
  }

  fun openHistorySheet() {
    _showHistorySheet.value = true
  }

  fun closeHistorySheet() {
    _showHistorySheet.value = false
  }

  fun setTheme(theme: AppThemeId) {
    _uiState.update { it.copy(theme = theme) }
    persistCurrentState()
  }

  fun updateExamTitle(title: String) {
    _uiState.update { it.copy(examTitle = title.take(80)) }
    persistCurrentState()
  }

  fun setQuestionCount(rawCount: Int) {
    val clamped = rawCount.coerceIn(1, 500)
    _uiState.update { it.copy(questionCount = clamped) }
    persistCurrentState()
  }

  fun adjustQuestionCount(delta: Int) {
    val next = (_uiState.value.questionCount + delta).coerceIn(1, 500)
    setQuestionCount(next)
  }

  fun updateTestRange(firstNum: Int?, lastNum: Int?): String? {
    if (firstNum == null || firstNum < 0) return null
    if (lastNum == null) {
      _uiState.update { it.copy(startNumber = firstNum) }
      persistCurrentState()
      return null
    }
    if (lastNum < firstNum) {
      return "شماره تست آخر باید بزرگ‌تر از اول باشد"
    }
    val span = lastNum - firstNum + 1
    if (span > 500) {
      return "حداکثر ۵۰۰ تست در هر آزمون مجاز است"
    }
    _uiState.update { it.copy(startNumber = firstNum, questionCount = span) }
    persistCurrentState()
    return null
  }

  fun setTimerMode(mode: TimerMode) {
    _uiState.update { it.copy(timerMode = mode) }
    persistCurrentState()
  }

  fun setCountdownMinutes(minutes: Int) {
    val clamped = minutes.coerceIn(1, 300)
    _uiState.update { it.copy(countdownMinutes = clamped) }
    persistCurrentState()
  }

  fun startExam() {
    val current = _uiState.value
    val countVal = current.questionCount.coerceIn(1, 500)
    val minsVal = current.countdownMinutes.coerceIn(1, 300)
    val remaining = if (current.elapsedSeconds == 0) minsVal * 60 else current.remainingSeconds

    val trimmedAnswers = current.userAnswers.filterKeys { it in 1..countVal }
    val trimmedFlags = current.flaggedQuestions.filterTo(mutableSetOf()) { it in 1..countVal }
    val trimmedKey = current.answerKey.filterKeys { it in 1..countVal }
    val activeQ = current.activeQuestion.coerceIn(1, countVal)

    _uiState.update {
      it.copy(
        questionCount = countVal,
        countdownMinutes = minsVal,
        remainingSeconds = remaining,
        userAnswers = trimmedAnswers,
        flaggedQuestions = trimmedFlags,
        answerKey = trimmedKey,
        activeQuestion = activeQ,
        timerPaused = false,
        stage = ExamStage.EXAM,
      )
    }
    persistCurrentState()
    startOrResumeTimer()
  }

  fun backToSetup() {
    stopTimer()
    _uiState.update { it.copy(stage = ExamStage.SETUP) }
    persistCurrentState()
  }

  fun goToKeyEntry() {
    stopTimer()
    _uiState.update { it.copy(stage = ExamStage.KEY, activeQuestion = 1) }
    persistCurrentState()
  }

  fun returnToExamSheet() {
    _uiState.update { it.copy(stage = ExamStage.EXAM, activeQuestion = 1) }
    persistCurrentState()
    startOrResumeTimer()
  }

  fun toggleTimerPause() {
    _uiState.update { it.copy(timerPaused = !it.timerPaused) }
    persistCurrentState()
  }

  private fun startOrResumeTimer() {
    stopTimer()
    val current = _uiState.value
    if (current.timerMode == TimerMode.NONE || current.stage != ExamStage.EXAM) return

    timerJob =
      viewModelScope.launch {
        while (true) {
          delay(1000L)
          val s = _uiState.value
          if (s.stage != ExamStage.EXAM) break
          if (s.timerPaused) continue

          val nextElapsed = s.elapsedSeconds + 1
          var nextRemaining = s.remainingSeconds
          var reachedZero = false

          if (s.timerMode == TimerMode.COUNTDOWN && nextRemaining > 0) {
            nextRemaining -= 1
            if (nextRemaining == 0) {
              reachedZero = true
            }
          }

          _uiState.update {
            it.copy(elapsedSeconds = nextElapsed, remainingSeconds = nextRemaining)
          }
          if (reachedZero) {
            showToast("زمان آزمون به پایان رسید! می‌توانید پاسخ‌ها را نهایی کنید.", ToastType.WARNING)
          }
          if (nextElapsed % 5 == 0 || reachedZero) {
            persistCurrentState()
          }
        }
      }
  }

  private fun stopTimer() {
    timerJob?.cancel()
    timerJob = null
  }

  fun setActiveQuestion(qNum: Int) {
    val clamped = qNum.coerceIn(1, _uiState.value.questionCount)
    _uiState.update { it.copy(activeQuestion = clamped) }
  }

  fun selectUserOption(qNum: Int, optionNum: Int, advanceFocus: Boolean = false) {
    val current = _uiState.value
    val nextAnswers = current.userAnswers.toMutableMap()
    if (nextAnswers[qNum] == optionNum) {
      nextAnswers.remove(qNum)
    } else {
      nextAnswers[qNum] = optionNum
    }
    val nextFocus =
      if (advanceFocus && qNum < current.questionCount) qNum + 1 else qNum

    _uiState.update {
      it.copy(userAnswers = nextAnswers, activeQuestion = nextFocus)
    }
    persistCurrentState()
  }

  fun clearUserAnswer(qNum: Int) {
    val nextAnswers = _uiState.value.userAnswers.toMutableMap()
    nextAnswers.remove(qNum)
    _uiState.update { it.copy(userAnswers = nextAnswers) }
    persistCurrentState()
  }

  fun toggleFlagQuestion(qNum: Int) {
    val nextFlags = _uiState.value.flaggedQuestions.toMutableSet()
    if (!nextFlags.add(qNum)) {
      nextFlags.remove(qNum)
    }
    _uiState.update { it.copy(flaggedQuestions = nextFlags) }
    persistCurrentState()
  }

  fun setExamFilter(filter: ExamFilter) {
    _uiState.update { it.copy(examFilter = filter) }
    persistCurrentState()
  }

  fun confirmClearAllAnswers() {
    _confirmDialog.value =
      ConfirmDialogState(
        title = "پاک کردن تمام پاسخ‌ها",
        message = "آیا مطمئن هستید که می‌خواهید تمام گزینه‌های انتخاب‌شده در پاسخ‌برگ را پاک کنید؟",
        onConfirm = {
          _uiState.update {
            it.copy(
              userAnswers = emptyMap(),
              flaggedQuestions = emptySet(),
              activeQuestion = 1,
            )
          }
          persistCurrentState()
          showToast("تمام گزینه‌های پاسخ‌برگ پاک شدند.", ToastType.INFO)
        },
      )
  }

  fun selectKeyOption(qNum: Int, valOrZeroDeleted: Int, advanceFocus: Boolean = true) {
    val current = _uiState.value
    val nextKey = current.answerKey.toMutableMap()
    if (nextKey[qNum] == valOrZeroDeleted) {
      nextKey.remove(qNum)
    } else {
      nextKey[qNum] = valOrZeroDeleted
    }
    val nextFocus =
      if (advanceFocus && qNum < current.questionCount) qNum + 1 else qNum

    _uiState.update { it.copy(answerKey = nextKey, activeQuestion = nextFocus) }
    persistCurrentState()
  }

  fun clearKeyOption(qNum: Int) {
    val nextKey = _uiState.value.answerKey.toMutableMap()
    nextKey.remove(qNum)
    _uiState.update { it.copy(answerKey = nextKey) }
    persistCurrentState()
  }

  fun updateBulkKeyText(text: String) {
    _uiState.update { it.copy(bulkKeyText = text) }
  }

  fun applyBulkKeyText() {
    val normalized = PersianUtils.toEnglishDigits(_uiState.value.bulkKeyText)
    val tokens = Regex("[0-4]").findAll(normalized).map { it.value.toInt() }.toList()
    if (tokens.isEmpty()) {
      showToast("لطفاً اعداد معتبر ۱ تا ۴ (یا ۰ برای حذفی) وارد کنید.", ToastType.WARNING)
      return
    }
    val limit = minOf(tokens.size, _uiState.value.questionCount)
    val nextKey = _uiState.value.answerKey.toMutableMap()
    for (i in 0 until limit) {
      nextKey[i + 1] = tokens[i]
    }
    _uiState.update { it.copy(answerKey = nextKey) }
    persistCurrentState()
    showToast("کلید ${PersianUtils.toPersianDigits(limit)} سوال با موفقیت اعمال شد.", ToastType.SUCCESS)
  }

  fun toggleNegativeMarking(enabled: Boolean) {
    _uiState.update { it.copy(negativeMarking = enabled) }
    persistCurrentState()
  }

  fun gradeAndShowReport() {
    val s = _uiState.value
    val hasValidKey = (1..s.questionCount).any { q ->
      val v = s.answerKey[q]
      v != null && v in 1..4
    }
    if (!hasValidKey) {
      showToast("ابتدا حداقل کلید یک سوال (گزینه ۱ تا ۴) را وارد کنید.", ToastType.WARNING)
      return
    }

    stopTimer()
    val dateStr = PersianUtils.getCurrentJalaliDateString()
    val updated = s.copy(completedAt = dateStr, stage = ExamStage.REPORT)
    _uiState.value = updated
    persistCurrentState()

    viewModelScope.launch {
      repository.saveHistoryRecord(updated)
    }
  }

  fun setReportFilter(filter: ReportFilter) {
    _uiState.update { it.copy(reportFilter = filter) }
    persistCurrentState()
  }

  fun editAnswerKeyFromReport() {
    _uiState.update { it.copy(stage = ExamStage.KEY, activeQuestion = 1) }
    persistCurrentState()
  }

  fun confirmRetakeExam() {
    _confirmDialog.value =
      ConfirmDialogState(
        title = "تکرار همین آزمون",
        message = "پاسخ‌ها و زمان پاک می‌شوند ولی کلید و تنظیمات می‌مانند. ادامه می‌دهید؟",
        onConfirm = {
          _uiState.update {
            it.copy(
              userAnswers = emptyMap(),
              flaggedQuestions = emptySet(),
              elapsedSeconds = 0,
              remainingSeconds = it.countdownMinutes * 60,
              timerPaused = false,
              activeQuestion = 1,
              examFilter = ExamFilter.ALL,
              stage = ExamStage.EXAM,
            )
          }
          persistCurrentState()
          startOrResumeTimer()
        },
      )
  }

  fun confirmStartNewExam() {
    if (!_uiState.value.hasProgress()) {
      stopTimer()
      _uiState.update { it.copy(stage = ExamStage.SETUP) }
      persistCurrentState()
      return
    }

    _confirmDialog.value =
      ConfirmDialogState(
        title = "شروع آزمون جدید",
        message = "با شروع آزمون جدید، پاسخ‌ها، کلید و کارنامه فعلی پاک می‌شوند. آیا ادامه می‌دهید؟",
        onConfirm = {
          stopTimer()
          val current = _uiState.value
          _uiState.value =
            ExamUiState(
              theme = current.theme,
              negativeMarking = current.negativeMarking,
              stage = ExamStage.SETUP,
            )
          persistCurrentState()
          showToast("آماده شروع آزمون جدید هستید!", ToastType.INFO)
        },
      )
  }

  fun loadHistoryReport(entity: ExamHistoryEntity) {
    stopTimer()
    _uiState.value = repository.restoreStateFromHistory(entity, _uiState.value.theme)
    _showHistorySheet.value = false
    persistCurrentState()
    showToast("کارنامه ذخیره شده بارگذاری شد.", ToastType.INFO)
  }

  fun retakeFromHistory(entity: ExamHistoryEntity) {
    _uiState.value = repository.retakeStateFromHistory(entity, _uiState.value.theme)
    _showHistorySheet.value = false
    persistCurrentState()
    startOrResumeTimer()
    showToast("آزمون برای تکرار آماده شد.", ToastType.SUCCESS)
  }

  fun deleteHistoryRecord(id: Long) {
    viewModelScope.launch {
      repository.deleteHistoryById(id)
      showToast("مورد از تاریخچه حذف شد.", ToastType.INFO)
    }
  }

  fun confirmClearAllHistory() {
    _confirmDialog.value =
      ConfirmDialogState(
        title = "پاک کردن کل تاریخچه",
        message = "آیا مطمئن هستید که می‌خواهید تمام کارنامه‌های ذخیره‌شده را حذف کنید؟",
        onConfirm = {
          viewModelScope.launch {
            repository.clearAllHistory()
            showToast("تاریخچه کارنامه‌ها پاک شد.", ToastType.INFO)
          }
        },
      )
  }

  fun handleHardwareKey(digitOrAction: String): Boolean {
    val s = _uiState.value
    if (s.stage != ExamStage.EXAM && s.stage != ExamStage.KEY) return false

    return when (digitOrAction) {
      "1", "2", "3", "4" -> {
        val opt = digitOrAction.toInt()
        if (s.stage == ExamStage.EXAM) selectUserOption(s.activeQuestion, opt, true)
        else selectKeyOption(s.activeQuestion, opt, true)
        true
      }
      "CLEAR" -> {
        if (s.stage == ExamStage.EXAM) clearUserAnswer(s.activeQuestion)
        else clearKeyOption(s.activeQuestion)
        true
      }
      "FLAG" -> {
        if (s.stage == ExamStage.EXAM) {
          toggleFlagQuestion(s.activeQuestion)
          true
        } else false
      }
      "NEXT" -> {
        if (s.activeQuestion < s.questionCount) {
          setActiveQuestion(s.activeQuestion + 1)
          true
        } else false
      }
      "PREV" -> {
        if (s.activeQuestion > 1) {
          setActiveQuestion(s.activeQuestion - 1)
          true
        } else false
      }
      else -> false
    }
  }

  override fun onCleared() {
    super.onCleared()
    stopTimer()
  }

  class Factory(private val repository: ExamRepository) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
      return ExamViewModel(repository) as T
    }
  }
}
