package com.smarttestsheet.app.widget;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.os.Bundle;

/**
 * AI Study Assistant Home Screen Widget (2x2, 4x2).
 * Passive cached suggestion only — never triggers network requests.
 */
public class AiAssistantWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        WidgetSnapshot snap = WidgetDataRepository.load(context);
        for (int id : appWidgetIds) {
            WidgetUpdateManager.updateWidgetWithSnapshot(context, appWidgetManager, id, getClass().getName(), snap);
        }
        WidgetUpdateScheduler.ensureScheduled(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager appWidgetManager, int appWidgetId, Bundle newOptions) {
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
