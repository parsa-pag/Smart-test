package com.smarttestsheet.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.Map;

public final class NotificationHelper {
    public static final String CHANNEL_TIMER = "sts_timer_channel";
    public static final String CHANNEL_ALERTS = "sts_alerts_channel";
    public static final int NOTIF_TIMER_ID = 1001;
    private static final int REQUEST_BREAK_ALARM = 2001;
    private static final int REQUEST_TIMER_AUTO_SYNC = 2002;
    public static final long TIMER_AUTO_SYNC_INTERVAL_MS = 20L * 60L * 1000L;

    private static final String PREFS_NAME = "sts_native_prefs";
    private static final String KEY_PENDING_EVENTS = "pending_events";
    private static final String KEY_DAILY_REMINDERS = "daily_reminders";
    private static final String KEY_NATIVE_BREAK_SESSION = "native_break_session_id";
    private static final String KEY_EVENT_SEQ = "pending_event_seq";

    private NotificationHelper() {}

    public static void ensureChannels(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel timerCh = new NotificationChannel(
                CHANNEL_TIMER,
                "زمان‌سنج مطالعه",
                NotificationManager.IMPORTANCE_LOW
        );
        timerCh.setDescription("نمایش وضعیت کرنومتر و تایمر مطالعه در نوار اعلان");
        timerCh.setShowBadge(false);
        nm.createNotificationChannel(timerCh);

        NotificationChannel alertCh = new NotificationChannel(
                CHANNEL_ALERTS,
                "یادآورها و هشدارها",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertCh.setDescription("اعلان پایان زمان تمرکز، پایان استراحت و یادآورهای روزانه");
        alertCh.enableVibration(true);
        nm.createNotificationChannel(alertCh);
    }

    public static boolean canPostNotifications(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static PendingIntent openAppIntent(Context context) {
        Intent i = new Intent(context, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(
                context, 0, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    public static void showAlertNotification(Context context, String title, String message) {
        if (!canPostNotifications(context)) return;
        ensureChannels(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Notification notif = new Notification.Builder(context, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_foreground)
                .setContentTitle(title != null && !title.isEmpty() ? title : context.getString(R.string.app_name))
                .setContentText(message != null ? message : "")
                .setStyle(new Notification.BigTextStyle().bigText(message != null ? message : ""))
                .setContentIntent(openAppIntent(context))
                .setAutoCancel(true)
                .build();

        nm.notify((int) (System.currentTimeMillis() % 100000L) + 3000, notif);
    }

    public static void showTimerNotification(Context context, String jsonPayload) {
        try {
            JSONObject peek = new JSONObject(jsonPayload);
            if ("w".equals(peek.optString("ph", "w")) && GitHubCommunitySync.isWriteConfigured()) {
                scheduleTimerAutoSync(context);
            } else {
                cancelTimerAutoSync(context);
            }
        } catch (Exception ignored) {
        }
        if (!canPostNotifications(context)) return;
        ensureChannels(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        try {
            JSONObject obj = new JSONObject(jsonPayload);
            String ph = obj.optString("ph", "w");
            String title = obj.optString("title", "مطالعه آزاد");
            long start = obj.optLong("start", System.currentTimeMillis());
            long end = obj.optLong("end", 0L);
            int brkMinutes = obj.optInt("brk", 5);
            String sid = obj.optString("sid", "");

            Notification.Builder builder = new Notification.Builder(context, CHANNEL_TIMER)
                    .setSmallIcon(R.drawable.ic_foreground)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setContentIntent(openAppIntent(context));

            if ("w".equals(ph)) {
                setNativeBreakSessionId(context, null);
                if (end > 0L) {
                    builder.setContentTitle("پومودورو • " + title)
                            .setContentText("در حال تمرکز")
                            .setUsesChronometer(true)
                            .setChronometerCountDown(true)
                            .setWhen(end);
                } else {
                    builder.setContentTitle("در حال مطالعه • " + title)
                            .setContentText("زمان سپری‌شده")
                            .setUsesChronometer(true)
                            .setChronometerCountDown(false)
                            .setWhen(start);
                }

                Intent stopIntent = new Intent(context, StudyReceiver.class);
                stopIntent.setAction(StudyReceiver.ACTION_TIMER_STOP);
                if (!sid.isEmpty()) stopIntent.putExtra(StudyReceiver.EXTRA_SESSION_ID, sid);
                PendingIntent stopPi = PendingIntent.getBroadcast(
                        context, 101, stopIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                Intent brkIntent = new Intent(context, StudyReceiver.class);
                brkIntent.setAction(StudyReceiver.ACTION_TIMER_BREAK);
                brkIntent.putExtra(StudyReceiver.EXTRA_BREAK_MIN, brkMinutes);
                if (!sid.isEmpty()) brkIntent.putExtra(StudyReceiver.EXTRA_SESSION_ID, sid);
                PendingIntent brkPi = PendingIntent.getBroadcast(
                        context, 102, brkIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                builder.addAction(new Notification.Action.Builder(null, "⏹ پایان", stopPi).build());
                builder.addAction(new Notification.Action.Builder(null, "☕ استراحت", brkPi).build());
            } else if ("b".equals(ph)) {
                long targetEnd = end > 0L ? end : System.currentTimeMillis() + brkMinutes * 60_000L;
                builder.setContentTitle("زمان استراحت ☕")
                        .setContentText(title)
                        .setUsesChronometer(true)
                        .setChronometerCountDown(true)
                        .setWhen(targetEnd);

                Intent nextIntent = new Intent(context, StudyReceiver.class);
                nextIntent.setAction(StudyReceiver.ACTION_TIMER_NEXT);
                PendingIntent nextPi = PendingIntent.getBroadcast(
                        context, 103, nextIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                Intent endIntent = new Intent(context, StudyReceiver.class);
                endIntent.setAction(StudyReceiver.ACTION_TIMER_END);
                PendingIntent endPi = PendingIntent.getBroadcast(
                        context, 104, endIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );

                builder.addAction(new Notification.Action.Builder(null, "▶ شروع بعدی", nextPi).build());
                builder.addAction(new Notification.Action.Builder(null, "لغو", endPi).build());
            } else {
                clearTimerNotification(context);
                return;
            }

            nm.notify(NOTIF_TIMER_ID, builder.build());
        } catch (Exception ignored) {
        }
    }

    public static void clearTimerNotification(Context context) {
        cancelTimerAutoSync(context);
        setNativeBreakSessionId(context, null);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIF_TIMER_ID);
        }
    }

    public static void scheduleTimerAutoSync(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_TIMER_AUTO_SYNC);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, REQUEST_TIMER_AUTO_SYNC, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        long triggerAt = System.currentTimeMillis() + TIMER_AUTO_SYNC_INTERVAL_MS;
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
    }

    public static void cancelTimerAutoSync(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_TIMER_AUTO_SYNC);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, REQUEST_TIMER_AUTO_SYNC, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        am.cancel(pi);
    }

    public static void scheduleBreakAlarm(Context context, long atMillis, String title, String message) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null || atMillis <= System.currentTimeMillis()) return;

        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_BREAK_ALARM);
        i.putExtra(StudyReceiver.EXTRA_TITLE, title);
        i.putExtra(StudyReceiver.EXTRA_MESSAGE, message);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, REQUEST_BREAK_ALARM, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, pi);
    }

    public static void cancelBreakAlarm(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_BREAK_ALARM);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, REQUEST_BREAK_ALARM, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        am.cancel(pi);
    }

    public static void scheduleDailyReminder(
            Context context, String id, int hour, int minute, String title, String message
    ) {
        if (id == null || id.isEmpty()) return;
        saveDailyReminderConfig(context, id, hour, minute, title, message);
        scheduleDailyAlarmInternal(context, id, hour, minute, title, message, false);
    }

    public static void rescheduleNextDayReminder(
            Context context, String id, int hour, int minute, String title, String message
    ) {
        scheduleDailyAlarmInternal(context, id, hour, minute, title, message, true);
    }

    private static void scheduleDailyAlarmInternal(
            Context context, String id, int hour, int minute, String title, String message, boolean forceNextDay
    ) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, Math.max(0, Math.min(23, hour)));
        cal.set(Calendar.MINUTE, Math.max(0, Math.min(59, minute)));
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (forceNextDay || cal.getTimeInMillis() <= System.currentTimeMillis() + 5000L) {
            cal.add(Calendar.DAY_OF_YEAR, 1);
        }

        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_DAILY_REMINDER);
        i.putExtra(StudyReceiver.EXTRA_REMINDER_ID, id);
        i.putExtra(StudyReceiver.EXTRA_HOUR, hour);
        i.putExtra(StudyReceiver.EXTRA_MINUTE, minute);
        i.putExtra(StudyReceiver.EXTRA_TITLE, title);
        i.putExtra(StudyReceiver.EXTRA_MESSAGE, message);

        int reqCode = 3000 + Math.abs(id.hashCode() % 10000);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, reqCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), pi);
    }

    public static void cancelDailyReminder(Context context, String id) {
        if (id == null || id.isEmpty()) return;
        removeDailyReminderConfig(context, id);
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(context, StudyReceiver.class);
        i.setAction(StudyReceiver.ACTION_DAILY_REMINDER);
        int reqCode = 3000 + Math.abs(id.hashCode() % 10000);
        PendingIntent pi = PendingIntent.getBroadcast(
                context, reqCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        am.cancel(pi);
    }

    public static void restoreAllDailyReminders(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_DAILY_REMINDERS, "{}");
        try {
            JSONObject map = new JSONObject(raw);
            java.util.Iterator<String> keys = map.keys();
            while (keys.hasNext()) {
                String id = keys.next();
                JSONObject item = map.optJSONObject(id);
                if (item == null) continue;
                scheduleDailyAlarmInternal(
                        context,
                        id,
                        item.optInt("h", 8),
                        item.optInt("m", 0),
                        item.optString("t", ""),
                        item.optString("msg", ""),
                        false
                );
            }
        } catch (Exception ignored) {
        }
    }

    private static void saveDailyReminderConfig(
            Context context, String id, int hour, int minute, String title, String message
    ) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONObject map = new JSONObject(prefs.getString(KEY_DAILY_REMINDERS, "{}"));
            JSONObject item = new JSONObject();
            item.put("h", hour);
            item.put("m", minute);
            item.put("t", title != null ? title : "");
            item.put("msg", message != null ? message : "");
            map.put(id, item);
            prefs.edit().putString(KEY_DAILY_REMINDERS, map.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private static void removeDailyReminderConfig(Context context, String id) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONObject map = new JSONObject(prefs.getString(KEY_DAILY_REMINDERS, "{}"));
            map.remove(id);
            prefs.edit().putString(KEY_DAILY_REMINDERS, map.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    public static synchronized void enqueuePendingEvent(Context context, String action, long timeMillis, int breakMinutes) {
        enqueuePendingEvent(context, action, timeMillis, breakMinutes, null);
    }

    public static synchronized void setNativeBreakSessionId(Context context, String sessionId) {
        if (context == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String clean = sessionId != null ? sessionId.trim() : "";
        if (clean.isEmpty()) {
            prefs.edit().remove(KEY_NATIVE_BREAK_SESSION).apply();
        } else {
            prefs.edit().putString(KEY_NATIVE_BREAK_SESSION, clean).commit();
        }
    }

    public static synchronized boolean isNativeBreakActiveForSession(Context context, String sessionId) {
        if (context == null) return false;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String marked = prefs.getString(KEY_NATIVE_BREAK_SESSION, "");
        if (marked == null || marked.isEmpty()) return false;
        if ("*".equals(marked)) return true;
        if (sessionId == null || sessionId.trim().isEmpty()) return true;
        return marked.equals(sessionId.trim());
    }

    public static synchronized void enqueuePendingEvent(Context context, String action, long timeMillis, int breakMinutes, String sessionId) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(prefs.getString(KEY_PENDING_EVENTS, "[]"));
            String cleanSid = (sessionId != null) ? sessionId.trim() : "";
            if (!cleanSid.isEmpty() && ("stop".equals(action) || "brk".equals(action))) {
                JSONArray filtered = new JSONArray();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject existing = arr.optJSONObject(i);
                    if (existing == null) continue;
                    String exAction = existing.optString("a");
                    String exSid = existing.optString("sid");
                    if (cleanSid.equals(exSid)) {
                        if (action.equals(exAction)) return;
                        if ("brk".equals(action) && "stop".equals(exAction)) return;
                        if ("stop".equals(action) && "brk".equals(exAction)) continue;
                    }
                    filtered.put(existing);
                }
                arr = filtered;
            }
            long nextSeq = prefs.getLong(KEY_EVENT_SEQ, 0L) + 1L;
            JSONObject ev = new JSONObject();
            ev.put("id", "ev_" + nextSeq);
            ev.put("a", action);
            ev.put("t", timeMillis);
            if (breakMinutes > 0) ev.put("m", breakMinutes);
            if (!cleanSid.isEmpty()) ev.put("sid", cleanSid);
            arr.put(ev);
            prefs.edit()
                    .putLong(KEY_EVENT_SEQ, nextSeq)
                    .putString(KEY_PENDING_EVENTS, arr.toString())
                    .commit();
        } catch (Exception ignored) {
        }
    }

    public static synchronized String peekPendingEvents(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(KEY_PENDING_EVENTS, "[]");
    }

    public static synchronized void ackPendingEvents(Context context, String ackIdsJson) {
        if (context == null || ackIdsJson == null || ackIdsJson.isEmpty()) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONArray ackArr = new JSONArray(ackIdsJson);
            if (ackArr.length() == 0) return;
            java.util.HashSet<String> ackSet = new java.util.HashSet<>();
            for (int i = 0; i < ackArr.length(); i++) {
                String id = ackArr.optString(i, "");
                if (!id.isEmpty()) ackSet.add(id);
            }
            if (ackSet.isEmpty()) return;
            JSONArray arr = new JSONArray(prefs.getString(KEY_PENDING_EVENTS, "[]"));
            JSONArray remaining = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject ev = arr.optJSONObject(i);
                if (ev == null) continue;
                String id = ev.optString("id", "");
                if (!id.isEmpty() && ackSet.contains(id)) continue;
                remaining.put(ev);
            }
            prefs.edit().putString(KEY_PENDING_EVENTS, remaining.toString()).commit();
        } catch (Exception ignored) {
        }
    }

    public static synchronized String drainPendingEvents(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String out = prefs.getString(KEY_PENDING_EVENTS, "[]");
        prefs.edit().putString(KEY_PENDING_EVENTS, "[]").commit();
        return out;
    }
}
