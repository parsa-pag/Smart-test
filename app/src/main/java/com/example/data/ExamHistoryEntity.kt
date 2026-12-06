package com.example.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "exam_history")
data class ExamHistoryEntity(
  @PrimaryKey(autoGenerate = true) val id: Long = 0L,
  val title: String,
  val questionCount: Int,
  val startNumber: Int,
  val timerModeKey: String,
  val countdownMinutes: Int,
  val elapsedSeconds: Int,
  val negativeMarking: Boolean,
  val primaryPercent: Double,
  val rawPercent: Double,
  val negPercent: Double,
  val correctCount: Int,
  val wrongCount: Int,
  val blankCount: Int,
  val deletedCount: Int,
  val completedAtJalali: String,
  val userAnswersJson: String,
  val flaggedQuestionsJson: String,
  val answerKeyJson: String,
  val createdAtMillis: Long = System.currentTimeMillis(),
)
