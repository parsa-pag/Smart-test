package com.smarttestsheet.app.applock;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.util.Base64;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.text.Collator;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Enumerates installed, user-launchable Android applications with cached lightweight icons
 * while excluding system components, emergency dialers, settings, launchers, and self.
 */
public final class InstalledAppsLoader {

    private static final int ICON_SIZE_PX = 64;
    private static final LruCache<String, String> ICON_CACHE = new LruCache<>(160);

    public static final class AppEntry {
        public final String packageName;
        public final String label;
        public final String iconDataUrl;

        public AppEntry(String packageName, String label, String iconDataUrl) {
            this.packageName = packageName;
            this.label = label;
            this.iconDataUrl = iconDataUrl;
        }

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("packageName", packageName);
                o.put("label", label);
                o.put("icon", iconDataUrl != null ? iconDataUrl : "");
            } catch (Exception ignored) {
            }
            return o;
        }
    }

    private InstalledAppsLoader() {}

    public static List<AppEntry> loadLaunchableApps(Context context) {
        if (context == null) return Collections.emptyList();
        PackageManager pm = context.getPackageManager();
        if (pm == null) return Collections.emptyList();

        Set<String> safePackages = FocusAppLockPolicy.resolveDynamicSafePackages(context);
        Set<String> seen = new HashSet<>();
        List<AppEntry> apps = new ArrayList<>();

        Intent launchIntent = new Intent(Intent.ACTION_MAIN);
        launchIntent.addCategory(Intent.CATEGORY_LAUNCHER);

        List<ResolveInfo> resolved;
        try {
            resolved = pm.queryIntentActivities(launchIntent, 0);
        } catch (Exception e) {
            return Collections.emptyList();
        }
        if (resolved == null) return Collections.emptyList();

        for (ResolveInfo ri : resolved) {
            if (ri == null || ri.activityInfo == null) continue;
            String pkg = ri.activityInfo.packageName;
            if (!FocusAppLockPolicy.isValidPackageName(pkg)) continue;
            if (!seen.add(pkg)) continue;
            if (safePackages.contains(pkg) || FocusAppLockPolicy.isStaticSafePackage(pkg)) continue;

            CharSequence rawLabel = ri.loadLabel(pm);
            String label = (rawLabel != null && rawLabel.toString().trim().length() > 0)
                    ? rawLabel.toString().trim()
                    : pkg;

            String iconUrl = loadIconDataUrl(pm, pkg, ri);
            apps.add(new AppEntry(pkg, label, iconUrl));
        }

        Collator collator = Collator.getInstance(new Locale("fa", "IR"));
        Collections.sort(apps, (a, b) -> collator.compare(a.label, b.label));
        return apps;
    }

    public static String loadLaunchableAppsJson(Context context) {
        List<AppEntry> apps = loadLaunchableApps(context);
        JSONArray arr = new JSONArray();
        for (AppEntry entry : apps) {
            arr.put(entry.toJson());
        }
        return arr.toString();
    }

    public static String getAppLabel(Context context, String packageName) {
        if (context == null || packageName == null || packageName.trim().isEmpty()) return "";
        try {
            PackageManager pm = context.getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(packageName.trim(), 0);
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null && label.toString().trim().length() > 0) {
                return label.toString().trim();
            }
        } catch (Exception ignored) {
        }
        return packageName.trim();
    }

    public static Drawable getAppIconDrawable(Context context, String packageName) {
        if (context == null || packageName == null || packageName.trim().isEmpty()) return null;
        try {
            return context.getPackageManager().getApplicationIcon(packageName.trim());
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String loadIconDataUrl(PackageManager pm, String pkg, ResolveInfo ri) {
        String cached = ICON_CACHE.get(pkg);
        if (cached != null) return cached;
        try {
            Drawable d = ri.loadIcon(pm);
            if (d == null) return "";
            Bitmap bmp = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            d.setBounds(0, 0, ICON_SIZE_PX, ICON_SIZE_PX);
            d.draw(c);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 82, bos);
            bmp.recycle();
            String url = "data:image/png;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            ICON_CACHE.put(pkg, url);
            return url;
        } catch (Exception ignored) {
            return "";
        }
    }
}
