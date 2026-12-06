package com.example.util

import java.util.Calendar
import kotlin.math.abs
import kotlin.math.roundToInt

object PersianUtils {
  private val persianDigits = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')

  fun toPersianDigits(input: Any?): String {
    if (input == null) return ""
    val raw = input.toString()
    val sb = StringBuilder(raw.length)
    for (ch in raw) {
      if (ch in '0'..'9') {
        sb.append(persianDigits[ch - '0'])
      } else {
        sb.append(ch)
      }
    }
    return sb.toString()
  }

  fun toEnglishDigits(input: String?): String {
    if (input.isNullOrEmpty()) return ""
    val sb = StringBuilder(input.length)
    for (ch in input) {
      when (ch) {
        in '۰'..'۹' -> sb.append(('0'.code + (ch - '۰')).toChar())
        in '٠'..'٩' -> sb.append(('0'.code + (ch - '٠')).toChar())
        else -> sb.append(ch)
      }
    }
    return sb.toString()
  }

  fun formatTimeMMSS(totalSeconds: Int): String {
    val safe = totalSeconds.coerceAtLeast(0)
    val hrs = safe / 3600
    val mins = (safe % 3600) / 60
    val secs = safe % 60
    val raw =
      if (hrs > 0) {
        "%02d:%02d:%02d".format(hrs, mins, secs)
      } else {
        "%02d:%02d".format(mins, secs)
      }
    return toPersianDigits(raw)
  }

  fun formatPercentPersian(num: Double): String {
    val rounded = (num * 100.0).roundToInt() / 100.0
    val formatted =
      if (abs(rounded - rounded.toLong().toDouble()) < 0.0001) {
        rounded.toLong().toString()
      } else {
        val text = "%.2f".format(java.util.Locale.US, rounded)
        text.trimEnd('0').trimEnd('.')
      }
    return toPersianDigits(formatted) + "٪"
  }

  private val persianMonths =
    arrayOf(
      "فروردین",
      "اردیبهشت",
      "خرداد",
      "تیر",
      "مرداد",
      "شهریور",
      "مهر",
      "آبان",
      "آذر",
      "دی",
      "بهمن",
      "اسفند",
    )

  fun getCurrentJalaliDateString(): String {
    val cal = Calendar.getInstance()
    return toJalaliDateString(
      cal.get(Calendar.YEAR),
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH),
    )
  }

  fun toJalaliDateString(gy: Int, gm: Int, gd: Int): String {
    val gdm = intArrayOf(0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334)
    val gy2 = if (gm > 2) gy + 1 else gy
    var days =
      355666 +
        (365 * gy) +
        ((gy2 + 3) / 4) -
        ((gy2 + 99) / 100) +
        ((gy2 + 399) / 400) +
        gd +
        gdm[gm - 1]
    var jy = -1595 + (33 * (days / 12053))
    days %= 12053
    jy += 4 * (days / 1461)
    days %= 1461
    if (days > 365) {
      jy += (days - 1) / 365
      days = (days - 1) % 365
    }
    val jm = if (days < 186) 1 + (days / 31) else 7 + ((days - 186) / 30)
    val jd = 1 + if (days < 186) (days % 31) else ((days - 186) % 30)
    val monthName = persianMonths[(jm - 1).coerceIn(0, 11)]
    return "${toPersianDigits(jd)} $monthName ${toPersianDigits(jy)}"
  }
}
