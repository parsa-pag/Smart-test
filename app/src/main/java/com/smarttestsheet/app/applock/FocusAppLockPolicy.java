package com.smarttestsheet.app.applock;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Pure policy engine for Focus App Lock safety exemptions, package validation,
 * and deterministic lock/emergency-unlock access decisions.
 */
public final class FocusAppLockPolicy {

    public static final long EMERGENCY_WAIT_MS = 30_000L;             // 30 seconds
    public static final long EMERGENCY_ACCESS_MS = 5L * 60L * 1000L;  // 5 minutes

    public static final String EMERGENCY_NONE = "NONE";
    public static final String EMERGENCY_COUNTDOWN = "COUNTDOWN";
    public static final String EMERGENCY_ACTIVE = "ACTIVE";
    public static final String EMERGENCY_EXPIRED = "EXPIRED";

    private static final Pattern SAFE_PACKAGE_PATTERN =
            Pattern.compile("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+$");

    private static final Set<String> STATIC_ALWAYS_SAFE_PACKAGES = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(
                    "android",
                    "com.android.systemui",
                    "com.android.settings",
                    "com.android.phone",
                    "com.android.server.telecom",
                    "com.android.dialer",
                    "com.google.android.dialer",
                    "com.samsung.android.dialer",
                    "com.samsung.android.incallui",
                    "com.android.incallui",
                    "com.android.emergency",
                    "com.google.android.emergency",
                    "com.android.permissioncontroller",
                    "com.google.android.permissioncontroller",
                    "com.samsung.android.permissioncontroller",
                    "com.android.packageinstaller",
                    "com.google.android.packageinstaller",
                    "com.samsung.android.packageinstaller",
                    "com.google.android.gms.policy_sidecar_aps",
                    "com.google.android.marvin.talkback",
                    "com.google.android.accessibility.switchaccess",
                    "com.samsung.android.accessibility.talkback",
                    "com.android.stk",
                    "com.android.keyguard"
            ))
    );

    public enum Decision {
        ALLOW,
        ALLOW_EMERGENCY,
        BLOCK,
        BLOCK_EMERGENCY_EXPIRED
    }

    private FocusAppLockPolicy() {}

    public static boolean isValidPackageName(String pkg) {
        if (pkg == null) return false;
        String clean = pkg.trim();
        return clean.length() >= 3 && clean.length() <= 150 && SAFE_PACKAGE_PATTERN.matcher(clean).matches();
    }

    public static boolean isStaticSafePackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return true;
        String lower = pkg.trim().toLowerCase();
        if (STATIC_ALWAYS_SAFE_PACKAGES.contains(lower)) return true;
        // Defensive match for OEM dialer / emergency / permission / installer / launcher controls
        return lower.contains(".emergency")
                || lower.contains(".permissioncontroller")
                || lower.contains(".packageinstaller")
                || lower.endsWith(".incallui")
                || lower.endsWith(".telecom");
    }

    public static Set<String> resolveDynamicSafePackages(Context context) {
        Set<String> safe = new HashSet<>(STATIC_ALWAYS_SAFE_PACKAGES);
        if (context == null) return safe;

        String selfPkg = context.getPackageName();
        if (selfPkg != null && !selfPkg.isEmpty()) safe.add(selfPkg);

        PackageManager pm = context.getPackageManager();
        if (pm != null) {
            // Home launchers (user must always retain launcher navigation)
            try {
                Intent homeIntent = new Intent(Intent.ACTION_MAIN);
                homeIntent.addCategory(Intent.CATEGORY_HOME);
                List<ResolveInfo> homes = pm.queryIntentActivities(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
                if (homes != null) {
                    for (ResolveInfo ri : homes) {
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            safe.add(ri.activityInfo.packageName);
                        }
                    }
                }
            } catch (Exception ignored) {
            }

            // Dialer / emergency call handlers
            try {
                Intent dialIntent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:"));
                List<ResolveInfo> dialers = pm.queryIntentActivities(dialIntent, 0);
                if (dialers != null) {
                    for (ResolveInfo ri : dialers) {
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            safe.add(ri.activityInfo.packageName);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            try {
                TelecomManager tm = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
                if (tm != null) {
                    String defDialer = tm.getDefaultDialerPackage();
                    if (defDialer != null && !defDialer.isEmpty()) safe.add(defDialer);
                }
            } catch (Exception ignored) {
            }

            // System settings & accessibility settings handlers
            try {
                Intent settingsIntent = new Intent(Settings.ACTION_SETTINGS);
                ResolveInfo ri = pm.resolveActivity(settingsIntent, PackageManager.MATCH_DEFAULT_ONLY);
                if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                    safe.add(ri.activityInfo.packageName);
                }
            } catch (Exception ignored) {
            }
        }

        // Enabled input methods / keyboards
        try {
            InputMethodManager imm = (InputMethodManager) context.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> imis = imm.getEnabledInputMethodList();
                if (imis != null) {
                    for (InputMethodInfo info : imis) {
                        if (info != null && info.getPackageName() != null) {
                            safe.add(info.getPackageName());
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        return safe;
    }

    public static boolean isAlwaysSafePackage(Context context, String pkg) {
        if (pkg == null || pkg.trim().isEmpty()) return true;
        String clean = pkg.trim();
        if (context != null && clean.equals(context.getPackageName())) return true;
        if (isStaticSafePackage(clean)) return true;
        return resolveDynamicSafePackages(context).contains(clean);
    }

    /**
     * Pure evaluation function determining whether the given foreground package should be allowed,
     * temporarily allowed via emergency bypass, or blocked by Focus App Lock.
     */
    public static Decision evaluate(
            boolean lockActive,
            String activeSessionId,
            String foregroundPkg,
            String selfPkg,
            Set<String> whitelist,
            Set<String> alwaysSafePackages,
            FocusAppLockStore.EmergencySnapshot emergency
    ) {
        if (!lockActive || activeSessionId == null || activeSessionId.trim().isEmpty()) {
            return Decision.ALLOW;
        }
        if (foregroundPkg == null || foregroundPkg.trim().isEmpty()) {
            return Decision.ALLOW;
        }
        String pkg = foregroundPkg.trim();
        if (selfPkg != null && pkg.equals(selfPkg)) {
            return Decision.ALLOW;
        }
        if (isStaticSafePackage(pkg) || (alwaysSafePackages != null && alwaysSafePackages.contains(pkg))) {
            return Decision.ALLOW;
        }
        if (whitelist != null && whitelist.contains(pkg)) {
            return Decision.ALLOW;
        }
        if (emergency != null
                && activeSessionId.trim().equals(emergency.sessionId)
                && pkg.equals(emergency.appPackage)) {
            if (EMERGENCY_ACTIVE.equals(emergency.state)) {
                return Decision.ALLOW_EMERGENCY;
            }
            if (EMERGENCY_EXPIRED.equals(emergency.state)) {
                return Decision.BLOCK_EMERGENCY_EXPIRED;
            }
        }
        return Decision.BLOCK;
    }
}
