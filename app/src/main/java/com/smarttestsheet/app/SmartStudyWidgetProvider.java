package com.smarttestsheet.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.os.Bundle;

import com.smarttestsheet.app.widget.WidgetConfigStore;
import com.smarttestsheet.app.widget.WidgetDataRepository;
import com.smarttestsheet.app.widget.WidgetSnapshot;
import com.smarttestsheet.app.widget.WidgetUpdateManager;
import com.smarttestsheet.app.widget.WidgetUpdateScheduler;

/**
 * Backward-compatible legacy Study Summary Widget provider.
 * Preserves existing pinned widgets and the JS bridge saveAndUpdate(...) contract
 * while upgrading visuals and live data to the shared native WidgetUpdateManager.
 */
public class SmartStudyWidgetProvider extends AppWidgetProvider {

    public static void saveAndUpdate(Context context, String jsonPayload) {
        if (context == null || jsonPayload == null) return;
        WidgetDataRepository.saveLegacyWidgetPayload(context, jsonPayload);
        WidgetUpdateManager.onDatabaseChanged(context);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        WidgetSnapshot snap = WidgetDataRepository.load(context);
        for (int appWidgetId : appWidgetIds) {
            WidgetUpdateManager.updateWidgetWithSnapshot(
                    context, appWidgetManager, appWidgetId, getClass().getName(), snap
            );
        }
        WidgetUpdateScheduler.ensureScheduled(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(
            Context context, AppWidgetManager appWidgetManager, int appWidgetId, Bundle newOptions
    ) {
        WidgetUpdateManager.updateSingleWidget(context, appWidgetId);
    }

    @Override
    public void onEnabled(Context context) {
        WidgetUpdateScheduler.ensureScheduled(context);
    }

    @Override
    public void onDisabled(Context context) {
        WidgetUpdateScheduler.ensureScheduled(context);
    }

    @Override
    public void onDeleted(Context context, int[] appWidgetIds) {
        WidgetConfigStore.delete(context, appWidgetIds);
    }
}
