package com.smarttestsheet.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

public class StudyReceiver extends BroadcastReceiver {
    public static final String ACTION_TIMER_STOP = "com.smarttestsheet.app.ACTION_TIMER_STOP";
    public static final String ACTION_TIMER_BREAK = "com.smarttestsheet.app.ACTION_TIMER_BREAK";
    public static final String ACTION_TIMER_NEXT = "com.smarttestsheet.app.ACTION_TIMER_NEXT";
    public static final String ACTION_TIMER_END = "com.smarttestsheet.app.ACTION_TIMER_END";
    public static final String ACTION_BREAK_ALARM = "com.smarttestsheet.app.ACTION_BREAK_ALARM";
    public static final String ACTION_DAILY_REMINDER = "com.smarttestsheet.app.ACTION_DAILY_REMINDER";
    public static final String ACTION_TIMER_AUTO_SYNC = "com.smarttestsheet.app.ACTION_TIMER_AUTO_SYNC";

    public static final String EXTRA_BREAK_MIN = "extra_break_min";
    public static final String EXTRA_REMINDER_ID = "extra_reminder_id";
    public static final String EXTRA_HOUR = "extra_hour";
    public static final String EXTRA_MINUTE = "extra_minute";
    public static final String EXTRA_TITLE = "extra_title";
    public static final String EXTRA_MESSAGE = "extra_message";
    public static final String EXTRA_SESSION_ID = "extra_session_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        long now = System.currentTimeMillis();

        switch (action) {
            case ACTION_TIMER_STOP:
                NotificationHelper.enqueuePendingEvent(context, "stop", now, 0, intent.getStringExtra(EXTRA_SESSION_ID));
                NotificationHelper.cancelBreakAlarm(context);
                NotificationHelper.clearTimerNotification(context);
                MainActivity.notifyPendingEvents();
                break;

            case ACTION_TIMER_BREAK: {
                int brkMin = intent.getIntExtra(EXTRA_BREAK_MIN, 5);
                if (brkMin <= 0) brkMin = 5;
                String sid = intent.getStringExtra(EXTRA_SESSION_ID);
                NotificationHelper.enqueuePendingEvent(context, "brk", now, brkMin, sid);
                NotificationHelper.setNativeBreakSessionId(context, (sid != null && !sid.trim().isEmpty()) ? sid.trim() : "*");
                NotificationHelper.cancelTimerAutoSync(context);
                long breakEnd = now + brkMin * 60_000L;
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("ph", "b");
                    payload.put("title", "استراحت کوتاه");
                    payload.put("start", now);
                    payload.put("end", breakEnd);
                    payload.put("brk", brkMin);
                    NotificationHelper.showTimerNotification(context, payload.toString());
                } catch (Exception ignored) {
                }
                NotificationHelper.scheduleBreakAlarm(
                        context, breakEnd, "استراحتت تموم شد ☕", "بیا دوباره با انرژی شروع کنیم 💪"
                );
                MainActivity.notifyPendingEvents();
                break;
            }

            case ACTION_TIMER_NEXT:
                NotificationHelper.enqueuePendingEvent(context, "next", now, 0);
                NotificationHelper.cancelBreakAlarm(context);
                NotificationHelper.clearTimerNotification(context);
                if (MainActivity.isActivityActive()) {
                    MainActivity.notifyPendingEvents();
                } else {
                    try {
                        Intent launch = new Intent(context, MainActivity.class);
                        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        context.startActivity(launch);
                    } catch (Exception ignored) {
                    }
                }
                break;

            case ACTION_TIMER_END:
                NotificationHelper.enqueuePendingEvent(context, "end", now, 0);
                NotificationHelper.cancelBreakAlarm(context);
                NotificationHelper.clearTimerNotification(context);
                MainActivity.notifyPendingEvents();
                break;

            case ACTION_BREAK_ALARM: {
                String title = intent.getStringExtra(EXTRA_TITLE);
                String msg = intent.getStringExtra(EXTRA_MESSAGE);
                NotificationHelper.enqueuePendingEvent(context, "brkend", now, 0);
                NotificationHelper.clearTimerNotification(context);
                NotificationHelper.showAlertNotification(context, title, msg);
                MainActivity.notifyPendingEvents();
                break;
            }

            case ACTION_DAILY_REMINDER: {
                String id = intent.getStringExtra(EXTRA_REMINDER_ID);
                int hour = intent.getIntExtra(EXTRA_HOUR, 8);
                int minute = intent.getIntExtra(EXTRA_MINUTE, 0);
                String title = intent.getStringExtra(EXTRA_TITLE);
                String msg = intent.getStringExtra(EXTRA_MESSAGE);
                NotificationHelper.showAlertNotification(context, title, msg);
                if (id != null && !id.isEmpty()) {
                    NotificationHelper.rescheduleNextDayReminder(context, id, hour, minute, title, msg);
                }
                break;
            }

            case ACTION_TIMER_AUTO_SYNC: {
                if (MainActivity.isActivityActive()) {
                    MainActivity.notifyAutoSync();
                    NotificationHelper.scheduleTimerAutoSync(context);
                } else {
                    final PendingResult pendingResult = goAsync();
                    GitHubCommunitySync.syncBackgroundTimerTick(context, pendingResult::finish);
                }
                break;
            }

            case Intent.ACTION_BOOT_COMPLETED:
                NotificationHelper.restoreAllDailyReminders(context);
                break;
        }
    }
}
