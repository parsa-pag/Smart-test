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

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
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
    private static final long RETURN_TO_APP_GRACE_MS = 2_500L;
    private static final long BOOTSTRAP_LOOKBACK_MS = 10L * 60_000L;
    private static final long INCREMENTAL_FALLBACK_WINDOW_MS = 60_000L;
    private static final long EVENT_OVERLAP_MS = 2_000L;

    private static final class UsageEventRecord {
        final int type;
        final String pkg;
        final String className;
        final long ts;

        UsageEventRecord(int type, String pkg, String className, long ts) {
            this.type = type;
            this.pkg = pkg;
            this.className = className;
            this.ts = ts;
        }
    }

    private static final Comparator<UsageEventRecord> EVENT_ORDER = (a, b) -> {
        int cmp = Long.compare(a.ts, b.ts);
        if (cmp != 0) return cmp;
        // At identical millisecond, apply PAUSE before RESUME so warm re-entry stays active.
        boolean aRes = isResumeEventType(a.type);
        boolean bRes = isResumeEventType(b.type);
        if (aRes == bRes) return 0;
        return aRes ? 1 : -1;
    };

    private static volatile boolean running = false;
    private static volatile boolean appInForeground = false;
    private static volatile long returningToAppUntilMs = 0L;
    private static volatile long returningBlockedEventBaselineTs = 0L;
    private static volatile WeakReference<Object> foregroundOwner = new WeakReference<>(null);
    private static volatile WeakReference<FocusAppLockService> activeServiceRef = new WeakReference<>(null);

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FocusAppLockOverlay overlay;
    private UsageStatsManager usageStatsManager;
    private PowerManager powerManager;
    private Set<String> safePackages;

    private long lastEventQueryMs = 0L;
    private long lastResumedTs = 0L;
    private long lastPausedTs = 0L;
    private long lastDbReconcileMs = 0L;
    private String lastForegroundPkg = "";
    private String lastForegroundClass = "";
    private boolean reconcileWideLookback = true;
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
                reconcileWideLookback = true;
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

    public static boolean isAppInForeground() {
        return appInForeground;
    }

    public static boolean isReturningToApp() {
        return System.currentTimeMillis() < returningToAppUntilMs;
    }

    public static boolean shouldSuppressOverlay() {
        return appInForeground || isReturningToApp();
    }

    /**
     * Marks PAG Smart Sheet as actively foregrounded and immediately clears any stale
     * blocked package and removes any visible blocking overlay so stopwatch controls
     * can never be intercepted by our own lock window.
     */
    public static void onAppResumed(Object owner) {
        foregroundOwner = new WeakReference<>(owner);
        appInForeground = true;
        returningToAppUntilMs = 0L;
        returningBlockedEventBaselineTs = 0L;
        FocusAppLockService svc = activeServiceRef.get();
        if (svc != null) {
            svc.lastForegroundPkg = svc.getPackageName();
            svc.lastForegroundClass = "";
            if (svc.overlay != null) {
                svc.overlay.hideAll();
            }
        }
    }

    /**
     * Marks PAG Smart Sheet as no longer foregrounded, guarded by owner identity so a
     * recreating Activity's onPause/onStop cannot override a newer resumed instance.
     */
    public static void onAppPaused(Object owner) {
        Object cur = foregroundOwner.get();
        if (owner == null || cur == null || cur == owner) {
            appInForeground = false;
            foregroundOwner = new WeakReference<>(null);
            FocusAppLockService svc = activeServiceRef.get();
            if (svc != null && running && svc.screenInteractive) {
                svc.scheduleNextPoll(250L);
            }
        }
    }

    /**
     * Clears stale foreground state synchronously before launching MainActivity from the
     * lock overlay's "بازگشت به مطالعه" button. Grace window ONLY suppresses stale events
     * from before this call; any newer non-PAG RESUMED event cancels it immediately.
     */
    public static void onReturningToApp() {
        returningToAppUntilMs = System.currentTimeMillis() + RETURN_TO_APP_GRACE_MS;
        FocusAppLockService svc = activeServiceRef.get();
        if (svc != null) {
            returningBlockedEventBaselineTs = svc.lastResumedTs;
            svc.lastForegroundPkg = svc.getPackageName();
            svc.lastForegroundClass = "";
            if (svc.overlay != null) {
                svc.overlay.hideAll();
            }
        } else {
            returningBlockedEventBaselineTs = 0L;
        }
    }

    static void resetStateForTesting() {
        running = false;
        appInForeground = false;
        returningToAppUntilMs = 0L;
        returningBlockedEventBaselineTs = 0L;
        foregroundOwner = new WeakReference<>(null);
        activeServiceRef = new WeakReference<>(null);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeServiceRef = new WeakReference<>(this);
        overlay = new FocusAppLockOverlay(this);
        usageStatsManager = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
        safePackages = FocusAppLockPolicy.resolveDynamicSafePackages(this);
        lastEventQueryMs = 0L;
        lastResumedTs = 0L;
        lastPausedTs = 0L;
        lastForegroundPkg = "";
        lastForegroundClass = "";
        reconcileWideLookback = true;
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
        reconcileWideLookback = true;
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
        if (activeServiceRef.get() == this) {
            activeServiceRef.clear();
        }
        lastForegroundPkg = "";
        lastForegroundClass = "";
        lastResumedTs = 0L;
        lastPausedTs = 0L;
        lastEventQueryMs = 0L;
        reconcileWideLookback = true;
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

        // 4. Drain foreground application transitions chronologically via UsageStatsManager
        //    even while PAG is foregrounded so stale blocked-app events cannot replay later.
        queryLatestForegroundPackage(now);

        // 5. Hard guard: NEVER show any blocking overlay while PAG Smart Sheet itself is
        //    in the foreground or immediately returning to foreground.
        if (shouldSuppressOverlay()) {
            lastForegroundPkg = getPackageName();
            if (overlay != null) {
                overlay.hideAll();
            }
            return true;
        }

        // If no foreground package is currently known (missing/paused events), never block blindly.
        if (lastForegroundPkg == null || lastForegroundPkg.isEmpty()) {
            if (overlay != null) {
                if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state)) {
                    overlay.hideLockOverlay();
                    overlay.showEmergencyBadge(lock.sessionId, lock.themeId);
                } else {
                    overlay.hideAll();
                }
            }
            return true;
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

    private void queryLatestForegroundPackage(long nowMs) {
        if (usageStatsManager == null) return;
        long start;
        if (reconcileWideLookback || lastEventQueryMs <= 0L) {
            start = Math.max(0L, nowMs - BOOTSTRAP_LOOKBACK_MS);
        } else {
            start = Math.max(0L, Math.max(nowMs - INCREMENTAL_FALLBACK_WINDOW_MS, lastEventQueryMs - EVENT_OVERLAP_MS));
        }
        try {
            UsageEvents events = usageStatsManager.queryEvents(start, nowMs);
            List<UsageEventRecord> batch = null;
            if (events != null) {
                UsageEvents.Event ev = new UsageEvents.Event();
                while (events.hasNextEvent()) {
                    events.getNextEvent(ev);
                    int type = ev.getEventType();
                    if (!isResumeEventType(type) && !isPauseEventType(type)) continue;
                    String pkg = ev.getPackageName();
                    if (pkg == null || pkg.trim().isEmpty()) continue;
                    if (batch == null) batch = new ArrayList<>();
                    batch.add(new UsageEventRecord(
                            type,
                            pkg.trim(),
                            ev.getClassName() != null ? ev.getClassName().trim() : "",
                            ev.getTimeStamp()
                    ));
                }
            }
            if (batch != null && !batch.isEmpty()) {
                if (batch.size() > 1) {
                    batch.sort(EVENT_ORDER);
                }
                for (UsageEventRecord rec : batch) {
                    applyUsageEvent(rec.type, rec.pkg, rec.className, rec.ts);
                }
            }
            lastEventQueryMs = nowMs;
            reconcileWideLookback = false;
        } catch (Exception ignored) {
            reconcileWideLookback = true;
        }
    }

    static boolean isResumeEventType(int type) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (type == UsageEvents.Event.ACTIVITY_RESUMED) return true;
        }
        return type == UsageEvents.Event.MOVE_TO_FOREGROUND;
    }

    static boolean isPauseEventType(int type) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            if (type == UsageEvents.Event.ACTIVITY_PAUSED) return true;
        }
        return type == UsageEvents.Event.MOVE_TO_BACKGROUND;
    }

    void applyUsageEvent(int type, String pkg, long eventTs) {
        applyUsageEvent(type, pkg, "", eventTs);
    }

    /**
     * Reconciles a single UsageEvent with separate resume/pause timestamps and activity
     * class matching so:
     *  - ACTIVITY_STOPPED from a previous Activity NEVER clears a newly resumed Activity.
     *  - Delayed/out-of-order PAUSE events from an older Activity NEVER dismiss a lock.
     *  - Duplicate events across overlap windows never flicker or bypass enforcement.
     *  - Re-entering a blocked app (Back, Home, Recents) immediately cancels the
     *    return-to-app grace window and re-triggers enforcement.
     */
    void applyUsageEvent(int type, String pkg, String className, long eventTs) {
        if (pkg == null) return;
        String cleanPkg = pkg.trim();
        if (cleanPkg.isEmpty() || eventTs <= 0L) return;
        String cleanClass = className != null ? className.trim() : "";

        boolean isResume = isResumeEventType(type);
        boolean isPause = isPauseEventType(type);
        // Explicitly ignore ACTIVITY_STOPPED and other non-resume/non-pause events.
        if (!isResume && !isPause) return;

        if (isResume) {
            if (eventTs < lastResumedTs) return;
            if (eventTs == lastResumedTs
                    && cleanPkg.equals(lastForegroundPkg)
                    && (cleanClass.isEmpty() || cleanClass.equals(lastForegroundClass))) {
                return;
            }
            lastForegroundPkg = cleanPkg;
            lastForegroundClass = cleanClass;
            lastResumedTs = eventTs;

            // If user bounced back into a non-PAG app after pressing "بازگشت به مطالعه",
            // cancel the short grace window immediately so no bypass window remains.
            if (!appInForeground
                    && !cleanPkg.equals(getPackageName())
                    && isReturningToApp()
                    && eventTs > returningBlockedEventBaselineTs) {
                returningToAppUntilMs = 0L;
                returningBlockedEventBaselineTs = 0L;
            }
        } else {
            // Stale pause from before the active resume must never clear foreground state.
            if (eventTs < lastResumedTs) return;
            if (eventTs == lastPausedTs && !cleanPkg.equals(lastForegroundPkg)) return;

            boolean pkgMatches = cleanPkg.equals(lastForegroundPkg);
            boolean classMatches = cleanClass.isEmpty()
                    || lastForegroundClass.isEmpty()
                    || cleanClass.equals(lastForegroundClass);
            if (pkgMatches && classMatches) {
                lastForegroundPkg = "";
                lastForegroundClass = "";
            }
            if (eventTs > lastPausedTs) {
                lastPausedTs = eventTs;
            }
        }
    }

    String getLastForegroundPackageForTesting() {
        return lastForegroundPkg;
    }

    void setLastForegroundPackageForTesting(String pkg, long ts) {
        this.lastForegroundPkg = pkg != null ? pkg : "";
        this.lastForegroundClass = "";
        this.lastResumedTs = ts;
    }

    long getLastProcessedEventTsForTesting() {
        return Math.max(lastResumedTs, lastPausedTs);
    }

    boolean isWideLookbackNeededForTesting() {
        return reconcileWideLookback;
    }

    void triggerScreenReceiverForTesting(String action) {
        screenReceiver.onReceive(this, new Intent(action));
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
        lastForegroundPkg = "";
        lastForegroundClass = "";
        lastResumedTs = 0L;
        lastPausedTs = 0L;
        lastEventQueryMs = 0L;
        reconcileWideLookback = true;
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
