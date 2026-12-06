package com.smarttestsheet.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

public class SmartStudyWidgetProvider extends AppWidgetProvider {
    private static final String PREFS_WIDGET = "sts_widget_prefs";
    private static final String KEY_WIDGET_JSON = "widget_json";

    public static void saveAndUpdate(Context context, String jsonPayload) {
        if (jsonPayload == null) return;
        context.getSharedPreferences(PREFS_WIDGET, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_WIDGET_JSON, jsonPayload)
                .apply();

        AppWidgetManager awm = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, SmartStudyWidgetProvider.class);
        int[] ids = awm.getAppWidgetIds(cn);
        if (ids != null && ids.length > 0) {
            for (int id : ids) {
                updateAppWidget(context, awm, id);
            }
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, appWidgetId);
        }
    }

    private static void updateAppWidget(Context context, AppWidgetManager awm, int appWidgetId) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_WIDGET, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_WIDGET_JSON, "");

        String appTitle = context.getString(R.string.app_name);
        int progress = 0;
        String percentText = "۰٪";
        String taskCountText = "۰/۰ تسک";
        String studyHours = "۰:۰۰:۰۰";
        StringBuilder lines = new StringBuilder();

        if (!raw.isEmpty()) {
            try {
                JSONObject obj = new JSONObject(raw);
                String n = obj.optString("n", "");
                if (!n.isEmpty()) appTitle = n;
                progress = Math.max(0, Math.min(100, obj.optInt("p", 0)));
                percentText = obj.optString("ps", "۰٪");
                taskCountText = obj.optString("ds", "۰/۰ تسک");
                studyHours = obj.optString("h", "۰:۰۰:۰۰");
                JSONArray list = obj.optJSONArray("l");
                if (list != null) {
                    for (int i = 0; i < Math.min(4, list.length()); i++) {
                        String line = list.optString(i, "");
                        if (!line.isEmpty()) {
                            if (lines.length() > 0) lines.append("\n");
                            lines.append(line);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }

        if (lines.length() == 0) {
            lines.append("برای مشاهده برنامه امروز ضربه بزنید");
        }

        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_study_summary);
        views.setTextViewText(R.id.widgetAppTitle, appTitle);
        views.setTextViewText(R.id.widgetStudyHours, studyHours);
        views.setTextViewText(R.id.widgetPercentText, percentText);
        views.setTextViewText(R.id.widgetTaskCountText, taskCountText);
        views.setProgressBar(R.id.widgetProgressBar, 100, progress, false);
        views.setTextViewText(R.id.widgetTasksList, lines.toString());

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                context, 4001, launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        views.setOnClickPendingIntent(R.id.widgetRoot, pi);

        awm.updateAppWidget(appWidgetId, views);
    }
}
