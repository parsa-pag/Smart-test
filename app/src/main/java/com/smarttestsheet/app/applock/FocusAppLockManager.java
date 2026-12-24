package com.smarttestsheet.app.applock;

import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.smarttestsheet.app.SmartTestDatabase;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * High-level coordinator for Smart Focus App Lock.
 * Enforces strict binding to the real active stopwatch session in SmartTestDatabase (sts_v5_db),
 * honest permission validation, safe recovery, and immediate cleanup on session end/cancellation.
 */
public final class FocusAppLockManager {

    public static final class VerifiedSession {
        public final boolean valid;
        public final FocusAppLockStore.LockState lockState;
        public final String liveSessionId;
        public final boolean livePaused;
        public final long livePomEndAt;

        public VerifiedSession(
                boolean valid, FocusAppLockStore.LockState lockState,
                String liveSessionId, boolean livePaused, long livePomEndAt
        ) {
            this.valid = valid;
            this.lockState = lockState;
            this.liveSessionId = liveSessionId != null ? liveSessionId : "";
            this.livePaused = livePaused;
            this.livePomEndAt = livePomEndAt;
        }
    }

    private FocusAppLockManager() {}

    /**
     * Reads sts_v5_db to verify whether the stored lock state matches a genuinely active work session.
     * Never trusts a stale saved flag.
     */
    public static VerifiedSession verifyActiveLockSession(Context context) {
        FocusAppLockStore.LockState lock = FocusAppLockStore.getLockState(context);
        if (!lock.enabled || lock.sessionId.isEmpty()) {
            return new VerifiedSession(false, lock, "", false, 0L);
        }
        try {
            String raw = SmartTestDatabase.getInstance(context).getKv("sts_v5_db");
            if (raw == null || raw.isEmpty()) {
                return new VerifiedSession(false, lock, "", false, 0L);
            }
            JSONObject root = new JSONObject(raw);
            JSONObject focus = root.optJSONObject("focus");
            if (focus == null || !"work".equals(focus.optString("phase", ""))) {
                return new VerifiedSession(false, lock, "", false, 0L);
            }
            String liveSid = focus.optString("sessionId", "").trim();
            if (liveSid.isEmpty() || !liveSid.equals(lock.sessionId)) {
                return new VerifiedSession(false, lock, liveSid, false, 0L);
            }
            boolean livePaused = focus.optBoolean("isPaused", false);
            long livePomEnd = focus.optBoolean("isPom", false) ? focus.optLong("endAt", 0L) : 0L;
            return new VerifiedSession(true, lock, liveSid, livePaused, livePomEnd);
        } catch (Exception e) {
            return new VerifiedSession(false, lock, "", false, 0L);
        }
    }

    public static JSONObject activate(Context context, String sessionId, String themeId, long pomEndAt) {
        JSONObject res = new JSONObject();
        try {
            if (context == null || sessionId == null || sessionId.trim().isEmpty()) {
                res.put("ok", false);
                res.put("error", "no_active_session");
                return res;
            }
            String sid = sessionId.trim();

            // Verify real active work session exists in DB
            String raw = SmartTestDatabase.getInstance(context).getKv("sts_v5_db");
            boolean liveValid = false;
            boolean isPaused = false;
            if (raw != null && !raw.isEmpty()) {
                JSONObject root = new JSONObject(raw);
                JSONObject focus = root.optJSONObject("focus");
                if (focus != null && "work".equals(focus.optString("phase", ""))
                        && sid.equals(focus.optString("sessionId", "").trim())) {
                    liveValid = true;
                    isPaused = focus.optBoolean("isPaused", false);
                }
            }
            if (!liveValid) {
                res.put("ok", false);
                res.put("error", "session_not_active");
                return res;
            }

            // Strictly verify permissions — NEVER pretend lock is active without them!
            boolean usageOk = FocusAppLockPermissions.hasUsageAccess(context);
            boolean overlayOk = FocusAppLockPermissions.hasOverlayPermission(context);
            if (!usageOk || !overlayOk) {
                JSONArray missing = new JSONArray();
                if (!usageOk) missing.put("usageAccess");
                if (!overlayOk) missing.put("overlay");
                res.put("ok", false);
                res.put("error", "missing_permissions");
                res.put("missingPermissions", missing);
                res.put("permissions", FocusAppLockPermissions.getStatusJson(context));
                return res;
            }

            FocusAppLockStore.saveActiveLock(context, sid, themeId, pomEndAt, isPaused);
            startServiceSafe(context);
            res.put("ok", true);
            res.put("active", true);
            res.put("sessionId", sid);
            res.put("permissions", FocusAppLockPermissions.getStatusJson(context));
            return res;
        } catch (Exception e) {
            try {
                res.put("ok", false);
                res.put("error", "activation_failed");
            } catch (Exception ignored) {
            }
            return res;
        }
    }

    public static JSONObject deactivate(Context context, String reason) {
        JSONObject res = new JSONObject();
        if (context != null) {
            FocusAppLockStore.clearActiveLockAndEmergency(context);
            stopServiceSafe(context);
        }
        try {
            res.put("ok", true);
            res.put("active", false);
            res.put("reason", reason != null ? reason : "disabled");
        } catch (Exception ignored) {
        }
        return res;
    }

    public static void onSessionEndedOrCancelled(Context context, String sessionId) {
        if (context == null) return;
        FocusAppLockStore.LockState state = FocusAppLockStore.getLockState(context);
        if (state.enabled || !state.sessionId.isEmpty() || FocusAppLockService.isRunning()) {
            // If sessionId is empty or matches active lock, immediately tear down everything
            if (sessionId == null || sessionId.trim().isEmpty()
                    || state.sessionId.isEmpty()
                    || sessionId.trim().equals(state.sessionId)) {
                FocusAppLockStore.clearActiveLockAndEmergency(context);
                stopServiceSafe(context);
            }
        }
    }

    public static void onSessionPausedChanged(Context context, String sessionId, boolean paused, long pomEndAt) {
        if (context == null || sessionId == null || sessionId.trim().isEmpty()) return;
        // Consistent policy: keep Focus App Lock active when paused until session ends/cancels or user disables it
        FocusAppLockStore.updatePausedAndPom(context, sessionId.trim(), paused, pomEndAt);
    }

    public static void updateTheme(Context context, String themeId) {
        if (context == null || themeId == null || themeId.trim().isEmpty()) return;
        FocusAppLockStore.updateTheme(context, themeId.trim());
        if (FocusAppLockService.isRunning()) {
            try {
                Intent i = new Intent(context, FocusAppLockService.class);
                i.setAction(FocusAppLockService.ACTION_REFRESH_THEME);
                i.putExtra(FocusAppLockService.EXTRA_THEME_ID, themeId.trim());
                context.startService(i);
            } catch (Exception ignored) {
            }
        }
    }

    /**
     * Safely restores or cleans up Focus App Lock after process kill, WebView recreation,
     * returning from Settings, or device reboot. Never activates on a stale flag.
     */
    public static boolean recoverIfNeeded(Context context) {
        if (context == null) return false;
        VerifiedSession verified = verifyActiveLockSession(context);
        if (!verified.valid) {
            FocusAppLockStore.LockState cur = FocusAppLockStore.getLockState(context);
            if (cur.enabled || !cur.sessionId.isEmpty() || FocusAppLockService.isRunning()) {
                FocusAppLockStore.clearActiveLockAndEmergency(context);
                stopServiceSafe(context);
            }
            return false;
        }
        if (!FocusAppLockPermissions.hasAllRequired(context)) {
            FocusAppLockStore.clearActiveLockAndEmergency(context);
            stopServiceSafe(context);
            return false;
        }
        FocusAppLockStore.updatePausedAndPom(context, verified.liveSessionId, verified.livePaused, verified.livePomEndAt);
        if (!FocusAppLockService.isRunning()) {
            startServiceSafe(context);
        }
        return true;
    }

    public static boolean saveWhitelistFromJson(Context context, String jsonArrayStr) {
        if (context == null || jsonArrayStr == null || jsonArrayStr.length() > 100_000) return false;
        try {
            JSONArray arr = new JSONArray(jsonArrayStr);
            Set<String> pkgs = new HashSet<>();
            for (int i = 0; i < arr.length() && i < 500; i++) {
                String pkg = arr.optString(i, "").trim();
                if (FocusAppLockPolicy.isValidPackageName(pkg)) {
                    pkgs.add(pkg);
                }
            }
            return FocusAppLockStore.saveWhitelist(context, pkgs);
        } catch (Exception e) {
            return false;
        }
    }

    public static String getStatusJson(Context context) {
        JSONObject obj = new JSONObject();
        try {
            if (context == null) {
                obj.put("supported", false);
                obj.put("active", false);
                return obj.toString();
            }
            VerifiedSession verified = verifyActiveLockSession(context);
            boolean permsOk = FocusAppLockPermissions.hasAllRequired(context);
            boolean effectivelyActive = verified.valid && permsOk;
            FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(
                    context, effectivelyActive ? verified.liveSessionId : ""
            );

            obj.put("supported", true);
            obj.put("platform", "android");
            obj.put("active", effectivelyActive);
            obj.put("serviceRunning", FocusAppLockService.isRunning());
            obj.put("sessionId", effectivelyActive ? verified.liveSessionId : "");
            obj.put("paused", verified.livePaused);
            obj.put("whitelistCount", FocusAppLockStore.getWhitelist(context).size());
            obj.put("permissions", FocusAppLockPermissions.getStatusJson(context));
            obj.put("emergency", em.toJson());
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    private static void startServiceSafe(Context context) {
        try {
            Intent i = new Intent(context, FocusAppLockService.class);
            i.setAction(FocusAppLockService.ACTION_START);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(i);
            } else {
                context.startService(i);
            }
        } catch (Exception ignored) {
            // Android 14/15 may block FGS start from certain background states; avoid crashing.
        }
    }

    private static void stopServiceSafe(Context context) {
        try {
            Intent i = new Intent(context, FocusAppLockService.class);
            i.setAction(FocusAppLockService.ACTION_STOP);
            context.stopService(i);
        } catch (Exception ignored) {
        }
    }
}
