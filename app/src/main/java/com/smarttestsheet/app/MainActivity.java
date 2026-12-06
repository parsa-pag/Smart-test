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
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    private static final int REQ_FILE_CHOOSER = 1;
    private static final int REQ_CREATE_BACKUP = 2;
    private static final int REQ_OPEN_BACKUP = 3;
    private static final int REQ_POST_NOTIF = 100;
    private static final int MAX_BACKUP_IMPORT_BYTES = 25 * 1024 * 1024;

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private FrameLayout rootContainer;
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private String pendingBackupContent;
    private SmartTestDatabase db;
    private boolean askedNotifThisSession = false;
    private Object backInvokedCallback;

    public static boolean isActivityActive() {
        MainActivity act = activeInstance.get();
        return act != null && !act.isFinishing();
    }

    public static void notifyPendingEvents() {
        MainActivity act = activeInstance.get();
        if (act != null && !act.isFinishing()) {
            act.runOnUiThread(() -> {
                if (act.web != null) {
                    act.web.evaluateJavascript("window.NATIVE&&NATIVE.poll&&NATIVE.poll()", null);
                }
            });
        }
    }

    public static void notifyAutoSync() {
        MainActivity act = activeInstance.get();
        if (act != null && !act.isFinishing()) {
            act.runOnUiThread(() -> {
                if (act.web != null) {
                    act.web.evaluateJavascript("window.COMMUNITY_CHECK_SYNC&&window.COMMUNITY_CHECK_SYNC()", null);
                }
            });
        }
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void print() {
            runOnUiThread(() -> {
                PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                if (pm != null && web != null) {
                    pm.print("Karname", web.createPrintDocumentAdapter("Karname"),
                            new PrintAttributes.Builder().build());
                }
            });
        }

        @JavascriptInterface
        public void saveFile(String filename, String content) {
            runOnUiThread(() -> {
                pendingBackupContent = content != null ? content : "{}";
                String safeName = filename != null && !filename.isEmpty() ? filename : "backup.json";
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
            runOnUiThread(() -> {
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
            runOnUiThread(() -> {
                try (InputStream is = getAssets().open("index.html");
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        bos.write(buf, 0, n);
                    }
                    String htmlContent = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                    saveFile(filename != null && !filename.isEmpty() ? filename : "Smart-Test-Sheet-v5-Pro.html", htmlContent);
                } catch (Exception e) {
                    evalToast("خطا در آماده‌سازی فایل HTML", "warn");
                }
            });
        }

        @JavascriptInterface
        public void shareText(String title, String text) {
            if (text == null || text.isEmpty()) return;
            runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    if (title != null && !title.isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_SUBJECT, title);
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
            runOnUiThread(() -> {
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
            runOnUiThread(() -> {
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
                runOnUiThread(() -> {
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
            NotificationHelper.showAlertNotification(MainActivity.this, title, message);
        }

        @JavascriptInterface
        public void timer(String jsonPayload) {
            NotificationHelper.showTimerNotification(MainActivity.this, jsonPayload);
        }

        @JavascriptInterface
        public void clearTimer() {
            NotificationHelper.clearTimerNotification(MainActivity.this);
        }

        @JavascriptInterface
        public void scheduleBreak(double atMillis, String title, String message) {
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
            NotificationHelper.scheduleDailyReminder(
                    MainActivity.this, id, hour, minute, title, message
            );
        }

        @JavascriptInterface
        public void cancelDaily(String id) {
            NotificationHelper.cancelDailyReminder(MainActivity.this, id);
        }

        @JavascriptInterface
        public void widget(String jsonPayload) {
            SmartStudyWidgetProvider.saveAndUpdate(MainActivity.this, jsonPayload);
        }

        @JavascriptInterface
        public String pending() {
            return NotificationHelper.drainPendingEvents(MainActivity.this);
        }

        @JavascriptInterface
        public String dbGet(String key) {
            return db.getKv(key);
        }

        @JavascriptInterface
        public String dbLoadAll() {
            return db.getAllKvJson();
        }

        @JavascriptInterface
        public void dbPut(String key, String value) {
            db.putKv(key, value);
        }

        @JavascriptInterface
        public void dbRemove(String key) {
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
        public void setSystemBars(String hexColor, boolean isLight) {
            runOnUiThread(() -> applySystemBarTheme(hexColor, isLight));
        }

        @JavascriptInterface
        public void setBarColor(String hexColor, boolean isLight) {
            runOnUiThread(() -> applySystemBarTheme(hexColor, isLight));
        }

        @JavascriptInterface
        public void minimizeApp() {
            runOnUiThread(() -> moveTaskToBack(true));
        }

        @JavascriptInterface
        public String ghConfig() {
            return GitHubCommunitySync.getConfigJson();
        }

        @JavascriptInterface
        public void ghFetchUsers(String callbackId) {
            GitHubCommunitySync.fetchLeaderboard(json -> deliverGhCallback(callbackId, json));
        }

        @JavascriptInterface
        public void ghPublishUser(String userId, String profileJson, String callbackId) {
            GitHubCommunitySync.publishUserProfile(
                    MainActivity.this,
                    userId,
                    profileJson,
                    json -> deliverGhCallback(callbackId, json)
            );
        }

        @JavascriptInterface
        public void ghCheckUpdate(String callbackId) {
            GitHubCommunitySync.checkLatestRelease(json -> deliverGhCallback(callbackId, json));
        }

        @JavascriptInterface
        public void openUrl(String url) {
            if (url == null) return;
            String trimmed = url.trim();
            if (!trimmed.startsWith("https://github.com/")
                    && !trimmed.startsWith("https://objects.githubusercontent.com/")
                    && !trimmed.startsWith("https://release-assets.githubusercontent.com/")) {
                return;
            }
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
                    startActivity(i);
                } catch (Exception ignored) {
                    evalToast("امکان باز کردن لینک دانلود وجود ندارد", "warn");
                }
            });
        }
    }

    private void deliverGhCallback(String callbackId, String jsonResult) {
        if (callbackId == null || !callbackId.matches("^[A-Za-z0-9_]{1,40}$")) return;
        final String safeJson = jsonResult != null ? jsonResult : "{}";
        runOnUiThread(() -> {
            if (web == null || isFinishing()) return;
            String encoded = org.json.JSONObject.quote(safeJson);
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
        NotificationHelper.ensureChannels(this);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(Color.parseColor("#090f24"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#090f24"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setHapticFeedbackEnabled(true);
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        rootContainer.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        setupWindowInsets(rootContainer);
        setContentView(rootContainer);

        applySystemBarTheme("#090f24", false);

        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(web, true);
        } catch (Exception ignored) {
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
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
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, u));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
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
        web.loadUrl("file:///android_asset/index.html");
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
        if (web != null) {
            web.evaluateJavascript(
                    "(window.handleAndroidBack && window.handleAndroidBack()) || (window.onAndroidBack && window.onAndroidBack()) || false",
                    value -> {
                        if (!"true".equals(value)) {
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
            web.evaluateJavascript("window.NATIVE&&NATIVE.poll&&NATIVE.poll()", null);
        }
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
        if (activeInstance.get() == this) {
            activeInstance.clear();
        }
        if (db != null) {
            db.flush();
        }
        if (web != null) {
            web.destroy();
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
                    String quoted = org.json.JSONObject.quote(text);
                    if (web != null) {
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
        if (web == null) return;
        String safeMsg = message.replace("'", "\\'");
        web.evaluateJavascript("window.showToast && showToast('" + safeMsg + "','" + type + "')", null);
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
