package com.smarttestsheet.app.widget;

import android.app.PendingIntent;
import android.content.Context;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import com.smarttestsheet.app.R;

/**
 * Renders native RemoteViews for Schedule (2x2/4x2/4x4), AI Assistant (2x2/4x2),
 * Quick Actions (2x1/4x2), and customizable Dashboard (2x2/4x2/4x4) widgets.
 */
public final class WidgetSecondaryRenderer {

    private WidgetSecondaryRenderer() {}

    public static RemoteViews renderSchedule(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        WidgetRenderer.SizeBucket size = WidgetRenderer.resolveSizeBucket(options, WidgetRenderer.SizeBucket.MEDIUM_4X2);
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = WidgetRenderer.isLockScreenHost(options) && !cfg.showOnLockScreen;

        int layoutId = (size == WidgetRenderer.SizeBucket.SMALL_2X2 || size == WidgetRenderer.SizeBucket.COMPACT_2X1)
                ? R.layout.widget_schedule_2x2
                : (size == WidgetRenderer.SizeBucket.LARGE_4X4 ? R.layout.widget_schedule_4x4 : R.layout.widget_schedule_4x2);
        RemoteViews rv = new RemoteViews(context.getPackageName(), layoutId);
        WidgetRenderer.applyCardBackground(rv, p, size);
        rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.accent);
        rv.setInt(R.id.wBtnRefresh, "setColorFilter", p.textSecondary);
        rv.setOnClickPendingIntent(R.id.wBtnRefresh, WidgetDeepLink.createActionPendingIntent(
                context, WidgetRenderer.reqCode(appWidgetId, 1), WidgetActionReceiver.ACTION_WIDGET_REFRESH,
                appWidgetId, "", "", ""
        ));

        String countLabel = masked
                ? "خصوصی"
                : (WidgetFormatters.fa(snap.doneTodayTasks) + "/" + WidgetFormatters.fa(snap.totalTodayTasks) + " کار");
        rv.setTextViewText(R.id.wSchedCount, countLabel);
        rv.setTextColor(R.id.wSchedCount, p.textSecondary);

        if (size == WidgetRenderer.SizeBucket.SMALL_2X2 || size == WidgetRenderer.SizeBucket.COMPACT_2X1) {
            rv.setTextColor(R.id.wNextBadge, p.accent);
            if (masked) {
                rv.setTextViewText(R.id.wTaskTitle0, "محتوای برنامه پنهان است");
                rv.setTextViewText(R.id.wTaskMeta0, "برای باز کردن ضربه بزنید");
            } else if (snap.nextTask != null) {
                rv.setTextViewText(R.id.wTaskTitle0, WidgetFormatters.truncate(snap.nextTask.title, 34));
                rv.setTextViewText(R.id.wTaskMeta0, formatTaskMeta(snap.nextTask));
            } else if (!snap.todayTasks.isEmpty()) {
                rv.setTextViewText(R.id.wTaskTitle0, "همه برنامه‌های امروز انجام شد ✓");
                rv.setTextViewText(R.id.wTaskMeta0, WidgetFormatters.fa(snap.todayTasks.size()) + " مورد ثبت شده");
            } else {
                rv.setTextViewText(R.id.wTaskTitle0, "برنامه‌ای برای امروز ثبت نشده");
                rv.setTextViewText(R.id.wTaskMeta0, "برای افزودن ضربه بزنید");
            }
            rv.setTextColor(R.id.wTaskTitle0, p.textPrimary);
            rv.setTextColor(R.id.wTaskMeta0, p.textMuted);
            String tid = (!masked && snap.nextTask != null) ? snap.nextTask.id : "";
            rv.setOnClickPendingIntent(R.id.widgetRoot,
                    WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 0),
                            tid.isEmpty() ? WidgetDeepLink.ROUTE_TODAY : WidgetDeepLink.ROUTE_TASK_DETAIL, tid));
            return rv;
        }

        // Medium (3 rows) or Large (5 rows)
        rv.setTextViewText(R.id.wHeaderTitle, size == WidgetRenderer.SizeBucket.LARGE_4X4 ? ("برنامه امروز • " + snap.todayJalaliLabel) : "برنامه امروز");
        rv.setTextColor(R.id.wHeaderTitle, p.textPrimary);
        rv.setInt(R.id.wBtnPrev, "setColorFilter", p.textSecondary);
        rv.setInt(R.id.wBtnNext, "setColorFilter", p.textSecondary);

        if (size == WidgetRenderer.SizeBucket.LARGE_4X4) {
            rv.setProgressBar(R.id.wSchedProgress, 100, masked ? 0 : snap.taskCompletionPct, false);
            WidgetRenderer.applyProgressTint(rv, R.id.wSchedProgress, p.accent);
        }

        int pageSize = size == WidgetRenderer.SizeBucket.LARGE_4X4 ? 5 : 3;
        int totalTasks = masked ? 0 : snap.todayTasks.size();
        int maxPage = totalTasks > 0 ? (totalTasks - 1) / pageSize : 0;
        int page = Math.min(maxPage, WidgetConfigStore.getSchedulePage(context, appWidgetId));
        if (page != WidgetConfigStore.getSchedulePage(context, appWidgetId)) {
            WidgetConfigStore.setSchedulePage(context, appWidgetId, page);
        }

        rv.setOnClickPendingIntent(R.id.wBtnPrev, WidgetDeepLink.createActionPendingIntent(
                context, WidgetRenderer.reqCode(appWidgetId, 2), WidgetActionReceiver.ACTION_SCHEDULE_PREV,
                appWidgetId, "", "", ""
        ));
        rv.setOnClickPendingIntent(R.id.wBtnNext, WidgetDeepLink.createActionPendingIntent(
                context, WidgetRenderer.reqCode(appWidgetId, 3), WidgetActionReceiver.ACTION_SCHEDULE_NEXT,
                appWidgetId, "", "", ""
        ));

        int[] rowIds = {R.id.wTaskRow0, R.id.wTaskRow1, R.id.wTaskRow2, R.id.wTaskRow3, R.id.wTaskRow4};
        int[] iconIds = {R.id.wTaskIcon0, R.id.wTaskIcon1, R.id.wTaskIcon2, R.id.wTaskIcon3, R.id.wTaskIcon4};
        int[] titleIds = {R.id.wTaskTitle0, R.id.wTaskTitle1, R.id.wTaskTitle2, R.id.wTaskTitle3, R.id.wTaskTitle4};
        int[] metaIds = {R.id.wTaskMeta0, R.id.wTaskMeta1, R.id.wTaskMeta2, R.id.wTaskMeta3, R.id.wTaskMeta4};

        int startIdx = page * pageSize;
        for (int i = 0; i < pageSize; i++) {
            int dataIdx = startIdx + i;
            if (masked && i == 0) {
                rv.setViewVisibility(rowIds[i], View.VISIBLE);
                rv.setImageViewResource(iconIds[i], R.drawable.ic_w_lock);
                rv.setInt(iconIds[i], "setColorFilter", p.textMuted);
                rv.setTextViewText(titleIds[i], "برنامه در صفحه قفل پنهان است");
                rv.setTextViewText(metaIds[i], "");
                rv.setTextColor(titleIds[i], p.textSecondary);
                continue;
            }
            if (!masked && totalTasks == 0 && i == 0) {
                rv.setViewVisibility(rowIds[i], View.VISIBLE);
                rv.setImageViewResource(iconIds[i], R.drawable.ic_w_circle);
                rv.setInt(iconIds[i], "setColorFilter", p.accent);
                rv.setTextViewText(titleIds[i], "برنامه‌ای برای امروز ثبت نشده");
                rv.setTextViewText(metaIds[i], "افزودن کار");
                rv.setTextColor(titleIds[i], p.textPrimary);
                rv.setTextColor(metaIds[i], p.accent);
                rv.setOnClickPendingIntent(rowIds[i], WidgetDeepLink.createAppPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 4 + i), WidgetDeepLink.ROUTE_ADD_TASK, ""
                ));
                continue;
            }
            if (!masked && dataIdx < totalTasks) {
                WidgetSnapshot.TaskItem t = snap.todayTasks.get(dataIdx);
                rv.setViewVisibility(rowIds[i], View.VISIBLE);
                rv.setImageViewResource(iconIds[i], t.done ? R.drawable.ic_w_check : R.drawable.ic_w_circle);
                int iconTint = t.done ? p.success : (t.isNextUpcoming ? p.accent : WidgetThemePalette.parseColorSafe(t.subjectColorHex, p.accent));
                rv.setInt(iconIds[i], "setColorFilter", iconTint);

                String prefix = t.isNextUpcoming && !t.done ? "★ " : "";
                rv.setTextViewText(titleIds[i], prefix + WidgetFormatters.truncate(t.title, 34));
                rv.setTextColor(titleIds[i], t.done ? p.textMuted : p.textPrimary);
                rv.setTextViewText(metaIds[i], formatTaskMeta(t));
                rv.setTextColor(metaIds[i], t.isNextUpcoming && !t.done ? p.accent : p.textMuted);

                rv.setOnClickPendingIntent(rowIds[i], WidgetDeepLink.createAppPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 4 + i), WidgetDeepLink.ROUTE_TASK_DETAIL, t.id
                ));
            } else {
                rv.setViewVisibility(rowIds[i], View.GONE);
            }
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_TODAY, ""));
        return rv;
    }

    public static RemoteViews renderAiAssistant(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        WidgetRenderer.SizeBucket size = WidgetRenderer.resolveSizeBucket(options, WidgetRenderer.SizeBucket.MEDIUM_4X2);
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean compact = (size == WidgetRenderer.SizeBucket.SMALL_2X2 || size == WidgetRenderer.SizeBucket.COMPACT_2X1);

        RemoteViews rv = new RemoteViews(context.getPackageName(),
                compact ? R.layout.widget_ai_2x2 : R.layout.widget_ai_4x2);
        WidgetRenderer.applyCardBackground(rv, p, compact ? WidgetRenderer.SizeBucket.SMALL_2X2 : WidgetRenderer.SizeBucket.MEDIUM_4X2);

        rv.setTextColor(R.id.wAiHeader, p.textPrimary);
        if (!compact) {
            rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.accent);
            String status = snap.aiOfflineReady ? "آفلاین آماده" : "آماده";
            rv.setTextViewText(R.id.wAiStatusBadge, status);
            rv.setTextColor(R.id.wAiStatusBadge, snap.aiOfflineReady ? p.success : p.accent);

            if (cfg.showAiSuggestion && !snap.aiSuggestion.isEmpty()) {
                rv.setTextViewText(R.id.wAiSuggestion, WidgetFormatters.truncate(snap.aiSuggestion, 90));
                rv.setViewVisibility(R.id.wAiSuggestion, View.VISIBLE);
            } else if (snap.aiOfflineReady) {
                rv.setTextViewText(R.id.wAiSuggestion, "مدل آفلاین روی دستگاه آماده است. بدون نیاز به اینترنت سوال بپرسید.");
                rv.setViewVisibility(R.id.wAiSuggestion, View.VISIBLE);
            } else {
                rv.setTextViewText(R.id.wAiSuggestion, "میانبر مستقیم به معلم هوشمند، برنامه‌ریز، کوییز و فلش‌کارت.");
                rv.setViewVisibility(R.id.wAiSuggestion, View.VISIBLE);
            }
            rv.setTextColor(R.id.wAiSuggestion, p.textSecondary);

            rv.setInt(R.id.wAiTeacherIcon, "setColorFilter", p.accent);
            rv.setInt(R.id.wAiPlannerIcon, "setColorFilter", p.success);
            rv.setInt(R.id.wAiQuizIcon, "setColorFilter", p.warning);
            rv.setInt(R.id.wAiCardsIcon, "setColorFilter", p.accent);
            rv.setTextColor(R.id.wAiTeacherTxt, p.textPrimary);
            rv.setTextColor(R.id.wAiPlannerTxt, p.textPrimary);
            rv.setTextColor(R.id.wAiQuizTxt, p.textPrimary);
            rv.setTextColor(R.id.wAiCardsTxt, p.textPrimary);
        } else {
            rv.setTextColor(R.id.wAiTeacher, p.textPrimary);
            rv.setTextColor(R.id.wAiPlanner, p.textPrimary);
            rv.setTextColor(R.id.wAiQuiz, p.textPrimary);
            rv.setTextColor(R.id.wAiCards, p.textPrimary);
        }

        rv.setOnClickPendingIntent(R.id.wAiTeacher,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 1), WidgetDeepLink.ROUTE_AI_TEACHER, ""));
        rv.setOnClickPendingIntent(R.id.wAiPlanner,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 2), WidgetDeepLink.ROUTE_AI_PLANNER, ""));
        rv.setOnClickPendingIntent(R.id.wAiQuiz,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 3), WidgetDeepLink.ROUTE_AI_QUIZ, ""));
        rv.setOnClickPendingIntent(R.id.wAiCards,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 4), WidgetDeepLink.ROUTE_AI_FLASHCARDS, ""));
        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_AI_TEACHER, ""));
        return rv;
    }

    public static RemoteViews renderQuickActions(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        WidgetRenderer.SizeBucket size = WidgetRenderer.resolveSizeBucket(options, WidgetRenderer.SizeBucket.MEDIUM_4X2);
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean compact = (size == WidgetRenderer.SizeBucket.COMPACT_2X1);

        RemoteViews rv = new RemoteViews(context.getPackageName(),
                compact ? R.layout.widget_quick_2x1 : R.layout.widget_quick_4x2);
        WidgetRenderer.applyCardBackground(rv, p, compact ? WidgetRenderer.SizeBucket.COMPACT_2X1 : WidgetRenderer.SizeBucket.MEDIUM_4X2);

        String startAction = snap.timerState == WidgetSnapshot.TimerState.RUNNING
                ? WidgetActionReceiver.ACTION_TIMER_PAUSE
                : (snap.timerState == WidgetSnapshot.TimerState.PAUSED
                ? WidgetActionReceiver.ACTION_TIMER_RESUME
                : WidgetActionReceiver.ACTION_TIMER_START);
        PendingIntent startPi = WidgetDeepLink.createActionPendingIntent(
                context, WidgetRenderer.reqCode(appWidgetId, 1), startAction, appWidgetId,
                snap.activeSessionId, cfg.defaultTaskId, cfg.defaultSubjectId
        );
        rv.setOnClickPendingIntent(R.id.wQaStart, startPi);
        rv.setOnClickPendingIntent(R.id.wQaAdd,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 2), WidgetDeepLink.ROUTE_ADD_TASK, ""));
        rv.setOnClickPendingIntent(R.id.wQaAi,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 3), WidgetDeepLink.ROUTE_AI_TEACHER, ""));

        if (compact) {
            rv.setImageViewResource(R.id.wQaStart,
                    snap.timerState == WidgetSnapshot.TimerState.RUNNING ? R.drawable.ic_w_pause : R.drawable.ic_w_play);
            rv.setInt(R.id.wQaStart, "setColorFilter", p.accent);
            rv.setInt(R.id.wQaAdd, "setColorFilter", p.success);
            rv.setInt(R.id.wQaAi, "setColorFilter", p.warning);
        } else {
            rv.setImageViewResource(R.id.wQaStartIcon,
                    snap.timerState == WidgetSnapshot.TimerState.RUNNING ? R.drawable.ic_w_pause : R.drawable.ic_w_play);
            rv.setTextViewText(R.id.wQaStartTxt,
                    snap.timerState == WidgetSnapshot.TimerState.RUNNING ? "مکث" : (snap.timerState == WidgetSnapshot.TimerState.PAUSED ? "ادامه" : "شروع"));
            rv.setInt(R.id.wQaStartIcon, "setColorFilter", p.accent);
            rv.setInt(R.id.wQaTodayIcon, "setColorFilter", p.textPrimary);
            rv.setInt(R.id.wQaAddIcon, "setColorFilter", p.success);
            rv.setInt(R.id.wQaStatsIcon, "setColorFilter", p.accent);
            rv.setInt(R.id.wQaAiIcon, "setColorFilter", p.warning);
            rv.setInt(R.id.wQaExamIcon, "setColorFilter", p.accent);

            rv.setTextColor(R.id.wQaStartTxt, p.textPrimary);
            rv.setTextColor(R.id.wQaTodayTxt, p.textPrimary);
            rv.setTextColor(R.id.wQaAddTxt, p.textPrimary);
            rv.setTextColor(R.id.wQaStatsTxt, p.textPrimary);
            rv.setTextColor(R.id.wQaAiTxt, p.textPrimary);
            rv.setTextColor(R.id.wQaExamTxt, p.textPrimary);

            rv.setOnClickPendingIntent(R.id.wQaToday,
                    WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 4), WidgetDeepLink.ROUTE_TODAY, ""));
            rv.setOnClickPendingIntent(R.id.wQaStats,
                    WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 5), WidgetDeepLink.ROUTE_STATS, ""));
            rv.setOnClickPendingIntent(R.id.wQaExam,
                    WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 6), WidgetDeepLink.ROUTE_SETTINGS_EXAM, ""));
        }
        return rv;
    }

    public static RemoteViews renderDashboard(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        WidgetRenderer.SizeBucket size = WidgetRenderer.resolveSizeBucket(options, WidgetRenderer.SizeBucket.LARGE_4X4);
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = WidgetRenderer.isLockScreenHost(options) && !cfg.showOnLockScreen;

        int layoutId = (size == WidgetRenderer.SizeBucket.SMALL_2X2 || size == WidgetRenderer.SizeBucket.COMPACT_2X1)
                ? R.layout.widget_dashboard_2x2
                : (size == WidgetRenderer.SizeBucket.MEDIUM_4X2 ? R.layout.widget_dashboard_4x2 : R.layout.widget_dashboard_4x4);
        RemoteViews rv = new RemoteViews(context.getPackageName(), layoutId);
        WidgetRenderer.applyCardBackground(rv, p, size);

        String primaryAction = snap.timerState == WidgetSnapshot.TimerState.RUNNING
                ? WidgetActionReceiver.ACTION_TIMER_PAUSE
                : (snap.timerState == WidgetSnapshot.TimerState.PAUSED
                ? WidgetActionReceiver.ACTION_TIMER_RESUME
                : (snap.timerState == WidgetSnapshot.TimerState.BREAK
                ? WidgetActionReceiver.ACTION_TIMER_STOP
                : WidgetActionReceiver.ACTION_TIMER_START));
        String primaryLabel = snap.timerState == WidgetSnapshot.TimerState.RUNNING
                ? "⏸ مکث"
                : (snap.timerState == WidgetSnapshot.TimerState.PAUSED
                ? "▶ ادامه"
                : (snap.timerState == WidgetSnapshot.TimerState.BREAK ? "پایان" : "▶ شروع"));
        String stateLabel = snap.timerState == WidgetSnapshot.TimerState.RUNNING
                ? "در حال مطالعه"
                : (snap.timerState == WidgetSnapshot.TimerState.PAUSED
                ? "متوقف شده"
                : (snap.timerState == WidgetSnapshot.TimerState.BREAK ? "استراحت کوتاه" : "آماده مطالعه"));
        int stateColor = snap.timerState == WidgetSnapshot.TimerState.RUNNING
                ? p.success
                : (snap.timerState == WidgetSnapshot.TimerState.PAUSED ? p.warning : p.accent);

        PendingIntent timerPi = WidgetDeepLink.createActionPendingIntent(
                context, WidgetRenderer.reqCode(appWidgetId, 1), primaryAction, appWidgetId,
                snap.activeSessionId, cfg.defaultTaskId, cfg.defaultSubjectId
        );
        rv.setOnClickPendingIntent(R.id.wDashBtnTimer, timerPi);
        rv.setTextViewText(R.id.wDashBtnTimer, size == WidgetRenderer.SizeBucket.SMALL_2X2 && snap.timerState == WidgetSnapshot.TimerState.IDLE ? "▶ شروع مطالعه" : primaryLabel);
        rv.setTextColor(R.id.wDashBtnTimer, p.textPrimary);

        rv.setTextViewText(R.id.wDashTimerState, stateLabel);
        rv.setTextColor(R.id.wDashTimerState, stateColor);
        rv.setProgressBar(R.id.wDashProgress, 100, masked ? 0 : snap.dailyGoalPct, false);
        WidgetRenderer.applyProgressTint(rv, R.id.wDashProgress, p.accent);

        String countdownShort;
        String countdownNum;
        switch (snap.countdownState) {
            case UPCOMING:
                countdownNum = WidgetFormatters.fa(snap.daysUntilExam);
                countdownShort = WidgetFormatters.fa(snap.daysUntilExam) + " روز تا کنکور";
                break;
            case TODAY:
                countdownNum = "۰";
                countdownShort = "امروز روز کنکور است!";
                break;
            case PAST:
                countdownNum = "✓";
                countdownShort = "تاریخ کنکور گذشته";
                break;
            default:
                countdownNum = "—";
                countdownShort = "تاریخ کنکور تنظیم نشده";
                break;
        }

        if (size == WidgetRenderer.SizeBucket.SMALL_2X2 || size == WidgetRenderer.SizeBucket.COMPACT_2X1) {
            rv.setTextViewText(R.id.wDashToday, masked ? "🔒 پنهان" : WidgetFormatters.formatDurationCompact(snap.todayStudySec));
            rv.setTextColor(R.id.wDashToday, p.textPrimary);
            rv.setTextViewText(R.id.wDashCountdown, countdownShort);
            rv.setTextColor(R.id.wDashCountdown, p.textSecondary);
        } else {
            // Medium 4x2 or Large 4x4
            rv.setViewVisibility(R.id.wDashSecTimer, cfg.secTimer ? View.VISIBLE : View.GONE);
            WidgetRenderer.bindTimerChronoOrText(rv, R.id.wDashTimerText, R.id.wDashTimerChrono, snap, snap.snapshotTsMs, p.textPrimary);

            boolean showStop = (snap.timerState == WidgetSnapshot.TimerState.RUNNING || snap.timerState == WidgetSnapshot.TimerState.PAUSED);
            rv.setViewVisibility(R.id.wDashBtnStop, showStop ? View.VISIBLE : View.GONE);
            if (showStop) {
                rv.setInt(R.id.wDashBtnStop, "setColorFilter", p.danger);
                rv.setOnClickPendingIntent(R.id.wDashBtnStop, WidgetDeepLink.createActionPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 2), WidgetActionReceiver.ACTION_TIMER_STOP,
                        appWidgetId, snap.activeSessionId, "", ""
                ));
            }

            String nextLabel = masked
                    ? "برنامه بعدی: پنهان"
                    : (snap.nextTask != null ? ("بعدی: " + WidgetFormatters.truncate(snap.nextTask.title, 30)) : "همه برنامه‌ها انجام شد ✓");
            rv.setTextViewText(R.id.wDashNextTask, nextLabel);
            rv.setTextColor(R.id.wDashNextTask, p.textPrimary);
            rv.setTextViewText(R.id.wDashCountdown, countdownShort);
            rv.setTextColor(R.id.wDashCountdown, p.warning);

            if (size == WidgetRenderer.SizeBucket.LARGE_4X4) {
                rv.setTextViewText(R.id.wDashBrand, snap.appName);
                rv.setTextColor(R.id.wDashBrand, p.textPrimary);
                rv.setTextViewText(R.id.wDashDate, snap.todayJalaliLabel);
                rv.setTextColor(R.id.wDashDate, p.textMuted);

                rv.setViewVisibility(R.id.wDashSecProgress, cfg.secProgress ? View.VISIBLE : View.GONE);
                rv.setViewVisibility(R.id.wDashSecNextTask, cfg.secNextTask ? View.VISIBLE : View.GONE);
                rv.setViewVisibility(R.id.wDashSecCountdown, cfg.secCountdown ? View.VISIBLE : View.GONE);
                rv.setViewVisibility(R.id.wDashSecWeekly, cfg.secWeekly ? View.VISIBLE : View.GONE);

                rv.setTextViewText(R.id.wDashToday, masked
                        ? "آمار در صفحه قفل پنهان است"
                        : ("مطالعه امروز: " + WidgetFormatters.formatDurationCompact(snap.todayStudySec)));
                rv.setTextColor(R.id.wDashToday, p.textPrimary);
                rv.setTextViewText(R.id.wDashGoalPct, masked ? "—" : WidgetFormatters.formatPercent(snap.dailyGoalPct));
                rv.setTextColor(R.id.wDashGoalPct, p.accent);

                rv.setInt(R.id.wDashTaskIcon, "setColorFilter", p.accent);
                rv.setTextColor(R.id.wDashNextLbl, p.textMuted);
                rv.setTextViewText(R.id.wDashCountdownNum, countdownNum);
                rv.setTextColor(R.id.wDashCountdownNum, p.warning);
                rv.setTextViewText(R.id.wDashCountdown, snap.countdownState == WidgetSnapshot.CountdownState.UPCOMING ? "روز تا کنکور" : countdownShort);
                rv.setTextColor(R.id.wDashCountdown, p.textSecondary);

                rv.setTextViewText(R.id.wDashWeekly, masked ? "—" : WidgetFormatters.formatDurationCompact(snap.weekStudySec));
                rv.setTextColor(R.id.wDashWeekly, p.textPrimary);
                rv.setTextViewText(R.id.wDashWeeklyLbl, masked ? "هفته" : ("هفته • استمرار " + WidgetFormatters.fa(snap.streakDays) + " روز"));
                rv.setTextColor(R.id.wDashWeeklyLbl, p.textMuted);

                rv.setOnClickPendingIntent(R.id.wDashSecNextTask, WidgetDeepLink.createAppPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 3),
                        snap.nextTask != null ? WidgetDeepLink.ROUTE_TASK_DETAIL : WidgetDeepLink.ROUTE_TODAY,
                        snap.nextTask != null ? snap.nextTask.id : ""
                ));
                rv.setOnClickPendingIntent(R.id.wDashSecCountdown, WidgetDeepLink.createAppPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 4), WidgetDeepLink.ROUTE_SETTINGS_EXAM, ""
                ));
                rv.setOnClickPendingIntent(R.id.wDashSecWeekly, WidgetDeepLink.createAppPendingIntent(
                        context, WidgetRenderer.reqCode(appWidgetId, 5), WidgetDeepLink.ROUTE_STATS, ""
                ));
            }
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, WidgetRenderer.reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_TODAY, ""));
        return rv;
    }

    private static String formatTaskMeta(WidgetSnapshot.TaskItem t) {
        if ("time".equals(t.mode) && !t.fromTime.isEmpty() && !t.toTime.isEmpty()) {
            String range = WidgetFormatters.toPersianDigits(t.fromTime + " تا " + t.toTime);
            return t.durationSec > 0 ? (range + " • " + WidgetFormatters.formatDurationCompact(t.durationSec)) : range;
        }
        if (t.durationSec > 0) {
            return WidgetFormatters.formatDurationCompact(t.durationSec);
        }
        return t.subjectName;
    }
}
