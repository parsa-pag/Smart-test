package com.smarttestsheet.app.widget;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.util.Log;

/**
 * Battery-friendly periodic widget refresh scheduler using native JobScheduler
 * (zero permanent foreground services, zero high-frequency polling, persists across reboot).
 */
public final class WidgetUpdateScheduler {
    private static final String TAG = "WidgetUpdateScheduler";
    static final int JOB_ID_PERIODIC_REFRESH = 7201;
    private static final long REFRESH_INTERVAL_MS = 30L * 60L * 1000L; // 30 minutes
    private static final long FLEX_MS = 10L * 60L * 1000L;

    private WidgetUpdateScheduler() {}

    public static void ensureScheduled(Context context) {
        if (context == null) return;
        try {
            if (!WidgetUpdateManager.hasAnyPinnedWidget(context)) {
                cancel(context);
                return;
            }
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            ComponentName cn = new ComponentName(context, WidgetUpdateJobService.class);
            JobInfo info = new JobInfo.Builder(JOB_ID_PERIODIC_REFRESH, cn)
                    .setPeriodic(REFRESH_INTERVAL_MS, FLEX_MS)
                    .setPersisted(true)
                    .setRequiresBatteryNotLow(false)
                    .build();
            js.schedule(info);
        } catch (Exception e) {
            Log.w(TAG, "Failed scheduling periodic widget refresh job", e);
        }
    }

    public static void cancel(Context context) {
        if (context == null) return;
        try {
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) {
                js.cancel(JOB_ID_PERIODIC_REFRESH);
            }
        } catch (Exception ignored) {
        }
    }
}
