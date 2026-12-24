package com.smarttestsheet.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import com.smarttestsheet.app.applock.FocusAppLockManager;
import com.smarttestsheet.app.widget.WidgetUpdateManager;
import com.smarttestsheet.app.widget.WidgetUpdateScheduler;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            NotificationHelper.ensureChannels(context);
            NotificationHelper.restoreAllDailyReminders(context);
            WidgetUpdateScheduler.ensureScheduled(context);
            WidgetUpdateManager.refreshAll(context);
            FocusAppLockManager.recoverIfNeeded(context);
        } else if (Intent.ACTION_TIME_CHANGED.equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)
                || Intent.ACTION_DATE_CHANGED.equals(action)) {
            NotificationHelper.restoreAllDailyReminders(context);
            WidgetUpdateScheduler.ensureScheduled(context);
            WidgetUpdateManager.refreshAll(context);
            FocusAppLockManager.recoverIfNeeded(context);
        }
    }
}
