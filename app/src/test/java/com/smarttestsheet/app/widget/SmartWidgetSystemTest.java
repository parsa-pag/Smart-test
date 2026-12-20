package com.smarttestsheet.app.widget;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.RemoteViews;
import android.widget.TextView;

import com.smarttestsheet.app.BootReceiver;
import com.smarttestsheet.app.R;
import com.smarttestsheet.app.SmartStudyWidgetProvider;
import com.smarttestsheet.app.SmartTestDatabase;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartWidgetSystemTest {

    private Context context;
    private SmartTestDatabase db;
    private static final ZoneId TEHRAN = ZoneId.of("Asia/Tehran");

    @Before
    public void setUp() {
        context = RuntimeEnvironment.getApplication();
        db = SmartTestDatabase.getInstance(context);
        db.clearAll();
        context.getSharedPreferences("sts_widget_prefs", Context.MODE_PRIVATE).edit().clear().commit();
        context.getSharedPreferences("sts_widget_configs_v1", Context.MODE_PRIVATE).edit().clear().commit();
    }

    private long at(int year, int month, int day, int hour, int min) {
        return ZonedDateTime.of(year, month, day, hour, min, 0, 0, TEHRAN).toInstant().toEpochMilli();
    }

    private JSONObject baseDb() throws Exception {
        JSONObject root = new JSONObject();
        JSONObject settings = new JSONObject();
        settings.put("name", "PAG Smart Sheet");
        settings.put("theme", "midnight");
        settings.put("dailyGoalHours", 2.0);
        settings.put("examDate", "2027-06-25");
        root.put("settings", settings);
        root.put("meta", new JSONObject().put("updatedAt", 1000L));
        root.put("categories", new JSONArray()
                .put(new JSONObject().put("id", 1).put("name", "ریاضی").put("color", "#38bdf8"))
                .put(new JSONObject().put("id", 2).put("name", "فیزیک").put("color", "#22c55e")));
        root.put("tasks", new JSONArray());
        root.put("sessions", new JSONArray());
        root.put("exams", new JSONArray());
        root.put("studyAdjustments", new JSONArray());
        root.put("completedFocusSessions", new JSONArray());
        return root;
    }

    private void seedDb(JSONObject root) {
        assertTrue(db.putKv("sts_v5_db", root.toString()));
    }

    @Test
    public void timerLifecycle_startPauseResumeStop_persistsAndCreditsTask() throws Exception {
        JSONObject root = baseDb();
        root.getJSONArray("tasks").put(new JSONObject()
                .put("id", 101)
                .put("title", "مشتق و کاربرد")
                .put("kind", "day")
                .put("date", "2026-12-20")
                .put("mode", "live")
                .put("catId", 1)
                .put("spent", 0)
                .put("done", false));
        seedDb(root);

        long tStart = at(2026, 12, 20, 10, 0);
        WidgetTimerController.ActionResult started = WidgetTimerController.handleStart(
                context, db, "101", "1", tStart, TEHRAN, false
        );
        assertTrue(started.ok);
        assertFalse(started.sessionId.isEmpty());
        assertEquals("2026-12-20", started.studyDateKey);

        // Duplicate start while running must be rejected
        WidgetTimerController.ActionResult dupStart = WidgetTimerController.handleStart(
                context, db, "101", "1", tStart + 5_000L, TEHRAN, false
        );
        assertFalse(dupStart.ok);
        assertEquals("already_running", dupStart.reason);

        // Pause with mismatched sessionId must be rejected
        WidgetTimerController.ActionResult wrongPause = WidgetTimerController.handlePause(
                context, db, "wrong_sid", tStart + 10 * 60_000L, TEHRAN, false
        );
        assertFalse(wrongPause.ok);
        assertEquals("session_mismatch", wrongPause.reason);

        // Valid pause after 10 minutes
        long tPause = tStart + 10 * 60_000L;
        WidgetTimerController.ActionResult paused = WidgetTimerController.handlePause(
                context, db, started.sessionId, tPause, TEHRAN, false
        );
        assertTrue(paused.ok);

        // Duplicate pause rejected
        WidgetTimerController.ActionResult dupPause = WidgetTimerController.handlePause(
                context, db, started.sessionId, tPause + 1000L, TEHRAN, false
        );
        assertFalse(dupPause.ok);

        // Resume after 5 min break
        long tResume = tPause + 5 * 60_000L;
        WidgetTimerController.ActionResult resumed = WidgetTimerController.handleResume(
                context, db, started.sessionId, tResume, TEHRAN, false
        );
        assertTrue(resumed.ok);

        // Stop after another 20 minutes -> total 30 min = 1800s
        long tStop = tResume + 20 * 60_000L;
        WidgetTimerController.ActionResult stopped = WidgetTimerController.handleStop(
                context, db, started.sessionId, tStop, TEHRAN, false
        );
        assertTrue(stopped.ok);
        assertEquals(1800L, stopped.elapsedSec);

        // Duplicate stop rejected (no double commit)
        WidgetTimerController.ActionResult dupStop = WidgetTimerController.handleStop(
                context, db, started.sessionId, tStop + 1000L, TEHRAN, false
        );
        assertFalse(dupStop.ok);

        JSONObject saved = new JSONObject(db.getKv("sts_v5_db"));
        assertTrue(saved.isNull("focus"));
        assertEquals(1, saved.getJSONArray("sessions").length());
        assertEquals(1800L, saved.getJSONArray("sessions").getJSONObject(0).getLong("durationSec"));
        assertEquals(1800L, saved.getJSONArray("tasks").getJSONObject(0).getLong("spent"));
        assertTrue(saved.getJSONObject("meta").getJSONObject("completedFocusSessions").has(started.sessionId));
    }

    @Test
    public void overnightTimer_attributesAllDurationToStartDate() throws Exception {
        seedDb(baseDb());

        long tStart = at(2026, 12, 19, 23, 30);
        WidgetTimerController.ActionResult started = WidgetTimerController.handleStart(
                context, db, "", "1", tStart, TEHRAN, false
        );
        assertTrue(started.ok);
        assertEquals("2026-12-19", started.studyDateKey);

        long tPause = at(2026, 12, 19, 23, 50); // 20 min
        assertTrue(WidgetTimerController.handlePause(context, db, started.sessionId, tPause, TEHRAN, false).ok);

        long tResume = at(2026, 12, 20, 0, 5);
        assertTrue(WidgetTimerController.handleResume(context, db, started.sessionId, tResume, TEHRAN, false).ok);

        long tStop = at(2026, 12, 20, 0, 35); // +30 min = 50 min (3000s)
        WidgetTimerController.ActionResult stopped = WidgetTimerController.handleStop(
                context, db, started.sessionId, tStop, TEHRAN, false
        );
        assertTrue(stopped.ok);
        assertEquals("2026-12-19", stopped.studyDateKey);
        assertEquals(3000L, stopped.elapsedSec);

        // Verify Dec 20 shows 0s today, while Dec 19 shows 3000s
        String raw = db.getKv("sts_v5_db");
        WidgetSnapshot dec20 = WidgetDataRepository.parseSnapshot(raw, "PAG", at(2026, 12, 20, 9, 0), TEHRAN, false, false);
        WidgetSnapshot dec19 = WidgetDataRepository.parseSnapshot(raw, "PAG", at(2026, 12, 19, 23, 55), TEHRAN, false, false);
        assertEquals(0L, dec20.todayStudySec);
        assertEquals(3000L, dec19.todayStudySec);
    }

    @Test
    public void configStore_perInstancePersistenceAndCleanup() {
        WidgetConfigStore.WidgetConfig c1 = new WidgetConfigStore.WidgetConfig(
                WidgetThemePalette.MODE_DARK, 35, true, false, true, "1", "10", true, true, false, true, false
        );
        WidgetConfigStore.WidgetConfig c2 = new WidgetConfigStore.WidgetConfig(
                WidgetThemePalette.MODE_LIGHT, 10, false, true, false, "2", "", false, true, true, false, true
        );
        WidgetConfigStore.save(context, 101, c1);
        WidgetConfigStore.save(context, 202, c2);
        WidgetConfigStore.setSchedulePage(context, 101, 2);

        WidgetConfigStore.WidgetConfig loaded1 = WidgetConfigStore.load(context, 101);
        WidgetConfigStore.WidgetConfig loaded2 = WidgetConfigStore.load(context, 202);
        assertEquals(WidgetThemePalette.MODE_DARK, loaded1.appearanceMode);
        assertEquals(35, loaded1.transparencyPct);
        assertFalse(loaded1.showOnLockScreen);
        assertFalse(loaded1.secNextTask);
        assertEquals(2, WidgetConfigStore.getSchedulePage(context, 101));

        assertEquals(WidgetThemePalette.MODE_LIGHT, loaded2.appearanceMode);
        assertTrue(loaded2.showOnLockScreen);
        assertFalse(loaded2.showTarget);
        assertEquals(0, WidgetConfigStore.getSchedulePage(context, 202));

        WidgetConfigStore.delete(context, new int[]{101});
        WidgetConfigStore.WidgetConfig afterDelete = WidgetConfigStore.load(context, 101);
        assertEquals(WidgetThemePalette.MODE_THEME, afterDelete.appearanceMode);
        assertEquals(0, WidgetConfigStore.getSchedulePage(context, 101));
        // 202 unaffected
        assertEquals(WidgetThemePalette.MODE_LIGHT, WidgetConfigStore.load(context, 202).appearanceMode);
    }

    @Test
    public void konkurCountdown_handlesUpcomingTodayPastUnsetAndLeapYear() throws Exception {
        // Upcoming
        JSONObject root = baseDb();
        root.getJSONObject("settings").put("examDate", "2027-01-01");
        WidgetSnapshot upcoming = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 8, 0), TEHRAN, false, false
        );
        assertEquals(WidgetSnapshot.CountdownState.UPCOMING, upcoming.countdownState);
        assertEquals(12, upcoming.daysUntilExam);

        // Today
        root.getJSONObject("settings").put("examDate", "2026-12-20");
        WidgetSnapshot today = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 23, 50), TEHRAN, false, false
        );
        assertEquals(WidgetSnapshot.CountdownState.TODAY, today.countdownState);
        assertEquals(0, today.daysUntilExam);

        // Past
        root.getJSONObject("settings").put("examDate", "2026-12-10");
        WidgetSnapshot past = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 8, 0), TEHRAN, false, false
        );
        assertEquals(WidgetSnapshot.CountdownState.PAST, past.countdownState);
        assertEquals(-10, past.daysUntilExam);

        // Unset
        root.getJSONObject("settings").put("examDate", "");
        WidgetSnapshot unset = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 8, 0), TEHRAN, false, false
        );
        assertEquals(WidgetSnapshot.CountdownState.UNSET, unset.countdownState);

        // Leap year 2028-02-28 -> 2028-03-01 is 2 days
        assertEquals(Integer.valueOf(2), WidgetFormatters.calendarDaysBetween("2028-02-28", "2028-03-01"));
    }

    @Test
    public void statsConsistency_excludesNonOfficialAndAppliesDayScopedAdjustments() throws Exception {
        JSONObject root = baseDb();
        // Daily goal = 2h = 7200s
        root.getJSONArray("sessions")
                .put(new JSONObject().put("id", "s1").put("focusSessionId", "f1").put("studyDateKey", "2026-12-20").put("durationSec", 5400).put("updatedAt", 2))
                // Duplicate f1 with older updatedAt should be deduplicated
                .put(new JSONObject().put("id", "s1_dup").put("focusSessionId", "f1").put("studyDateKey", "2026-12-20").put("durationSec", 9999).put("updatedAt", 1))
                // Previous day met goal -> streak includes Dec 19
                .put(new JSONObject().put("id", "s2").put("focusSessionId", "f2").put("studyDateKey", "2026-12-19").put("durationSec", 7200).put("updatedAt", 2));

        // Day-scoped deduction on Dec 20 (-600s) and non-day adjustment (must NOT affect daily/weekly)
        root.getJSONArray("studyAdjustments")
                .put(new JSONObject().put("id", "adj1").put("scope", "day").put("dateKey", "2026-12-20").put("deductedSec", 600))
                .put(new JSONObject().put("id", "adj2").put("scope", "total").put("dateKey", "2026-12-20").put("deductedSec", 3000));

        // Tasks: 1 excluded from stats, 1 excluded from study time, 1 regular done, 1 regular remaining
        root.getJSONArray("tasks")
                .put(new JSONObject().put("id", 1).put("title", "وظیفه عادی ۱").put("kind", "day").put("date", "2026-12-20").put("mode", "time").put("from", "08:00").put("to", "09:00").put("done", true))
                .put(new JSONObject().put("id", 2).put("title", "وظیفه عادی ۲").put("kind", "day").put("date", "2026-12-20").put("mode", "time").put("from", "10:00").put("to", "11:00").put("done", false))
                .put(new JSONObject().put("id", 3).put("title", "آزمایشی AI").put("kind", "day").put("date", "2026-12-20").put("mode", "time").put("from", "12:00").put("to", "14:00").put("done", true).put("excludeFromStats", true))
                .put(new JSONObject().put("id", 4).put("title", "مرور بدون تایم").put("kind", "day").put("date", "2026-12-20").put("mode", "time").put("from", "15:00").put("to", "17:00").put("done", true).put("excludeFromStudyTime", true));

        // Exams: 1 official, 1 AI practice (excluded), 1 explicitly excluded
        root.getJSONArray("exams")
                .put(new JSONObject().put("id", "e1").put("title", "آزمون رسمی ۱"))
                .put(new JSONObject().put("id", "e2").put("title", "کوئیز AI").put("sourceType", "ai_practice"))
                .put(new JSONObject().put("id", "e3").put("title", "تمرینی").put("excludeFromOfficialStats", true));

        WidgetSnapshot snap = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 9, 30), TEHRAN, false, false
        );

        // Dec 20: session s1 (5400) + done time task #1 (3600) - day-scoped adj1 (600) = 8400
        // (s1_dup, excludeFromStats #3, excludeFromStudyTime #4, and scope=total adj2 are all excluded)
        assertEquals(8400L, snap.todayStudySec);
        assertEquals(15600L, snap.weekStudySec); // 8400 (Dec 20) + 7200 (Dec 19)
        assertEquals(1, snap.officialExamCount);
        assertEquals(2, snap.streakDays); // Both Dec 19 (7200) and Dec 20 (8400) met 2h goal
        assertEquals(7, snap.weekCalendar.size());
        assertEquals("ش", snap.weekCalendar.get(0).shortLabel);
        assertEquals("ج", snap.weekCalendar.get(6).shortLabel);
        assertTrue(snap.weekCalendar.get(0).goalMet);
        assertTrue(snap.weekCalendar.get(1).isToday);
        assertEquals("وظیفه عادی ۲", snap.nextTask != null ? snap.nextTask.title : "");
    }

    @Test
    public void corruptOrMissingDb_fallsBackGracefullyWithoutFakeData() {
        db.putKv("sts_v5_db", "{not-valid-json");
        WidgetSnapshot snap = WidgetDataRepository.load(context, at(2026, 12, 20, 10, 0), TEHRAN);
        assertNotNull(snap);
        assertEquals(0L, snap.todayStudySec);
        assertEquals(0, snap.totalTodayTasks);
        assertEquals(WidgetSnapshot.TimerState.IDLE, snap.timerState);
        assertEquals(WidgetSnapshot.CountdownState.UNSET, snap.countdownState);
        assertEquals("", snap.aiSuggestion);
    }

    @Test
    public void themesAndFormatters_supportAll41ThemesAndPersianFormatting() {
        assertEquals(41, WidgetThemePalette.getSupportedThemeCount());
        assertEquals("۱۲۳۴۵", WidgetFormatters.fa(12345));
        assertEquals("۱:۰۲:۰۳", WidgetFormatters.formatHMS(3723));
        assertEquals("۲۹ آذر", WidgetFormatters.formatJalaliShort(LocalDate.of(2026, 12, 20)));
        assertEquals("۲۹ آذر ۱۴۰۵", WidgetFormatters.formatJalaliFull(LocalDate.of(2026, 12, 20)));

        String[] sampleThemes = {"midnight", "aurora", "sakura", "obsidian", "nord", "dracula", "solarized"};
        for (String id : sampleThemes) {
            WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(id, WidgetThemePalette.MODE_THEME, 15);
            assertNotNull(p);
            assertNotNull(WidgetThemePalette.createCardBackground(p, 120, 60, 16f));
        }
        assertFalse(WidgetThemePalette.isKnownTheme("non_existent_theme_xyz"));
        assertNotNull(WidgetThemePalette.resolve("non_existent_theme_xyz", WidgetThemePalette.MODE_DARK, 0));
    }

    @Test
    public void lockScreenMasking_andDeepLinkSecurity() throws Exception {
        JSONObject root = baseDb();
        root.getJSONArray("sessions").put(
                new JSONObject().put("id", "s1").put("studyDateKey", "2026-12-20").put("durationSec", 5400)
        );
        WidgetSnapshot snap = WidgetDataRepository.parseSnapshot(
                root.toString(), "PAG", at(2026, 12, 20, 10, 0), TEHRAN, false, false
        );

        Bundle lockOpts = new Bundle();
        lockOpts.putInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY, AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD);
        assertTrue(WidgetRenderer.isLockScreenHost(lockOpts));

        WidgetConfigStore.WidgetConfig privateCfg = WidgetConfigStore.WidgetConfig.defaults();
        assertFalse(privateCfg.showOnLockScreen);

        RemoteViews maskedStats = WidgetRenderer.renderStats(context, 1, lockOpts, snap, privateCfg);
        FrameLayout container = new FrameLayout(context);
        View inflated = maskedStats.apply(context, container);
        TextView todayTxt = inflated.findViewById(R.id.wStatsToday);
        assertNotNull(todayTxt);
        assertTrue(todayTxt.getText().toString().contains("پنهان") || todayTxt.getText().toString().equals("—"));

        // Deep link allowlist & sanitization
        assertTrue(WidgetDeepLink.isAllowedRoute(WidgetDeepLink.ROUTE_AI_QUIZ));
        assertFalse(WidgetDeepLink.isAllowedRoute("javascript:alert(1)"));
        assertEquals(WidgetDeepLink.ROUTE_TODAY, WidgetDeepLink.sanitizeRoute("evil_route"));
        assertEquals("task_123", WidgetDeepLink.sanitizeTaskId("task_123"));
        assertEquals("", WidgetDeepLink.sanitizeTaskId("123;DROP TABLE"));

        PendingIntent pi = WidgetDeepLink.createAppPendingIntent(context, 901, WidgetDeepLink.ROUTE_STATS, "");
        assertNotNull(pi);
        assertTrue(pi.isImmutable());

        // Action receiver safely ignores unknown actions
        WidgetActionReceiver receiver = new WidgetActionReceiver();
        receiver.onReceive(context, new Intent("com.evil.UNKNOWN_ACTION"));
        assertFalse(WidgetActionReceiver.isValidAction("com.evil.UNKNOWN_ACTION"));
        assertTrue(WidgetActionReceiver.isValidAction(WidgetActionReceiver.ACTION_TIMER_START));
    }

    @Test
    public void sizeBuckets_andConcurrentTimerStarts_areThreadSafe() throws Exception {
        Bundle b21 = new Bundle();
        b21.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 110);
        b21.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 60);
        assertEquals(WidgetRenderer.SizeBucket.COMPACT_2X1, WidgetRenderer.resolveSizeBucket(b21, WidgetRenderer.SizeBucket.MEDIUM_4X2));

        Bundle b22 = new Bundle();
        b22.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 120);
        b22.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 120);
        assertEquals(WidgetRenderer.SizeBucket.SMALL_2X2, WidgetRenderer.resolveSizeBucket(b22, WidgetRenderer.SizeBucket.MEDIUM_4X2));

        Bundle b42 = new Bundle();
        b42.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250);
        b42.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110);
        assertEquals(WidgetRenderer.SizeBucket.MEDIUM_4X2, WidgetRenderer.resolveSizeBucket(b42, WidgetRenderer.SizeBucket.SMALL_2X2));

        Bundle b44 = new Bundle();
        b44.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250);
        b44.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 250);
        assertEquals(WidgetRenderer.SizeBucket.LARGE_4X4, WidgetRenderer.resolveSizeBucket(b44, WidgetRenderer.SizeBucket.MEDIUM_4X2));

        // Concurrent start test: exactly 1 succeeds out of 8 threads
        seedDb(baseDb());
        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch go = new CountDownLatch(1);
        CountDownLatch done = new CountDownLatch(threads);
        AtomicInteger wins = new AtomicInteger(0);
        long now = at(2026, 12, 20, 12, 0);
        List<WidgetTimerController.ActionResult> results = new ArrayList<>();
        for (int i = 0; i < threads; i++) {
            pool.submit(() -> {
                ready.countDown();
                try {
                    go.await();
                    WidgetTimerController.ActionResult r = WidgetTimerController.handleStart(context, db, "", "1", now, TEHRAN, false);
                    if (r.ok) wins.incrementAndGet();
                    synchronized (results) { results.add(r); }
                } catch (InterruptedException ignored) {
                } finally {
                    done.countDown();
                }
            });
        }
        ready.await();
        go.countDown();
        done.await();
        pool.shutdown();
        assertEquals(1, wins.get());
        assertEquals(threads, results.size());
    }

    @Test
    public void bootAndDateChangeReceiver_andLegacyCompat() {
        BootReceiver br = new BootReceiver();
        br.onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        br.onReceive(context, new Intent(Intent.ACTION_DATE_CHANGED));
        br.onReceive(context, new Intent(Intent.ACTION_TIMEZONE_CHANGED));
        br.onReceive(context, new Intent(Intent.ACTION_TIME_CHANGED));
        br.onReceive(context, new Intent(Intent.ACTION_MY_PACKAGE_REPLACED));

        SmartStudyWidgetProvider.saveAndUpdate(context, "{\"n\":\"PAG Smart Sheet\",\"p\":50,\"ps\":\"۵۰٪\",\"ds\":\"۱/۲ کار\",\"h\":\"۱:۰۰:۰۰\",\"l\":[\"✓ ریاضی\"]}");
        assertFalse(WidgetDataRepository.getLegacyWidgetPayload(context).isEmpty());

        // Verify all 8 new layouts + legacy inflate cleanly
        WidgetSnapshot snap = WidgetDataRepository.load(context, at(2026, 12, 20, 10, 0), TEHRAN);
        WidgetConfigStore.WidgetConfig cfg = WidgetConfigStore.WidgetConfig.defaults();
        Bundle opts42 = new Bundle();
        opts42.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280);
        opts42.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 120);
        FrameLayout parent = new FrameLayout(context);

        assertNotNull(WidgetRenderer.renderTimer(context, 1, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetRenderer.renderCountdown(context, 2, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetRenderer.renderStats(context, 3, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetRenderer.renderStreak(context, 4, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetRenderer.renderLegacySummary(context, 5, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetSecondaryRenderer.renderSchedule(context, 6, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetSecondaryRenderer.renderAiAssistant(context, 7, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetSecondaryRenderer.renderQuickActions(context, 8, opts42, snap, cfg).apply(context, parent));
        assertNotNull(WidgetSecondaryRenderer.renderDashboard(context, 9, opts42, snap, cfg).apply(context, parent));
        assertNull(WidgetSecondaryRenderer.renderAiAssistant(context, 10, opts42, snap, cfg).getPackage() == null ? "err" : null);
    }
}
