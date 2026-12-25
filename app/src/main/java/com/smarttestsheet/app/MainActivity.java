package com.smarttestsheet.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Resources;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;
import com.smarttestsheet.app.ai.AiBridgeRouter;
import com.smarttestsheet.app.applock.FocusAppLockManager;
import com.smarttestsheet.app.applock.FocusAppLockPermissions;
import com.smarttestsheet.app.applock.FocusAppLockService;
import com.smarttestsheet.app.applock.FocusAppLockStore;
import com.smarttestsheet.app.applock.InstalledAppsLoader;
import com.smarttestsheet.app.widget.WidgetDeepLink;
import com.smarttestsheet.app.widget.WidgetUpdateManager;
import com.smarttestsheet.app.widget.WidgetUpdateScheduler;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final int REQ_FILE_CHOOSER = 1;
    private static final int REQ_CREATE_BACKUP = 2;
    private static final int REQ_OPEN_BACKUP = 3;
    private static final int REQ_NATIVE_CAMERA = 4;
    private static final int REQ_NATIVE_GALLERY = 5;
    private static final int REQ_POST_NOTIF = 100;
    private static final int MAX_BACKUP_IMPORT_BYTES = 25 * 1024 * 1024;
    private static final int MAX_KV_VALUE_BYTES = 16 * 1024 * 1024;

    private static final String STATE_PENDING_CAM_PATH = "sts_pending_cam_path";
    private static final String STATE_PENDING_IMG_REQ = "sts_pending_img_req";
    private static final String STATE_PENDING_IMG_TARGET = "sts_pending_img_target";
    private static final String STATE_PENDING_FC_CAM_PATH = "sts_pending_fc_cam_path";

    static final String VIRTUAL_APP_HOST = "appassets.androidplatform.net";
    static final String VIRTUAL_APP_URL = "https://" + VIRTUAL_APP_HOST + "/assets/index.html";

    private static final Pattern SAFE_KV_KEY = Pattern.compile("^[A-Za-z0-9_.-]{1,64}$");
    private static final Pattern SAFE_CALLBACK_ID = Pattern.compile("^[A-Za-z0-9_]{1,80}$");
    private static final Pattern SAFE_HEX_COLOR = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final String PREF_SYSTEM_BARS = "sts_system_bars_prefs";
    private static final String KEY_BAR_HEX = "bar_hex";
    private static final String KEY_BAR_LIGHT = "bar_light";

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private FrameLayout rootContainer;
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private File pendingFileChooserCameraFile;
    private File pendingNativeCameraFile;
    private String pendingNativeImageReqId;
    private String pendingNativeImageTarget;
    private ExecutorService imageExecutor;
    private String pendingBackupContent;
    private SmartTestDatabase db;
    private AiBridgeRouter aiBridge;
    private SmartMediaStore mediaStore;
    private boolean askedNotifThisSession = false;
    private Object backInvokedCallback;
    private volatile String pendingWidgetRoute = null;
    private volatile String pendingWidgetTaskId = "";

    public static boolean isActivityActive() {
        MainActivity act = activeInstance.get();
        return act != null && !act.isFinishing() && !act.isDestroyed();
    }

    public static void notifyPendingEvents() {
        MainActivity act = activeInstance.get();
        if (act != null && !act.isFinishing() && !act.isDestroyed()) {
            act.runOnUiThread(() -> {
                if (act.web != null && !act.isFinishing() && !act.isDestroyed()) {
                    act.web.evaluateJavascript("window.NATIVE&&NATIVE.poll&&NATIVE.poll()", null);
                }
            });
        }
    }

    public static void notifyAutoSync() {
        MainActivity act = activeInstance.get();
        if (act != null && !act.isFinishing() && !act.isDestroyed()) {
            act.runOnUiThread(() -> {
                if (act.web != null && !act.isFinishing() && !act.isDestroyed()) {
                    act.web.evaluateJavascript("window.COMMUNITY_CHECK_SYNC&&window.COMMUNITY_CHECK_SYNC()", null);
                }
            });
        }
    }

    public static void notifyDatabaseReloadFromNative() {
        MainActivity act = activeInstance.get();
        if (act != null && !act.isFinishing() && !act.isDestroyed()) {
            act.runOnUiThread(() -> {
                if (act.web != null && !act.isFinishing() && !act.isDestroyed()) {
                    act.web.evaluateJavascript("window.NATIVE&&NATIVE.reloadFromNativeDb&&NATIVE.reloadFromNativeDb()", null);
                }
            });
        }
    }

    static String sanitizeFilename(String raw, String fallback) {
        if (raw == null) return fallback;
        String clean = raw.replaceAll("[/\\\\:*?\"<>|\\x00-\\x1F]", "_").trim();
        if (clean.isEmpty()) return fallback;
        return clean.length() > 120 ? clean.substring(0, 120) : clean;
    }

    static String resolveSafeAssetPath(Uri uri) {
        if (uri == null) return null;
        if (!"https".equalsIgnoreCase(uri.getScheme())
                || !VIRTUAL_APP_HOST.equalsIgnoreCase(uri.getHost())) {
            return null;
        }
        String path = uri.getPath();
        if (path == null || !path.startsWith("/assets/")) return null;
        String rel = path.substring("/assets/".length());
        if (rel.isEmpty() || rel.contains("..") || rel.contains("\\") || rel.startsWith("/")) {
            return null;
        }
        return rel;
    }

    static String guessMimeType(String assetPath) {
        String lower = assetPath.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void print() {
            runSafeUi(() -> {
                PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                if (pm != null && web != null) {
                    pm.print("Karname", web.createPrintDocumentAdapter("Karname"),
                            new PrintAttributes.Builder().build());
                }
            });
        }

        @JavascriptInterface
        public void saveFile(String filename, String content) {
            if (content != null && content.length() > MAX_BACKUP_IMPORT_BYTES) return;
            final String safeName = sanitizeFilename(filename, "backup.json");
            final String safeContent = content != null ? content : "{}";
            runSafeUi(() -> {
                pendingBackupContent = safeContent;
                String mime = safeName.toLowerCase().endsWith(".html") ? "text/html" : "application/json";
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mime);
                intent.putExtra(Intent.EXTRA_TITLE, safeName);
                try {
                    startActivityForResult(intent, REQ_CREATE_BACKUP);
                } catch (Exception e) {
                    pendingBackupContent = null;
                    evalToast("امکان باز کردن مسیر ذخیره وجود ندارد", "warn");
                }
            });
        }

        @JavascriptInterface
        public void openBackupFile() {
            runSafeUi(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/json",
                        "text/json",
                        "text/plain",
                        "application/octet-stream",
                        "*/*"
                });
                try {
                    startActivityForResult(intent, REQ_OPEN_BACKUP);
                } catch (Exception e) {
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType("*/*");
                        startActivityForResult(Intent.createChooser(fallback, "انتخاب فایل پشتیبان"), REQ_OPEN_BACKUP);
                    } catch (Exception ignored) {
                        evalToast("امکان باز کردن انتخاب‌گر فایل وجود ندارد", "warn");
                    }
                }
            });
        }

        @JavascriptInterface
        public void exportSelfHtml(String filename) {
            final String safeName = sanitizeFilename(filename, "PAG-Smart-Sheet-v5.3.html");
            runSafeUi(() -> {
                try (InputStream is = getAssets().open("index.html");
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        bos.write(buf, 0, n);
                    }
                    String htmlContent = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                    saveFile(safeName, htmlContent);
                } catch (Exception e) {
                    evalToast("خطا در آماده‌سازی فایل HTML", "warn");
                }
            });
        }

        @JavascriptInterface
        public void shareText(String title, String text) {
            if (text == null || text.isEmpty() || text.length() > 200_000) return;
            final String safeTitle = title != null && title.length() <= 200 ? title : "";
            runSafeUi(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    if (!safeTitle.isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                    }
                    sendIntent.putExtra(Intent.EXTRA_TEXT, text);
                    startActivity(Intent.createChooser(sendIntent, "اشتراک‌گذاری گزارش"));
                } catch (Exception ignored) {
                    evalToast("امکان اشتراک‌گذاری وجود ندارد", "warn");
                }
            });
        }

        @JavascriptInterface
        public void haptic(int level) {
            runSafeUi(() -> {
                if (web == null) return;
                int constant = HapticFeedbackConstants.CLOCK_TICK;
                if (level == 1) {
                    constant = HapticFeedbackConstants.VIRTUAL_KEY;
                } else if (level >= 2) {
                    constant = HapticFeedbackConstants.LONG_PRESS;
                }
                web.performHapticFeedback(constant, HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING);
            });
        }

        @JavascriptInterface
        public void setKeepScreenOn(boolean keepOn) {
            runSafeUi(() -> {
                if (keepOn) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface
        public void requestNotif() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                runSafeUi(() -> {
                    if (!askedNotifThisSession &&
                            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                    != PackageManager.PERMISSION_GRANTED) {
                        askedNotifThisSession = true;
                        requestPermissions(
                                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                                REQ_POST_NOTIF
                        );
                    }
                });
            }
        }

        @JavascriptInterface
        public void notify(String title, String message) {
            String safeTitle = title != null && title.length() > 160 ? title.substring(0, 160) : title;
            String safeMsg = message != null && message.length() > 500 ? message.substring(0, 500) : message;
            NotificationHelper.showAlertNotification(MainActivity.this, safeTitle, safeMsg);
        }

        @JavascriptInterface
        public void timer(String jsonPayload) {
            if (jsonPayload == null || jsonPayload.length() > 4096) return;
            NotificationHelper.showTimerNotification(MainActivity.this, jsonPayload);
        }

        @JavascriptInterface
        public void clearTimer() {
            NotificationHelper.clearTimerNotification(MainActivity.this);
        }

        @JavascriptInterface
        public void scheduleBreak(double atMillis, String title, String message) {
            if (Double.isNaN(atMillis) || Double.isInfinite(atMillis) || atMillis <= 0) return;
            NotificationHelper.scheduleBreakAlarm(
                    MainActivity.this, (long) atMillis, title, message
            );
        }

        @JavascriptInterface
        public void cancelBreak() {
            NotificationHelper.cancelBreakAlarm(MainActivity.this);
        }

        @JavascriptInterface
        public void scheduleDaily(String id, int hour, int minute, String title, String message) {
            if (id == null || !SAFE_KV_KEY.matcher(id).matches()) return;
            int safeH = Math.max(0, Math.min(23, hour));
            int safeM = Math.max(0, Math.min(59, minute));
            NotificationHelper.scheduleDailyReminder(
                    MainActivity.this, id, safeH, safeM, title, message
            );
        }

        @JavascriptInterface
        public void cancelDaily(String id) {
            if (id == null || !SAFE_KV_KEY.matcher(id).matches()) return;
            NotificationHelper.cancelDailyReminder(MainActivity.this, id);
        }

        @JavascriptInterface
        public void widget(String jsonPayload) {
            if (jsonPayload == null || jsonPayload.length() > 16384) return;
            SmartStudyWidgetProvider.saveAndUpdate(MainActivity.this, jsonPayload);
        }

        // ==================== FOCUS APP LOCK BRIDGE ====================
        @JavascriptInterface
        public String appLockGetStatus() {
            try {
                return FocusAppLockManager.getStatusJson(MainActivity.this);
            } catch (Exception ignored) {
                return "{\"supported\":true,\"active\":false,\"permissions\":{\"allRequiredGranted\":false}}";
            }
        }

        @JavascriptInterface
        public String appLockGetPermissions() {
            try {
                return FocusAppLockPermissions.getStatusJson(MainActivity.this).toString();
            } catch (Exception ignored) {
                return "{\"supported\":true,\"usageAccess\":false,\"overlay\":false,\"notifications\":false,\"allRequiredGranted\":false}";
            }
        }

        @JavascriptInterface
        public boolean appLockOpenUsageSettings() {
            try {
                return FocusAppLockPermissions.openUsageAccessSettings(MainActivity.this);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean appLockOpenOverlaySettings() {
            try {
                return FocusAppLockPermissions.openOverlaySettings(MainActivity.this);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void appLockRequestNotifPermission() {
            try {
                requestNotif();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void appLockGetInstalledApps(String callbackId) {
            if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
            try {
                ExecutorService exec = imageExecutor;
                Runnable task = () -> {
                    String json = "[]";
                    try {
                        json = InstalledAppsLoader.loadLaunchableAppsJson(MainActivity.this);
                    } catch (Exception ignored) {
                    }
                    deliverAppLockAppsCallback(callbackId, json);
                };
                if (exec != null && !exec.isShutdown()) {
                    exec.execute(task);
                } else {
                    new Thread(task, "sts-applock-apps").start();
                }
            } catch (Exception ignored) {
                deliverAppLockAppsCallback(callbackId, "[]");
            }
        }

        @JavascriptInterface
        public String appLockGetWhitelist() {
            try {
                return FocusAppLockStore.getWhitelistJson(MainActivity.this).toString();
            } catch (Exception ignored) {
                return "[]";
            }
        }

        @JavascriptInterface
        public boolean appLockSaveWhitelist(String jsonArrayStr) {
            try {
                return FocusAppLockManager.saveWhitelistFromJson(MainActivity.this, jsonArrayStr);
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public String appLockSetEnabled(boolean enabled, String sessionId, String themeId, long pomEndAt) {
            try {
                if (enabled) {
                    return FocusAppLockManager.activate(MainActivity.this, sessionId, themeId, pomEndAt).toString();
                }
                return FocusAppLockManager.deactivate(MainActivity.this, "user_disabled").toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"error\":\"bridge_exception\"}";
            }
        }

        @JavascriptInterface
        public void appLockUpdateTheme(String themeId) {
            try {
                FocusAppLockManager.updateTheme(MainActivity.this, themeId);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void appLockOnSessionPaused(String sessionId, boolean paused, long pomEndAt) {
            try {
                FocusAppLockManager.onSessionPausedChanged(MainActivity.this, sessionId, paused, pomEndAt);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void appLockOnSessionEnded(String sessionId) {
            try {
                FocusAppLockManager.onSessionEndedOrCancelled(MainActivity.this, sessionId);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void appLockOnSessionCancelled(String sessionId) {
            try {
                NotificationHelper.cancelBreakAlarm(MainActivity.this);
                NotificationHelper.clearTimerNotification(MainActivity.this);
                FocusAppLockManager.onSessionEndedOrCancelled(MainActivity.this, sessionId);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String pending() {
            return NotificationHelper.drainPendingEvents(MainActivity.this);
        }

        @JavascriptInterface
        public String peekPending() {
            return NotificationHelper.peekPendingEvents(MainActivity.this);
        }

        @JavascriptInterface
        public void ackPending(String ackIdsJson) {
            NotificationHelper.ackPendingEvents(MainActivity.this, ackIdsJson);
        }

        @JavascriptInterface
        public String dbGet(String key) {
            if (key == null || !SAFE_KV_KEY.matcher(key).matches()) return null;
            return db.getKv(key);
        }

        @JavascriptInterface
        public String dbLoadAll() {
            return db.getAllKvJson();
        }

        @JavascriptInterface
        public boolean dbPut(String key, String value) {
            if (key == null || !SAFE_KV_KEY.matcher(key).matches() || value == null) {
                android.util.Log.w("SmartTestSheet", "dbPut rejected invalid key or null value");
                return false;
            }
            if (value.length() > MAX_KV_VALUE_BYTES) {
                android.util.Log.w("SmartTestSheet", "dbPut rejected oversized value len=" + value.length() + " key=" + key);
                return false;
            }
            boolean ok = db.putKv(key, value);
            if (!ok) {
                android.util.Log.e("SmartTestSheet", "dbPut failed in SmartTestDatabase key=" + key);
            } else if ("sts_v5_db".equals(key)) {
                WidgetUpdateManager.onDatabaseChanged(MainActivity.this);
            }
            return ok;
        }

        @JavascriptInterface
        public void dbRemove(String key) {
            if (key == null || !SAFE_KV_KEY.matcher(key).matches()) return;
            db.removeKv(key);
        }

        @JavascriptInterface
        public void dbClear() {
            db.clearAll();
        }

        @JavascriptInterface
        public String dbStats() {
            return db.getDatabaseStatsJson();
        }

        @JavascriptInterface
        public String dbOptimize() {
            return db.optimizeDatabase();
        }

        @JavascriptInterface
        public String mediaPut(String id, String kind, String mime, String base64Payload) {
            if (mediaStore == null) return "{\"ok\":false,\"error\":\"UNAVAILABLE\"}";
            return mediaStore.putBase64(id, kind, mime, base64Payload);
        }

        @JavascriptInterface
        public String mediaGet(String id, String kind) {
            if (mediaStore == null) return null;
            return mediaStore.getDataUrl(id, kind);
        }

        @JavascriptInterface
        public boolean mediaDelete(String id) {
            return mediaStore != null && mediaStore.delete(id);
        }

        @JavascriptInterface
        public boolean mediaExists(String id) {
            return mediaStore != null && mediaStore.exists(id);
        }

        @JavascriptInterface
        public String mediaList() {
            return mediaStore != null ? mediaStore.listIdsJson() : "[]";
        }

        @JavascriptInterface
        public String mediaStats() {
            return mediaStore != null ? mediaStore.getStatsJson() : "{\"count\":0,\"bytes\":0}";
        }

        @JavascriptInterface
        public void pickImageFromCamera(String reqId, String target) {
            if (reqId == null || !SAFE_CALLBACK_ID.matcher(reqId).matches()) return;
            final String safeTarget = target != null && target.length() <= 40 ? target : "note";
            runSafeUi(() -> launchNativeCameraPicker(reqId, safeTarget));
        }

        @JavascriptInterface
        public void pickImageFromGallery(String reqId, String target) {
            if (reqId == null || !SAFE_CALLBACK_ID.matcher(reqId).matches()) return;
            final String safeTarget = target != null && target.length() <= 40 ? target : "note";
            runSafeUi(() -> launchNativeGalleryPicker(reqId, safeTarget));
        }

        @JavascriptInterface
        public String mediaDetectFormat(String base64Header) {
            if (base64Header == null || base64Header.isEmpty() || base64Header.length() > 16384) return "";
            try {
                byte[] header = android.util.Base64.decode(base64Header, android.util.Base64.DEFAULT);
                String fmt = SmartMediaStore.detectImageFormat(header);
                return fmt != null ? fmt : "";
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void setSystemBars(String hexColor, boolean isLight) {
            if (hexColor == null || !SAFE_HEX_COLOR.matcher(hexColor.trim()).matches()) return;
            final String safeHex = hexColor.trim();
            savePreferredSystemBars(safeHex, isLight);
            runSafeUi(() -> applySystemBarTheme(safeHex, isLight));
        }

        @JavascriptInterface
        public void setBarColor(String hexColor, boolean isLight) {
            setSystemBars(hexColor, isLight);
        }

        @JavascriptInterface
        public void minimizeApp() {
            runSafeUi(() -> moveTaskToBack(true));
        }

        @JavascriptInterface
        public String ghConfig() {
            return GitHubCommunitySync.getConfigJson();
        }

        @JavascriptInterface
        public boolean ghHasPendingSync() {
            return GitHubCommunitySync.hasPendingSync(MainActivity.this);
        }

        @JavascriptInterface
        public void ghFetchUsers(String callbackId) {
            if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
            GitHubCommunitySync.fetchLeaderboard(json -> deliverGhCallback(callbackId, json));
        }

        @JavascriptInterface
        public void ghPublishUser(String userId, String profileJson, String callbackId) {
            if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
            GitHubCommunitySync.publishUserProfile(
                    MainActivity.this,
                    userId,
                    profileJson,
                    json -> deliverGhCallback(callbackId, json)
            );
        }

        @JavascriptInterface
        public void ghCheckUpdate(String callbackId) {
            if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
            GitHubCommunitySync.checkLatestRelease(json -> deliverGhCallback(callbackId, json));
        }

        @JavascriptInterface
        public String accountGetConfig() {
            return SecureAccountStore.getConfigJson(MainActivity.this);
        }

        @JavascriptInterface
        public boolean accountStoreSession(String sessionJson) {
            return SecureAccountStore.storeSessionJson(MainActivity.this, sessionJson);
        }

        @JavascriptInterface
        public String accountLoadSession() {
            return SecureAccountStore.loadSessionJson(MainActivity.this);
        }

        @JavascriptInterface
        public void accountClearSession() {
            SecureAccountStore.clearSession(MainActivity.this);
        }

        @JavascriptInterface
        public void accountSavePreMigrationBackup(String json) {
            if (json == null || json.length() > MAX_KV_VALUE_BYTES) return;
            SecureAccountStore.savePreMigrationBackup(MainActivity.this, json);
        }

        @JavascriptInterface
        public String accountLoadPreMigrationBackup() {
            return SecureAccountStore.loadPreMigrationBackup(MainActivity.this);
        }

        @JavascriptInterface
        public void accountEnqueueSync(String envelopeJson) {
            SecureAccountStore.enqueueCloudSync(MainActivity.this, envelopeJson);
        }

        @JavascriptInterface
        public String accountPeekSync() {
            return SecureAccountStore.peekCloudSync(MainActivity.this);
        }

        @JavascriptInterface
        public void accountClearSync() {
            SecureAccountStore.clearCloudSync(MainActivity.this);
        }

        @JavascriptInterface
        public void openUrl(String url) {
            if (!SyncConfig.isAllowedReleaseDownloadUrl(url)) {
                return;
            }
            final String safeUrl = url.trim();
            runSafeUi(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl));
                    startActivity(i);
                } catch (Exception ignored) {
                    evalToast("امکان باز کردن لینک دانلود وجود ندارد", "warn");
                }
            });
        }

        // ==================== SMART AI INFRASTRUCTURE BRIDGE (NO RAW KEY GETTER) ====================

        @JavascriptInterface
        public String aiStoreStatus() {
            return aiBridge != null ? aiBridge.getStatusJson() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiCreateConversation(String payloadJson) {
            return aiBridge != null ? aiBridge.createConversation(payloadJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiListConversations(boolean includeDeleted) {
            return aiBridge != null ? aiBridge.listConversations(includeDeleted) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiRenameConversation(String id, String newTitle) {
            return aiBridge != null ? aiBridge.renameConversation(id, newTitle) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiDeleteConversation(String id) {
            return aiBridge != null ? aiBridge.deleteConversation(id) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiRestoreConversation(String id) {
            return aiBridge != null ? aiBridge.restoreConversation(id) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiPurgeConversation(String id) {
            return aiBridge != null ? aiBridge.purgeConversation(id) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiAppendMessage(String payloadJson) {
            return aiBridge != null ? aiBridge.appendMessage(payloadJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiListMessages(String conversationId, int limit) {
            return aiBridge != null ? aiBridge.listMessages(conversationId, limit) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiUpsertMemory(String payloadJson) {
            return aiBridge != null ? aiBridge.upsertMemory(payloadJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiListMemories(String categoryFilter, boolean activeOnly) {
            return aiBridge != null ? aiBridge.listMemories(categoryFilter, activeOnly) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiDeleteMemory(String id) {
            return aiBridge != null ? aiBridge.deleteMemory(id) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiSavePlanBatch(String payloadJson) {
            return aiBridge != null ? aiBridge.savePlanBatch(payloadJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiUpdatePlanBatchStatus(String id, String status, String appliedTaskIdsJson, String previousSnapshotJson) {
            return aiBridge != null ? aiBridge.updatePlanBatchStatus(id, status, appliedTaskIdsJson, previousSnapshotJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiListPlanBatches(int limit) {
            return aiBridge != null ? aiBridge.listPlanBatches(limit) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiSetPreference(String key, String valueJson) {
            return aiBridge != null ? aiBridge.setPreference(key, valueJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiGetPreference(String key) {
            return aiBridge != null ? aiBridge.getPreference(key) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiDeleteAllData() {
            return aiBridge != null ? aiBridge.deleteAllAiData() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiKeySet(String providerId, String rawKey) {
            return aiBridge != null ? aiBridge.setApiKey(providerId, rawKey) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiKeyStatus(String providerId) {
            return aiBridge != null ? aiBridge.getApiKeyStatus(providerId) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiKeyListConfigured() {
            return aiBridge != null ? aiBridge.listConfiguredApiKeys() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiKeyDelete(String providerId) {
            return aiBridge != null ? aiBridge.deleteApiKey(providerId) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiKeyClearAll() {
            return aiBridge != null ? aiBridge.clearAllApiKeys() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String examDetailPut(String examId, String detailJson) {
            return aiBridge != null ? aiBridge.putExamDetail(examId, detailJson) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String examDetailGet(String examId) {
            return aiBridge != null ? aiBridge.getExamDetail(examId) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public boolean examDetailHas(String examId) {
            return aiBridge != null && aiBridge.hasExamDetail(examId);
        }

        @JavascriptInterface
        public String examDetailDelete(String examId) {
            return aiBridge != null ? aiBridge.deleteExamDetail(examId) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String examDetailListIds() {
            return aiBridge != null ? aiBridge.listExamDetailIds() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String aiHttpRequest(String requestId, String specJson, String callbackId) {
            if (aiBridge == null || callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) {
                return "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
            }
            return aiBridge.startAiHttpRequest(requestId, specJson, eventJson -> deliverAiCallback(callbackId, eventJson));
        }

        @JavascriptInterface
        public boolean aiHttpCancel(String requestId) {
            return aiBridge != null && aiBridge.cancelAiHttpRequest(requestId);
        }

        @JavascriptInterface
        public String offlineAiGetStatus() {
            return aiBridge != null ? aiBridge.offlineGetStatus() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiStartDownload() {
            return aiBridge != null ? aiBridge.offlineStartDownload() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiPauseDownload() {
            return aiBridge != null ? aiBridge.offlinePauseDownload() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiCancelDownload() {
            return aiBridge != null ? aiBridge.offlineCancelDownload() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiDeleteModel() {
            return aiBridge != null ? aiBridge.offlineDeleteModel() : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiSetBackend(String backend) {
            return aiBridge != null ? aiBridge.offlineSetBackend(backend) : "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
        }

        @JavascriptInterface
        public String offlineAiChatStart(String requestId, String specJson, String callbackId) {
            if (aiBridge == null || callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) {
                return "{\"ok\":false,\"code\":\"UNAVAILABLE\"}";
            }
            return aiBridge.offlineStartChat(requestId, specJson, eventJson -> deliverAiCallback(callbackId, eventJson));
        }

        @JavascriptInterface
        public boolean offlineAiChatCancel(String requestId) {
            return aiBridge != null && aiBridge.offlineCancelChat(requestId);
        }
    }

    private void runSafeUi(Runnable action) {
        if (isFinishing() || isDestroyed()) return;
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) {
                action.run();
            }
        });
    }

    private void deliverGhCallback(String callbackId, String jsonResult) {
        if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
        final String safeJson = jsonResult != null ? jsonResult : "{}";
        runSafeUi(() -> {
            if (web == null) return;
            String encoded = JSONObject.quote(safeJson);
            web.evaluateJavascript(
                    "window.__ghCallback && window.__ghCallback('" + callbackId + "', " + encoded + ")",
                    null
            );
        });
    }

    private void deliverAppLockAppsCallback(String callbackId, String jsonResult) {
        if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
        final String safeJson = jsonResult != null ? jsonResult : "[]";
        runSafeUi(() -> {
            if (web == null) return;
            String encoded = JSONObject.quote(safeJson);
            web.evaluateJavascript(
                    "window.__appLockAppsCallback && window.__appLockAppsCallback('" + callbackId + "', " + encoded + ")",
                    null
            );
        });
    }

    private void deliverAiCallback(String callbackId, String jsonEvent) {
        if (callbackId == null || !SAFE_CALLBACK_ID.matcher(callbackId).matches()) return;
        final String safeJson = jsonEvent != null ? jsonEvent : "{}";
        runSafeUi(() -> {
            if (web == null) return;
            String encoded = JSONObject.quote(safeJson);
            web.evaluateJavascript(
                    "window.__smartAiHttpCallback && window.__smartAiHttpCallback('" + callbackId + "', " + encoded + ")",
                    null
            );
        });
    }

    private void deliverOfflineDownloadCallback(String statusJson) {
        final String safeJson = statusJson != null ? statusJson : "{}";
        runSafeUi(() -> {
            if (web == null) return;
            String encoded = JSONObject.quote(safeJson);
            web.evaluateJavascript(
                    "window.__smartAiOfflineDownloadCallback && window.__smartAiOfflineDownloadCallback(" + encoded + ")",
                    null
            );
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<>(this);
        db = SmartTestDatabase.getInstance(this);
        aiBridge = new AiBridgeRouter(this, db);
        aiBridge.setOfflineStatusListener(this::deliverOfflineDownloadCallback);
        mediaStore = new SmartMediaStore(this);
        imageExecutor = Executors.newSingleThreadExecutor();
        NotificationHelper.ensureChannels(this);
        if (savedInstanceState != null) {
            String camPath = savedInstanceState.getString(STATE_PENDING_CAM_PATH);
            if (camPath != null && !camPath.isEmpty()) {
                File f = new File(camPath);
                if (CameraCaptureProvider.isOwnedCaptureFile(this, f)) {
                    pendingNativeCameraFile = f;
                }
            }
            String fcCamPath = savedInstanceState.getString(STATE_PENDING_FC_CAM_PATH);
            if (fcCamPath != null && !fcCamPath.isEmpty()) {
                File f = new File(fcCamPath);
                if (CameraCaptureProvider.isOwnedCaptureFile(this, f)) {
                    pendingFileChooserCameraFile = f;
                }
            }
            pendingNativeImageReqId = savedInstanceState.getString(STATE_PENDING_IMG_REQ);
            pendingNativeImageTarget = savedInstanceState.getString(STATE_PENDING_IMG_TARGET);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }

        String initBarHex = loadPreferredBarHex();
        boolean initBarLight = loadPreferredBarLight();
        int initBgColor = Color.parseColor(initBarHex);

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(initBgColor);

        web = new WebView(this);
        web.setBackgroundColor(initBgColor);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setHapticFeedbackEnabled(true);

        rootContainer.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        setupWindowInsets(rootContainer);
        setContentView(rootContainer);

        applySystemBarTheme(initBarHex, initBarLight);

        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(web, false);
        } catch (Exception ignored) {
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        // Hardened WebView: block all file:// and universal cross-origin access; serve assets over virtual HTTPS origin
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            s.setOffscreenPreRaster(true);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            s.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            setLegacyForceDarkOff(s);
        }

        web.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                String relAsset = resolveSafeAssetPath(uri);
                if (relAsset != null) {
                    try {
                        InputStream is = getAssets().open(relAsset);
                        WebResourceResponse resp = new WebResourceResponse(
                                guessMimeType(relAsset),
                                "UTF-8",
                                is
                        );
                        resp.setResponseHeaders(Collections.singletonMap(
                                "X-Content-Type-Options", "nosniff"
                        ));
                        return resp;
                    } catch (Exception ignored) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                                Collections.emptyMap(), null);
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r != null ? r.getUrl() : null;
                if (u == null) return true;
                // Keep app navigation strictly confined to our virtual asset origin
                if (resolveSafeAssetPath(u) != null) {
                    return false;
                }
                String urlStr = u.toString();
                if (SyncConfig.isAllowedReleaseDownloadUrl(urlStr)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, u));
                    } catch (Exception ignored) {
                    }
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                dispatchPendingWidgetRouteIfReady();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                completeFileChooser(null);
                CameraCaptureProvider.deleteQuietly(pendingFileChooserCameraFile);
                pendingFileChooserCameraFile = null;
                if (cb == null) return false;
                fileCb = cb;
                try {
                    String[] accepts = p != null ? p.getAcceptTypes() : null;
                    boolean wantsImage = false;
                    boolean wantsAnyOrJson = false;
                    if (accepts != null) {
                        for (String a : accepts) {
                            if (a == null) continue;
                            String low = a.toLowerCase(java.util.Locale.US).trim();
                            if (low.startsWith("image/") || low.endsWith(".heic") || low.endsWith(".heif")
                                    || low.endsWith(".jpg") || low.endsWith(".jpeg") || low.endsWith(".png")
                                    || low.endsWith(".webp") || low.endsWith(".gif")) {
                                wantsImage = true;
                            } else if (low.contains("json") || low.equals("*/*") || low.isEmpty()) {
                                wantsAnyOrJson = true;
                            }
                        }
                    }
                    if (p != null && p.isCaptureEnabled() && wantsImage) {
                        Intent camIntent = createRearCameraCaptureIntent(true);
                        if (camIntent == null) {
                            completeFileChooser(null);
                            evalToast("برنامه دوربین روی این دستگاه یافت نشد", "warn");
                            return true;
                        }
                        startActivityForResult(camIntent, REQ_FILE_CHOOSER);
                        return true;
                    }
                    if (wantsImage && !wantsAnyOrJson) {
                        Intent galleryIntent = createGalleryPickerIntent();
                        startActivityForResult(galleryIntent, REQ_FILE_CHOOSER);
                        return true;
                    }
                    Intent intent = createDocumentPickerIntent();
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    CameraCaptureProvider.deleteQuietly(pendingFileChooserCameraFile);
                    pendingFileChooserCameraFile = null;
                    completeFileChooser(null);
                    evalToast("امکان باز کردن انتخاب‌گر فایل یا دوربین وجود ندارد", "warn");
                    return true;
                }
            }
        });

        registerPredictiveBack();
        captureWidgetIntent(getIntent());
        web.loadUrl(VIRTUAL_APP_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureWidgetIntent(intent);
        dispatchPendingWidgetRouteIfReady();
    }

    private void captureWidgetIntent(Intent intent) {
        if (intent == null) return;
        String route = intent.getStringExtra(WidgetDeepLink.EXTRA_ROUTE);
        if (route != null && WidgetDeepLink.isAllowedRoute(route)) {
            pendingWidgetRoute = WidgetDeepLink.sanitizeRoute(route);
            pendingWidgetTaskId = WidgetDeepLink.sanitizeTaskId(
                    intent.getStringExtra(WidgetDeepLink.EXTRA_TASK_ID)
            );
            intent.removeExtra(WidgetDeepLink.EXTRA_ROUTE);
            intent.removeExtra(WidgetDeepLink.EXTRA_TASK_ID);
        }
    }

    private void dispatchPendingWidgetRouteIfReady() {
        final String route = pendingWidgetRoute;
        final String taskId = pendingWidgetTaskId != null ? pendingWidgetTaskId : "";
        if (route == null || web == null || isFinishing() || isDestroyed()) return;
        pendingWidgetRoute = null;
        pendingWidgetTaskId = "";
        final String js = "(function(){var r=" + JSONObject.quote(route)
                + ",t=" + JSONObject.quote(taskId)
                + ";function run(){if(window.WIDGET_BRIDGE&&WIDGET_BRIDGE.openRoute){WIDGET_BRIDGE.openRoute(r,t);return true;}return false;}"
                + "if(!run()){setTimeout(run,250);setTimeout(run,700);}})();";
        runOnUiThread(() -> {
            if (web != null && !isFinishing() && !isDestroyed()) {
                web.evaluateJavascript(js, null);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void setLegacyForceDarkOff(WebSettings s) {
        try {
            s.setForceDark(WebSettings.FORCE_DARK_OFF);
        } catch (Exception ignored) {
        }
    }

    private int getStatusBarHeightFallback() {
        int result = 0;
        try {
            Resources res = getResources();
            int resourceId = res.getIdentifier("status_bar_height", "dimen", "android");
            if (resourceId > 0) {
                result = res.getDimensionPixelSize(resourceId);
            }
        } catch (Exception ignored) {
        }
        if (result <= 0) {
            float density = getResources().getDisplayMetrics().density;
            result = Math.round(28f * density);
        }
        return result;
    }

    private void setupWindowInsets(View container) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            container.setPadding(0, getStatusBarHeightFallback(), 0, 0);
            container.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                int top = Math.max(bars.top, getStatusBarHeightFallback());
                int bottom = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, top, bars.right, bottom);
                return WindowInsets.CONSUMED;
            });
        }
    }

    private void registerPredictiveBack() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                OnBackInvokedCallback cb = this::handleBackAction;
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb
                );
                backInvokedCallback = cb;
            } catch (Exception ignored) {
            }
        }
    }

    private void unregisterPredictiveBack() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            try {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(
                        (OnBackInvokedCallback) backInvokedCallback
                );
            } catch (Exception ignored) {
            }
            backInvokedCallback = null;
        }
    }

    private void handleBackAction() {
        if (web != null && !isFinishing() && !isDestroyed()) {
            web.evaluateJavascript(
                    "(window.handleAndroidBack && window.handleAndroidBack()) || (window.onAndroidBack && window.onAndroidBack()) || false",
                    value -> {
                        if (!"true".equals(value) && !isFinishing() && !isDestroyed()) {
                            moveTaskToBack(true);
                        }
                    }
            );
        } else {
            moveTaskToBack(true);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<>(this);
        FocusAppLockService.onAppResumed(this);
        if (web != null) {
            web.onResume();
            web.evaluateJavascript("window.NATIVE&&NATIVE.poll&&NATIVE.poll();window.NATIVE&&NATIVE.reloadFromNativeDb&&NATIVE.reloadFromNativeDb();window.FOCUS_APP_LOCK&&FOCUS_APP_LOCK.onNativeResume&&FOCUS_APP_LOCK.onNativeResume();window.ACCOUNT_SYNC&&window.ACCOUNT_SYNC.onAppResume&&window.ACCOUNT_SYNC.onAppResume();", null);
            dispatchPendingWidgetRouteIfReady();
        }
        FocusAppLockManager.recoverIfNeeded(this);
        WidgetUpdateScheduler.ensureScheduled(this);
        // Automatically flush any queued offline profile sync once connectivity returns
        GitHubCommunitySync.retryPendingSyncIfNeeded(this, json -> notifyAutoSync());
    }

    @Override
    protected void onPause() {
        FocusAppLockService.onAppPaused(this);
        if (web != null) {
            web.evaluateJavascript("window.APP&&APP.flushDB&&APP.flushDB()", null);
        }
        if (db != null) {
            db.flush();
        }
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        FocusAppLockService.onAppPaused(this);
        if (db != null) {
            db.flush();
        }
        super.onStop();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingNativeCameraFile != null) {
            outState.putString(STATE_PENDING_CAM_PATH, pendingNativeCameraFile.getAbsolutePath());
        }
        if (pendingFileChooserCameraFile != null) {
            outState.putString(STATE_PENDING_FC_CAM_PATH, pendingFileChooserCameraFile.getAbsolutePath());
        }
        if (pendingNativeImageReqId != null) {
            outState.putString(STATE_PENDING_IMG_REQ, pendingNativeImageReqId);
        }
        if (pendingNativeImageTarget != null) {
            outState.putString(STATE_PENDING_IMG_TARGET, pendingNativeImageTarget);
        }
    }

    @Override
    protected void onDestroy() {
        unregisterPredictiveBack();
        completeFileChooser(null);
        if (!isChangingConfigurations()) {
            CameraCaptureProvider.deleteQuietly(pendingFileChooserCameraFile);
            CameraCaptureProvider.deleteQuietly(pendingNativeCameraFile);
        }
        pendingFileChooserCameraFile = null;
        pendingNativeCameraFile = null;
        pendingBackupContent = null;
        if (imageExecutor != null) {
            imageExecutor.shutdownNow();
            imageExecutor = null;
        }
        if (aiBridge != null) {
            aiBridge.shutdown();
            aiBridge = null;
        }
        if (activeInstance.get() == this) {
            activeInstance.clear();
        }
        FocusAppLockService.onAppPaused(this);
        if (db != null) {
            db.flush();
        }
        if (web != null) {
            try {
                web.stopLoading();
                web.removeJavascriptInterface("AndroidBridge");
                if (rootContainer != null) {
                    rootContainer.removeView(web);
                }
                web.destroy();
            } catch (Exception ignored) {
            }
            web = null;
        }
        super.onDestroy();
    }

    private void completeFileChooser(Uri[] result) {
        ValueCallback<Uri[]> cb = fileCb;
        fileCb = null;
        if (cb != null) {
            try {
                cb.onReceiveValue(result);
            } catch (Exception ignored) {
            }
        }
    }

    private void deliverNativeImageResult(String reqId, JSONObject payload) {
        if (reqId == null || !SAFE_CALLBACK_ID.matcher(reqId).matches()) return;
        final String encoded = JSONObject.quote(payload != null ? payload.toString() : "{\"ok\":false}");
        runSafeUi(() -> {
            if (web == null) return;
            web.evaluateJavascript(
                    "window.__onNativeImagePicked && window.__onNativeImagePicked('" + reqId + "', " + encoded + ")",
                    null
            );
        });
    }

    private void deliverNativeImageError(String reqId, String code, String message) {
        JSONObject err = new JSONObject();
        try {
            err.put("ok", false).put("code", code).put("error", message);
        } catch (Exception ignored) {
        }
        deliverNativeImageResult(reqId, err);
    }

    private Intent createRearCameraCaptureIntent(boolean forFileChooser) {
        try {
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            // Prefer rear camera across stock Android, Samsung One UI, and Xiaomi MIUI/HyperOS
            intent.putExtra("android.intent.extras.CAMERA_FACING", 0);
            intent.putExtra("android.intent.extras.LENS_FACING_FRONT", 0);
            intent.putExtra("android.intent.extra.USE_FRONT_CAMERA", false);
            PackageManager pm = getPackageManager();
            if (pm != null && intent.resolveActivity(pm) == null) {
                return null;
            }
            File outFile = CameraCaptureProvider.createTempCameraFile(this);
            Uri outUri = CameraCaptureProvider.uriForFile(this, outFile);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, outUri);
            intent.setClipData(ClipData.newRawUri("camera_output", outUri));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (pm != null) {
                List<ResolveInfo> resolved = pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
                if (resolved != null) {
                    for (ResolveInfo info : resolved) {
                        if (info.activityInfo != null && info.activityInfo.packageName != null) {
                            grantUriPermission(info.activityInfo.packageName, outUri,
                                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        }
                    }
                }
            }
            if (forFileChooser) {
                CameraCaptureProvider.deleteQuietly(pendingFileChooserCameraFile);
                pendingFileChooserCameraFile = outFile;
            } else {
                CameraCaptureProvider.deleteQuietly(pendingNativeCameraFile);
                pendingNativeCameraFile = outFile;
            }
            return intent;
        } catch (Exception e) {
            return null;
        }
    }

    private Intent createGalleryPickerIntent() {
        PackageManager pm = getPackageManager();
        // Prefer zero-permission Android Photo Picker on Android 13+ (full HEIC/HEIF support)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Intent pick = new Intent(MediaStore.ACTION_PICK_IMAGES);
            pick.setType("image/*");
            pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (pm == null || pick.resolveActivity(pm) != null) {
                return pick;
            }
        }
        // Zero-permission Document Provider picker supporting Samsung/Xiaomi HEIC, HEIF, and generic octet-stream providers
        Intent openDoc = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        openDoc.addCategory(Intent.CATEGORY_OPENABLE);
        openDoc.setType("image/*");
        openDoc.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "image/jpeg", "image/png", "image/webp", "image/gif",
                "image/heic", "image/heif", "image/x-heic", "image/x-heif",
                "application/octet-stream", "image/*"
        });
        openDoc.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (pm == null || openDoc.resolveActivity(pm) != null) {
            return openDoc;
        }
        Intent getContent = new Intent(Intent.ACTION_GET_CONTENT);
        getContent.addCategory(Intent.CATEGORY_OPENABLE);
        getContent.setType("image/*");
        getContent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return Intent.createChooser(getContent, "انتخاب تصویر از گالری");
    }

    private Intent createDocumentPickerIntent() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    private void launchNativeCameraPicker(String reqId, String target) {
        if (pendingNativeImageReqId != null) {
            deliverNativeImageError(pendingNativeImageReqId, "CANCELED", "");
        }
        pendingNativeImageReqId = reqId;
        pendingNativeImageTarget = target;
        Intent camIntent = createRearCameraCaptureIntent(false);
        if (camIntent == null) {
            pendingNativeImageReqId = null;
            pendingNativeImageTarget = null;
            deliverNativeImageError(reqId, "CAMERA_UNAVAILABLE", "برنامه دوربین روی این دستگاه یافت نشد یا در دسترس نیست.");
            return;
        }
        try {
            startActivityForResult(camIntent, REQ_NATIVE_CAMERA);
        } catch (Exception e) {
            CameraCaptureProvider.deleteQuietly(pendingNativeCameraFile);
            pendingNativeCameraFile = null;
            pendingNativeImageReqId = null;
            pendingNativeImageTarget = null;
            deliverNativeImageError(reqId, "CAMERA_LAUNCH_FAILED", "امکان باز کردن دوربین وجود ندارد.");
        }
    }

    private void launchNativeGalleryPicker(String reqId, String target) {
        if (pendingNativeImageReqId != null) {
            deliverNativeImageError(pendingNativeImageReqId, "CANCELED", "");
        }
        pendingNativeImageReqId = reqId;
        pendingNativeImageTarget = target;
        try {
            Intent galleryIntent = createGalleryPickerIntent();
            startActivityForResult(galleryIntent, REQ_NATIVE_GALLERY);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.setType("image/*");
                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivityForResult(Intent.createChooser(fallback, "انتخاب تصویر از گالری"), REQ_NATIVE_GALLERY);
            } catch (Exception ex) {
                pendingNativeImageReqId = null;
                pendingNativeImageTarget = null;
                deliverNativeImageError(reqId, "GALLERY_LAUNCH_FAILED", "امکان باز کردن گالری وجود ندارد.");
            }
        }
    }

    private Uri[] extractChooserUris(int res, Intent data, File cameraFallbackFile) {
        if (res != RESULT_OK) return null;
        if (cameraFallbackFile != null && cameraFallbackFile.isFile() && cameraFallbackFile.length() > 0) {
            try {
                return new Uri[]{CameraCaptureProvider.uriForFile(this, cameraFallbackFile)};
            } catch (Exception ignored) {
            }
        }
        if (data != null) {
            if (data.getData() != null) {
                return new Uri[]{data.getData()};
            }
            if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                ClipData clip = data.getClipData();
                int count = clip.getItemCount();
                Uri[] uris = new Uri[count];
                int valid = 0;
                for (int i = 0; i < count; i++) {
                    Uri u = clip.getItemAt(i) != null ? clip.getItemAt(i).getUri() : null;
                    if (u != null) uris[valid++] = u;
                }
                if (valid > 0) {
                    if (valid == count) return uris;
                    Uri[] trimmed = new Uri[valid];
                    System.arraycopy(uris, 0, trimmed, 0, valid);
                    return trimmed;
                }
            }
        }
        return WebChromeClient.FileChooserParams.parseResult(res, data);
    }

    private void processNativePickedImageAsync(final String reqId, final String source,
                                               final Uri uri, final File tempCameraFile) {
        JSONObject processing = new JSONObject();
        try {
            processing.put("ok", false).put("stage", "processing").put("source", source);
        } catch (Exception ignored) {
        }
        deliverNativeImageResult(reqId, processing);

        if (imageExecutor == null || imageExecutor.isShutdown()) {
            CameraCaptureProvider.deleteQuietly(tempCameraFile);
            deliverNativeImageError(reqId, "UNAVAILABLE", "پردازشگر تصویر در دسترس نیست.");
            return;
        }

        imageExecutor.execute(() -> {
            try {
                SmartImageProcessor.ProcessedImage img = (tempCameraFile != null && tempCameraFile.isFile() && tempCameraFile.length() > 0)
                        ? SmartImageProcessor.decodeAndNormalizeFile(tempCameraFile, tempCameraFile.length())
                        : SmartImageProcessor.processUri(MainActivity.this, uri);
                deliverNativeImageResult(reqId, img.toResultJson(source));
            } catch (SmartImageProcessor.ProcessException pe) {
                deliverNativeImageError(reqId, pe.code, pe.getMessage());
            } catch (Exception e) {
                deliverNativeImageError(reqId, "DECODE_FAILED", "خطا در پردازش یا رمزگشایی تصویر.");
            } finally {
                CameraCaptureProvider.deleteQuietly(tempCameraFile);
            }
        });
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE_CHOOSER) {
            File camFile = pendingFileChooserCameraFile;
            pendingFileChooserCameraFile = null;
            Uri[] result = extractChooserUris(res, data, camFile);
            if (result == null) {
                CameraCaptureProvider.deleteQuietly(camFile);
            }
            completeFileChooser(result);
        } else if (req == REQ_NATIVE_CAMERA) {
            String reqId = pendingNativeImageReqId;
            pendingNativeImageReqId = null;
            pendingNativeImageTarget = null;
            File camFile = pendingNativeCameraFile;
            pendingNativeCameraFile = null;
            if (res != RESULT_OK) {
                CameraCaptureProvider.deleteQuietly(camFile);
                if (reqId != null) {
                    JSONObject canceled = new JSONObject();
                    try { canceled.put("ok", false).put("canceled", true); } catch (Exception ignored) {}
                    deliverNativeImageResult(reqId, canceled);
                }
                return;
            }
            Uri fallbackUri = data != null ? data.getData() : null;
            if ((camFile == null || !camFile.isFile() || camFile.length() == 0) && fallbackUri == null) {
                CameraCaptureProvider.deleteQuietly(camFile);
                deliverNativeImageError(reqId, "EMPTY_CAPTURE", "عکسی از دوربین دریافت نشد. لطفاً دوباره امتحان کنید.");
                return;
            }
            processNativePickedImageAsync(reqId, "camera", fallbackUri, camFile);
        } else if (req == REQ_NATIVE_GALLERY) {
            String reqId = pendingNativeImageReqId;
            pendingNativeImageReqId = null;
            pendingNativeImageTarget = null;
            if (res != RESULT_OK) {
                if (reqId != null) {
                    JSONObject canceled = new JSONObject();
                    try { canceled.put("ok", false).put("canceled", true); } catch (Exception ignored) {}
                    deliverNativeImageResult(reqId, canceled);
                }
                return;
            }
            Uri uri = null;
            if (data != null) {
                if (data.getData() != null) {
                    uri = data.getData();
                } else if (data.getClipData() != null && data.getClipData().getItemCount() > 0 && data.getClipData().getItemAt(0) != null) {
                    uri = data.getClipData().getItemAt(0).getUri();
                }
            }
            if (uri == null) {
                deliverNativeImageError(reqId, "INVALID_URI", "آدرس تصویر انتخاب‌شده نامعتبر است.");
                return;
            }
            processNativePickedImageAsync(reqId, "gallery", uri, null);
        } else if (req == REQ_CREATE_BACKUP) {
            String content = pendingBackupContent;
            pendingBackupContent = null;
            if (res == RESULT_OK && data != null && data.getData() != null && content != null) {
                Uri uri = data.getData();
                try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                    if (os != null) {
                        os.write(content.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                        evalToast("فایل پشتیبان با موفقیت ذخیره شد ✓", "ok");
                    }
                } catch (Exception e) {
                    evalToast("خطا در ذخیره فایل پشتیبان", "err");
                }
            }
        } else if (req == REQ_OPEN_BACKUP) {
            if (res == RESULT_OK && data != null && data.getData() != null) {
                Uri uri = data.getData();
                try (InputStream is = getContentResolver().openInputStream(uri);
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    if (is == null) {
                        evalToast("امکان خواندن فایل پشتیبان وجود ندارد", "err");
                        return;
                    }
                    byte[] buf = new byte[8192];
                    int n;
                    int total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_BACKUP_IMPORT_BYTES) {
                            evalToast("حجم فایل پشتیبان بیش از حد مجاز است", "err");
                            return;
                        }
                        bos.write(buf, 0, n);
                    }
                    String text = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                    String quoted = JSONObject.quote(text);
                    if (web != null && !isFinishing() && !isDestroyed()) {
                        web.evaluateJavascript(
                                "window.APP && APP.importBackupText && APP.importBackupText(" + quoted + ")",
                                null
                        );
                    }
                } catch (Exception e) {
                    evalToast("خطا در خواندن فایل پشتیبان", "err");
                }
            }
        } else {
            super.onActivityResult(req, res, data);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBackAction();
    }

    private void evalToast(String message, String type) {
        if (web == null || isFinishing() || isDestroyed()) return;
        String safeMsg = JSONObject.quote(message != null ? message : "");
        String safeType = JSONObject.quote(type != null ? type : "");
        web.evaluateJavascript("window.showToast && showToast(" + safeMsg + "," + safeType + ")", null);
    }

    private void savePreferredSystemBars(String hexColor, boolean isLight) {
        try {
            getSharedPreferences(PREF_SYSTEM_BARS, MODE_PRIVATE)
                    .edit()
                    .putString(KEY_BAR_HEX, hexColor)
                    .putBoolean(KEY_BAR_LIGHT, isLight)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    private String loadPreferredBarHex() {
        try {
            String raw = getSharedPreferences(PREF_SYSTEM_BARS, MODE_PRIVATE)
                    .getString(KEY_BAR_HEX, "#090f24");
            if (raw != null && SAFE_HEX_COLOR.matcher(raw.trim()).matches()) {
                return raw.trim();
            }
        } catch (Exception ignored) {
        }
        return "#090f24";
    }

    private boolean loadPreferredBarLight() {
        try {
            return getSharedPreferences(PREF_SYSTEM_BARS, MODE_PRIVATE)
                    .getBoolean(KEY_BAR_LIGHT, false);
        } catch (Exception ignored) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private void applySystemBarTheme(String hexColor, boolean isLight) {
        try {
            int color = Color.parseColor(hexColor);
            if (rootContainer != null) {
                rootContainer.setBackgroundColor(color);
            }
            if (web != null) {
                web.setBackgroundColor(color);
            }
            Window window = getWindow();
            if (Build.VERSION.SDK_INT < 35) {
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController wic = window.getInsetsController();
                if (wic != null) {
                    int flags = isLight
                            ? (WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
                            : 0;
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    wic.setSystemBarsAppearance(flags, mask);
                }
            } else {
                View decor = window.getDecorView();
                int vis = decor.getSystemUiVisibility();
                if (isLight) {
                    vis |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                } else {
                    vis &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                }
                decor.setSystemUiVisibility(vis);
            }
        } catch (Exception ignored) {
        }
    }
}
