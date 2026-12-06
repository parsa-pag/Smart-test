package com.example

import com.example.model.ExamUiState
import com.example.model.QuestionStatus
import com.example.util.PersianUtils
import org.junit.Assert.assertEquals
import org.junit.Test

class ExamLogicUnitTest {

  @Test
  fun testPersianAndEnglishDigitConversions() {
    assertEquals("۱۷۹۸ تا ۱۸۳۲", PersianUtils.toPersianDigits("1798 تا 1832"))
    assertEquals("1798", PersianUtils.toEnglishDigits("۱۷۹۸"))
    assertEquals("۰۵:۰۹", PersianUtils.formatTimeMMSS(309))
    assertEquals("۰۱:۰۱:۰۱", PersianUtils.formatTimeMMSS(3661))
    assertEquals("۶۶.۶۷٪", PersianUtils.formatPercentPersian(66.6666))
    assertEquals("۱۰۰٪", PersianUtils.formatPercentPersian(100.0))
  }

  @Test
  fun testJalaliDateConversion() {
    assertEquals("۲۳ آبان ۱۴۰۵", PersianUtils.toJalaliDateString(2026, 11, 14))
    assertEquals("۱ فروردین ۱۴۰۳", PersianUtils.toJalaliDateString(2024, 3, 20))
  }

  @Test
  fun testReportGradingWithNegativeMarkingAndDeletedQuestions() {
    val state =
      ExamUiState(
        questionCount = 5,
        startNumber = 101,
        negativeMarking = true,
        userAnswers = mapOf(1 to 2, 2 to 3, 3 to 1), // Q1 correct, Q2 wrong, Q3 blank vs key, Q4 blank, Q5 deleted
        answerKey = mapOf(1 to 2, 2 to 1, 3 to 0, 4 to 4, 5 to 2),
      )

    val report = state.computeReport()
    // Q1: user=2, key=2 -> CORRECT
    // Q2: user=3, key=1 -> WRONG
    // Q3: key=0 -> DELETED
    // Q4: user=null, key=4 -> BLANK
    // Q5: user=null, key=2 -> BLANK
    assertEquals(1, report.correct)
    assertEquals(1, report.wrong)
    assertEquals(2, report.blank)
    assertEquals(1, report.deletedCount)
    assertEquals(4, report.validTotal)

    // raw = 1/4 = 25%
    assertEquals(25.0, report.rawPercent, 0.001)
    // neg = (1*3 - 1) / (4*3) = 2 / 12 = 16.6667%
    assertEquals(16.6667, report.negPercent, 0.01)
    assertEquals(16.6667, report.primaryPercent, 0.01)

    assertEquals(101, report.items[0].displayNumber)
    assertEquals(QuestionStatus.CORRECT, report.items[0].status)
    assertEquals(QuestionStatus.WRONG, report.items[1].status)
    assertEquals(QuestionStatus.DELETED, report.items[2].status)
    assertEquals(QuestionStatus.BLANK, report.items[3].status)
  }
}
