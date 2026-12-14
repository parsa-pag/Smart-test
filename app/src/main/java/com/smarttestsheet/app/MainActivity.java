package com.smarttestsheet.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Resources;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final int REQ_FILE_CHOOSER = 1;
    private static final int REQ_CREATE_BACKUP = 2;
    private static final int REQ_OPEN_BACKUP = 3;
    private static final int REQ_POST_NOTIF = 100;
    private static final int MAX_BACKUP_IMPORT_BYTES = 25 * 1024 * 1024;
    private static final int MAX_KV_VALUE_BYTES = 16 * 1024 * 1024;

    static final String VIRTUAL_APP_HOST = "appassets.androidplatform.net";
    static final String VIRTUAL_APP_URL = "https://" + VIRTUAL_APP_HOST + "/assets/index.html";

    private static final Pattern SAFE_KV_KEY = Pattern.compile("^[A-Za-z0-9_.-]{1,64}$");
    private static final Pattern SAFE_CALLBACK_ID = Pattern.compile("^[A-Za-z0-9_]{1,40}$");
    private static final Pattern SAFE_HEX_COLOR = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final String PREF_SYSTEM_BARS = "sts_system_bars_prefs";
    private static final String KEY_BAR_HEX = "bar_hex";
    private static final String KEY_BAR_LIGHT = "bar_light";

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private FrameLayout rootContainer;
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private String pendingBackupContent;
    private SmartTestDatabase db;
    private SmartMediaStore mediaStore;
    private boolean askedNotifThisSession = false;
    private Object backInvokedCallback;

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

        @JavascriptInterface
        public String pending() {
            return NotificationHelper.drainPendingEvents(MainActivity.this);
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
        public void dbPut(String key, String value) {
            if (key == null || !SAFE_KV_KEY.matcher(key).matches() || value == null) return;
            if (value.length() > MAX_KV_VALUE_BYTES) return;
            db.putKv(key, value);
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

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<>(this);
        db = SmartTestDatabase.getInstance(this);
        mediaStore = new SmartMediaStore(this);
        NotificationHelper.ensureChannels(this);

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
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                try {
                    Intent intent = p.createIntent();
                    String[] accepts = p.getAcceptTypes();
                    if (accepts != null) {
                        for (String a : accepts) {
                            if (a != null && (a.contains("json") || a.equals("*/*") || a.isEmpty())) {
                                intent.setType("*/*");
                                break;
                            }
                        }
                    }
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    fileCb = null;
                    return false;
                }
                return true;
            }
        });

        registerPredictiveBack();
        web.loadUrl(VIRTUAL_APP_URL);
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
        if (web != null) {
            web.onResume();
            web.evaluateJavascript("window.NATIVE&&NATIVE.poll&&NATIVE.poll();window.ACCOUNT_SYNC&&window.ACCOUNT_SYNC.onAppResume&&window.ACCOUNT_SYNC.onAppResume();", null);
        }
        // Automatically flush any queued offline profile sync once connectivity returns
        GitHubCommunitySync.retryPendingSyncIfNeeded(this, json -> notifyAutoSync());
    }

    @Override
    protected void onPause() {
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
        if (db != null) {
            db.flush();
        }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        unregisterPredictiveBack();
        if (fileCb != null) {
            fileCb.onReceiveValue(null);
            fileCb = null;
        }
        pendingBackupContent = null;
        if (activeInstance.get() == this) {
            activeInstance.clear();
        }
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

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE_CHOOSER && fileCb != null) {
            fileCb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(res, data));
            fileCb = null;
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
