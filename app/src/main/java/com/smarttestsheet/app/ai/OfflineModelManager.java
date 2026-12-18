package com.smarttestsheet.app.ai;

import android.content.Context;
import android.os.StatFs;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;

/**
 * Manages the downloadable Qwen3-0.6B (.litertlm) offline AI model inside app-private filesDir:
 *   filesDir/ai_models/qwen3_0_6b/model.litertlm
 *   filesDir/ai_models/qwen3_0_6b/model.litertlm.part
 *   filesDir/ai_models/qwen3_0_6b/status.json
 *   filesDir/ai_models/qwen3_0_6b/litertlm_cache/
 *
 * Security & Reliability:
 *  - Model binary is NEVER bundled inside APK assets.
 *  - Enforces HTTPS + SSRF/private-IP protection on initial URL AND every redirect hop.
 *  - Checks free space via StatFs before downloading or resuming.
 *  - Supports HTTP Range resume, Pause, Cancel, Retry, and Delete with disk reclamation.
 *  - Verifies exact byte length and SHA-256 digest before atomically promoting .part to ready.
 */
public final class OfflineModelManager {
    public static final String MODEL_ID = "qwen3-0.6b-litertlm";
    public static final String MODEL_NAME = "Qwen3-0.6B (LiteRT-LM)";
    public static final String MODEL_URL = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B.litertlm";
    public static final String MODEL_LICENSE = "Apache-2.0";
    public static final long EXPECTED_BYTES = 613722264L;
    public static final String EXPECTED_SHA256 = "c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108";
    public static final long REQUIRED_FREE_HEADROOM_BYTES = 128L * 1024L * 1024L;
    public static final long MIN_TOTAL_RAM_MB = 1500L;
    public static final int MAX_REDIRECT_HOPS = 8;

    private static final long PROGRESS_EMIT_BYTES = 512L * 1024L;
    private static final long PROGRESS_EMIT_MS = 250L;

    public interface StatusListener {
        void onStatusChanged(String statusJson);
    }

    public interface DownloadConnection {
        int getResponseCode() throws IOException;
        String getHeaderField(String name);
        long getContentLengthLong();
        InputStream getInputStream() throws IOException;
        InputStream getErrorStream();
        void disconnect();
    }

    public interface DownloadConnectionFactory {
        DownloadConnection open(String url, long rangeStart) throws IOException;
    }

    public interface StorageSpaceProvider {
        long getAvailableBytes(File directory);
    }

    private final File baseDir;
    private final File modelFile;
    private final File partFile;
    private final File statusFile;
    private final File cacheDir;
    private final String downloadUrl;
    private final long expectedBytes;
    private final String expectedSha256;
    private final long requiredHeadroomBytes;
    private final boolean resolveDns;
    private final DownloadConnectionFactory connectionFactory;
    private final StorageSpaceProvider storageSpaceProvider;
    private final ExecutorService downloadExecutor;
    private final Object stateLock = new Object();

    private final AtomicBoolean pauseRequested = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final AtomicBoolean shutdownRequested = new AtomicBoolean(false);
    private volatile boolean downloadWorkerActive = false;
    private volatile DownloadConnection activeConnection = null;
    private volatile StatusListener statusListener = null;

    private String state = "idle";
    private long downloadedBytes = 0L;
    private long speedBytesPerSec = 0L;
    private boolean verified = false;
    private String backend = "cpu";
    private String errorMessage = "";
    private String errorCode = "";

    public OfflineModelManager(Context context) {
        this(
                new File(context.getFilesDir(), "ai_models/qwen3_0_6b"),
                MODEL_URL,
                EXPECTED_BYTES,
                EXPECTED_SHA256,
                REQUIRED_FREE_HEADROOM_BYTES,
                true,
                new DefaultDownloadConnectionFactory(),
                new DefaultStorageSpaceProvider(),
                Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "SmartAiModelDownload");
                    t.setDaemon(true);
                    return t;
                })
        );
    }

    public OfflineModelManager(
            File baseDir,
            String downloadUrl,
            long expectedBytes,
            String expectedSha256,
            long requiredHeadroomBytes,
            boolean resolveDns,
            DownloadConnectionFactory connectionFactory,
            StorageSpaceProvider storageSpaceProvider,
            ExecutorService downloadExecutor
    ) {
        this.baseDir = baseDir;
        this.modelFile = new File(baseDir, "model.litertlm");
        this.partFile = new File(baseDir, "model.litertlm.part");
        this.statusFile = new File(baseDir, "status.json");
        this.cacheDir = new File(baseDir, "litertlm_cache");
        this.downloadUrl = downloadUrl;
        this.expectedBytes = expectedBytes;
        this.expectedSha256 = expectedSha256.toLowerCase(Locale.ROOT);
        this.requiredHeadroomBytes = requiredHeadroomBytes;
        this.resolveDns = resolveDns;
        this.connectionFactory = connectionFactory != null ? connectionFactory : new DefaultDownloadConnectionFactory();
        this.storageSpaceProvider = storageSpaceProvider != null ? storageSpaceProvider : new DefaultStorageSpaceProvider();
        this.downloadExecutor = downloadExecutor;
        ensureDirectories();
        loadPersistedState();
    }

    public void setStatusListener(StatusListener listener) {
        this.statusListener = listener;
    }

    public File getModelFile() {
        return modelFile;
    }

    public File getCacheDir() {
        return cacheDir;
    }

    public String getBackend() {
        synchronized (stateLock) {
            return backend;
        }
    }

    public boolean isReady() {
        synchronized (stateLock) {
            return "ready".equals(state) && verified && modelFile.exists() && modelFile.isFile() && modelFile.length() == expectedBytes;
        }
    }

    public String getStatusJsonString() {
        return buildStatusJson(null).toString();
    }

    public JSONObject buildStatusJson(OfflineLlmRuntime runtime) {
        JSONObject obj = new JSONObject();
        synchronized (stateLock) {
            reconcileFilesLocked();
            long availBytes = Math.max(0L, storageSpaceProvider.getAvailableBytes(baseDir));
            long remainingNeeded = isReadyLocked()
                    ? 0L
                    : Math.max(0L, expectedBytes - downloadedBytes) + requiredHeadroomBytes;
            boolean hasEnoughSpace = isReadyLocked() || availBytes >= remainingNeeded;
            int pct = expectedBytes > 0
                    ? (int) Math.min(100L, Math.max(0L, (downloadedBytes * 100L) / expectedBytes))
                    : 0;
            if (isReadyLocked()) {
                pct = 100;
            }
            try {
                obj.put("ok", true);
                obj.put("supported", true);
                obj.put("modelId", MODEL_ID);
                obj.put("modelName", MODEL_NAME);
                obj.put("modelLicense", MODEL_LICENSE);
                obj.put("state", state);
                obj.put("expectedBytes", expectedBytes);
                obj.put("downloadedBytes", downloadedBytes);
                obj.put("speedBytesPerSec", "downloading".equals(state) ? speedBytesPerSec : 0L);
                obj.put("progressPct", pct);
                obj.put("downloaded", isReadyLocked());
                obj.put("verified", verified);
                obj.put("backend", backend);
                obj.put("errorMessage", errorMessage);
                obj.put("code", errorCode);
                obj.put("freeSpaceMb", availBytes / (1024L * 1024L));
                obj.put("hasEnoughSpace", hasEnoughSpace);
                if (runtime != null) {
                    JSONObject rt = runtime.getStatusJson();
                    obj.put("loaded", rt.optBoolean("loaded", false));
                    obj.put("activeBackend", rt.optString("activeBackend", ""));
                    obj.put("busy", rt.optBoolean("busy", false));
                    obj.put("abiSupported", rt.optBoolean("abiSupported", true));
                    obj.put("totalRamMb", rt.optLong("totalRamMb", 0L));
                    obj.put("availRamMb", rt.optLong("availRamMb", 0L));
                    obj.put("isLowMemory", rt.optBoolean("isLowMemory", false));
                    obj.put("belowRecommendedRam", rt.optBoolean("belowRecommendedRam", false));
                }
            } catch (Exception ignored) {
            }
        }
        return obj;
    }

    public String startDownload(OfflineLlmRuntime runtime) {
        synchronized (stateLock) {
            if (shutdownRequested.get()) {
                return buildActionResponse(false, "SHUTDOWN", "مدیریت دانلود بسته شده است.", runtime);
            }
            ensureDirectories();
            reconcileFilesLocked();

            if (isReadyLocked()) {
                return buildActionResponse(true, "", "", runtime);
            }
            if (downloadWorkerActive) {
                return buildActionResponse(true, "", "", runtime);
            }

            if (runtime != null) {
                if (!runtime.isAbiSupported()) {
                    state = "error";
                    errorCode = "UNSUPPORTED_ABI";
                    errorMessage = "پردازنده این دستگاه ۶۴ بیتی (arm64-v8a / x86_64) نیست و اجرای مدل آفلاین را پشتیبانی نمی‌کند.";
                    speedBytesPerSec = 0L;
                    persistStateLocked();
                    emitStatus(runtime);
                    return buildActionResponse(false, errorCode, errorMessage, runtime);
                }
                OfflineLlmRuntime.DeviceMemoryStatus mem = runtime.getDeviceMemoryStatus();
                if (mem.getTotalRamMb() > 0L && mem.getTotalRamMb() < MIN_TOTAL_RAM_MB) {
                    state = "error";
                    errorCode = "INSUFFICIENT_RAM";
                    errorMessage = "رم کل این دستگاه (" + mem.getTotalRamMb() + " مگابایت) برای اجرای ایمن مدل آفلاین کافی نیست (حداقل ۱.۵ گیگابایت لازم است).";
                    speedBytesPerSec = 0L;
                    persistStateLocked();
                    emitStatus(runtime);
                    return buildActionResponse(false, errorCode, errorMessage, runtime);
                }
            }

            AiProviderSecurity.UrlCheckResult urlCheck = AiProviderSecurity.validateDownloadUrl(downloadUrl, false);
            if (!urlCheck.ok) {
                state = "error";
                errorCode = urlCheck.code;
                errorMessage = urlCheck.message;
                speedBytesPerSec = 0L;
                persistStateLocked();
                emitStatus(runtime);
                return buildActionResponse(false, urlCheck.code, urlCheck.message, runtime);
            }

            long existingPartBytes = (partFile.exists() && partFile.isFile()) ? partFile.length() : 0L;
            if (existingPartBytes > expectedBytes) {
                deleteQuietly(partFile);
                existingPartBytes = 0L;
            }
            long availBytes = Math.max(0L, storageSpaceProvider.getAvailableBytes(baseDir));
            long remainingNeeded = Math.max(0L, expectedBytes - existingPartBytes) + requiredHeadroomBytes;
            if (availBytes < remainingNeeded) {
                long needMb = Math.max(1L, remainingNeeded / (1024L * 1024L));
                long availMb = availBytes / (1024L * 1024L);
                state = "error";
                errorCode = "INSUFFICIENT_STORAGE";
                errorMessage = "فضای ذخیره‌سازی کافی نیست (نیاز: " + needMb + " مگابایت، آزاد: " + availMb + " مگابایت).";
                downloadedBytes = existingPartBytes;
                speedBytesPerSec = 0L;
                persistStateLocked();
                emitStatus(runtime);
                return buildActionResponse(false, errorCode, errorMessage, runtime);
            }

            pauseRequested.set(false);
            cancelRequested.set(false);
            downloadWorkerActive = true;
            state = "downloading";
            downloadedBytes = existingPartBytes;
            speedBytesPerSec = 0L;
            errorCode = "";
            errorMessage = "";
            verified = false;
            persistStateLocked();
        }

        emitStatus(runtime);
        downloadExecutor.execute(() -> runDownloadLoop(runtime));
        return buildActionResponse(true, "", "", runtime);
    }

    public String pauseDownload(OfflineLlmRuntime runtime) {
        synchronized (stateLock) {
            if ("downloading".equals(state) || downloadWorkerActive) {
                pauseRequested.set(true);
                closeActiveConnection();
                state = "paused";
                speedBytesPerSec = 0L;
                if (partFile.exists()) {
                    downloadedBytes = partFile.length();
                }
                errorCode = "";
                errorMessage = "";
                persistStateLocked();
            }
        }
        emitStatus(runtime);
        return buildActionResponse(true, "", "", runtime);
    }

    public String cancelDownload(OfflineLlmRuntime runtime) {
        synchronized (stateLock) {
            cancelRequested.set(true);
            pauseRequested.set(false);
            closeActiveConnection();
            deleteQuietly(partFile);
            speedBytesPerSec = 0L;
            if (!isReadyLocked()) {
                deleteQuietly(modelFile);
                state = "idle";
                downloadedBytes = 0L;
                verified = false;
                errorCode = "";
                errorMessage = "";
            }
            persistStateLocked();
        }
        emitStatus(runtime);
        return buildActionResponse(true, "", "", runtime);
    }

    public String deleteModel(OfflineLlmRuntime runtime) {
        synchronized (stateLock) {
            cancelRequested.set(true);
            pauseRequested.set(false);
            closeActiveConnection();
            speedBytesPerSec = 0L;
        }
        if (runtime != null) {
            runtime.unloadEngineBlocking(2500L);
        }
        synchronized (stateLock) {
            deleteQuietly(partFile);
            deleteQuietly(modelFile);
            deleteRecursiveQuietly(cacheDir);
            ensureDirectories();
            state = "idle";
            downloadedBytes = 0L;
            speedBytesPerSec = 0L;
            verified = false;
            errorCode = "";
            errorMessage = "";
            persistStateLocked();
        }
        emitStatus(runtime);
        return buildActionResponse(true, "", "", runtime);
    }

    public String setBackend(String rawBackend, OfflineLlmRuntime runtime) {
        String normalized = "gpu".equalsIgnoreCase(rawBackend != null ? rawBackend.trim() : "") ? "gpu" : "cpu";
        synchronized (stateLock) {
            this.backend = normalized;
            persistStateLocked();
        }
        emitStatus(runtime);
        return buildActionResponse(true, "", "", runtime);
    }

    public void shutdown() {
        shutdownRequested.set(true);
        cancelRequested.set(true);
        closeActiveConnection();
        try {
            downloadExecutor.shutdownNow();
        } catch (Exception ignored) {
        }
    }

    private void runDownloadLoop(OfflineLlmRuntime runtime) {
        DownloadConnection conn = null;
        try {
            long resumeFrom = 0L;
            synchronized (stateLock) {
                resumeFrom = (partFile.exists() && partFile.isFile()) ? partFile.length() : 0L;
                if (resumeFrom > expectedBytes) {
                    deleteQuietly(partFile);
                    resumeFrom = 0L;
                }
            }

            // If a prior interrupted run already finished writing exact expectedBytes to .part, verify directly.
            if (resumeFrom < expectedBytes) {
                RedirectResult redirected = openWithVerifiedRedirects(downloadUrl, resumeFrom);
                conn = redirected.connection;
                activeConnection = conn;
                long actualStartOffset = redirected.effectiveOffset;

                if (pauseRequested.get() || cancelRequested.get() || shutdownRequested.get()) {
                    return;
                }

                streamToPartFile(conn, actualStartOffset, runtime);
            }

            if (pauseRequested.get() || cancelRequested.get() || shutdownRequested.get()) {
                return;
            }

            verifyAndPromotePartFile(runtime);
        } catch (PauseStopException paused) {
            synchronized (stateLock) {
                if (!cancelRequested.get()) {
                    state = "paused";
                    downloadedBytes = partFile.exists() ? partFile.length() : downloadedBytes;
                    errorCode = "";
                    errorMessage = "";
                    persistStateLocked();
                }
            }
            emitStatus(runtime);
        } catch (CancelStopException cancelled) {
            synchronized (stateLock) {
                deleteQuietly(partFile);
                state = "idle";
                downloadedBytes = 0L;
                verified = false;
                errorCode = "";
                errorMessage = "";
                persistStateLocked();
            }
            emitStatus(runtime);
        } catch (DownloadFailureException dfe) {
            synchronized (stateLock) {
                state = "error";
                errorCode = dfe.code;
                errorMessage = dfe.getMessage();
                downloadedBytes = partFile.exists() ? partFile.length() : 0L;
                verified = false;
                persistStateLocked();
            }
            emitStatus(runtime);
        } catch (Exception e) {
            if (pauseRequested.get()) {
                synchronized (stateLock) {
                    state = "paused";
                    downloadedBytes = partFile.exists() ? partFile.length() : downloadedBytes;
                    persistStateLocked();
                }
                emitStatus(runtime);
            } else if (cancelRequested.get()) {
                synchronized (stateLock) {
                    deleteQuietly(partFile);
                    state = "idle";
                    downloadedBytes = 0L;
                    verified = false;
                    persistStateLocked();
                }
                emitStatus(runtime);
            } else {
                synchronized (stateLock) {
                    state = "error";
                    errorCode = "DOWNLOAD_FAILED";
                    String detail = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    errorMessage = "خطا در دانلود مدل آفلاین: " + detail;
                    downloadedBytes = partFile.exists() ? partFile.length() : 0L;
                    verified = false;
                    persistStateLocked();
                }
                emitStatus(runtime);
            }
        } finally {
            closeQuietly(conn);
            activeConnection = null;
            synchronized (stateLock) {
                downloadWorkerActive = false;
            }
        }
    }

    private RedirectResult openWithVerifiedRedirects(String initialUrl, long rangeStart)
            throws IOException, DownloadFailureException {
        String currentUrl = initialUrl;
        long currentOffset = rangeStart;
        for (int hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
            if (pauseRequested.get()) throw new PauseStopException();
            if (cancelRequested.get() || shutdownRequested.get()) throw new CancelStopException();

            AiProviderSecurity.UrlCheckResult check = AiProviderSecurity.validateDownloadUrl(currentUrl, resolveDns);
            if (!check.ok) {
                throw new DownloadFailureException(check.code, check.message);
            }

            DownloadConnection conn = connectionFactory.open(currentUrl, currentOffset);
            int status = conn.getResponseCode();

            if (status == HttpURLConnection.HTTP_MOVED_TEMP
                    || status == HttpURLConnection.HTTP_MOVED_PERM
                    || status == 307
                    || status == 308
                    || status == HttpURLConnection.HTTP_SEE_OTHER) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new DownloadFailureException("REDIRECT_ERROR", "مسیر ریدایرکت سرور دانلود خالی است.");
                }
                URL resolved = new URL(new URL(currentUrl), location.trim());
                currentUrl = resolved.toString();
                continue;
            }

            if (status == 416 && currentOffset > 0) {
                conn.disconnect();
                deleteQuietly(partFile);
                currentOffset = 0L;
                conn = connectionFactory.open(currentUrl, 0L);
                status = conn.getResponseCode();
            }

            if (status == HttpURLConnection.HTTP_OK) {
                if (currentOffset > 0) {
                    // Server ignored Range header and sent full entity from byte 0
                    deleteQuietly(partFile);
                    currentOffset = 0L;
                }
                return new RedirectResult(conn, 0L);
            }

            if (status == HttpURLConnection.HTTP_PARTIAL) {
                return new RedirectResult(conn, currentOffset);
            }

            conn.disconnect();
            throw new DownloadFailureException("HTTP_" + status, "سرور دانلود کد خطای " + status + " برگرداند.");
        }
        throw new DownloadFailureException("TOO_MANY_REDIRECTS", "تعداد تغییر مسیرهای دانلود بیش از حد مجاز است.");
    }

    private void streamToPartFile(DownloadConnection conn, long startOffset, OfflineLlmRuntime runtime)
            throws IOException, DownloadFailureException {
        ensureDirectories();
        long writtenTotal = startOffset;
        if (startOffset == 0L && partFile.exists()) {
            deleteQuietly(partFile);
        }

        byte[] buffer = new byte[64 * 1024];
        long lastEmitBytes = writtenTotal;
        long lastEmitTime = System.currentTimeMillis();
        long streamStartTime = lastEmitTime;
        long streamStartBytes = writtenTotal;

        try (InputStream rawIn = conn.getInputStream();
             BufferedInputStream in = new BufferedInputStream(rawIn, buffer.length);
             RandomAccessFile raf = new RandomAccessFile(partFile, "rw")) {

            raf.seek(startOffset);
            raf.setLength(startOffset);

            int read;
            while ((read = in.read(buffer)) != -1) {
                if (cancelRequested.get() || shutdownRequested.get()) {
                    throw new CancelStopException();
                }
                if (pauseRequested.get()) {
                    throw new PauseStopException();
                }
                if (writtenTotal + read > expectedBytes) {
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "SIZE_MISMATCH",
                            "حجم فایل دریافتی بیشتر از مقدار مورد انتظار است."
                    );
                }
                raf.write(buffer, 0, read);
                writtenTotal += read;

                long now = System.currentTimeMillis();
                long dt = now - lastEmitTime;
                if (writtenTotal - lastEmitBytes >= PROGRESS_EMIT_BYTES || dt >= PROGRESS_EMIT_MS) {
                    long windowBytes = writtenTotal - lastEmitBytes;
                    long totalDt = Math.max(1L, now - streamStartTime);
                    long instSpeed = dt >= 20L
                            ? (windowBytes * 1000L) / dt
                            : ((writtenTotal - streamStartBytes) * 1000L) / totalDt;
                    synchronized (stateLock) {
                        downloadedBytes = writtenTotal;
                        speedBytesPerSec = Math.max(0L, instSpeed);
                        state = "downloading";
                        persistStateLocked();
                    }
                    lastEmitBytes = writtenTotal;
                    lastEmitTime = now;
                    emitStatus(runtime);
                }
            }
            raf.getFD().sync();
        }

        synchronized (stateLock) {
            downloadedBytes = writtenTotal;
            speedBytesPerSec = 0L;
            persistStateLocked();
        }
    }

    private void verifyAndPromotePartFile(OfflineLlmRuntime runtime) throws DownloadFailureException {
        synchronized (stateLock) {
            state = "verifying";
            speedBytesPerSec = 0L;
            downloadedBytes = partFile.exists() ? partFile.length() : 0L;
            persistStateLocked();
        }
        emitStatus(runtime);

        if (!partFile.exists() || partFile.length() != expectedBytes) {
            long actual = partFile.exists() ? partFile.length() : 0L;
            throw new DownloadFailureException(
                    "SIZE_MISMATCH",
                    "اندازه فایل مدل ناقص است (" + actual + " از " + expectedBytes + " بایت)."
            );
        }

        String digestHex;
        try {
            digestHex = computeSha256(partFile);
        } catch (IOException e) {
            throw new DownloadFailureException("VERIFY_READ_ERROR", "خطا در خواندن فایل مدل هنگام بررسی یکپارچگی.");
        }

        if (!expectedSha256.equalsIgnoreCase(digestHex)) {
            deleteQuietly(partFile);
            throw new DownloadFailureException(
                    "CHECKSUM_MISMATCH",
                    "کد امنیتی SHA-256 فایل دانلودشده مطابقت ندارد و فایل خراب حذف شد."
            );
        }

        synchronized (stateLock) {
            if (modelFile.exists()) {
                deleteQuietly(modelFile);
            }
            if (!partFile.renameTo(modelFile)) {
                throw new DownloadFailureException("PROMOTE_FAILED", "ذخیره نهایی فایل مدل در حافظه داخلی ناموفق بود.");
            }
            state = "ready";
            downloadedBytes = expectedBytes;
            verified = true;
            errorCode = "";
            errorMessage = "";
            persistStateLocked();
        }
        emitStatus(runtime);
    }

    static String computeSha256(File file) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            try (InputStream is = new FileInputStream(file)) {
                int n;
                while ((n = is.read(buf)) != -1) {
                    digest.update(buf, 0, n);
                }
            }
            byte[] hash = digest.digest();
            StringBuilder sb = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
            }
            return sb.toString();
        } catch (IOException ioe) {
            throw ioe;
        } catch (Exception e) {
            throw new IOException("SHA-256 unavailable", e);
        }
    }

    private void ensureDirectories() {
        if (!baseDir.exists()) {
            baseDir.mkdirs();
        }
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }
    }

    private boolean isReadyLocked() {
        return "ready".equals(state) && verified && modelFile.exists() && modelFile.isFile() && modelFile.length() == expectedBytes;
    }

    private void reconcileFilesLocked() {
        if ("ready".equals(state) && verified) {
            if (!modelFile.exists() || modelFile.length() != expectedBytes) {
                verified = false;
                state = (partFile.exists() && partFile.length() > 0) ? "paused" : "idle";
                downloadedBytes = partFile.exists() ? partFile.length() : 0L;
                persistStateLocked();
            } else {
                downloadedBytes = expectedBytes;
            }
        } else if (!downloadWorkerActive) {
            if ("downloading".equals(state) || "verifying".equals(state)) {
                // Process died mid-download: expose resumable paused state cleanly
                if (partFile.exists() && partFile.length() > 0) {
                    state = "paused";
                    downloadedBytes = partFile.length();
                } else {
                    state = "idle";
                    downloadedBytes = 0L;
                }
                persistStateLocked();
            } else if ("paused".equals(state)) {
                downloadedBytes = (partFile.exists() && partFile.isFile()) ? partFile.length() : 0L;
                if (downloadedBytes == 0L) {
                    state = "idle";
                    persistStateLocked();
                }
            }
        }
    }

    private void loadPersistedState() {
        synchronized (stateLock) {
            if (!statusFile.exists() || !statusFile.isFile()) {
                reconcileFilesLocked();
                return;
            }
            try (FileInputStream fis = new FileInputStream(statusFile)) {
                byte[] bytes = new byte[(int) Math.min(32768L, statusFile.length())];
                int n = fis.read(bytes);
                if (n > 0) {
                    JSONObject obj = new JSONObject(new String(bytes, 0, n, StandardCharsets.UTF_8));
                    state = obj.optString("state", "idle");
                    downloadedBytes = obj.optLong("downloadedBytes", 0L);
                    verified = obj.optBoolean("verified", false);
                    String b = obj.optString("backend", "cpu");
                    backend = "gpu".equalsIgnoreCase(b) ? "gpu" : "cpu";
                    errorMessage = obj.optString("errorMessage", "");
                    errorCode = obj.optString("code", "");
                }
            } catch (Exception ignored) {
                state = "idle";
                downloadedBytes = 0L;
                verified = false;
            }
            reconcileFilesLocked();
        }
    }

    private void persistStateLocked() {
        try {
            ensureDirectories();
            JSONObject obj = new JSONObject();
            obj.put("state", state);
            obj.put("downloadedBytes", downloadedBytes);
            obj.put("verified", verified);
            obj.put("backend", backend);
            obj.put("errorMessage", errorMessage);
            obj.put("code", errorCode);
            File tmp = new File(baseDir, "status.json.tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(obj.toString().getBytes(StandardCharsets.UTF_8));
                fos.getFD().sync();
            }
            if (statusFile.exists()) {
                deleteQuietly(statusFile);
            }
            tmp.renameTo(statusFile);
        } catch (Exception ignored) {
        }
    }

    private String buildActionResponse(boolean ok, String code, String error, OfflineLlmRuntime runtime) {
        JSONObject obj = buildStatusJson(runtime);
        try {
            obj.put("ok", ok);
            if (!ok) {
                obj.put("code", code != null ? code : "ERROR");
                obj.put("error", error != null ? error : "");
            }
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    private void emitStatus(OfflineLlmRuntime runtime) {
        StatusListener listener = this.statusListener;
        if (listener != null) {
            try {
                listener.onStatusChanged(buildStatusJson(runtime).toString());
            } catch (Exception ignored) {
            }
        }
    }

    private void closeActiveConnection() {
        DownloadConnection conn = this.activeConnection;
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    private static void closeQuietly(DownloadConnection conn) {
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            try {
                file.delete();
            } catch (Exception ignored) {
            }
        }
    }

    private static void deleteRecursiveQuietly(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) {
                    deleteRecursiveQuietly(child);
                } else {
                    deleteQuietly(child);
                }
            }
        }
        deleteQuietly(dir);
    }

    private static final class RedirectResult {
        final DownloadConnection connection;
        final long effectiveOffset;

        RedirectResult(DownloadConnection connection, long effectiveOffset) {
            this.connection = connection;
            this.effectiveOffset = effectiveOffset;
        }
    }

    private static final class PauseStopException extends RuntimeException {}

    private static final class CancelStopException extends RuntimeException {}

    private static final class DownloadFailureException extends Exception {
        final String code;

        DownloadFailureException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    public static final class DefaultDownloadConnectionFactory implements DownloadConnectionFactory {
        @Override
        public DownloadConnection open(String urlStr, long rangeStart) throws IOException {
            URL url = new URL(urlStr);
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20_000);
            conn.setReadTimeout(30_000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "PAGSmartSheet-OfflineAI/5.3");
            if (rangeStart > 0) {
                conn.setRequestProperty("Range", "bytes=" + rangeStart + "-");
            }
            conn.connect();
            return new DownloadConnection() {
                @Override
                public int getResponseCode() throws IOException {
                    return conn.getResponseCode();
                }

                @Override
                public String getHeaderField(String name) {
                    return conn.getHeaderField(name);
                }

                @Override
                public long getContentLengthLong() {
                    return conn.getContentLengthLong();
                }

                @Override
                public InputStream getInputStream() throws IOException {
                    return conn.getInputStream();
                }

                @Override
                public InputStream getErrorStream() {
                    return conn.getErrorStream();
                }

                @Override
                public void disconnect() {
                    conn.disconnect();
                }
            };
        }
    }

    public static final class DefaultStorageSpaceProvider implements StorageSpaceProvider {
        @Override
        public long getAvailableBytes(File directory) {
            try {
                File target = directory;
                while (target != null && !target.exists()) {
                    target = target.getParentFile();
                }
                if (target == null) return 0L;
                StatFs stat = new StatFs(target.getAbsolutePath());
                return stat.getAvailableBytes();
            } catch (Exception e) {
                return 0L;
            }
        }
    }
}
