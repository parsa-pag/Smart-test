package com.smarttestsheet.app.applock;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * Persistent, session-bound store for Focus App Lock whitelist, active session lock state,
 * and one-time delayed emergency unlock deadlines with anti-clock-rollback enforcement.
 */
public final class FocusAppLockStore {

    public static final String PREFS_NAME = "sts_focus_app_lock_v1";

    private static final String KEY_WHITELIST = "whitelist_packages";
    private static final String KEY_LOCK_ENABLED = "lock_enabled";
    private static final String KEY_LOCK_SESSION_ID = "lock_session_id";
    private static final String KEY_LOCK_STARTED_AT = "lock_started_at";
    private static final String KEY_LOCK_THEME_ID = "lock_theme_id";
    private static final String KEY_LOCK_POM_END_AT = "lock_pom_end_at";
    private static final String KEY_LOCK_PAUSED = "lock_paused";
    private static final String KEY_MAX_OBSERVED_WALL = "max_observed_wall_ms";

    // Strictly session-bound emergency unlock keys
    private static final String KEY_EM_SESSION_ID = "emergency_unlock_session_id";
    private static final String KEY_EM_USED = "emergencyUnlockUsed";
    private static final String KEY_EM_APP_PKG = "emergencyUnlockAppPackage";
    private static final String KEY_EM_REQUESTED_AT = "emergencyUnlockRequestedAt";
    private static final String KEY_EM_DEADLINE = "emergencyUnlockDeadline";
    private static final String KEY_EM_EXPIRES_AT = "emergencyUnlockExpiresAt";
    private static final String KEY_EM_STATE = "emergencyUnlockState";

    public interface Clock {
        long wallNowMs();
        long elapsedRealtimeMs();
    }

    public static final Clock SYSTEM_CLOCK = new Clock() {
        @Override
        public long wallNowMs() {
            return System.currentTimeMillis();
        }

        @Override
        public long elapsedRealtimeMs() {
            return SystemClock.elapsedRealtime();
        }
    };

    public static final class LockState {
        public final boolean enabled;
        public final String sessionId;
        public final long startedAt;
        public final String themeId;
        public final long pomEndAt;
        public final boolean paused;

        public LockState(boolean enabled, String sessionId, long startedAt, String themeId, long pomEndAt, boolean paused) {
            this.enabled = enabled;
            this.sessionId = sessionId != null ? sessionId : "";
            this.startedAt = startedAt;
            this.themeId = (themeId != null && !themeId.trim().isEmpty()) ? themeId.trim() : "midnight";
            this.pomEndAt = pomEndAt;
            this.paused = paused;
        }
    }

    public static final class EmergencySnapshot {
        public final String sessionId;
        public final boolean used;
        public final String appPackage;
        public final long requestedAt;
        public final long deadline;
        public final long expiresAt;
        public final String state;
        public final long remainingMs;

        public EmergencySnapshot(
                String sessionId, boolean used, String appPackage,
                long requestedAt, long deadline, long expiresAt,
                String state, long remainingMs
        ) {
            this.sessionId = sessionId != null ? sessionId : "";
            this.used = used;
            this.appPackage = appPackage != null ? appPackage : "";
            this.requestedAt = requestedAt;
            this.deadline = deadline;
            this.expiresAt = expiresAt;
            this.state = state != null ? state : FocusAppLockPolicy.EMERGENCY_NONE;
            this.remainingMs = Math.max(0L, remainingMs);
        }

        public static EmergencySnapshot none(String sessionId) {
            return new EmergencySnapshot(sessionId, false, "", 0L, 0L, 0L, FocusAppLockPolicy.EMERGENCY_NONE, 0L);
        }

        public JSONObject toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("sessionId", sessionId);
                obj.put("emergencyUnlockUsed", used);
                obj.put("emergencyUnlockAppPackage", appPackage);
                obj.put("emergencyUnlockRequestedAt", requestedAt);
                obj.put("emergencyUnlockDeadline", deadline);
                obj.put("emergencyUnlockExpiresAt", expiresAt);
                obj.put("emergencyUnlockState", state);
                obj.put("remainingMs", remainingMs);
            } catch (Exception ignored) {
            }
            return obj;
        }
    }

    public static final class EmergencyRequestResult {
        public final boolean ok;
        public final String reason;
        public final EmergencySnapshot snapshot;

        public EmergencyRequestResult(boolean ok, String reason, EmergencySnapshot snapshot) {
            this.ok = ok;
            this.reason = reason;
            this.snapshot = snapshot;
        }
    }

    private static final Object STORE_LOCK = new Object();
    private static volatile Clock activeClock = SYSTEM_CLOCK;

    // In-process monotonic anchors so wall-clock rollback while app runs cannot extend wait or access
    private static String monoAnchorSessionId = "";
    private static String monoAnchorState = FocusAppLockPolicy.EMERGENCY_NONE;
    private static long monoCountdownDeadlineMs = 0L;
    private static long monoAccessExpiresMs = 0L;

    private FocusAppLockStore() {}

    static void setClockForTesting(Clock clock) {
        synchronized (STORE_LOCK) {
            activeClock = clock != null ? clock : SYSTEM_CLOCK;
        }
    }

    static void resetMonoAnchorsForTesting() {
        synchronized (STORE_LOCK) {
            clearMonoAnchorsLocked();
        }
    }

    private static void clearMonoAnchorsLocked() {
        monoAnchorSessionId = "";
        monoAnchorState = FocusAppLockPolicy.EMERGENCY_NONE;
        monoCountdownDeadlineMs = 0L;
        monoAccessExpiresMs = 0L;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static long observeEffectiveWallMsLocked(SharedPreferences p) {
        long wall = activeClock.wallNowMs();
        long maxPrev = p.getLong(KEY_MAX_OBSERVED_WALL, 0L);
        if (wall >= maxPrev) {
            // Only persist periodically or on significant jumps to avoid excessive disk writes
            if (wall - maxPrev >= 5_000L || maxPrev == 0L) {
                p.edit().putLong(KEY_MAX_OBSERVED_WALL, wall).apply();
            }
            return wall;
        }
        // Wall clock jumped backwards! Reject rollback by clamping effective time to max observed.
        return maxPrev;
    }

    public static Set<String> getWhitelist(Context context) {
        if (context == null) return Collections.emptySet();
        synchronized (STORE_LOCK) {
            Set<String> raw = prefs(context).getStringSet(KEY_WHITELIST, Collections.emptySet());
            Set<String> out = new HashSet<>();
            if (raw != null) {
                for (String pkg : raw) {
                    if (FocusAppLockPolicy.isValidPackageName(pkg)) {
                        out.add(pkg.trim());
                    }
                }
            }
            return out;
        }
    }

    public static JSONArray getWhitelistJson(Context context) {
        JSONArray arr = new JSONArray();
        for (String pkg : getWhitelist(context)) {
            arr.put(pkg);
        }
        return arr;
    }

    public static boolean saveWhitelist(Context context, Set<String> packages) {
        if (context == null) return false;
        Set<String> clean = new HashSet<>();
        if (packages != null) {
            for (String pkg : packages) {
                if (clean.size() >= 500) break;
                if (FocusAppLockPolicy.isValidPackageName(pkg)) {
                    clean.add(pkg.trim());
                }
            }
        }
        synchronized (STORE_LOCK) {
            return prefs(context).edit().putStringSet(KEY_WHITELIST, clean).commit();
        }
    }

    public static LockState getLockState(Context context) {
        if (context == null) return new LockState(false, "", 0L, "midnight", 0L, false);
        synchronized (STORE_LOCK) {
            SharedPreferences p = prefs(context);
            return new LockState(
                    p.getBoolean(KEY_LOCK_ENABLED, false),
                    p.getString(KEY_LOCK_SESSION_ID, ""),
                    p.getLong(KEY_LOCK_STARTED_AT, 0L),
                    p.getString(KEY_LOCK_THEME_ID, "midnight"),
                    p.getLong(KEY_LOCK_POM_END_AT, 0L),
                    p.getBoolean(KEY_LOCK_PAUSED, false)
            );
        }
    }

    public static void saveActiveLock(
            Context context, String sessionId, String themeId, long pomEndAt, boolean paused
    ) {
        if (context == null || sessionId == null || sessionId.trim().isEmpty()) return;
        String cleanSid = sessionId.trim();
        synchronized (STORE_LOCK) {
            SharedPreferences p = prefs(context);
            long now = Math.max(activeClock.wallNowMs(), p.getLong(KEY_MAX_OBSERVED_WALL, 0L));
            String prevSid = p.getString(KEY_LOCK_SESSION_ID, "");
            boolean sameSession = cleanSid.equals(prevSid);
            SharedPreferences.Editor ed = p.edit()
                    .putBoolean(KEY_LOCK_ENABLED, true)
                    .putString(KEY_LOCK_SESSION_ID, cleanSid)
                    .putLong(KEY_LOCK_STARTED_AT, sameSession ? p.getLong(KEY_LOCK_STARTED_AT, now) : now)
                    .putString(KEY_LOCK_THEME_ID, (themeId != null && !themeId.trim().isEmpty()) ? themeId.trim() : "midnight")
                    .putLong(KEY_LOCK_POM_END_AT, Math.max(0L, pomEndAt))
                    .putBoolean(KEY_LOCK_PAUSED, paused)
                    .putLong(KEY_MAX_OBSERVED_WALL, now);

            // Prevent a previous session's emergency state from leaking into a new session
            if (!cleanSid.equals(p.getString(KEY_EM_SESSION_ID, ""))) {
                clearEmergencyKeys(ed);
                clearMonoAnchorsLocked();
            }
            ed.commit();
        }
    }

    public static void updateTheme(Context context, String themeId) {
        if (context == null || themeId == null || themeId.trim().isEmpty()) return;
        synchronized (STORE_LOCK) {
            prefs(context).edit().putString(KEY_LOCK_THEME_ID, themeId.trim()).apply();
        }
    }

    public static void updatePausedAndPom(Context context, String sessionId, boolean paused, long pomEndAt) {
        if (context == null || sessionId == null || sessionId.trim().isEmpty()) return;
        synchronized (STORE_LOCK) {
            SharedPreferences p = prefs(context);
            if (!sessionId.trim().equals(p.getString(KEY_LOCK_SESSION_ID, ""))) return;
            SharedPreferences.Editor ed = p.edit().putBoolean(KEY_LOCK_PAUSED, paused);
            if (pomEndAt >= 0L) {
                ed.putLong(KEY_LOCK_POM_END_AT, pomEndAt);
            }
            ed.apply();
        }
    }

    public static void clearActiveLockAndEmergency(Context context) {
        if (context == null) return;
        synchronized (STORE_LOCK) {
            SharedPreferences.Editor ed = prefs(context).edit()
                    .putBoolean(KEY_LOCK_ENABLED, false)
                    .putString(KEY_LOCK_SESSION_ID, "")
                    .putLong(KEY_LOCK_STARTED_AT, 0L)
                    .putLong(KEY_LOCK_POM_END_AT, 0L)
                    .putBoolean(KEY_LOCK_PAUSED, false);
            clearEmergencyKeys(ed);
            clearMonoAnchorsLocked();
            ed.commit();
        }
    }

    private static void clearEmergencyKeys(SharedPreferences.Editor ed) {
        ed.remove(KEY_EM_SESSION_ID)
                .remove(KEY_EM_USED)
                .remove(KEY_EM_APP_PKG)
                .remove(KEY_EM_REQUESTED_AT)
                .remove(KEY_EM_DEADLINE)
                .remove(KEY_EM_EXPIRES_AT)
                .remove(KEY_EM_STATE);
    }

    /**
     * Initiates the one-time delayed emergency unlock countdown (30s) for a single restricted package.
     * Strictly rejects duplicate calls, already-used allowances, or requests for a different app while active.
     */
    public static EmergencyRequestResult requestEmergencyUnlock(
            Context context, String activeSessionId, String targetPackage
    ) {
        if (context == null || activeSessionId == null || activeSessionId.trim().isEmpty()) {
            return new EmergencyRequestResult(false, "no_session", EmergencySnapshot.none(""));
        }
        String sid = activeSessionId.trim();
        if (!FocusAppLockPolicy.isValidPackageName(targetPackage)) {
            return new EmergencyRequestResult(false, "invalid_package", EmergencySnapshot.none(sid));
        }
        String pkg = targetPackage.trim();

        synchronized (STORE_LOCK) {
            SharedPreferences p = prefs(context);
            if (!p.getBoolean(KEY_LOCK_ENABLED, false) || !sid.equals(p.getString(KEY_LOCK_SESSION_ID, ""))) {
                return new EmergencyRequestResult(false, "lock_inactive", EmergencySnapshot.none(sid));
            }
            EmergencySnapshot cur = getReconciledEmergencyLocked(p, sid);
            if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(cur.state)) {
                return new EmergencyRequestResult(false, "already_active", cur);
            }
            if (cur.used || FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(cur.state)) {
                return new EmergencyRequestResult(false, "already_used", cur);
            }
            if (FocusAppLockPolicy.EMERGENCY_COUNTDOWN.equals(cur.state)) {
                return new EmergencyRequestResult(false, "countdown_active", cur);
            }

            long nowWall = observeEffectiveWallMsLocked(p);
            long nowMono = activeClock.elapsedRealtimeMs();
            long deadline = nowWall + FocusAppLockPolicy.EMERGENCY_WAIT_MS;
            long expiresAt = deadline + FocusAppLockPolicy.EMERGENCY_ACCESS_MS;

            p.edit()
                    .putString(KEY_EM_SESSION_ID, sid)
                    .putBoolean(KEY_EM_USED, false) // Only consumed once 30s wait completes!
                    .putString(KEY_EM_APP_PKG, pkg)
                    .putLong(KEY_EM_REQUESTED_AT, nowWall)
                    .putLong(KEY_EM_DEADLINE, deadline)
                    .putLong(KEY_EM_EXPIRES_AT, expiresAt)
                    .putString(KEY_EM_STATE, FocusAppLockPolicy.EMERGENCY_COUNTDOWN)
                    .putLong(KEY_MAX_OBSERVED_WALL, nowWall)
                    .commit();

            monoAnchorSessionId = sid;
            monoAnchorState = FocusAppLockPolicy.EMERGENCY_COUNTDOWN;
            monoCountdownDeadlineMs = nowMono + FocusAppLockPolicy.EMERGENCY_WAIT_MS;
            monoAccessExpiresMs = monoCountdownDeadlineMs + FocusAppLockPolicy.EMERGENCY_ACCESS_MS;

            return new EmergencyRequestResult(
                    true,
                    "countdown_started",
                    new EmergencySnapshot(
                            sid, false, pkg, nowWall, deadline, expiresAt,
                            FocusAppLockPolicy.EMERGENCY_COUNTDOWN,
                            FocusAppLockPolicy.EMERGENCY_WAIT_MS
                    )
            );
        }
    }

    /**
     * Cancels an active 30-second countdown BEFORE it reaches zero without consuming the allowance.
     */
    public static EmergencyRequestResult cancelEmergencyCountdown(Context context, String activeSessionId) {
        if (context == null || activeSessionId == null || activeSessionId.trim().isEmpty()) {
            return new EmergencyRequestResult(false, "no_session", EmergencySnapshot.none(""));
        }
        String sid = activeSessionId.trim();
        synchronized (STORE_LOCK) {
            SharedPreferences p = prefs(context);
            EmergencySnapshot cur = getReconciledEmergencyLocked(p, sid);
            if (!FocusAppLockPolicy.EMERGENCY_COUNTDOWN.equals(cur.state)) {
                return new EmergencyRequestResult(false, "not_in_countdown", cur);
            }
            SharedPreferences.Editor ed = p.edit();
            clearEmergencyKeys(ed);
            clearMonoAnchorsLocked();
            ed.commit();
            return new EmergencyRequestResult(true, "cancelled", EmergencySnapshot.none(sid));
        }
    }

    /**
     * Returns the reconciled, clock-tamper-resistant emergency unlock state for the given session.
     * Automatically advances COUNTDOWN -> ACTIVE -> EXPIRED as deadlines pass.
     */
    public static EmergencySnapshot getEmergencySnapshot(Context context, String activeSessionId) {
        if (context == null || activeSessionId == null || activeSessionId.trim().isEmpty()) {
            return EmergencySnapshot.none("");
        }
        synchronized (STORE_LOCK) {
            return getReconciledEmergencyLocked(prefs(context), activeSessionId.trim());
        }
    }

    private static EmergencySnapshot getReconciledEmergencyLocked(SharedPreferences p, String sid) {
        String storedSid = p.getString(KEY_EM_SESSION_ID, "");
        if (!sid.equals(storedSid)) {
            return EmergencySnapshot.none(sid);
        }
        String state = p.getString(KEY_EM_STATE, FocusAppLockPolicy.EMERGENCY_NONE);
        boolean used = p.getBoolean(KEY_EM_USED, false);
        String pkg = p.getString(KEY_EM_APP_PKG, "");
        long requestedAt = p.getLong(KEY_EM_REQUESTED_AT, 0L);
        long deadline = p.getLong(KEY_EM_DEADLINE, 0L);
        long expiresAt = p.getLong(KEY_EM_EXPIRES_AT, 0L);

        if (FocusAppLockPolicy.EMERGENCY_NONE.equals(state)) {
            return EmergencySnapshot.none(sid);
        }
        if (FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(state)) {
            return new EmergencySnapshot(sid, true, pkg, requestedAt, deadline, expiresAt,
                    FocusAppLockPolicy.EMERGENCY_EXPIRED, 0L);
        }

        // Enforce strict upper bounds so edited/corrupted deadlines can never exceed max durations
        if (requestedAt > 0L) {
            long maxDeadline = requestedAt + FocusAppLockPolicy.EMERGENCY_WAIT_MS;
            if (deadline <= 0L || deadline > maxDeadline) {
                deadline = maxDeadline;
            }
            long maxExpires = deadline + FocusAppLockPolicy.EMERGENCY_ACCESS_MS;
            if (expiresAt <= 0L || expiresAt > maxExpires) {
                expiresAt = maxExpires;
            }
        }

        long nowWall = observeEffectiveWallMsLocked(p);
        long nowMono = activeClock.elapsedRealtimeMs();

        // Check in-process monotonic anchors first (immune to wall-clock jump backward)
        boolean hasMono = sid.equals(monoAnchorSessionId) && monoCountdownDeadlineMs > 0L;
        if (FocusAppLockPolicy.EMERGENCY_COUNTDOWN.equals(state)) {
            boolean waitDoneWall = (deadline > 0L && nowWall >= deadline);
            boolean waitDoneMono = hasMono && (nowMono >= monoCountdownDeadlineMs);
            if (waitDoneWall || waitDoneMono) {
                // Countdown completed -> consume the one-time emergency allowance immediately!
                used = true;
                long accessDoneWall = expiresAt > 0L ? expiresAt : (deadline + FocusAppLockPolicy.EMERGENCY_ACCESS_MS);
                boolean expiredWall = nowWall >= accessDoneWall;
                boolean expiredMono = hasMono && (nowMono >= monoAccessExpiresMs);
                if (expiredWall || expiredMono) {
                    state = FocusAppLockPolicy.EMERGENCY_EXPIRED;
                    monoAnchorState = state;
                    p.edit()
                            .putBoolean(KEY_EM_USED, true)
                            .putLong(KEY_EM_DEADLINE, deadline)
                            .putLong(KEY_EM_EXPIRES_AT, accessDoneWall)
                            .putString(KEY_EM_STATE, state)
                            .commit();
                    return new EmergencySnapshot(sid, true, pkg, requestedAt, deadline, accessDoneWall, state, 0L);
                } else {
                    state = FocusAppLockPolicy.EMERGENCY_ACTIVE;
                    monoAnchorState = state;
                    p.edit()
                            .putBoolean(KEY_EM_USED, true)
                            .putLong(KEY_EM_DEADLINE, deadline)
                            .putLong(KEY_EM_EXPIRES_AT, accessDoneWall)
                            .putString(KEY_EM_STATE, state)
                            .commit();
                    long remWall = Math.max(0L, accessDoneWall - nowWall);
                    long remMono = hasMono ? Math.max(0L, monoAccessExpiresMs - nowMono) : remWall;
                    long rem = Math.min(FocusAppLockPolicy.EMERGENCY_ACCESS_MS, Math.min(remWall, remMono));
                    return new EmergencySnapshot(sid, true, pkg, requestedAt, deadline, accessDoneWall, state, rem);
                }
            }
            long remWall = Math.max(0L, deadline - nowWall);
            long remMono = hasMono ? Math.max(0L, monoCountdownDeadlineMs - nowMono) : remWall;
            long rem = Math.min(FocusAppLockPolicy.EMERGENCY_WAIT_MS, Math.min(remWall, remMono));
            return new EmergencySnapshot(sid, false, pkg, requestedAt, deadline, expiresAt,
                    FocusAppLockPolicy.EMERGENCY_COUNTDOWN, rem);
        }

        if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(state)) {
            boolean expiredWall = (expiresAt <= 0L || nowWall >= expiresAt);
            boolean expiredMono = hasMono && (nowMono >= monoAccessExpiresMs);
            if (expiredWall || expiredMono) {
                state = FocusAppLockPolicy.EMERGENCY_EXPIRED;
                monoAnchorState = state;
                p.edit()
                        .putBoolean(KEY_EM_USED, true)
                        .putLong(KEY_EM_EXPIRES_AT, expiresAt)
                        .putString(KEY_EM_STATE, state)
                        .commit();
                return new EmergencySnapshot(sid, true, pkg, requestedAt, deadline, expiresAt, state, 0L);
            }
            long remWall = Math.max(0L, expiresAt - nowWall);
            long remMono = hasMono ? Math.max(0L, monoAccessExpiresMs - nowMono) : remWall;
            long rem = Math.min(FocusAppLockPolicy.EMERGENCY_ACCESS_MS, Math.min(remWall, remMono));
            return new EmergencySnapshot(sid, true, pkg, requestedAt, deadline, expiresAt,
                    FocusAppLockPolicy.EMERGENCY_ACTIVE, rem);
        }

        return EmergencySnapshot.none(sid);
    }
}
