package com.smarttestsheet.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;

/**
 * Reliable, scalable, and security-hardened community sync & update engine for parsa-pag/Smart-test.
 *
 * Transport priority:
 *  1) Secure HTTPS Backend Proxy (SYNC_BACKEND_URL) — keeps GitHub PAT strictly server-side.
 *  2) Direct GitHub API — strictly limited to DEBUG builds for local testing; Release builds
 *     refuse to depend on embedded personal GitHub PATs.
 *  3) Public Read-Only — Leaderboard (_index.json + delta SHA) and Release update checks always work.
 */
public final class GitHubCommunitySync {
    public interface Callback {
        void onResult(String jsonResult);
    }

    interface HttpTransport {
        HttpResp execute(String method, String urlString, Map<String, String> headers, String jsonBody);
    }

    static final class HttpResp {
        final int code;
        final String body;
        final String error;
        final Map<String, String> headers;

        HttpResp(int code, String body, String error) {
            this(code, body, error, Collections.emptyMap());
        }

        HttpResp(int code, String body, String error, Map<String, String> headers) {
            this.code = code;
            this.body = body;
            this.error = error;
            this.headers = headers != null ? headers : Collections.emptyMap();
        }

        String headerIgnoreCase(String name) {
            if (name == null) return null;
            for (Map.Entry<String, String> e : headers.entrySet()) {
                if (e.getKey() != null && e.getKey().equalsIgnoreCase(name)) {
                    return e.getValue();
                }
            }
            return null;
        }
    }

    static final class HttpDiagnostic {
        final String method;
        final String url;
        final int statusCode;
        final String bodySnippet;
        final String transportError;

        HttpDiagnostic(String method, String url, int statusCode, String bodySnippet, String transportError) {
            this.method = method != null ? method : "";
            this.url = url != null ? url : "";
            this.statusCode = statusCode;
            this.bodySnippet = bodySnippet != null ? bodySnippet : "";
            this.transportError = transportError != null ? transportError : "";
        }
    }

    private static final String TAG = "SmartTestSync";
    private static final Pattern SAFE_USER_ID = Pattern.compile("^u_[A-Za-z0-9_-]{3,48}$");
    private static final Pattern SAFE_USER_FILE = Pattern.compile("^u_[A-Za-z0-9_-]{3,48}\\.json$");
    private static final Pattern BUILD_CODE_PATTERN = Pattern.compile("Build\\s+(\\d{1,9})");
    private static final Pattern SHA256_PATTERN = Pattern.compile("SHA-256:\\s*([0-9a-fA-F]{64})");

    private static final int CONNECT_TIMEOUT_MS = 12_000;
    private static final int READ_TIMEOUT_MS = 15_000;
    private static final int MAX_PROFILE_BYTES = 96 * 1024;
    private static final int MAX_DELTA_FETCHES = 500;
    private static final int MAX_CONFLICT_RETRIES = 3;

    private static final String SYNC_CACHE_PREFS = "sts_community_sync_cache";
    private static final String DEVICE_KEY_PREFS = "sts_sync_device_key";
    private static final String KEY_DEVICE_SECRET = "device_secret_v1";

    private static final String KEY_LAST_USER_ID = "last_user_id";
    private static final String KEY_LAST_SNAPSHOT = "last_snapshot_json";
    private static final String KEY_LAST_SYNCED_AT = "last_synced_at";
    private static final String KEY_BASE_TOTAL_SEC = "base_total_sec";
    private static final String KEY_BASE_WEEK_SEC = "base_week_sec";
    private static final String KEY_BASE_TODAY_SEC = "base_today_sec";
    private static final String KEY_BASE_DATE_KEY = "base_date_key";
    private static final String KEY_BASE_FOCUS_STARTED = "base_focus_started";

    private static final String KEY_PENDING_UID = "pending_user_id";
    private static final String KEY_PENDING_JSON = "pending_snapshot_json";
    private static final String KEY_PENDING_AT = "pending_queued_at";

    private static final ExecutorService IO_EXECUTOR = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "sts-github-sync");
        t.setDaemon(true);
        return t;
    });

    // In-memory ETag & rate-limit state to minimize API calls and prevent hammering
    private static volatile String cachedIndexEtag = "";
    private static volatile String cachedIndexBody = "";
    private static volatile String cachedDirEtag = "";
    private static volatile String cachedDirBody = "";
    private static volatile long rateLimitUntilMs = 0L;

    // Testability & diagnostic hooks (package-private, untouched in production)
    private static volatile HttpTransport transportOverride = null;
    private static volatile String testBackendUrlOverride = null;
    private static volatile String testDevTokenOverride = null;
    private static volatile Boolean testDebugModeOverride = null;
    private static volatile HttpDiagnostic lastHttpDiagnostic = null;

    private GitHubCommunitySync() {}

    static void setTransportForTests(HttpTransport transport) {
        transportOverride = transport;
    }

    static HttpDiagnostic getLastHttpDiagnostic() {
        return lastHttpDiagnostic;
    }

    static void setConfigOverridesForTests(String backendUrl, String devToken, Boolean isDebugBuild) {
        testBackendUrlOverride = backendUrl;
        testDevTokenOverride = devToken;
        testDebugModeOverride = isDebugBuild;
    }

    static void resetForTests() {
        transportOverride = null;
        testBackendUrlOverride = null;
        testDevTokenOverride = null;
        testDebugModeOverride = null;
        lastHttpDiagnostic = null;
        cachedIndexEtag = "";
        cachedIndexBody = "";
        cachedDirEtag = "";
        cachedDirBody = "";
        rateLimitUntilMs = 0L;
    }

    private static boolean effectiveIsDebug() {
        return testDebugModeOverride != null ? testDebugModeOverride : BuildConfig.DEBUG;
    }

    private static String effectiveBackendUrl() {
        if (testBackendUrlOverride != null) {
            return SyncConfig.normalizeHttpsBackendUrl(testBackendUrlOverride);
        }
        return SyncConfig.backendBaseUrl();
    }

    private static String effectiveDevToken() {
        if (!effectiveIsDebug()) return "";
        if (testDevTokenOverride != null) {
            return SyncConfig.normalizeToken(testDevTokenOverride);
        }
        return SyncConfig.resolveDevOnlyGitHubToken(true);
    }

    public static boolean isWriteConfigured() {
        return !effectiveBackendUrl().isEmpty() || !effectiveDevToken().isEmpty();
    }

    public static String syncMode() {
        if (!effectiveBackendUrl().isEmpty()) return "backend";
        if (!effectiveDevToken().isEmpty()) return "debug_direct";
        return "readonly";
    }

    public static String getConfigJson() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("owner", SyncConfig.owner());
            obj.put("repo", SyncConfig.repo());
            obj.put("branch", SyncConfig.branch());
            obj.put("dir", SyncConfig.usersDir());
            obj.put("writeEnabled", isWriteConfigured());
            obj.put("syncMode", syncMode());
            obj.put("isDebug", effectiveIsDebug());
            obj.put("versionName", BuildConfig.VERSION_NAME);
            obj.put("versionCode", BuildConfig.VERSION_CODE);
            return obj.toString();
        } catch (Exception e) {
            return "{\"writeEnabled\":false,\"syncMode\":\"readonly\"}";
        }
    }

    static String getOrCreateDeviceKey(Context context) {
        if (context == null) {
            return "ephemeral-fallback-device-key-0000";
        }
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(DEVICE_KEY_PREFS, Context.MODE_PRIVATE);
        String existing = prefs.getString(KEY_DEVICE_SECRET, "");
        if (existing != null && existing.length() >= 32) {
            return existing;
        }
        byte[] bytes = new byte[24];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(48);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xFF));
        }
        String generated = sb.toString();
        prefs.edit().putString(KEY_DEVICE_SECRET, generated).apply();
        return generated;
    }

    static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(64);
            for (byte b : digest) {
                sb.append(String.format(Locale.US, "%02x", b & 0xFF));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static void checkLatestRelease(Callback callback) {
        IO_EXECUTOR.execute(() -> {
            String result = checkLatestReleaseBlocking();
            if (callback != null) callback.onResult(result);
        });
    }

    static String checkLatestReleaseBlocking() {
        JSONObject out = new JSONObject();
        try {
            String devToken = effectiveDevToken();
            Map<String, String> headers = githubHeaders(devToken.isEmpty() ? null : devToken, null);
            HttpResp resp = executeHttp("GET", SyncConfig.apiLatestReleaseUrl(), headers, null);

            out.put("currentVersion", BuildConfig.VERSION_NAME);
            out.put("currentVersionCode", BuildConfig.VERSION_CODE);
            out.put("releasesPage", SyncConfig.webLatestReleaseUrl());

            if (isRateLimitedResponse(resp)) {
                out.put("ok", false);
                out.put("code", "RATE_LIMIT");
                out.put("error", "محدودیت موقت درخواست‌های گیت‌هاب؛ چند دقیقه بعد دوباره بررسی کن");
                return out.toString();
            }

            if (resp.code >= 200 && resp.code < 300 && resp.body != null && !resp.body.isEmpty()) {
                JSONObject rel = new JSONObject(resp.body);
                String tag = rel.optString("tag_name", "").trim();
                String relName = rel.optString("name", tag);
                String relBody = rel.optString("body", "");
                String htmlUrl = rel.optString("html_url", SyncConfig.webLatestReleaseUrl());
                if (!SyncConfig.isAllowedReleaseDownloadUrl(htmlUrl)) {
                    htmlUrl = SyncConfig.webLatestReleaseUrl();
                }

                String universalApkUrl = "";
                String fallbackApkUrl = "";
                String apkName = "";
                long apkSize = 0L;
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String n = a.optString("name", "");
                        String lower = n.toLowerCase(Locale.ROOT);
                        String dl = a.optString("browser_download_url", "").trim();
                        if (!lower.endsWith(".apk") || lower.contains("debug")) continue;
                        if (!SyncConfig.isAllowedReleaseDownloadUrl(dl)) continue;

                        if (lower.contains("universal")) {
                            universalApkUrl = dl;
                            apkName = n;
                            apkSize = a.optLong("size", 0L);
                            break;
                        } else if (fallbackApkUrl.isEmpty()) {
                            fallbackApkUrl = dl;
                            apkName = n;
                            apkSize = a.optLong("size", 0L);
                        }
                    }
                }

                String selectedApkUrl = !universalApkUrl.isEmpty() ? universalApkUrl : fallbackApkUrl;
                String latestClean = (tag.startsWith("v") || tag.startsWith("V")) ? tag.substring(1) : tag;

                int remoteBuildCode = parseBuildCodeFromBody(relBody);
                String expectedSha256 = parseSha256FromBody(relBody);

                boolean newerByVersion = compareVersionStrings(latestClean, BuildConfig.VERSION_NAME) > 0;
                boolean newerByCode = remoteBuildCode > 0 && remoteBuildCode > BuildConfig.VERSION_CODE;
                boolean olderByCode = remoteBuildCode > 0 && remoteBuildCode < BuildConfig.VERSION_CODE;
                boolean hasUpdate = !olderByCode && (newerByVersion || newerByCode) && !selectedApkUrl.isEmpty();

                out.put("ok", true);
                out.put("latestTag", tag);
                out.put("latestVersion", latestClean);
                out.put("latestVersionCode", remoteBuildCode);
                out.put("releaseName", relName);
                out.put("releaseUrl", htmlUrl);
                out.put("apkUrl", selectedApkUrl);
                out.put("apkName", apkName);
                out.put("apkSize", apkSize);
                out.put("expectedSha256", expectedSha256);
                out.put("hasUpdate", hasUpdate);
                return out.toString();
            }

            out.put("ok", false);
            out.put("code", resp.code == 404 ? "NO_RELEASE" : "HTTP_" + resp.code);
            out.put("error", resp.code == 404
                    ? "هنوز نسخه‌ای در بخش Releases مخزن Smart-test منتشر نشده است"
                    : "اتصال به سرور بروزرسانی برقرار نشد");
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("code", "EXCEPTION");
                out.put("error", "خطا در بررسی نسخه جدید");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    static int parseBuildCodeFromBody(String body) {
        if (body == null || body.isEmpty()) return 0;
        Matcher m = BUILD_CODE_PATTERN.matcher(body);
        if (m.find()) {
            return safeParseInt(m.group(1));
        }
        return 0;
    }

    static String parseSha256FromBody(String body) {
        if (body == null || body.isEmpty()) return "";
        Matcher m = SHA256_PATTERN.matcher(body);
        if (m.find()) {
            return m.group(1).toLowerCase(Locale.ROOT);
        }
        return "";
    }

    static int compareVersionStrings(String a, String b) {
        if (a == null) a = "";
        if (b == null) b = "";
        String[] pa = a.replaceAll("[^0-9.]", "").split("\\.");
        String[] pb = b.replaceAll("[^0-9.]", "").split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = (i < pa.length && !pa[i].isEmpty()) ? safeParseInt(pa[i]) : 0;
            int vb = (i < pb.length && !pb[i].isEmpty()) ? safeParseInt(pb[i]) : 0;
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    private static int safeParseInt(String s) {
        try {
            return Integer.parseInt(s);
        } catch (Exception e) {
            return 0;
        }
    }

    public static void fetchLeaderboard(Callback callback) {
        IO_EXECUTOR.execute(() -> {
            String result = fetchLeaderboardBlocking();
            if (callback != null) callback.onResult(result);
        });
    }

    public static void publishUserProfile(Context context, String userId, String profileJson, Callback callback) {
        final Context appCtx = context != null ? context.getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            String result = publishUserProfileBlocking(appCtx, userId, profileJson);
            if (callback != null) callback.onResult(result);
        });
    }

    public static void retryPendingSyncIfNeeded(Context context, Callback callback) {
        if (context == null || !isWriteConfigured()) return;
        final Context appCtx = context.getApplicationContext();
        IO_EXECUTOR.execute(() -> {
            SharedPreferences prefs = appCtx.getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
            String pendingUid = prefs.getString(KEY_PENDING_UID, "");
            String pendingJson = prefs.getString(KEY_PENDING_JSON, "");
            if (pendingUid == null || pendingUid.isEmpty() || pendingJson == null || pendingJson.isEmpty()) {
                return;
            }
            if (System.currentTimeMillis() < rateLimitUntilMs) {
                return;
            }
            String result = publishUserProfileBlocking(appCtx, pendingUid, pendingJson);
            if (callback != null) callback.onResult(result);
        });
    }

    /**
     * Idempotent background 20-minute timer sync.
     * Computes total/week/today deterministically from immutable base totals + live elapsed seconds
     * so repeated ticks can NEVER double-count or inflate study hours.
     */
    public static void syncBackgroundTimerTick(Context context, Runnable onFinished) {
        final Context appCtx = context != null ? context.getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            boolean keepScheduling = false;
            try {
                if (appCtx != null && isWriteConfigured()) {
                    String dbRaw = SmartTestDatabase.getInstance(appCtx).getKv("sts_v5_db");
                    if (dbRaw != null && !dbRaw.isEmpty()) {
                        JSONObject root = new JSONObject(dbRaw);
                        JSONObject profile = root.optJSONObject("profile");
                        JSONObject focus = root.optJSONObject("focus");
                        boolean isPrivate = profile != null && profile.optBoolean("isPrivate", false);
                        boolean activeTaskExcluded = isFocusTaskExcluded(root, focus);
                        boolean registered = profile != null
                                && profile.optBoolean("registered", false)
                                && !profile.optString("displayName", "").trim().isEmpty();
                        boolean runningWork = focus != null
                                && "work".equals(focus.optString("phase", ""))
                                && !"stopping".equals(focus.optString("state", ""))
                                && !focus.optBoolean("isPaused", false);
                        String focusSid = focus != null ? focus.optString("sessionId", "").trim() : "";
                        boolean focusCompleted = isFocusSessionCompleted(root, focusSid);
                        boolean nativeBreakActive = NotificationHelper.isNativeBreakActiveForSession(appCtx, focusSid);

                        if (registered && runningWork && !focusCompleted && !nativeBreakActive && !isPrivate && !activeTaskExcluded) {
                            keepScheduling = true;
                            String userId = profile.optString("userId", "");
                            SharedPreferences prefs = appCtx.getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
                            String cachedUid = prefs.getString(KEY_LAST_USER_ID, "");
                            String baseSnapRaw = prefs.getString(KEY_LAST_SNAPSHOT, "");
                            String baseDateKey = prefs.getString(KEY_BASE_DATE_KEY, "");
                            long baseFocusStarted = prefs.getLong(KEY_BASE_FOCUS_STARTED, 0L);

                            long focusStartedAt = focus.optLong("startedAt", 0L);
                            String todayKey = currentLocalDateKey();

                            if (!userId.isEmpty() && userId.equals(cachedUid)
                                    && baseSnapRaw != null && !baseSnapRaw.isEmpty()
                                    && !isSnapshotPrivate(baseSnapRaw)
                                    && todayKey.equals(baseDateKey)
                                    && focusStartedAt > 0L
                                    && (baseFocusStarted == 0L || baseFocusStarted == focusStartedAt)) {
                                long now = System.currentTimeMillis();
                                long maxSessionSec = 7L * 86400L;
                                long liveElapsedSec = computeFocusElapsedSec(focus, now, maxSessionSec);
                                long liveTodaySec = Math.min(86400L, computeFocusDayElapsedSec(focus, now, todayKey, maxSessionSec));
                                if (liveElapsedSec >= 30L && liveElapsedSec <= maxSessionSec) {
                                    long baseTotal = prefs.getLong(KEY_BASE_TOTAL_SEC, -1L);
                                    long baseWeek = prefs.getLong(KEY_BASE_WEEK_SEC, -1L);
                                    long baseToday = prefs.getLong(KEY_BASE_TODAY_SEC, -1L);
                                    if (baseTotal >= 0L && baseWeek >= 0L && baseToday >= 0L) {
                                        JSONObject snap = new JSONObject(baseSnapRaw);
                                        snap.put("updatedAt", now);
                                        snap.put("studyingNow", true);

                                        JSONObject stats = snap.optJSONObject("stats");
                                        if (stats != null) {
                                            stats.put("totalStudySec", baseTotal + liveElapsedSec);
                                            stats.put("weekStudySec", baseWeek + liveElapsedSec);
                                            stats.put("todayStudySec", Math.min(86400L, baseToday + liveTodaySec));
                                        }

                                        JSONObject style = snap.optJSONObject("studyStyle");
                                        if (style != null) {
                                            JSONArray daily7 = style.optJSONArray("daily7");
                                            if (daily7 != null && daily7.length() > 0) {
                                                JSONObject todayItem = daily7.optJSONObject(daily7.length() - 1);
                                                if (todayItem != null && todayKey.equals(todayItem.optString("d", ""))) {
                                                    todayItem.put("sec", Math.min(86400L, baseToday + liveTodaySec));
                                                }
                                            }
                                        }

                                        publishUserProfileBlocking(appCtx, userId, snap.toString());
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (appCtx != null) {
                    if (keepScheduling) {
                        NotificationHelper.scheduleTimerAutoSync(appCtx);
                    } else {
                        NotificationHelper.cancelTimerAutoSync(appCtx);
                    }
                }
                if (onFinished != null) onFinished.run();
            }
        });
    }

    private static boolean isSnapshotPrivate(String jsonRaw) {
        try {
            return new JSONObject(jsonRaw).optBoolean("isPrivate", false);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isFocusSessionCompleted(JSONObject dbRoot, String sessionId) {
        if (dbRoot == null || sessionId == null || sessionId.isEmpty()) return false;
        JSONObject meta = dbRoot.optJSONObject("meta");
        if (meta == null) return false;
        JSONObject completed = meta.optJSONObject("completedFocusSessions");
        return completed != null && completed.optLong(sessionId, 0L) > 0L;
    }

    private static long computeFocusElapsedSec(JSONObject focus, long nowMs, long maxSec) {
        if (focus == null || !"work".equals(focus.optString("phase", ""))) return 0L;
        boolean isPaused = focus.optBoolean("isPaused", false);
        double totalMs = 0.0;
        JSONArray segs = focus.optJSONArray("segments");
        if (segs != null && segs.length() > 0) {
            for (int i = 0; i < segs.length(); i++) {
                JSONObject seg = segs.optJSONObject(i);
                if (seg == null) continue;
                long st = seg.optLong("startTs", 0L);
                long et = seg.optLong("endTs", 0L);
                if (st <= 0L) continue;
                if (et > 0L) {
                    totalMs += Math.max(0L, et - st);
                } else if (!isPaused) {
                    totalMs += Math.max(0L, nowMs - st);
                }
            }
        } else {
            double paused = Math.max(0.0, focus.optDouble("pausedElapsedSec", 0.0));
            long startedAt = focus.optLong("startedAt", 0L);
            totalMs = paused * 1000.0;
            if (!isPaused && startedAt > 0L) {
                totalMs += Math.max(0L, nowMs - startedAt);
            }
        }
        return Math.min(maxSec, Math.max(0L, Math.round(totalMs / 1000.0)));
    }

    private static long computeFocusDayElapsedSec(JSONObject focus, long nowMs, String targetDayKey, long maxSec) {
        if (focus == null || targetDayKey == null || targetDayKey.isEmpty()) return 0L;
        if (!"work".equals(focus.optString("phase", ""))) return 0L;
        boolean isPaused = focus.optBoolean("isPaused", false);
        java.util.Calendar cal = java.util.Calendar.getInstance();
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        double dayMs = 0.0;
        JSONArray segs = focus.optJSONArray("segments");
        if (segs != null && segs.length() > 0) {
            for (int i = 0; i < segs.length(); i++) {
                JSONObject seg = segs.optJSONObject(i);
                if (seg == null) continue;
                long st = seg.optLong("startTs", 0L);
                long et = seg.optLong("endTs", 0L);
                if (st <= 0L) continue;
                long effEnd = et > 0L ? Math.max(st, et) : (isPaused ? st : Math.max(st, nowMs));
                if (effEnd <= st) continue;
                long cur = st;
                while (cur < effEnd) {
                    cal.setTimeInMillis(cur);
                    String dk = fmt.format(cal.getTime());
                    cal.set(java.util.Calendar.HOUR_OF_DAY, 23);
                    cal.set(java.util.Calendar.MINUTE, 59);
                    cal.set(java.util.Calendar.SECOND, 59);
                    cal.set(java.util.Calendar.MILLISECOND, 999);
                    long dayEnd = cal.getTimeInMillis() + 1L;
                    long chunkEnd = Math.min(effEnd, dayEnd);
                    if (targetDayKey.equals(dk)) {
                        dayMs += Math.max(0L, chunkEnd - cur);
                    }
                    cur = chunkEnd > cur ? chunkEnd : effEnd;
                }
            }
            return Math.min(maxSec, Math.max(0L, Math.round(dayMs / 1000.0)));
        }
        return computeFocusElapsedSec(focus, nowMs, maxSec);
    }

    private static String normalizeTaskIdString(JSONObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.isNull(key)) return "";
        String raw = String.valueOf(obj.opt(key)).trim();
        if (raw.isEmpty() || "0".equals(raw) || "null".equalsIgnoreCase(raw)) return "";
        return raw;
    }

    private static boolean isFocusTaskExcluded(JSONObject dbRoot, JSONObject focus) {
        if (dbRoot == null || focus == null) return false;
        String taskId = normalizeTaskIdString(focus, "taskId");
        if (taskId.isEmpty()) return false;
        JSONArray tasks = dbRoot.optJSONArray("tasks");
        if (tasks == null) return false;
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && taskId.equals(normalizeTaskIdString(t, "id"))) {
                return t.optBoolean("excludeFromStats", false) || t.optBoolean("excludeFromStudyTime", false);
            }
        }
        return false;
    }

    private static String currentLocalDateKey() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    static void saveLastPublishedBase(Context context, String userId, JSONObject sanitizedSnap, long syncedAt) {
        if (context == null || userId == null || sanitizedSnap == null) return;
        try {
            long liveSecIncluded = 0L;
            long liveTodayIncluded = 0L;
            long focusStartedAt = 0L;
            String todayKey = currentLocalDateKey();
            long maxSessionSec = 7L * 86400L;
            String dbRaw = SmartTestDatabase.getInstance(context).getKv("sts_v5_db");
            if (dbRaw != null && !dbRaw.isEmpty()) {
                JSONObject dbRoot = new JSONObject(dbRaw);
                JSONObject focus = dbRoot.optJSONObject("focus");
                String focusSid = focus != null ? focus.optString("sessionId", "").trim() : "";
                if (focus != null && "work".equals(focus.optString("phase", ""))
                        && !"stopping".equals(focus.optString("state", ""))
                        && !isFocusSessionCompleted(dbRoot, focusSid)
                        && !isFocusTaskExcluded(dbRoot, focus)) {
                    focusStartedAt = focus.optLong("startedAt", 0L);
                    liveSecIncluded = computeFocusElapsedSec(focus, syncedAt, maxSessionSec);
                    liveTodayIncluded = computeFocusDayElapsedSec(focus, syncedAt, todayKey, maxSessionSec);
                }
            }
            JSONObject stats = sanitizedSnap.optJSONObject("stats");
            long totalSec = stats != null ? Math.round(stats.optDouble("totalStudySec", 0)) : 0L;
            long weekSec = stats != null ? Math.round(stats.optDouble("weekStudySec", 0)) : 0L;
            long todaySec = stats != null ? Math.round(stats.optDouble("todayStudySec", 0)) : 0L;

            SharedPreferences prefs = context.getApplicationContext()
                    .getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString(KEY_LAST_USER_ID, userId)
                    .putString(KEY_LAST_SNAPSHOT, sanitizedSnap.toString())
                    .putLong(KEY_LAST_SYNCED_AT, syncedAt)
                    .putLong(KEY_BASE_TOTAL_SEC, Math.max(0L, totalSec - liveSecIncluded))
                    .putLong(KEY_BASE_WEEK_SEC, Math.max(0L, weekSec - liveSecIncluded))
                    .putLong(KEY_BASE_TODAY_SEC, Math.max(0L, todaySec - liveTodayIncluded))
                    .putString(KEY_BASE_DATE_KEY, todayKey)
                    .putLong(KEY_BASE_FOCUS_STARTED, focusStartedAt)
                    .remove(KEY_PENDING_UID)
                    .remove(KEY_PENDING_JSON)
                    .remove(KEY_PENDING_AT)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    static void enqueuePendingSync(Context context, String userId, String profileJson) {
        if (context == null || userId == null || profileJson == null) return;
        try {
            SharedPreferences prefs = context.getApplicationContext()
                    .getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString(KEY_PENDING_UID, userId)
                    .putString(KEY_PENDING_JSON, profileJson)
                    .putLong(KEY_PENDING_AT, System.currentTimeMillis())
                    .apply();
        } catch (Exception ignored) {
        }
    }

    static boolean hasPendingSync(Context context) {
        if (context == null) return false;
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
        String uid = prefs.getString(KEY_PENDING_UID, "");
        String json = prefs.getString(KEY_PENDING_JSON, "");
        return uid != null && !uid.isEmpty() && json != null && !json.isEmpty();
    }

    static void clearPendingSync(Context context) {
        if (context == null) return;
        try {
            SharedPreferences prefs = context.getApplicationContext()
                    .getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
            prefs.edit()
                    .remove(KEY_PENDING_UID)
                    .remove(KEY_PENDING_JSON)
                    .remove(KEY_PENDING_AT)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    static String fetchLeaderboardBlocking() {
        JSONObject out = new JSONObject();
        try {
            long now = System.currentTimeMillis();
            String devToken = effectiveDevToken();
            Map<String, JSONObject> merged = new LinkedHashMap<>();
            boolean anySuccess = false;
            boolean rateLimited = false;
            String lastErr = "";

            // 1) Primary fast read: aggregated _index.json via raw.githubusercontent.com (0 API rate limit, unlimited users)
            Map<String, String> idxHeaders = new HashMap<>();
            idxHeaders.put("User-Agent", "PAGSmartSheet-Android/" + BuildConfig.VERSION_NAME);
            if (cachedIndexEtag != null && !cachedIndexEtag.isEmpty()) {
                idxHeaders.put("If-None-Match", cachedIndexEtag);
            }
            HttpResp idxResp = executeHttp("GET", SyncConfig.rawIndexUrl(now), idxHeaders, null);
            String indexBodyToParse = null;
            if (idxResp.code == 304 && cachedIndexBody != null && !cachedIndexBody.isEmpty()) {
                indexBodyToParse = cachedIndexBody;
                anySuccess = true;
            } else if (idxResp.code >= 200 && idxResp.code < 300 && idxResp.body != null && !idxResp.body.isEmpty()) {
                indexBodyToParse = idxResp.body;
                cachedIndexBody = idxResp.body;
                String etag = idxResp.headerIgnoreCase("ETag");
                if (etag != null && !etag.isEmpty()) cachedIndexEtag = etag;
            } else if (idxResp.error != null) {
                lastErr = idxResp.error;
            }

            if (indexBodyToParse != null) {
                try {
                    JSONObject idxObj = new JSONObject(indexBodyToParse);
                    JSONArray arr = idxObj.optJSONArray("users");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject u = arr.optJSONObject(i);
                            if (isValidPublicUser(u)) {
                                JSONObject cleaned = stripPrivateFields(u);
                                merged.put(cleaned.optString("userId"), cleaned);
                            }
                        }
                        anySuccess = true;
                    }
                } catch (Exception ignored) {
                    // Corrupt _index.json: fall through cleanly to directory delta fallback below
                    cachedIndexEtag = "";
                    cachedIndexBody = "";
                }
            }

            // 2) Delta freshness check via GitHub Contents API (uses ETag + _sha diff so unchanged users cost 0 fetches)
            if (now >= rateLimitUntilMs) {
                Map<String, String> dirHeaders = githubHeaders(devToken.isEmpty() ? null : devToken, cachedDirEtag);
                HttpResp dirResp = executeHttp("GET", SyncConfig.apiUsersDirUrl(), dirHeaders, null);

                if (isRateLimitedResponse(dirResp)) {
                    rateLimited = true;
                    recordRateLimitCooldown(dirResp);
                    if (!anySuccess) {
                        lastErr = "محدودیت موقت درخواست‌های گیت‌هاب؛ کمی بعد دوباره تلاش کن";
                    }
                } else {
                    String dirBodyToParse = null;
                    if (dirResp.code == 304 && cachedDirBody != null && !cachedDirBody.isEmpty()) {
                        dirBodyToParse = cachedDirBody;
                        anySuccess = true;
                    } else if (dirResp.code >= 200 && dirResp.code < 300 && dirResp.body != null && dirResp.body.trim().startsWith("[")) {
                        dirBodyToParse = dirResp.body;
                        cachedDirBody = dirResp.body;
                        String etag = dirResp.headerIgnoreCase("ETag");
                        if (etag != null && !etag.isEmpty()) cachedDirEtag = etag;
                        anySuccess = true;
                    } else if (dirResp.code == 404) {
                        anySuccess = true;
                    } else if (!anySuccess && dirResp.error != null) {
                        lastErr = dirResp.error;
                    }

                    if (dirBodyToParse != null) {
                        try {
                            JSONArray entries = new JSONArray(dirBodyToParse);
                            int fetched = 0;
                            for (int i = 0; i < entries.length() && fetched < MAX_DELTA_FETCHES; i++) {
                                JSONObject item = entries.optJSONObject(i);
                                if (item == null) continue;
                                String fileName = item.optString("name", "");
                                if (!SAFE_USER_FILE.matcher(fileName).matches()) continue;

                                String sha = item.optString("sha", "");
                                String uid = fileName.substring(0, fileName.length() - 5);
                                JSONObject existing = merged.get(uid);
                                if (existing != null && !sha.isEmpty() && sha.equals(existing.optString("_sha", ""))) {
                                    continue; // Already up to date from _index.json!
                                }

                                HttpResp uResp = executeHttp("GET", SyncConfig.rawUserFileUrl(fileName, now),
                                        Collections.singletonMap("User-Agent", "PAGSmartSheet-Android/" + BuildConfig.VERSION_NAME), null);
                                fetched++;
                                if (uResp.code >= 200 && uResp.code < 300 && uResp.body != null) {
                                    try {
                                        JSONObject uObj = new JSONObject(uResp.body);
                                        if (!uObj.has("userId")) uObj.put("userId", uid);
                                        if (isValidPublicUser(uObj)) {
                                            JSONObject cleaned = stripPrivateFields(uObj);
                                            if (!sha.isEmpty()) cleaned.put("_sha", sha);
                                            merged.put(cleaned.optString("userId"), cleaned);
                                        }
                                    } catch (Exception ignored) {
                                        // Skip single malformed user file without breaking leaderboard
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }
            }

            List<JSONObject> sorted = new ArrayList<>(merged.values());
            Collections.sort(sorted, DETERMINISTIC_USER_COMPARATOR);

            JSONArray outArr = new JSONArray();
            for (JSONObject u : sorted) {
                outArr.put(u);
            }

            out.put("ok", anySuccess);
            out.put("writeEnabled", isWriteConfigured());
            out.put("syncMode", syncMode());
            out.put("rateLimited", rateLimited);
            out.put("updatedAt", now);
            out.put("users", outArr);
            if (!anySuccess) {
                out.put("code", rateLimited ? "RATE_LIMIT" : "NETWORK_ERROR");
                out.put("error", lastErr.isEmpty() ? "اتصال به سرور گیت‌هاب برقرار نشد" : lastErr);
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("writeEnabled", isWriteConfigured());
                out.put("syncMode", syncMode());
                out.put("users", new JSONArray());
                out.put("code", "EXCEPTION");
                out.put("error", "خطا در دریافت لیست کاربران");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    private static long resolveTodayStudySec(JSONObject u, String todayKey) {
        if (u == null || u.optBoolean("isPrivate", false)) return -1L;
        if (u.has("dailyStudySec") && !u.isNull("dailyStudySec") && todayKey.equals(u.optString("dailyDateKey", ""))) {
            return Math.max(0L, Math.min(86400L, Math.round(u.optDouble("dailyStudySec", 0))));
        }
        JSONObject st = u.optJSONObject("studyStyle");
        if (st != null) {
            JSONArray daily7 = st.optJSONArray("daily7");
            if (daily7 != null) {
                for (int i = 0; i < daily7.length(); i++) {
                    JSONObject entry = daily7.optJSONObject(i);
                    if (entry != null && todayKey.equals(entry.optString("d", ""))) {
                        return Math.max(0L, Math.min(86400L, Math.round(entry.optDouble("sec", 0))));
                    }
                }
            }
        }
        JSONObject sch = u.optJSONObject("schedule");
        JSONObject stats = u.optJSONObject("stats");
        if (sch != null && stats != null && todayKey.equals(sch.optString("todayDate", ""))) {
            return Math.max(0L, Math.min(86400L, Math.round(stats.optDouble("todayStudySec", 0))));
        }
        return 0L;
    }

    static final Comparator<JSONObject> DETERMINISTIC_USER_COMPARATOR = (a, b) -> {
        int privCmp = Boolean.compare(a.optBoolean("isPrivate", false), b.optBoolean("isPrivate", false));
        if (privCmp != 0) return privCmp;
        String todayKey = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        long da = resolveTodayStudySec(a, todayKey);
        long db = resolveTodayStudySec(b, todayKey);
        int cmp = Long.compare(db, da);
        if (cmp != 0) return cmp;
        cmp = Long.compare(b.optLong("updatedAt", 0L), a.optLong("updatedAt", 0L));
        if (cmp != 0) return cmp;
        return a.optString("userId", "").compareTo(b.optString("userId", ""));
    };

    private static boolean isValidPublicUser(JSONObject u) {
        if (u == null) return false;
        String uid = u.optString("userId", "");
        String name = u.optString("displayName", "").trim();
        return SAFE_USER_ID.matcher(uid).matches() && name.length() >= 1;
    }

    private static JSONObject stripPrivateFields(JSONObject src) {
        try {
            if (src.optBoolean("isPrivate", false)) {
                JSONObject min = new JSONObject();
                min.put("schemaVersion", src.optInt("schemaVersion", 2));
                min.put("userId", cleanText(src.optString("userId", ""), 48));
                min.put("isPrivate", true);
                min.put("displayName", cleanText(src.optString("displayName", ""), 48));
                min.put("avatar", cleanText(src.optString("avatar", "🎓"), 6));
                min.put("registeredAt", src.optLong("registeredAt", 0L));
                min.put("updatedAt", src.optLong("updatedAt", 0L));
                if (src.has("_sha")) {
                    min.put("_sha", src.optString("_sha", ""));
                }
                return min;
            }
            JSONObject copy = new JSONObject(src.toString());
            copy.remove("ownerHash");
            copy.remove("bio");
            copy.put("isPrivate", false);
            return copy;
        } catch (Exception e) {
            return src;
        }
    }

    static String publishUserProfileBlocking(Context context, String userId, String profileJson) {
        JSONObject out = new JSONObject();
        try {
            if (userId == null || !SAFE_USER_ID.matcher(userId).matches()) {
                out.put("ok", false);
                out.put("code", "INVALID_ID");
                out.put("error", "شناسه کاربر نامعتبر است");
                return out.toString();
            }

            if (profileJson == null || profileJson.trim().isEmpty()) {
                out.put("ok", false);
                out.put("code", "EMPTY_BODY");
                out.put("error", "اطلاعات پروفایل خالی است");
                return out.toString();
            }

            byte[] rawBytes = profileJson.getBytes(StandardCharsets.UTF_8);
            if (rawBytes.length > MAX_PROFILE_BYTES) {
                out.put("ok", false);
                out.put("code", "TOO_LARGE");
                out.put("error", "حجم اطلاعات پروفایل بیش از حد مجاز است");
                return out.toString();
            }

            JSONObject sanitized;
            try {
                sanitized = sanitizeOutboundProfile(userId, new JSONObject(profileJson));
            } catch (Exception parseErr) {
                out.put("ok", false);
                out.put("code", "INVALID_JSON");
                out.put("error", "ساختار اطلاعات پروفایل معتبر نیست");
                return out.toString();
            }

            String displayName = sanitized.optString("displayName", "").trim();
            if (displayName.length() < 2) {
                out.put("ok", false);
                out.put("code", "INVALID_NAME");
                out.put("error", "نام نمایشی باید حداقل ۲ کاراکتر باشد");
                return out.toString();
            }

            long now = System.currentTimeMillis();
            if (now < rateLimitUntilMs) {
                enqueuePendingSync(context, userId, sanitized.toString());
                long waitSec = Math.max(1L, (rateLimitUntilMs - now) / 1000L);
                out.put("ok", false);
                out.put("code", "RATE_LIMIT");
                out.put("queued", true);
                out.put("retryAfterSec", waitSec);
                out.put("error", "محدودیت موقت درخواست‌ها؛ اطلاعات ذخیره شد و به‌زودی همگام می‌شود");
                return out.toString();
            }

            String backendUrl = effectiveBackendUrl();
            String devToken = effectiveDevToken();
            String deviceKey = getOrCreateDeviceKey(context);

            // Mode 1: Secure Backend Proxy (recommended for Release & Debug — zero GitHub PAT in APK)
            if (!backendUrl.isEmpty()) {
                return publishViaBackendBlocking(context, backendUrl, userId, deviceKey, sanitized);
            }

            // Mode 2: Direct GitHub API (DEBUG builds ONLY)
            if (!devToken.isEmpty()) {
                return publishDirectGitHubDebugBlocking(context, devToken, userId, deviceKey, sanitized);
            }

            // Mode 3: Release without SYNC_BACKEND_URL (or Debug without token/backend)
            enqueuePendingSync(context, userId, sanitized.toString());
            out.put("ok", false);
            out.put("code", effectiveIsDebug() ? "NO_TOKEN" : "BACKEND_REQUIRED");
            out.put("queued", true);
            out.put("error", effectiveIsDebug()
                    ? "برای تست محلی Debug باید SYNC_BACKEND_URL یا GITHUB_SYNC_TOKEN در Secrets تنظیم شود"
                    : "برای امنیت توکن، نسخه انتشار از سرویس میانی (SYNC_BACKEND_URL) استفاده می‌کند که هنوز تنظیم نشده است");
            return out.toString();
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("code", "EXCEPTION");
                out.put("error", "خطا در آماده‌سازی اطلاعات همگام‌سازی");
            } catch (Exception ignored) {
            }
            return out.toString();
        }
    }

    private static String publishViaBackendBlocking(
            Context context, String backendUrl, String userId, String deviceKey, JSONObject sanitized
    ) throws Exception {
        JSONObject out = new JSONObject();
        String endpoint = backendUrl + "/v1/users/" + userId;
        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", "PAGSmartSheet-Android/" + BuildConfig.VERSION_NAME);
        headers.put("Accept", "application/json");
        headers.put("X-User-Key", deviceKey);

        String sessionToken = context != null ? SecureAccountStore.loadSessionToken(context) : "";
        if (!sessionToken.isEmpty()) {
            headers.put("Authorization", "Bearer " + sessionToken);
        }

        HttpResp resp = executeHttp("PUT", endpoint, headers, sanitized.toString());
        if (resp.code >= 200 && resp.code < 300 && resp.body != null) {
            try {
                JSONObject resObj = new JSONObject(resp.body);
                if (resObj.optBoolean("ok", false) && !resObj.optString("sha", "").isEmpty()) {
                    long syncedAt = resObj.optLong("syncedAt", System.currentTimeMillis());
                    saveLastPublishedBase(context, userId, sanitized, syncedAt);
                    cachedDirEtag = "";
                    out.put("ok", true);
                    out.put("userId", userId);
                    out.put("sha", resObj.optString("sha", ""));
                    out.put("syncedAt", syncedAt);
                    return out.toString();
                }
            } catch (Exception ignored) {
            }
            enqueuePendingSync(context, userId, sanitized.toString());
            out.put("ok", false);
            out.put("code", "UNVERIFIED_WRITE");
            out.put("queued", true);
            out.put("error", "تأییدیه ذخیره از سرور دریافت نشد؛ مجدداً تلاش می‌شود");
            return out.toString();
        }

        if (resp.code == 401) {
            clearPendingSync(context);
            out.put("ok", false);
            out.put("code", "ACCOUNT_AUTH_REQUIRED");
            out.put("queued", false);
            out.put("httpMethod", "PUT");
            out.put("httpStatus", 401);
            out.put("error", "برای همگام‌سازی آنلاین در تالار رقابت، ابتدا وارد حساب کاربری ابری شو");
            return out.toString();
        }

        if (resp.code == 403) {
            out.put("ok", false);
            out.put("code", "OWNERSHIP_MISMATCH");
            out.put("error", "این شناسه متعلق به حساب یا دستگاه دیگری است و امکان بازنویسی آن وجود ندارد");
            return out.toString();
        }
        if (isRateLimitedResponse(resp)) {
            recordRateLimitCooldown(resp);
            enqueuePendingSync(context, userId, sanitized.toString());
            out.put("ok", false);
            out.put("code", "RATE_LIMIT");
            out.put("queued", true);
            out.put("error", "تعداد درخواست‌ها زیاد است؛ اطلاعات محلی حفظ شد و به‌زودی همگام می‌شود");
            return out.toString();
        }

        enqueuePendingSync(context, userId, sanitized.toString());
        String snippet = extractBodySnippet(resp.body, 220);
        out.put("ok", false);
        out.put("queued", true);
        out.put("httpMethod", "PUT");
        out.put("httpStatus", resp.code);
        out.put("failedUrl", endpoint);
        if (!snippet.isEmpty()) {
            out.put("responseSnippet", snippet);
        }

        if (resp.code == 404 && isCloudflareWorkerMissing1042(resp.body)) {
            out.put("code", "BACKEND_NOT_DEPLOYED");
            out.put("error", "سرویس همگام‌سازی Cloudflare (smart-test-sync-proxy) هنوز Deploy نشده است (کد 404 / Error 1042)؛ اطلاعات محلی ذخیره شد");
        } else if (resp.code == 404) {
            out.put("code", "HTTP_404");
            out.put("error", "آدرس همگام‌سازی در سرور یافت نشد (کد 404)");
        } else {
            out.put("code", resp.code == 0 ? "NETWORK_ERROR" : "HTTP_" + resp.code);
            out.put("error", resp.code == 0
                    ? "اینترنت قطع است؛ اطلاعات ذخیره شد و پس از اتصال خودکار همگام می‌شود"
                    : "خطا در سرور همگام‌سازی (کد " + resp.code + ")");
        }
        return out.toString();
    }

    private static String publishDirectGitHubDebugBlocking(
            Context context, String token, String userId, String deviceKey, JSONObject sanitized
    ) throws Exception {
        JSONObject out = new JSONObject();
        String ownerHash = sha256Hex(userId + ":" + deviceKey);
        sanitized.put("ownerHash", ownerHash);

        String normalizedJson = sanitized.toString();
        String base64Content = Base64.encodeToString(
                normalizedJson.getBytes(StandardCharsets.UTF_8),
                Base64.NO_WRAP
        );

        String fileUrl = SyncConfig.apiUserFileUrl(userId);
        String branch = SyncConfig.branch();

        for (int attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt++) {
            String existingSha = null;
            HttpResp getResp = executeHttp("GET", fileUrl + "?ref=" + branch, githubHeaders(token, null), null);

            if (isRateLimitedResponse(getResp)) {
                recordRateLimitCooldown(getResp);
                enqueuePendingSync(context, userId, sanitized.toString());
                out.put("ok", false);
                out.put("code", "RATE_LIMIT");
                out.put("queued", true);
                out.put("error", "سهمیه موقت API گیت‌هاب تکمیل شده؛ اطلاعات ذخیره شد و بعداً همگام می‌شود");
                return out.toString();
            }
            if (getResp.code == 401) {
                out.put("ok", false);
                out.put("code", "AUTH_ERROR");
                out.put("error", "توکن گیت‌هاب نامعتبر است");
                return out.toString();
            }
            if (getResp.code == 403) {
                out.put("ok", false);
                out.put("code", "PERMISSION_DENIED");
                out.put("error", "توکن گیت‌هاب مجوز نوشتن (Contents: Read & Write) ندارد");
                return out.toString();
            }
            if (getResp.code == 0) {
                enqueuePendingSync(context, userId, sanitized.toString());
                out.put("ok", false);
                out.put("code", "NETWORK_ERROR");
                out.put("queued", true);
                out.put("error", "اینترنت قطع است؛ اطلاعات حفظ شد و پس از اتصال خودکار همگام می‌شود");
                return out.toString();
            }
            if (getResp.code >= 200 && getResp.code < 300 && getResp.body != null) {
                try {
                    JSONObject meta = new JSONObject(getResp.body);
                    existingSha = meta.optString("sha", null);
                    String encodedExisting = meta.optString("content", "");
                    if (!encodedExisting.isEmpty()) {
                        String decoded = new String(
                                Base64.decode(encodedExisting.replaceAll("\\s+", ""), Base64.DEFAULT),
                                StandardCharsets.UTF_8
                        );
                        JSONObject existingObj = new JSONObject(decoded);
                        String existingOwnerHash = existingObj.optString("ownerHash", "");
                        if (!existingOwnerHash.isEmpty() && !existingOwnerHash.equals(ownerHash)) {
                            out.put("ok", false);
                            out.put("code", "OWNERSHIP_MISMATCH");
                            out.put("error", "این شناسه کاربر متعلق به دستگاه دیگری است");
                            return out.toString();
                        }
                    }
                } catch (Exception ignored) {
                }
            }

            JSONObject putBody = new JSONObject();
            putBody.put("message", "sync(community): update " + userId);
            putBody.put("content", base64Content);
            putBody.put("branch", branch);
            if (existingSha != null && !existingSha.isEmpty()) {
                putBody.put("sha", existingSha);
            }

            HttpResp putResp = executeHttp("PUT", fileUrl, githubHeaders(token, null), putBody.toString());
            if (putResp.code >= 200 && putResp.code < 300 && putResp.body != null) {
                String committedSha = "";
                try {
                    JSONObject resMeta = new JSONObject(putResp.body);
                    JSONObject contentObj = resMeta.optJSONObject("content");
                    if (contentObj != null) committedSha = contentObj.optString("sha", "");
                } catch (Exception ignored) {
                }
                if (!committedSha.isEmpty()) {
                    long syncedAt = System.currentTimeMillis();
                    saveLastPublishedBase(context, userId, stripPrivateFields(sanitized), syncedAt);
                    cachedDirEtag = "";
                    out.put("ok", true);
                    out.put("userId", userId);
                    out.put("sha", committedSha);
                    out.put("syncedAt", syncedAt);
                    return out.toString();
                }
                enqueuePendingSync(context, userId, sanitized.toString());
                out.put("ok", false);
                out.put("code", "UNVERIFIED_WRITE");
                out.put("queued", true);
                out.put("error", "تأییدیه ثبت فایل در گیت‌هاب دریافت نشد");
                return out.toString();
            }

            if (putResp.code == 409 && attempt < MAX_CONFLICT_RETRIES - 1) {
                continue;
            }
            if (isRateLimitedResponse(putResp)) {
                recordRateLimitCooldown(putResp);
                enqueuePendingSync(context, userId, sanitized.toString());
                out.put("ok", false);
                out.put("code", "RATE_LIMIT");
                out.put("queued", true);
                out.put("error", "محدودیت موقت API گیت‌هاب؛ کمی بعد مجدداً همگام می‌شود");
                return out.toString();
            }
            if (putResp.code == 401) {
                out.put("ok", false);
                out.put("code", "AUTH_ERROR");
                out.put("error", "توکن گیت‌هاب نامعتبر است");
                return out.toString();
            }
            if (putResp.code == 403) {
                out.put("ok", false);
                out.put("code", "PERMISSION_DENIED");
                out.put("error", "دسترسی نوشتن در مخزن گیت‌هاب رد شد (توکن را بررسی کن)");
                return out.toString();
            }
            if (putResp.code == 404) {
                out.put("ok", false);
                out.put("code", "REPO_NOT_FOUND");
                out.put("error", "مخزن یا مسیر گیت‌هاب پیدا نشد (" + SyncConfig.owner() + "/" + SyncConfig.repo() + ")");
                return out.toString();
            }

            enqueuePendingSync(context, userId, sanitized.toString());
            out.put("ok", false);
            out.put("code", putResp.code == 0 ? "NETWORK_ERROR" : "HTTP_" + putResp.code);
            out.put("queued", true);
            out.put("error", putResp.code == 0
                    ? "اینترنت قطع است؛ اطلاعات محلی ذخیره شد و بعداً همگام می‌شود"
                    : "خطا در همگام‌سازی آنلاین (کد " + putResp.code + ")");
            return out.toString();
        }

        enqueuePendingSync(context, userId, sanitized.toString());
        out.put("ok", false);
        out.put("code", "CONFLICT");
        out.put("queued", true);
        out.put("error", "تداخل هم‌زمان رخ داد؛ لطفاً لحظاتی دیگر دوباره تلاش کن");
        return out.toString();
    }

    /**
     * Enforces privacy minimization and numeric sanity before any outbound upload.
     * Strips private bio and detailed task notes so only public leaderboard & study metrics leave the device.
     */
    static JSONObject sanitizeOutboundProfile(String userId, JSONObject raw) throws Exception {
        long now = System.currentTimeMillis();
        JSONObject out = new JSONObject();
        out.put("schemaVersion", 2);
        out.put("userId", userId);
        boolean isPrivate = raw.optBoolean("isPrivate", false);
        out.put("isPrivate", isPrivate);
        out.put("displayName", cleanText(raw.optString("displayName", ""), 48));
        out.put("avatar", cleanText(raw.optString("avatar", "🎓"), 6));
        out.put("registeredAt", clampLong(raw.optLong("registeredAt", now), 0L, now));
        out.put("updatedAt", now);
        if (isPrivate) {
            return out;
        }
        out.put("goal", cleanText(raw.optString("goal", ""), 56));
        boolean studyingNow = raw.optBoolean("studyingNow", false);
        out.put("studyingNow", studyingNow);
        out.put("studyingTitle", studyingNow ? cleanText(raw.optString("studyingTitle", ""), 48) : "");

        JSONObject rs = raw.optJSONObject("stats");
        long todaySec = clampLong(rs != null ? Math.round(rs.optDouble("todayStudySec", 0)) : 0L, 0L, 86400L);
        long weekSec = Math.max(todaySec, clampLong(rs != null ? Math.round(rs.optDouble("weekStudySec", 0)) : 0L, 0L, 7L * 86400L));
        long totalSec = Math.max(weekSec, clampLong(rs != null ? Math.round(rs.optDouble("totalStudySec", 0)) : 0L, 0L, 100_000_000L));

        JSONObject stats = new JSONObject();
        stats.put("totalStudySec", totalSec);
        stats.put("weekStudySec", weekSec);
        stats.put("todayStudySec", todaySec);
        stats.put("dailyGoalHours", rs != null ? Math.max(0.5, Math.min(24.0, rs.optDouble("dailyGoalHours", 4.0))) : 4.0);
        stats.put("streak", clampLong(rs != null ? rs.optLong("streak", 0) : 0, 0, 3650));
        stats.put("level", clampLong(rs != null ? rs.optLong("level", 1) : 1, 1, 1000));
        stats.put("xp", clampLong(rs != null ? rs.optLong("xp", 0) : 0, 0, 100_000_000L));
        stats.put("examCount", clampLong(rs != null ? rs.optLong("examCount", 0) : 0, 0, 100_000L));
        if (rs != null && !rs.isNull("avgExamPct")) {
            stats.put("avgExamPct", Math.max(-35, Math.min(100, Math.round(rs.optDouble("avgExamPct", 0)))));
        } else {
            stats.put("avgExamPct", JSONObject.NULL);
        }
        stats.put("weekTaskPct", clampLong(rs != null ? rs.optLong("weekTaskPct", 0) : 0, 0, 100));
        stats.put("doneTasks", clampLong(rs != null ? rs.optLong("doneTasks", 0) : 0, 0, 100_000L));
        stats.put("totalTasks", clampLong(rs != null ? rs.optLong("totalTasks", 0) : 0, 0, 100_000L));
        out.put("stats", stats);

        JSONObject rst = raw.optJSONObject("studyStyle");
        JSONObject style = new JSONObject();
        if (rst != null) {
            String prefMode = "pom".equals(rst.optString("preferredMode", "")) ? "pom" : "free";
            style.put("preferredMode", prefMode);
            style.put("pomWork", clampLong(rst.optLong("pomWork", 25), 1, 180));
            style.put("pomBreak", clampLong(rst.optLong("pomBreak", 5), 1, 60));
            style.put("avgSessionMin", clampLong(rst.optLong("avgSessionMin", 0), 0, 1440));
            JSONArray rawPeaks = rst.optJSONArray("peakHours");
            if (rawPeaks != null) {
                JSONArray peaks = new JSONArray();
                for (int i = 0; i < Math.min(4, rawPeaks.length()); i++) {
                    peaks.put(clampLong(rawPeaks.optLong(i, 0), 0, 23));
                }
                style.put("peakHours", peaks);
            }
            JSONObject rawActs = rst.optJSONObject("actCounts");
            if (rawActs != null) {
                JSONObject acts = new JSONObject();
                JSONArray names = rawActs.names();
                if (names != null) {
                    for (int i = 0; i < Math.min(10, names.length()); i++) {
                        String k = cleanText(names.optString(i, ""), 20);
                        if (!k.isEmpty()) acts.put(k, clampLong(rawActs.optLong(names.optString(i), 0), 0, 100_000L));
                    }
                }
                style.put("actCounts", acts);
            }
            if (rst.has("subjects")) style.put("subjects", rst.optJSONArray("subjects"));
            if (rst.has("todaySubjects")) style.put("todaySubjects", rst.optJSONArray("todaySubjects"));
            if (rst.has("weekSubjects")) style.put("weekSubjects", rst.optJSONArray("weekSubjects"));
            if (rst.has("daily7")) style.put("daily7", rst.optJSONArray("daily7"));
        }
        out.put("studyStyle", style);

        JSONObject rsch = raw.optJSONObject("schedule");
        JSONObject sch = new JSONObject();
        if (rsch != null) {
            sch.put("todayDate", cleanText(rsch.optString("todayDate", ""), 16));
            sch.put("todayTasks", sanitizeTaskArray(rsch.optJSONArray("todayTasks"), 15));
            sch.put("weekGoals", sanitizeTaskArray(rsch.optJSONArray("weekGoals"), 12));
            JSONArray rawWeekDays = rsch.optJSONArray("weekDays");
            JSONArray cleanWeekDays = new JSONArray();
            if (rawWeekDays != null) {
                for (int i = 0; i < Math.min(7, rawWeekDays.length()); i++) {
                    JSONObject wd = rawWeekDays.optJSONObject(i);
                    if (wd == null) continue;
                    JSONObject cwd = new JSONObject();
                    cwd.put("date", cleanText(wd.optString("date", ""), 16));
                    cwd.put("dayName", cleanText(wd.optString("dayName", ""), 20));
                    cwd.put("tasks", sanitizeTaskArray(wd.optJSONArray("tasks"), 8));
                    cleanWeekDays.put(cwd);
                }
            }
            sch.put("weekDays", cleanWeekDays);
        }
        out.put("schedule", sch);

        if (raw.has("recentExams") && raw.optJSONArray("recentExams") != null) {
            out.put("recentExams", raw.optJSONArray("recentExams"));
        } else {
            out.put("recentExams", new JSONArray());
        }
        return out;
    }

    private static JSONArray sanitizeTaskArray(JSONArray arr, int maxItems) throws Exception {
        JSONArray res = new JSONArray();
        if (arr == null) return res;
        for (int i = 0; i < arr.length() && res.length() < maxItems; i++) {
            JSONObject t = arr.optJSONObject(i);
            if (t == null || t.optBoolean("excludeFromStats", false)) continue;
            JSONObject ct = new JSONObject();
            ct.put("title", cleanText(t.optString("title", ""), 70));
            // Privacy: omit private free-text `desc` notes from public leaderboard JSON
            ct.put("catName", cleanText(t.optString("catName", ""), 30));
            ct.put("catColor", cleanText(t.optString("catColor", "#94a3b8"), 12));
            ct.put("actType", cleanText(t.optString("actType", "study"), 16));
            ct.put("mode", "live".equals(t.optString("mode", "time")) ? "live" : "time");
            ct.put("from", cleanText(t.optString("from", ""), 10));
            ct.put("to", cleanText(t.optString("to", ""), 10));
            boolean exStudyTime = t.optBoolean("excludeFromStudyTime", false);
            ct.put("spent", exStudyTime ? 0L : clampLong(t.optLong("spent", 0), 0, 86400));
            ct.put("excludeFromStudyTime", exStudyTime);
            ct.put("testCount", clampLong(t.optLong("testCount", 0), 0, 5000));
            ct.put("done", t.optBoolean("done", false));
            ct.put("date", cleanText(t.optString("date", ""), 16));
            res.put(ct);
        }
        return res;
    }

    private static String cleanText(String s, int maxLen) {
        if (s == null) return "";
        String cleaned = s.replaceAll("[\\x00-\\x1F\\x7F]", " ").trim();
        return cleaned.length() > maxLen ? cleaned.substring(0, maxLen) : cleaned;
    }

    private static long clampLong(long val, long min, long max) {
        return Math.max(min, Math.min(max, val));
    }

    private static boolean isRateLimitedResponse(HttpResp resp) {
        if (resp == null) return false;
        if (resp.code == 429) return true;
        if (resp.code == 403) {
            String rem = resp.headerIgnoreCase("X-RateLimit-Remaining");
            if ("0".equals(rem)) return true;
            if (resp.body != null && resp.body.toLowerCase(Locale.ROOT).contains("rate limit")) return true;
        }
        return false;
    }

    private static void recordRateLimitCooldown(HttpResp resp) {
        long now = System.currentTimeMillis();
        long cooldownMs = 120_000L;
        String retryAfter = resp.headerIgnoreCase("Retry-After");
        if (retryAfter != null && !retryAfter.isEmpty()) {
            long sec = safeParseInt(retryAfter.trim());
            if (sec > 0) cooldownMs = Math.min(600_000L, sec * 1000L);
        } else {
            String resetEpoch = resp.headerIgnoreCase("X-RateLimit-Reset");
            if (resetEpoch != null && !resetEpoch.isEmpty()) {
                try {
                    long resetMs = Long.parseLong(resetEpoch.trim()) * 1000L;
                    if (resetMs > now) {
                        cooldownMs = Math.min(600_000L, resetMs - now);
                    }
                } catch (Exception ignored) {
                }
            }
        }
        rateLimitUntilMs = now + cooldownMs;
    }

    private static Map<String, String> githubHeaders(String bearerToken, String etag) {
        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", "PAGSmartSheet-Android/" + BuildConfig.VERSION_NAME);
        headers.put("Accept", "application/vnd.github+json");
        headers.put("X-GitHub-Api-Version", "2022-11-28");
        if (bearerToken != null && !bearerToken.isEmpty()) {
            headers.put("Authorization", "Bearer " + bearerToken);
        }
        if (etag != null && !etag.isEmpty()) {
            headers.put("If-None-Match", etag);
        }
        return headers;
    }

    static boolean isCloudflareWorkerMissing1042(String body) {
        if (body == null || body.isEmpty()) return false;
        String lower = body.toLowerCase(Locale.ROOT);
        return lower.contains("workers_dev_script_not_found")
                || lower.contains("error code: 1042")
                || lower.contains("\"error_code\":1042")
                || lower.contains("error 1042");
    }

    private static String extractBodySnippet(String body, int maxLen) {
        if (body == null || body.isEmpty()) return "";
        String cleaned = body.replaceAll("[\\x00-\\x1F\\x7F]", " ").replaceAll("\\s+", " ").trim();
        return cleaned.length() > maxLen ? cleaned.substring(0, maxLen) : cleaned;
    }

    private static HttpResp executeHttp(String method, String urlString, Map<String, String> headers, String jsonBody) {
        HttpTransport override = transportOverride;
        HttpResp resp = (override != null)
                ? override.execute(method, urlString, headers, jsonBody)
                : defaultHttpsRequest(method, urlString, headers, jsonBody);
        if (resp == null) {
            resp = new HttpResp(0, null, "No response");
        }
        String snippet = (resp.code == 0 || resp.code >= 400) ? extractBodySnippet(resp.body, 220) : "";
        lastHttpDiagnostic = new HttpDiagnostic(method, urlString, resp.code, snippet, resp.error);
        try {
            if (resp.code >= 200 && resp.code < 400) {
                Log.i(TAG, method + " " + urlString + " -> HTTP " + resp.code);
            } else {
                Log.w(TAG, method + " " + urlString + " -> HTTP " + resp.code
                        + (snippet.isEmpty() ? "" : " | body=" + snippet)
                        + (resp.error != null && !resp.error.isEmpty() ? " | err=" + resp.error : ""));
            }
        } catch (Throwable ignored) {
        }
        return resp;
    }

    private static boolean isAllowedOutboundUrl(String urlString) {
        if (urlString == null) return false;
        if (urlString.startsWith(SyncConfig.API_HOST + "/") || urlString.startsWith(SyncConfig.RAW_HOST + "/")) {
            return true;
        }
        String backend = effectiveBackendUrl();
        return !backend.isEmpty() && urlString.startsWith(backend + "/");
    }

    private static HttpResp defaultHttpsRequest(String method, String urlString, Map<String, String> headers, String jsonBody) {
        HttpsURLConnection conn = null;
        try {
            if (!isAllowedOutboundUrl(urlString)) {
                return new HttpResp(0, null, "آدرس غیرمجاز");
            }
            URL url = new URL(urlString);
            conn = (HttpsURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setUseCaches(false);
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    if (e.getKey() != null && e.getValue() != null) {
                        conn.setRequestProperty(e.getKey(), e.getValue());
                    }
                }
            }

            if (jsonBody != null) {
                byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                    os.flush();
                }
            }

            int status = conn.getResponseCode();
            Map<String, String> respHeaders = new HashMap<>();
            for (String hName : new String[]{"ETag", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Retry-After"}) {
                String hv = conn.getHeaderField(hName);
                if (hv != null) respHeaders.put(hName, hv);
            }
            InputStream stream = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String respBody = readAllUtf8(stream);
            return new HttpResp(status, respBody, null, respHeaders);
        } catch (Exception e) {
            return new HttpResp(0, null, "عدم دسترسی به اینترنت یا سرور");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readAllUtf8(InputStream is) {
        if (is == null) return "";
        try (InputStream in = is; ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }
}
