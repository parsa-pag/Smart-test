package com.smarttestsheet.app.widget;

import android.app.job.JobParameters;
import android.app.job.JobService;

/**
 * Battery-friendly periodic background refresh service for home screen widgets.
 * Performs strictly local database reads — never triggers network or AI requests.
 */
public class WidgetUpdateJobService extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        try {
            if (WidgetUpdateManager.hasAnyPinnedWidget(this)) {
                WidgetUpdateManager.refreshAll(this);
            } else {
                WidgetUpdateScheduler.cancel(this);
            }
        } catch (Exception ignored) {
        }
        jobFinished(params, false);
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
