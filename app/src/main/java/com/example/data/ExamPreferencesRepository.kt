package com.example.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.model.AppThemeId
import com.example.model.ExamFilter
import com.example.model.ExamStage
import com.example.model.ExamUiState
import com.example.model.ReportFilter
import com.example.model.TimerMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import org.json.JSONArray
import org.json.JSONObject

private val Context.dataStore: DataStore<Preferences> by
  preferencesDataStore(name = "smart_test_sheet_prefs")

class ExamRepository(private val context: Context, private val historyDao: ExamHistoryDao) {

  private object PrefKeys {
    val ACTIVE_STATE_JSON = stringPreferencesKey("active_state_json")
  }

  val examHistory: Flow<List<ExamHistoryEntity>> = historyDao.getAllHistory()

  suspend fun loadSavedState(): ExamUiState {
    val prefs = context.dataStore.data.first()
    val raw = prefs[PrefKeys.ACTIVE_STATE_JSON] ?: return ExamUiState()
    return deserializeState(raw)
  }

  suspend fun saveState(state: ExamUiState) {
    val json = serializeState(state)
    context.dataStore.edit { prefs -> prefs[PrefKeys.ACTIVE_STATE_JSON] = json }
  }

  suspend fun saveHistoryRecord(state: ExamUiState) {
    val report = state.computeReport()
    val entity =
      ExamHistoryEntity(
        title = state.displayTitle(),
        questionCount = state.questionCount,
        startNumber = state.startNumber,
        timerModeKey = state.timerMode.key,
        countdownMinutes = state.countdownMinutes,
        elapsedSeconds = state.elapsedSeconds,
        negativeMarking = state.negativeMarking,
        primaryPercent = report.primaryPercent,
        rawPercent = report.rawPercent,
        negPercent = report.negPercent,
        correctCount = report.correct,
        wrongCount = report.wrong,
        blankCount = report.blank,
        deletedCount = report.deletedCount,
        completedAtJalali = state.completedAt.ifEmpty { "امروز" },
        userAnswersJson = mapToJsonString(state.userAnswers),
        flaggedQuestionsJson = setToJsonString(state.flaggedQuestions),
        answerKeyJson = mapToJsonString(state.answerKey),
      )
    historyDao.insertHistory(entity)
  }

  suspend fun deleteHistoryById(id: Long) {
    historyDao.deleteById(id)
  }

  suspend fun clearAllHistory() {
    historyDao.deleteAll()
  }

  fun restoreStateFromHistory(entity: ExamHistoryEntity, currentTheme: AppThemeId): ExamUiState {
    return ExamUiState(
      theme = currentTheme,
      stage = ExamStage.REPORT,
      examTitle = entity.title,
      questionCount = entity.questionCount,
      startNumber = entity.startNumber,
      timerMode = TimerMode.fromKey(entity.timerModeKey),
      countdownMinutes = entity.countdownMinutes,
      elapsedSeconds = entity.elapsedSeconds,
      remainingSeconds = (entity.countdownMinutes * 60 - entity.elapsedSeconds).coerceAtLeast(0),
      timerPaused = true,
      userAnswers = jsonStringToMap(entity.userAnswersJson),
      flaggedQuestions = jsonStringToSet(entity.flaggedQuestionsJson),
      answerKey = jsonStringToMap(entity.answerKeyJson),
      negativeMarking = entity.negativeMarking,
      activeQuestion = 1,
      examFilter = ExamFilter.ALL,
      reportFilter = ReportFilter.ALL,
      completedAt = entity.completedAtJalali,
    )
  }

  fun retakeStateFromHistory(entity: ExamHistoryEntity, currentTheme: AppThemeId): ExamUiState {
    return ExamUiState(
      theme = currentTheme,
      stage = ExamStage.EXAM,
      examTitle = entity.title,
      questionCount = entity.questionCount,
      startNumber = entity.startNumber,
      timerMode = TimerMode.fromKey(entity.timerModeKey),
      countdownMinutes = entity.countdownMinutes,
      elapsedSeconds = 0,
      remainingSeconds = entity.countdownMinutes * 60,
      timerPaused = false,
      userAnswers = emptyMap(),
      flaggedQuestions = emptySet(),
      answerKey = jsonStringToMap(entity.answerKeyJson),
      negativeMarking = entity.negativeMarking,
      activeQuestion = 1,
      examFilter = ExamFilter.ALL,
      reportFilter = ReportFilter.ALL,
      completedAt = "",
    )
  }

  private fun serializeState(state: ExamUiState): String {
    return JSONObject()
      .apply {
        put("theme", state.theme.storageKey)
        put("stage", state.stage.name)
        put("examTitle", state.examTitle)
        put("questionCount", state.questionCount)
        put("startNumber", state.startNumber)
        put("timerMode", state.timerMode.key)
        put("countdownMinutes", state.countdownMinutes)
        put("elapsedSeconds", state.elapsedSeconds)
        put("remainingSeconds", state.remainingSeconds)
        put("timerPaused", state.timerPaused)
        put("negativeMarking", state.negativeMarking)
        put("activeQuestion", state.activeQuestion)
        put("examFilter", state.examFilter.name)
        put("reportFilter", state.reportFilter.name)
        put("completedAt", state.completedAt)
        put("userAnswers", mapToJsonObject(state.userAnswers))
        put("answerKey", mapToJsonObject(state.answerKey))
        put("flaggedQuestions", JSONArray(state.flaggedQuestions.toList()))
      }
      .toString()
  }

  private fun deserializeState(raw: String): ExamUiState {
    return try {
      val obj = JSONObject(raw)
      ExamUiState(
        theme = AppThemeId.fromKey(obj.optString("theme")),
        stage = ExamStage.fromName(obj.optString("stage")),
        examTitle = obj.optString("examTitle", ""),
        questionCount = obj.optInt("questionCount", 30).coerceIn(1, 500),
        startNumber = obj.optInt("startNumber", 1).coerceAtLeast(0),
        timerMode = TimerMode.fromKey(obj.optString("timerMode")),
        countdownMinutes = obj.optInt("countdownMinutes", 45).coerceIn(1, 300),
        elapsedSeconds = obj.optInt("elapsedSeconds", 0).coerceAtLeast(0),
        remainingSeconds = obj.optInt("remainingSeconds", 45 * 60).coerceAtLeast(0),
        timerPaused = obj.optBoolean("timerPaused", false),
        negativeMarking = obj.optBoolean("negativeMarking", true),
        activeQuestion = obj.optInt("activeQuestion", 1).coerceAtLeast(1),
        examFilter =
          ExamFilter.entries.firstOrNull { it.name == obj.optString("examFilter") }
            ?: ExamFilter.ALL,
        reportFilter =
          ReportFilter.entries.firstOrNull { it.name == obj.optString("reportFilter") }
            ?: ReportFilter.ALL,
        completedAt = obj.optString("completedAt", ""),
        userAnswers = jsonObjectToMap(obj.optJSONObject("userAnswers")),
        answerKey = jsonObjectToMap(obj.optJSONObject("answerKey")),
        flaggedQuestions = jsonArrayToSet(obj.optJSONArray("flaggedQuestions")),
      )
    } catch (_: Exception) {
      ExamUiState()
    }
  }

  private fun mapToJsonObject(map: Map<Int, Int>): JSONObject {
    val obj = JSONObject()
    map.forEach { (k, v) -> obj.put(k.toString(), v) }
    return obj
  }

  private fun mapToJsonString(map: Map<Int, Int>): String = mapToJsonObject(map).toString()

  private fun setToJsonString(set: Set<Int>): String = JSONArray(set.toList()).toString()

  private fun jsonObjectToMap(obj: JSONObject?): Map<Int, Int> {
    if (obj == null) return emptyMap()
    val result = mutableMapOf<Int, Int>()
    val keys = obj.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      val intKey = k.toIntOrNull()
      if (intKey != null) {
        result[intKey] = obj.optInt(k)
      }
    }
    return result
  }

  private fun jsonStringToMap(raw: String): Map<Int, Int> {
    return try {
      jsonObjectToMap(JSONObject(raw))
    } catch (_: Exception) {
      emptyMap()
    }
  }

  private fun jsonArrayToSet(arr: JSONArray?): Set<Int> {
    if (arr == null) return emptySet()
    val result = mutableSetOf<Int>()
    for (i in 0 until arr.length()) {
      result.add(arr.optInt(i))
    }
    return result
  }

  private fun jsonStringToSet(raw: String): Set<Int> {
    return try {
      jsonArrayToSet(JSONArray(raw))
    } catch (_: Exception) {
      emptySet()
    }
  }
}
