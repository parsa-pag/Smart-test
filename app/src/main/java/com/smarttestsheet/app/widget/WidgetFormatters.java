package com.smarttestsheet.app.widget;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.Locale;

/**
 * Deterministic Persian RTL formatting, date-key normalization, and calendar math
 * (matching app/src/main/assets/index.html helpers).
 */
public final class WidgetFormatters {

    private static final char[] PERSIAN_DIGITS = {'۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'};
    private static final String[] SHORT_WEEKDAYS_SAT = {"ش", "ی", "د", "س", "چ", "پ", "ج"};

    private WidgetFormatters() {}

    public static String toPersianDigits(String input) {
        if (input == null || input.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c >= '0' && c <= '9') {
                sb.append(PERSIAN_DIGITS[c - '0']);
            } else if (c == '-') {
                sb.append('−');
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    public static String fa(long value) {
        return toPersianDigits(String.valueOf(value));
    }

    public static String toLatinDigits(String input) {
        if (input == null || input.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c >= '۰' && c <= '۹') {
                sb.append((char) ('0' + (c - '۰')));
            } else if (c >= '٠' && c <= '٩') {
                sb.append((char) ('0' + (c - '٠')));
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    /** Formats seconds as HH:MM:SS with Persian digits (or MM:SS when under an hour if compact). */
    public static String formatHMS(long totalSec) {
        long s = Math.max(0L, totalSec);
        long h = s / 3600L;
        long m = (s % 3600L) / 60L;
        long sec = s % 60L;
        return toPersianDigits(String.format(Locale.US, "%d:%02d:%02d", h, m, sec));
    }

    /** Compact duration like "۲س ۱۵د", "۴۵د", or "۰د". */
    public static String formatDurationCompact(long totalSec) {
        long s = Math.max(0L, totalSec);
        long totalMin = s / 60L;
        long h = totalMin / 60L;
        long m = totalMin % 60L;
        if (h > 0L && m > 0L) return fa(h) + "س " + fa(m) + "د";
        if (h > 0L) return fa(h) + " ساعت";
        return fa(m) + " دقیقه";
    }

    /** Short clock-like duration H:MM with Persian digits. */
    public static String formatHoursMinutes(long totalSec) {
        long s = Math.max(0L, totalSec);
        long totalMin = s / 60L;
        long h = totalMin / 60L;
        long m = totalMin % 60L;
        return toPersianDigits(String.format(Locale.US, "%d:%02d", h, m));
    }

    public static String formatPercent(int pct) {
        int safe = Math.max(0, Math.min(100, pct));
        return fa(safe) + "٪";
    }

    public static String currentDateKey(long nowMs, ZoneId zone) {
        ZoneId z = zone != null ? zone : ZoneId.systemDefault();
        return Instant.ofEpochMilli(nowMs).atZone(z).toLocalDate().toString();
    }

    public static String currentDateKey(long nowMs) {
        return currentDateKey(nowMs, ZoneId.systemDefault());
    }

    /**
     * Normalizes date keys like "2026-12-20", "2026/5/3", "۲۰۲۶-۱۲-۰۹", or ISO timestamps
     * into strict canonical "YYYY-MM-DD", returning "" when invalid.
     */
    public static String normalizeDateKey(String raw) {
        if (raw == null) return "";
        String s = toLatinDigits(raw).trim();
        if (s.isEmpty()) return "";
        int tIdx = s.indexOf('T');
        if (tIdx >= 8) {
            s = s.substring(0, tIdx).trim();
        }
        s = s.replace('/', '-');
        String[] parts = s.split("-");
        if (parts.length != 3) return "";
        try {
            int y = Integer.parseInt(parts[0].trim());
            int m = Integer.parseInt(parts[1].trim());
            int d = Integer.parseInt(parts[2].trim());
            if (y < 1900 || y > 2200) return "";
            LocalDate ld = LocalDate.of(y, m, d);
            return ld.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static LocalDate parseLocalDate(String rawDateKey) {
        String norm = normalizeDateKey(rawDateKey);
        if (norm.isEmpty()) return null;
        try {
            return LocalDate.parse(norm);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    /** Exact calendar-day delta (endDate - startDate), safe across DST, leap years, and timezones. */
    public static Integer calendarDaysBetween(String startDateKey, String endDateKey) {
        LocalDate start = parseLocalDate(startDateKey);
        LocalDate end = parseLocalDate(endDateKey);
        if (start == null || end == null) return null;
        long diff = ChronoUnit.DAYS.between(start, end);
        if (diff > Integer.MAX_VALUE || diff < Integer.MIN_VALUE) return null;
        return (int) diff;
    }

    /** Persian Saturday-start week (index 0 = Saturday .. 6 = Friday). */
    public static LocalDate weekStartSaturday(LocalDate date) {
        DayOfWeek dow = date.getDayOfWeek();
        int daysFromSat = (dow.getValue() + 1) % 7; // Mon=1->2, Sat=6->0, Sun=7->1
        return date.minusDays(daysFromSat);
    }

    public static String shortWeekdayLabelSatIndex(int satBasedIndex) {
        int idx = ((satBasedIndex % 7) + 7) % 7;
        return SHORT_WEEKDAYS_SAT[idx];
    }

    /** Converts HH:MM (with optional Persian digits) to minutes from midnight, or -1 if invalid. */
    public static int parseTimeMinutes(String hhmm) {
        if (hhmm == null) return -1;
        String clean = toLatinDigits(hhmm).trim();
        int colon = clean.indexOf(':');
        if (colon <= 0 || colon >= clean.length() - 1) return -1;
        try {
            int h = Integer.parseInt(clean.substring(0, colon).trim());
            int m = Integer.parseInt(clean.substring(colon + 1).trim());
            if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
            return h * 60 + m;
        } catch (Exception e) {
            return -1;
        }
    }

    public static long taskDurationSec(String fromTime, String toTime) {
        int f = parseTimeMinutes(fromTime);
        int t = parseTimeMinutes(toTime);
        if (f < 0 || t <= f) return 0L;
        return (t - f) * 60L;
    }

    /** Converts a Gregorian LocalDate into a compact Persian Jalali short string (e.g. "۲۹ آذر"). */
    public static String formatJalaliShort(LocalDate gDate) {
        if (gDate == null) return "";
        int[] j = gregorianToJalali(gDate.getYear(), gDate.getMonthValue(), gDate.getDayOfMonth());
        String[] months = {
                "", "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
                "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"
        };
        int m = Math.max(1, Math.min(12, j[1]));
        return fa(j[2]) + " " + months[m];
    }

    public static String formatJalaliFull(LocalDate gDate) {
        if (gDate == null) return "";
        int[] j = gregorianToJalali(gDate.getYear(), gDate.getMonthValue(), gDate.getDayOfMonth());
        String[] months = {
                "", "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
                "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"
        };
        int m = Math.max(1, Math.min(12, j[1]));
        return fa(j[2]) + " " + months[m] + " " + fa(j[0]);
    }

    /** Standard Borkowski Gregorian -> Jalali conversion. */
    public static int[] gregorianToJalali(int gy, int gm, int gd) {
        int[] gdm = {0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334};
        int gy2 = (gm > 2) ? (gy + 1) : gy;
        int days = 355666 + (365 * gy) + ((gy2 + 3) / 4) - ((gy2 + 99) / 100) + ((gy2 + 399) / 400) + gd + gdm[gm - 1];
        int jy = -1595 + (33 * (days / 12053));
        days %= 12053;
        jy += 4 * (days / 1461);
        days %= 1461;
        if (days > 365) {
            jy += (days - 1) / 365;
            days = (days - 1) % 365;
        }
        int jm, jd;
        if (days < 186) {
            jm = 1 + (days / 31);
            jd = 1 + (days % 31);
        } else {
            jm = 7 + ((days - 186) / 30);
            jd = 1 + ((days - 186) % 30);
        }
        return new int[]{jy, jm, jd};
    }

    public static String truncate(String s, int maxLen) {
        if (s == null) return "";
        String clean = s.trim();
        if (clean.length() <= maxLen || maxLen <= 1) return clean;
        return clean.substring(0, maxLen - 1) + "…";
    }
}
