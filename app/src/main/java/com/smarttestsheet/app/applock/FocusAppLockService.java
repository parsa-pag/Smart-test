package com.smarttestsheet.app.applock;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import com.smarttestsheet.app.MainActivity;
import com.smarttestsheet.app.NotificationHelper;
import com.smarttestsheet.app.R;

import java.util.Set;

/**
 * Battery-efficient foreground service monitoring foreground app transitions via UsageStatsManager.
 * - Zero AccessibilityService abuse
 * - Suspends polling whenever screen turns off
 * - Reconciles continuously against live sts_v5_db session ID
 * - Immediately tears down overlays & stops when session ends, cancels, or permissions are revoked
 */
public class FocusAppLockService extends Service {

    public static final String ACTION_START = "com.smarttestsheet.app.applock.START";
    public static final String ACTION_STOP = "com.smarttestsheet.app.applock.STOP";
    public static final String ACTION_REFRESH_THEME = "com.smarttestsheet.app.applock.REFRESH_THEME";
    public static final String EXTRA_THEME_ID = "extra_theme_id";

    public static final String CHANNEL_LOCK = "sts_focus_lock_channel";
    public static final int NOTIF_LOCK_ID = 1042;

    private static final long POLL_INTERVAL_MS = 950L;
    private static final long DB_RECONCILE_INTERVAL_MS = 4_500L;

    private static volatile boolean running = false;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FocusAppLockOverlay overlay;
    private UsageStatsManager usageStatsManager;
    private PowerManager powerManager;
    private Set<String> safePackages;

    private long lastEventQueryMs = 0L;
    private long lastDbReconcileMs = 0L;
    private String lastForegroundPkg = "";
    private boolean screenInteractive = true;
    private boolean receiverRegistered = false;
    private String lastNotifState = "";

    private final BroadcastReceiver screenReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || intent.getAction() == null) return;
            String action = intent.getAction();
            if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                screenInteractive = false;
                handler.removeCallbacks(monitorRunnable);
            } else if (Intent.ACTION_SCREEN_ON.equals(action) || Intent.ACTION_USER_PRESENT.equals(action)) {
                screenInteractive = true;
                scheduleNextPoll(150L);
            }
        }
    };

    private final Runnable monitorRunnable = new Runnable() {
        @Override
        public void run() {
            if (!running || !screenInteractive) return;
            boolean keepRunning = performMonitorTick();
            if (keepRunning) {
                scheduleNextPoll(POLL_INTERVAL_MS);
            }
        }
    };

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        overlay = new FocusAppLockOverlay(this);
        usageStatsManager = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        safePackages = FocusAppLockPolicy.resolveDynamicSafePackages(this);
        lastEventQueryMs = System.currentTimeMillis() - 10_000L;
        screenInteractive = powerManager == null || powerManager.isInteractive();
        ensureLockChannel();
        registerScreenReceiver();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            stopAndCleanup();
            return START_NOT_STICKY;
        }

        if (ACTION_REFRESH_THEME.equals(action)) {
            String theme = intent != null ? intent.getStringExtra(EXTRA_THEME_ID) : null;
            if (overlay != null && theme != null) overlay.updateTheme(theme);
            if (!running) {
                stopSelf();
                return START_NOT_STICKY;
            }
            return START_STICKY;
        }

        // Validate permissions & live session before starting foreground protection
        if (!FocusAppLockPermissions.hasAllRequired(this)) {
            FocusAppLockStore.clearActiveLockAndEmergency(this);
            stopAndCleanup();
            return START_NOT_STICKY;
        }

        FocusAppLockManager.VerifiedSession session = FocusAppLockManager.verifyActiveLockSession(this);
        if (!session.valid) {
            FocusAppLockStore.clearActiveLockAndEmergency(this);
            stopAndCleanup();
            return START_NOT_STICKY;
        }

        // Always enter foreground promptly on startForegroundService calls
        startForegroundSafely(buildNotification("قفل برنامه‌ها فعال است", "برنامه‌های غیرمجاز تا پایان جلسه مطالعه قفل هستند."));

        running = true;
        if (overlay != null) {
            overlay.updateTheme(session.lockState.themeId);
        }
        performMonitorTick();
        if (screenInteractive) {
            scheduleNextPoll(POLL_INTERVAL_MS);
        }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacks(monitorRunnable);
        unregisterScreenReceiver();
        if (overlay != null) {
            overlay.hideAll();
        }
        super.onDestroy();
    }

    private boolean performMonitorTick() {
        long now = System.currentTimeMillis();

        // 1. Permission revocation guard (never pretend lock is active!)
        if (!FocusAppLockPermissions.hasAllRequired(this)) {
            FocusAppLockStore.clearActiveLockAndEmergency(this);
            NotificationHelper.showAlertNotification(
                    this,
                    "قفل برنامه‌ها متوقف شد",
                    "دسترسی موردنیاز برای قفل برنامه‌ها لغو شده است. برای فعال‌سازی مجدد وارد برنامه شوید."
            );
            stopAndCleanup();
            return false;
        }

        // 2. Periodic DB session reconciliation
        FocusAppLockStore.LockState lock = FocusAppLockStore.getLockState(this);
        if (!lock.enabled || lock.sessionId.isEmpty()) {
            stopAndCleanup();
            return false;
        }
        if (now - lastDbReconcileMs >= DB_RECONCILE_INTERVAL_MS) {
            lastDbReconcileMs = now;
            FocusAppLockManager.VerifiedSession verified = FocusAppLockManager.verifyActiveLockSession(this);
            if (!verified.valid) {
                FocusAppLockStore.clearActiveLockAndEmergency(this);
                stopAndCleanup();
                return false;
            }
            lock = verified.lockState;
        }

        // 3. Reconcile emergency unlock countdown/access deadlines
        FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(this, lock.sessionId);
        updateNotificationForEmergencyIfNeeded(em);

        // 4. Detect foreground application transition via UsageStatsManager
        String detected = queryLatestForegroundPackage(now);
        if (detected != null && !detected.isEmpty()) {
            lastForegroundPkg = detected;
        }

        Set<String> whitelist = FocusAppLockStore.getWhitelist(this);
        FocusAppLockPolicy.Decision decision = FocusAppLockPolicy.evaluate(
                lock.enabled,
                lock.sessionId,
                lastForegroundPkg,
                getPackageName(),
                whitelist,
                safePackages,
                em
        );

        switch (decision) {
            case BLOCK:
                if (overlay != null) {
                    overlay.showLockScreen(lastForegroundPkg, lock.sessionId, lock.themeId, lock.pomEndAt, false);
                }
                break;

            case BLOCK_EMERGENCY_EXPIRED:
                if (overlay != null) {
                    overlay.showLockScreen(lastForegroundPkg, lock.sessionId, lock.themeId, lock.pomEndAt, true);
                }
                break;

            case ALLOW_EMERGENCY:
                if (overlay != null) {
                    overlay.showEmergencyBadge(lock.sessionId, lock.themeId);
                }
                break;

            case ALLOW:
            default:
                if (overlay != null) {
                    if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state)) {
                        overlay.hideLockOverlay();
                        overlay.showEmergencyBadge(lock.sessionId, lock.themeId);
                    } else {
                        overlay.hideAll();
                    }
                }
                break;
        }

        return true;
    }

    private String queryLatestForegroundPackage(long nowMs) {
        if (usageStatsManager == null) return null;
        long start = lastEventQueryMs > 0L ? Math.max(nowMs - 30_000L, lastEventQueryMs - 500L) : (nowMs - 10_000L);
        String latestPkg = null;
        long latestTs = -1L;
        try {
            UsageEvents events = usageStatsManager.queryEvents(start, nowMs);
            if (events != null) {
                UsageEvents.Event ev = new UsageEvents.Event();
                while (events.hasNextEvent()) {
                    events.getNextEvent(ev);
                    int type = ev.getEventType();
                    if (type == UsageEvents.Event.ACTIVITY_RESUMED
                            || type == UsageEvents.Event.MOVE_TO_FOREGROUND) {
                        if (ev.getTimeStamp() >= latestTs && ev.getPackageName() != null) {
                            latestTs = ev.getTimeStamp();
                            latestPkg = ev.getPackageName();
                        }
                    }
                }
            }
            lastEventQueryMs = nowMs;
        } catch (Exception ignored) {
        }
        return latestPkg;
    }

    private void updateNotificationForEmergencyIfNeeded(FocusAppLockStore.EmergencySnapshot em) {
        String key = em.state + ":" + (em.state.equals(FocusAppLockPolicy.EMERGENCY_ACTIVE) ? (em.remainingMs / 15_000L) : 0);
        if (key.equals(lastNotifState)) return;
        lastNotifState = key;

        String title;
        String body;
        if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state)) {
            long min = (em.remainingMs + 59_000L) / 60_000L;
            title = "دسترسی موقت فعال است";
            body = "زمان باقی‌مانده برای دسترسی اضطراری: حدود " + min + " دقیقه";
        } else if (FocusAppLockPolicy.EMERGENCY_COUNTDOWN.equals(em.state)) {
            title = "در حال شمارش معکوس اضطراری";
            body = "پس از پایان ۳۰ ثانیه، دسترسی موقت ۵ دقیقه‌ای فعال می‌شود.";
        } else if (FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(em.state)) {
            title = "قفل برنامه‌ها فعال است";
            body = "مهلت اضطراری این جلسه به پایان رسیده است.";
        } else {
            title = "قفل برنامه‌ها فعال است";
            body = "برنامه‌های غیرمجاز تا پایان جلسه مطالعه قفل هستند.";
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && NotificationHelper.canPostNotifications(this)) {
                nm.notify(NOTIF_LOCK_ID, buildNotification(title, body));
            }
        } catch (Exception ignored) {
        }
    }

    private void startForegroundSafely(Notification notif) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_LOCK_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIF_LOCK_ID, notif);
            }
        } catch (Exception ignored) {
            stopAndCleanup();
        }
    }

    private Notification buildNotification(String title, String body) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                this, 1042, launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new Notification.Builder(this, CHANNEL_LOCK)
                .setSmallIcon(R.drawable.ic_foreground)
                .setContentTitle(title)
                .setContentText(body)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pi)
                .build();
    }

    private void ensureLockChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_LOCK,
                "قفل تمرکز برنامه‌ها",
                NotificationManager.IMPORTANCE_LOW
        );
        ch.setDescription("نمایش وضعیت سرویس قفل برنامه‌ها هنگام جلسه مطالعه");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private void registerScreenReceiver() {
        if (receiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_SCREEN_OFF);
            filter.addAction(Intent.ACTION_SCREEN_ON);
            filter.addAction(Intent.ACTION_USER_PRESENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(screenReceiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception ignored) {
        }
    }

    private void unregisterScreenReceiver() {
        if (!receiverRegistered) return;
        try {
            unregisterReceiver(screenReceiver);
        } catch (Exception ignored) {
        }
        receiverRegistered = false;
    }

    private void scheduleNextPoll(long delayMs) {
        handler.removeCallbacks(monitorRunnable);
        if (running && screenInteractive) {
            handler.postDelayed(monitorRunnable, delayMs);
        }
    }

    private void stopAndCleanup() {
        running = false;
        handler.removeCallbacks(monitorRunnable);
        if (overlay != null) {
            overlay.hideAll();
        }
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
        }
        stopSelf();
    }
}
