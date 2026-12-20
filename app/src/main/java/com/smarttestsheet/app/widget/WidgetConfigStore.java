package com.smarttestsheet.app.widget;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/**
 * Per-instance configuration storage for Android home screen widgets.
 * Persists independently per appWidgetId and survives reboot/app upgrades.
 */
public final class WidgetConfigStore {

    private static final String PREFS_NAME = "sts_widget_configs_v1";
    private static final String KEY_PREFIX = "cfg_";
    private static final String PAGE_PREFIX = "page_";

    public static final class WidgetConfig {
        public final String appearanceMode; // theme | dark | light | transparent | accent
        public final int transparencyPct;   // 0..70
        public final boolean showTarget;
        public final boolean showOnLockScreen;
        public final boolean showAiSuggestion;
        public final String defaultSubjectId;
        public final String defaultTaskId;
        public final boolean secTimer;
        public final boolean secProgress;
        public final boolean secNextTask;
        public final boolean secCountdown;
        public final boolean secWeekly;

        public WidgetConfig(
                String appearanceMode, int transparencyPct,
                boolean showTarget, boolean showOnLockScreen, boolean showAiSuggestion,
                String defaultSubjectId, String defaultTaskId,
                boolean secTimer, boolean secProgress, boolean secNextTask,
                boolean secCountdown, boolean secWeekly
        ) {
            this.appearanceMode = WidgetThemePalette.normalizeAppearanceMode(appearanceMode);
            this.transparencyPct = Math.max(0, Math.min(70, transparencyPct));
            this.showTarget = showTarget;
            this.showOnLockScreen = showOnLockScreen;
            this.showAiSuggestion = showAiSuggestion;
            this.defaultSubjectId = defaultSubjectId != null ? defaultSubjectId.trim() : "";
            this.defaultTaskId = defaultTaskId != null ? defaultTaskId.trim() : "";
            this.secTimer = secTimer;
            this.secProgress = secProgress;
            this.secNextTask = secNextTask;
            this.secCountdown = secCountdown;
            this.secWeekly = secWeekly;
        }

        public static WidgetConfig defaults() {
            return new WidgetConfig(
                    WidgetThemePalette.MODE_THEME,
                    0,
                    true,
                    false, // Privacy-safe default: hide sensitive stats on lock screen
                    true,
                    "",
                    "",
                    true,
                    true,
                    true,
                    true,
                    true
            );
        }

        public JSONObject toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("appearance", appearanceMode);
                obj.put("transparency", transparencyPct);
                obj.put("showTarget", showTarget);
                obj.put("showLock", showOnLockScreen);
                obj.put("showAiTip", showAiSuggestion);
                obj.put("subjectId", defaultSubjectId);
                obj.put("taskId", defaultTaskId);
                obj.put("secTimer", secTimer);
                obj.put("secProgress", secProgress);
                obj.put("secNextTask", secNextTask);
                obj.put("secCountdown", secCountdown);
                obj.put("secWeekly", secWeekly);
            } catch (Exception ignored) {
            }
            return obj;
        }

        public static WidgetConfig fromJson(String raw) {
            if (raw == null || raw.isEmpty()) return defaults();
            try {
                JSONObject o = new JSONObject(raw);
                return new WidgetConfig(
                        o.optString("appearance", WidgetThemePalette.MODE_THEME),
                        o.optInt("transparency", 0),
                        o.optBoolean("showTarget", true),
                        o.optBoolean("showLock", false),
                        o.optBoolean("showAiTip", true),
                        o.optString("subjectId", ""),
                        o.optString("taskId", ""),
                        o.optBoolean("secTimer", true),
                        o.optBoolean("secProgress", true),
                        o.optBoolean("secNextTask", true),
                        o.optBoolean("secCountdown", true),
                        o.optBoolean("secWeekly", true)
                );
            } catch (Exception e) {
                return defaults();
            }
        }
    }

    private WidgetConfigStore() {}

    public static WidgetConfig load(Context context, int appWidgetId) {
        if (context == null || appWidgetId <= 0) return WidgetConfig.defaults();
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return WidgetConfig.fromJson(prefs.getString(KEY_PREFIX + appWidgetId, null));
    }

    public static void save(Context context, int appWidgetId, WidgetConfig config) {
        if (context == null || appWidgetId <= 0 || config == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_PREFIX + appWidgetId, config.toJson().toString()).commit();
    }

    public static void delete(Context context, int[] appWidgetIds) {
        if (context == null || appWidgetIds == null || appWidgetIds.length == 0) return;
        SharedPreferences.Editor ed = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit();
        for (int id : appWidgetIds) {
            ed.remove(KEY_PREFIX + id);
            ed.remove(PAGE_PREFIX + id);
        }
        ed.apply();
    }

    public static int getSchedulePage(Context context, int appWidgetId) {
        if (context == null || appWidgetId <= 0) return 0;
        return Math.max(0, context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getInt(PAGE_PREFIX + appWidgetId, 0));
    }

    public static void setSchedulePage(Context context, int appWidgetId, int page) {
        if (context == null || appWidgetId <= 0) return;
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putInt(PAGE_PREFIX + appWidgetId, Math.max(0, page))
                .apply();
    }
}
