package com.smarttestsheet.app.widget;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Non-exported BroadcastReceiver validating and dispatching interactive home screen widget actions.
 */
public class WidgetActionReceiver extends BroadcastReceiver {
    public static final String ACTION_TIMER_START = "com.smarttestsheet.app.widget.ACTION_TIMER_START";
    public static final String ACTION_TIMER_PAUSE = "com.smarttestsheet.app.widget.ACTION_TIMER_PAUSE";
    public static final String ACTION_TIMER_RESUME = "com.smarttestsheet.app.widget.ACTION_TIMER_RESUME";
    public static final String ACTION_TIMER_STOP = "com.smarttestsheet.app.widget.ACTION_TIMER_STOP";
    public static final String ACTION_SCHEDULE_NEXT = "com.smarttestsheet.app.widget.ACTION_SCHEDULE_NEXT";
    public static final String ACTION_SCHEDULE_PREV = "com.smarttestsheet.app.widget.ACTION_SCHEDULE_PREV";
    public static final String ACTION_WIDGET_REFRESH = "com.smarttestsheet.app.widget.ACTION_WIDGET_REFRESH";

    public static final String EXTRA_WIDGET_ID = "extra_widget_id";
    public static final String EXTRA_SESSION_ID = "extra_session_id";
    public static final String EXTRA_TASK_ID = "extra_task_id";
    public static final String EXTRA_SUBJECT_ID = "extra_subject_id";

    private static final Set<String> VALID_ACTIONS = new HashSet<>(Arrays.asList(
            ACTION_TIMER_START, ACTION_TIMER_PAUSE, ACTION_TIMER_RESUME, ACTION_TIMER_STOP,
            ACTION_SCHEDULE_NEXT, ACTION_SCHEDULE_PREV, ACTION_WIDGET_REFRESH
    ));

    public static boolean isValidAction(String action) {
        return action != null && VALID_ACTIONS.contains(action);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (!isValidAction(action)) return;

        int widgetId = intent.getIntExtra(EXTRA_WIDGET_ID, -1);
        String sid = intent.getStringExtra(EXTRA_SESSION_ID);
        String taskId = intent.getStringExtra(EXTRA_TASK_ID);
        String subjectId = intent.getStringExtra(EXTRA_SUBJECT_ID);

        switch (action) {
            case ACTION_TIMER_START:
                WidgetTimerController.handleStart(context, taskId, subjectId);
                WidgetUpdateManager.onTimerChanged(context);
                break;

            case ACTION_TIMER_PAUSE:
                WidgetTimerController.handlePause(context, sid);
                WidgetUpdateManager.onTimerChanged(context);
                break;

            case ACTION_TIMER_RESUME:
                WidgetTimerController.handleResume(context, sid);
                WidgetUpdateManager.onTimerChanged(context);
                break;

            case ACTION_TIMER_STOP:
                WidgetTimerController.handleStop(context, sid);
                WidgetUpdateManager.onTimerChanged(context);
                break;

            case ACTION_SCHEDULE_NEXT:
                if (widgetId > 0) {
                    int next = WidgetConfigStore.getSchedulePage(context, widgetId) + 1;
                    WidgetConfigStore.setSchedulePage(context, widgetId, next);
                    WidgetUpdateManager.updateSingleWidget(context, widgetId);
                }
                break;

            case ACTION_SCHEDULE_PREV:
                if (widgetId > 0) {
                    int prev = Math.max(0, WidgetConfigStore.getSchedulePage(context, widgetId) - 1);
                    WidgetConfigStore.setSchedulePage(context, widgetId, prev);
                    WidgetUpdateManager.updateSingleWidget(context, widgetId);
                }
                break;

            case ACTION_WIDGET_REFRESH:
                if (widgetId > 0) {
                    WidgetUpdateManager.updateSingleWidget(context, widgetId);
                } else {
                    WidgetUpdateManager.refreshAll(context);
                }
                break;
        }
    }
}
