package com.smarttestsheet.app.widget;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;
import android.os.Bundle;
import android.util.Log;
import android.widget.RemoteViews;

import com.smarttestsheet.app.SmartStudyWidgetProvider;

/**
 * Targeted widget update coordinator. Rebuilds ONLY widgets affected by a given event
 * (avoiding unnecessary global redraws and battery drain).
 */
public final class WidgetUpdateManager {
    private static final String TAG = "WidgetUpdateManager";
    private static final long DB_REFRESH_DEBOUNCE_MS = 350L;
    private static volatile long lastDbRefreshMs = 0L;

    private WidgetUpdateManager() {}

    public static void updateSingleWidget(Context context, int appWidgetId) {
        if (context == null || appWidgetId <= 0) return;
        try {
            AppWidgetManager awm = AppWidgetManager.getInstance(context);
            AppWidgetProviderInfo info = awm.getAppWidgetInfo(appWidgetId);
            if (info == null || info.provider == null) return;
            WidgetSnapshot snap = WidgetDataRepository.load(context);
            updateWidgetWithSnapshot(context, awm, appWidgetId, info.provider.getClassName(), snap);
        } catch (Exception e) {
            Log.w(TAG, "Failed updating widget id=" + appWidgetId, e);
        }
    }

    public static void onTimerChanged(Context context) {
        if (context == null) return;
        WidgetSnapshot snap = WidgetDataRepository.load(context);
        updateProvider(context, TimerWidgetProvider.class, snap);
        updateProvider(context, DashboardWidgetProvider.class, snap);
        updateProvider(context, StatsWidgetProvider.class, snap);
        updateProvider(context, StreakWidgetProvider.class, snap);
        updateProvider(context, QuickActionsWidgetProvider.class, snap);
        updateProvider(context, SmartStudyWidgetProvider.class, snap);
    }

    public static void onTasksChanged(Context context) {
        if (context == null) return;
        WidgetSnapshot snap = WidgetDataRepository.load(context);
        updateProvider(context, ScheduleWidgetProvider.class, snap);
        updateProvider(context, StatsWidgetProvider.class, snap);
        updateProvider(context, DashboardWidgetProvider.class, snap);
        updateProvider(context, SmartStudyWidgetProvider.class, snap);
    }

    public static void onDatabaseChanged(Context context) {
        if (context == null) return;
        long now = System.currentTimeMillis();
        if (now - lastDbRefreshMs < DB_REFRESH_DEBOUNCE_MS) return;
        lastDbRefreshMs = now;
        refreshAll(context);
    }

    public static void refreshAll(Context context) {
        if (context == null) return;
        try {
            WidgetSnapshot snap = WidgetDataRepository.load(context);
            updateProvider(context, SmartStudyWidgetProvider.class, snap);
            updateProvider(context, TimerWidgetProvider.class, snap);
            updateProvider(context, ScheduleWidgetProvider.class, snap);
            updateProvider(context, StatsWidgetProvider.class, snap);
            updateProvider(context, CountdownWidgetProvider.class, snap);
            updateProvider(context, StreakWidgetProvider.class, snap);
            updateProvider(context, AiAssistantWidgetProvider.class, snap);
            updateProvider(context, QuickActionsWidgetProvider.class, snap);
            updateProvider(context, DashboardWidgetProvider.class, snap);
        } catch (Exception e) {
            Log.w(TAG, "refreshAll failed", e);
        }
    }

    public static boolean hasAnyPinnedWidget(Context context) {
        if (context == null) return false;
        AppWidgetManager awm = AppWidgetManager.getInstance(context);
        Class<?>[] providers = {
                SmartStudyWidgetProvider.class, TimerWidgetProvider.class, ScheduleWidgetProvider.class,
                StatsWidgetProvider.class, CountdownWidgetProvider.class, StreakWidgetProvider.class,
                AiAssistantWidgetProvider.class, QuickActionsWidgetProvider.class, DashboardWidgetProvider.class
        };
        for (Class<?> cls : providers) {
            int[] ids = awm.getAppWidgetIds(new ComponentName(context, cls));
            if (ids != null && ids.length > 0) return true;
        }
        return false;
    }

    public static void updateProvider(Context context, Class<?> providerClass) {
        if (context == null || providerClass == null) return;
        updateProvider(context, providerClass, WidgetDataRepository.load(context));
    }

    public static void updateProvider(Context context, Class<?> providerClass, WidgetSnapshot snap) {
        if (context == null || providerClass == null || snap == null) return;
        AppWidgetManager awm = AppWidgetManager.getInstance(context);
        int[] ids = awm.getAppWidgetIds(new ComponentName(context, providerClass));
        if (ids == null || ids.length == 0) return;
        for (int id : ids) {
            updateWidgetWithSnapshot(context, awm, id, providerClass.getName(), snap);
        }
    }

    public static void updateWidgetWithSnapshot(
            Context context, AppWidgetManager awm, int appWidgetId, String providerClassName, WidgetSnapshot snap
    ) {
        Bundle options = awm.getAppWidgetOptions(appWidgetId);
        WidgetConfigStore.WidgetConfig cfg = WidgetConfigStore.load(context, appWidgetId);
        RemoteViews rv = buildRemoteViews(context, appWidgetId, providerClassName, options, snap, cfg);
        if (rv != null) {
            awm.updateAppWidget(appWidgetId, rv);
        }
    }

    public static RemoteViews buildRemoteViews(
            Context context, int appWidgetId, String providerClassName,
            Bundle options, WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        if (TimerWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetRenderer.renderTimer(context, appWidgetId, options, snap, cfg);
        }
        if (ScheduleWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetSecondaryRenderer.renderSchedule(context, appWidgetId, options, snap, cfg);
        }
        if (StatsWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetRenderer.renderStats(context, appWidgetId, options, snap, cfg);
        }
        if (CountdownWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetRenderer.renderCountdown(context, appWidgetId, options, snap, cfg);
        }
        if (StreakWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetRenderer.renderStreak(context, appWidgetId, options, snap, cfg);
        }
        if (AiAssistantWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetSecondaryRenderer.renderAiAssistant(context, appWidgetId, options, snap, cfg);
        }
        if (QuickActionsWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetSecondaryRenderer.renderQuickActions(context, appWidgetId, options, snap, cfg);
        }
        if (DashboardWidgetProvider.class.getName().equals(providerClassName)) {
            return WidgetSecondaryRenderer.renderDashboard(context, appWidgetId, options, snap, cfg);
        }
        return WidgetRenderer.renderLegacySummary(context, appWidgetId, options, snap, cfg);
    }
}
