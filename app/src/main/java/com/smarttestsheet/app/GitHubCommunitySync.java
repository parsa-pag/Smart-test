package com.smarttestsheet.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;

/**
 * Native GitHub-backed community leaderboard sync engine.
 * Keeps GITHUB_SYNC_TOKEN strictly inside native code (never exposed to WebView JS)
 * and communicates exclusively over HTTPS with api.github.com and raw.githubusercontent.com.
 */
public final class GitHubCommunitySync {
    public interface Callback {
        void onResult(String jsonResult);
    }

    private static final String API_HOST = "https://api.github.com";
    private static final String RAW_HOST = "https://raw.githubusercontent.com";
    private static final String DEFAULT_TOKEN_PLACEHOLDER = "GITHUB_SYNC_TOKEN_DEFAULT_VALUE";
    private static final Pattern SAFE_SEGMENT = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");
    private static final Pattern SAFE_USER_ID = Pattern.compile("^u_[A-Za-z0-9_-]{3,48}$");
    private static final Pattern SAFE_USER_FILE = Pattern.compile("^u_[A-Za-z0-9_-]{3,48}\\.json$");
    private static final int CONNECT_TIMEOUT_MS = 12000;
    private static final int READ_TIMEOUT_MS = 15000;
    private static final int MAX_PROFILE_BYTES = 180 * 1024;
    private static final int MAX_INDIVIDUAL_FETCHES = 40;
    private static final String SYNC_CACHE_PREFS = "sts_community_sync_cache";
    private static final String KEY_LAST_USER_ID = "last_user_id";
    private static final String KEY_LAST_SNAPSHOT = "last_snapshot_json";
    private static final String KEY_LAST_SYNCED_AT = "last_synced_at";

    private static final ExecutorService IO_EXECUTOR = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "sts-github-sync");
        t.setDaemon(true);
        return t;
    });

    private GitHubCommunitySync() {}

    private static String safeOwner() {
        String v = BuildConfig.GITHUB_REPO_OWNER;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : "parsa-pag";
    }

    private static String safeRepo() {
        String v = BuildConfig.GITHUB_REPO_NAME;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : "Advanced-test-sheet";
    }

    private static String safeBranch() {
        String v = BuildConfig.GITHUB_DATA_BRANCH;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : "main";
    }

    private static String safeUsersDir() {
        String v = BuildConfig.GITHUB_USERS_DIR;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : "community_users";
    }

    private static String resolveToken() {
        String raw = BuildConfig.GITHUB_SYNC_TOKEN;
        if (raw == null) return "";
        String trimmed = raw.trim();
        while ((trimmed.startsWith("\"") && trimmed.endsWith("\""))
                || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
            if (trimmed.length() <= 2) {
                trimmed = "";
                break;
            }
            trimmed = trimmed.substring(1, trimmed.length() - 1).trim();
        }
        if (trimmed.isEmpty() || DEFAULT_TOKEN_PLACEHOLDER.equals(trimmed)) {
            return "";
        }
        return trimmed;
    }

    public static boolean isWriteConfigured() {
        return !resolveToken().isEmpty();
    }

    public static String getConfigJson() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("owner", safeOwner());
            obj.put("repo", safeRepo());
            obj.put("branch", safeBranch());
            obj.put("dir", safeUsersDir());
            obj.put("writeEnabled", isWriteConfigured());
            obj.put("versionName", BuildConfig.VERSION_NAME);
            obj.put("versionCode", BuildConfig.VERSION_CODE);
            return obj.toString();
        } catch (Exception e) {
            return "{\"writeEnabled\":false}";
        }
    }

    public static void checkLatestRelease(Callback callback) {
        IO_EXECUTOR.execute(() -> {
            String result = checkLatestReleaseBlocking();
            if (callback != null) {
                callback.onResult(result);
            }
        });
    }

    private static String checkLatestReleaseBlocking() {
        JSONObject out = new JSONObject();
        try {
            String owner = safeOwner();
            String repo = safeRepo();
            String token = resolveToken();
            String url = API_HOST + "/repos/" + owner + "/" + repo + "/releases/latest";
            HttpResp resp = httpRequest("GET", url, token.isEmpty() ? null : token, null);
            out.put("currentVersion", BuildConfig.VERSION_NAME);
            out.put("currentVersionCode", BuildConfig.VERSION_CODE);
            out.put("releasesPage", "https://github.com/" + owner + "/" + repo + "/releases/latest");
            if (resp.code >= 200 && resp.code < 300 && resp.body != null && !resp.body.isEmpty()) {
                JSONObject rel = new JSONObject(resp.body);
                String tag = rel.optString("tag_name", "");
                String relName = rel.optString("name", tag);
                String htmlUrl = rel.optString("html_url", "https://github.com/" + owner + "/" + repo + "/releases/latest");
                String apkUrl = "";
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String n = a.optString("name", "").toLowerCase();
                        String dl = a.optString("browser_download_url", "");
                        if (n.endsWith(".apk") && dl.startsWith("https://")) {
                            apkUrl = dl;
                            if (n.contains("universal")) break;
                        }
                    }
                }
                String latestClean = tag.startsWith("v") || tag.startsWith("V") ? tag.substring(1) : tag;
                boolean hasUpdate = compareVersionStrings(latestClean, BuildConfig.VERSION_NAME) > 0;
                out.put("ok", true);
                out.put("latestTag", tag);
                out.put("latestVersion", latestClean);
                out.put("releaseName", relName);
                out.put("releaseUrl", htmlUrl);
                out.put("apkUrl", apkUrl);
                out.put("hasUpdate", hasUpdate);
                return out.toString();
            }
            out.put("ok", false);
            out.put("error", resp.code == 404 ? "هنوز نسخه‌ای در بخش Releases گیت‌هاب منتشر نشده است" : "امکان بررسی بروزرسانی وجود ندارد");
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "خطا در بررسی نسخه جدید");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    private static int compareVersionStrings(String a, String b) {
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
            if (callback != null) {
                callback.onResult(result);
            }
        });
    }

    public static void publishUserProfile(String userId, String profileJson, Callback callback) {
        publishUserProfile(null, userId, profileJson, callback);
    }

    public static void publishUserProfile(Context context, String userId, String profileJson, Callback callback) {
        final Context appCtx = context != null ? context.getApplicationContext() : null;
        IO_EXECUTOR.execute(() -> {
            String result = publishUserProfileBlocking(appCtx, userId, profileJson);
            if (callback != null) {
                callback.onResult(result);
            }
        });
    }

    /**
     * Runs silently in the background every 20 minutes while a study timer is active,
     * advancing the cached snapshot's live timer totals and publishing them to GitHub.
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
                        boolean registered = profile != null
                                && profile.optBoolean("registered", false)
                                && !profile.optString("displayName", "").trim().isEmpty();
                        boolean runningWork = focus != null
                                && "work".equals(focus.optString("phase", ""))
                                && !focus.optBoolean("isPaused", false);

                        if (registered && runningWork) {
                            keepScheduling = true;
                            String userId = profile.optString("userId", "");
                            SharedPreferences prefs = appCtx.getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
                            String cachedUid = prefs.getString(KEY_LAST_USER_ID, "");
                            String cachedSnapRaw = prefs.getString(KEY_LAST_SNAPSHOT, "");
                            long lastSyncedAt = prefs.getLong(KEY_LAST_SYNCED_AT, 0L);

                            if (!userId.isEmpty() && userId.equals(cachedUid)
                                    && cachedSnapRaw != null && !cachedSnapRaw.isEmpty()) {
                                long now = System.currentTimeMillis();
                                long baseTs = Math.max(lastSyncedAt, focus.optLong("startedAt", 0L));
                                long deltaSec = (baseTs > 0L && now > baseTs) ? Math.round((now - baseTs) / 1000.0) : 0L;

                                if (deltaSec >= 30L && deltaSec <= 86400L) {
                                    JSONObject snap = new JSONObject(cachedSnapRaw);
                                    snap.put("updatedAt", now);
                                    snap.put("studyingNow", true);

                                    JSONObject stats = snap.optJSONObject("stats");
                                    if (stats != null) {
                                        stats.put("totalStudySec", Math.round(stats.optDouble("totalStudySec", 0) + deltaSec));
                                        stats.put("weekStudySec", Math.round(stats.optDouble("weekStudySec", 0) + deltaSec));
                                        stats.put("todayStudySec", Math.round(stats.optDouble("todayStudySec", 0) + deltaSec));
                                    }

                                    JSONObject style = snap.optJSONObject("studyStyle");
                                    if (style != null) {
                                        JSONArray daily7 = style.optJSONArray("daily7");
                                        if (daily7 != null && daily7.length() > 0) {
                                            JSONObject todayItem = daily7.optJSONObject(daily7.length() - 1);
                                            if (todayItem != null) {
                                                todayItem.put("sec", Math.round(todayItem.optDouble("sec", 0) + deltaSec));
                                            }
                                        }

                                        long activeCatId = focus.optLong("catId", 0L);
                                        String catName = resolveCategoryName(root, activeCatId);
                                        JSONArray subjects = style.optJSONArray("subjects");
                                        if (subjects != null && catName != null && !catName.isEmpty()) {
                                            for (int i = 0; i < subjects.length(); i++) {
                                                JSONObject subj = subjects.optJSONObject(i);
                                                if (subj != null && catName.equals(subj.optString("name", ""))) {
                                                    subj.put("sec", Math.round(subj.optDouble("sec", 0) + deltaSec));
                                                    break;
                                                }
                                            }
                                        }
                                    }

                                    publishUserProfileBlocking(appCtx, userId, snap.toString());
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
                if (onFinished != null) {
                    onFinished.run();
                }
            }
        });
    }

    private static String resolveCategoryName(JSONObject dbRoot, long catId) {
        if (catId <= 0L) return "عمومی";
        JSONArray cats = dbRoot.optJSONArray("categories");
        if (cats == null) return "عمومی";
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c != null && c.optLong("id", -1L) == catId) {
                String n = c.optString("name", "").trim();
                return n.isEmpty() ? "عمومی" : n;
            }
        }
        return "عمومی";
    }

    private static void saveLastPublishedSnapshot(Context context, String userId, String normalizedJson, long syncedAt) {
        if (context == null || userId == null || normalizedJson == null) return;
        try {
            SharedPreferences prefs = context.getSharedPreferences(SYNC_CACHE_PREFS, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString(KEY_LAST_USER_ID, userId)
                    .putString(KEY_LAST_SNAPSHOT, normalizedJson)
                    .putLong(KEY_LAST_SYNCED_AT, syncedAt)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    private static String fetchLeaderboardBlocking() {
        JSONObject out = new JSONObject();
        try {
            String owner = safeOwner();
            String repo = safeRepo();
            String branch = safeBranch();
            String dir = safeUsersDir();
            String token = resolveToken();
            long now = System.currentTimeMillis();

            Map<String, JSONObject> merged = new LinkedHashMap<>();
            boolean anySuccess = false;
            String lastErr = "";

            // 1) Fast CDN read of aggregated _index.json (no API rate limit)
            String indexUrl = RAW_HOST + "/" + owner + "/" + repo + "/" + branch + "/" + dir + "/_index.json?t=" + now;
            HttpResp idxResp = httpRequest("GET", indexUrl, null, null);
            if (idxResp.code >= 200 && idxResp.code < 300 && idxResp.body != null && !idxResp.body.isEmpty()) {
                try {
                    JSONObject idxObj = new JSONObject(idxResp.body);
                    JSONArray arr = idxObj.optJSONArray("users");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject u = arr.optJSONObject(i);
                            if (u != null) {
                                String uid = u.optString("userId", "");
                                String name = u.optString("displayName", "");
                                if (SAFE_USER_ID.matcher(uid).matches() && !name.trim().isEmpty()) {
                                    merged.put(uid, u);
                                }
                            }
                        }
                        anySuccess = true;
                    }
                } catch (Exception ignored) {
                }
            } else if (idxResp.error != null) {
                lastErr = idxResp.error;
            }

            // 2) Live directory listing from GitHub Contents API for instant visibility of newly registered users
            String dirApiUrl = API_HOST + "/repos/" + owner + "/" + repo + "/contents/" + dir + "?ref=" + branch;
            HttpResp dirResp = httpRequest("GET", dirApiUrl, token.isEmpty() ? null : token, null);
            if (dirResp.code >= 200 && dirResp.code < 300 && dirResp.body != null && dirResp.body.trim().startsWith("[")) {
                anySuccess = true;
                try {
                    JSONArray entries = new JSONArray(dirResp.body);
                    int fetched = 0;
                    for (int i = 0; i < entries.length() && fetched < MAX_INDIVIDUAL_FETCHES; i++) {
                        JSONObject item = entries.optJSONObject(i);
                        if (item == null) continue;
                        String fileName = item.optString("name", "");
                        if (!SAFE_USER_FILE.matcher(fileName).matches()) continue;

                        String sha = item.optString("sha", "");
                        String uid = fileName.substring(0, fileName.length() - 5);
                        JSONObject existing = merged.get(uid);
                        if (existing != null && !sha.isEmpty() && sha.equals(existing.optString("_sha", ""))) {
                            continue;
                        }

                        String rawFileUrl = RAW_HOST + "/" + owner + "/" + repo + "/" + branch + "/" + dir + "/" + fileName + "?t=" + now;
                        HttpResp uResp = httpRequest("GET", rawFileUrl, null, null);
                        fetched++;
                        if (uResp.code >= 200 && uResp.code < 300 && uResp.body != null) {
                            try {
                                JSONObject uObj = new JSONObject(uResp.body);
                                String uIdInBody = uObj.optString("userId", uid);
                                if (SAFE_USER_ID.matcher(uIdInBody).matches() && !uObj.optString("displayName", "").trim().isEmpty()) {
                                    if (!sha.isEmpty()) uObj.put("_sha", sha);
                                    merged.put(uIdInBody, uObj);
                                }
                            } catch (Exception ignored) {
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
            } else if (dirResp.code == 404) {
                // Repository folder not created yet; treat cleanly as empty list
                anySuccess = true;
            } else if (!anySuccess && dirResp.error != null) {
                lastErr = dirResp.error;
            }

            List<JSONObject> sorted = new ArrayList<>(merged.values());
            Collections.sort(sorted, new Comparator<JSONObject>() {
                @Override
                public int compare(JSONObject a, JSONObject b) {
                    JSONObject sa = a.optJSONObject("stats");
                    JSONObject sb = b.optJSONObject("stats");
                    double ta = sa != null ? sa.optDouble("totalStudySec", 0) : 0;
                    double tb = sb != null ? sb.optDouble("totalStudySec", 0) : 0;
                    int cmp = Double.compare(tb, ta);
                    if (cmp != 0) return cmp;
                    double wa = sa != null ? sa.optDouble("weekStudySec", 0) : 0;
                    double wb = sb != null ? sb.optDouble("weekStudySec", 0) : 0;
                    cmp = Double.compare(wb, wa);
                    if (cmp != 0) return cmp;
                    return Long.compare(b.optLong("updatedAt", 0), a.optLong("updatedAt", 0));
                }
            });

            JSONArray outArr = new JSONArray();
            for (JSONObject u : sorted) {
                outArr.put(u);
            }

            out.put("ok", anySuccess);
            out.put("writeEnabled", isWriteConfigured());
            out.put("updatedAt", now);
            out.put("users", outArr);
            if (!anySuccess) {
                out.put("error", lastErr.isEmpty() ? "اتصال به سرور گیت‌هاب برقرار نشد" : lastErr);
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("writeEnabled", isWriteConfigured());
                out.put("users", new JSONArray());
                out.put("error", "خطا در دریافت لیست کاربران");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    private static String publishUserProfileBlocking(Context context, String userId, String profileJson) {
        JSONObject out = new JSONObject();
        try {
            if (userId == null || !SAFE_USER_ID.matcher(userId).matches()) {
                out.put("ok", false);
                out.put("code", "INVALID_ID");
                out.put("error", "شناسه کاربر نامعتبر است");
                return out.toString();
            }

            String token = resolveToken();
            if (token.isEmpty()) {
                out.put("ok", false);
                out.put("code", "NO_TOKEN");
                out.put("error", "توکن همگام‌سازی گیت‌هاب هنوز در تنظیمات بیلد (Secrets) قرار داده نشده است");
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

            // Validate JSON structure before sending to GitHub
            JSONObject validated = new JSONObject(profileJson);
            validated.put("userId", userId);
            validated.put("updatedAt", System.currentTimeMillis());
            String normalizedJson = validated.toString();
            String base64Content = Base64.encodeToString(
                    normalizedJson.getBytes(StandardCharsets.UTF_8),
                    Base64.NO_WRAP
            );

            String owner = safeOwner();
            String repo = safeRepo();
            String branch = safeBranch();
            String dir = safeUsersDir();
            String fileUrl = API_HOST + "/repos/" + owner + "/" + repo + "/contents/" + dir + "/" + userId + ".json";

            for (int attempt = 0; attempt < 2; attempt++) {
                String existingSha = null;
                HttpResp getResp = httpRequest("GET", fileUrl + "?ref=" + branch, token, null);
                if (getResp.code >= 200 && getResp.code < 300 && getResp.body != null) {
                    try {
                        JSONObject meta = new JSONObject(getResp.body);
                        existingSha = meta.optString("sha", null);
                    } catch (Exception ignored) {
                    }
                } else if (getResp.code == 401 || getResp.code == 403) {
                    out.put("ok", false);
                    out.put("code", "AUTH_ERROR");
                    out.put("error", "توکن گیت‌هاب معتبر نیست یا دسترسی نوشتن ندارد");
                    return out.toString();
                }

                JSONObject putBody = new JSONObject();
                putBody.put("message", "sync(community): update " + userId);
                putBody.put("content", base64Content);
                putBody.put("branch", branch);
                if (existingSha != null && !existingSha.isEmpty()) {
                    putBody.put("sha", existingSha);
                }

                HttpResp putResp = httpRequest("PUT", fileUrl, token, putBody.toString());
                if (putResp.code >= 200 && putResp.code < 300) {
                    long syncedAt = System.currentTimeMillis();
                    saveLastPublishedSnapshot(context, userId, normalizedJson, syncedAt);
                    out.put("ok", true);
                    out.put("userId", userId);
                    out.put("syncedAt", syncedAt);
                    return out.toString();
                }

                // Retry once on 409 conflict (e.g., concurrent update from another device)
                if (putResp.code == 409 && attempt == 0) {
                    continue;
                }

                out.put("ok", false);
                out.put("code", "HTTP_" + putResp.code);
                if (putResp.code == 401 || putResp.code == 403) {
                    out.put("error", "دسترسی نوشتن در مخزن گیت‌هاب رد شد (توکن را بررسی کن)");
                } else if (putResp.code == 404) {
                    out.put("error", "مخزن گیت‌هاب پیدا نشد");
                } else {
                    out.put("error", "خطا در همگام‌سازی آنلاین (کد " + putResp.code + ")");
                }
                return out.toString();
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("code", "EXCEPTION");
                out.put("error", "اتصال اینترنت یا سرور گیت‌هاب برقرار نشد");
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    private static final class HttpResp {
        final int code;
        final String body;
        final String error;

        HttpResp(int code, String body, String error) {
            this.code = code;
            this.body = body;
            this.error = error;
        }
    }

    private static HttpResp httpRequest(String method, String urlString, String bearerToken, String jsonBody) {
        HttpsURLConnection conn = null;
        try {
            if (!urlString.startsWith(API_HOST + "/") && !urlString.startsWith(RAW_HOST + "/")) {
                return new HttpResp(0, null, "آدرس غیرمجاز");
            }
            URL url = new URL(urlString);
            conn = (HttpsURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setUseCaches(false);
            conn.setRequestProperty("User-Agent", "SmartTestSheet-Android/" + BuildConfig.VERSION_NAME);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
            if (bearerToken != null && !bearerToken.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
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
            InputStream stream = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String respBody = readAllUtf8(stream);
            return new HttpResp(status, respBody, null);
        } catch (Exception e) {
            return new HttpResp(0, null, "عدم دسترسی به اینترنت یا سرور گیت‌هاب");
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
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
