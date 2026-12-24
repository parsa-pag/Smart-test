package com.smarttestsheet.app.applock;

import android.app.AppOpsManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;

import com.smarttestsheet.app.NotificationHelper;

import org.json.JSONObject;

/**
 * Honest runtime permission verifier and Android Settings launcher for Focus App Lock.
 * Never fakes granted state when Usage Access or Overlay permissions are absent.
 */
public final class FocusAppLockPermissions {

    private FocusAppLockPermissions() {}

    @SuppressWarnings("deprecation")
    public static boolean hasUsageAccess(Context context) {
        if (context == null) return false;
        try {
            AppOpsManager appOps = (AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
            if (appOps == null) return false;
            int mode;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                mode = appOps.unsafeCheckOpNoThrow(
                        AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(),
                        context.getPackageName()
                );
            } else {
                mode = appOps.checkOpNoThrow(
                        AppOpsManager.OPSTR_GET_USAGE_STATS,
                        Process.myUid(),
                        context.getPackageName()
                );
            }
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean hasOverlayPermission(Context context) {
        if (context == null) return false;
        try {
            return Settings.canDrawOverlays(context);
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean hasNotificationPermission(Context context) {
        if (context == null) return false;
        return NotificationHelper.canPostNotifications(context);
    }

    public static boolean hasAllRequired(Context context) {
        return hasUsageAccess(context) && hasOverlayPermission(context);
    }

    public static JSONObject getStatusJson(Context context) {
        boolean usage = hasUsageAccess(context);
        boolean overlay = hasOverlayPermission(context);
        boolean notif = hasNotificationPermission(context);
        JSONObject obj = new JSONObject();
        try {
            obj.put("supported", true);
            obj.put("platform", "android");
            obj.put("usageAccess", usage);
            obj.put("overlay", overlay);
            obj.put("notifications", notif);
            obj.put("allRequiredGranted", usage && overlay);
        } catch (Exception ignored) {
        }
        return obj;
    }

    public static boolean openUsageAccessSettings(Context context) {
        if (context == null) return false;
        try {
            Intent intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            context.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            try {
                Intent fallback = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(fallback);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    public static boolean openOverlaySettings(Context context) {
        if (context == null) return false;
        try {
            Intent intent = new Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + context.getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            try {
                Intent fallback = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(fallback);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }
}
