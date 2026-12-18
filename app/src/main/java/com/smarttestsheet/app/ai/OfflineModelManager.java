package com.smarttestsheet.app.ai;

import android.content.Context;
import android.os.StatFs;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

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
    private static final Pattern CONTENT_RANGE_206_PATTERN =
            Pattern.compile("(?i)^bytes ([0-9]+)-([0-9]+)/([0-9]+)$");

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

        default List<String> getHeaderFields(String name) {
            String single = getHeaderField(name);
            return single != null ? Collections.singletonList(single) : Collections.emptyList();
        }

        default InetAddress getConnectedAddress() {
            return null;
        }
    }

    public interface DownloadConnectionFactory {
        DownloadConnection open(String url, long rangeStart) throws IOException;
    }

    public interface PinnedDownloadConnectionFactory extends DownloadConnectionFactory {
        DownloadConnection openPinned(String url, InetAddress pinnedAddress, long rangeStart) throws IOException;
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
    private final AiProviderSecurity.DnsResolver dnsResolver;
    private final boolean bypassPublicIpCheckForLoopbackTest;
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
        this(
                baseDir,
                downloadUrl,
                expectedBytes,
                expectedSha256,
                requiredHeadroomBytes,
                resolveDns,
                connectionFactory,
                storageSpaceProvider,
                downloadExecutor,
                InetAddress::getAllByName,
                false
        );
    }

    OfflineModelManager(
            File baseDir,
            String downloadUrl,
            long expectedBytes,
            String expectedSha256,
            long requiredHeadroomBytes,
            boolean resolveDns,
            DownloadConnectionFactory connectionFactory,
            StorageSpaceProvider storageSpaceProvider,
            ExecutorService downloadExecutor,
            AiProviderSecurity.DnsResolver dnsResolver,
            boolean bypassPublicIpCheckForLoopbackTest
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
        this.dnsResolver = dnsResolver != null ? dnsResolver : InetAddress::getAllByName;
        this.bypassPublicIpCheckForLoopbackTest = bypassPublicIpCheckForLoopbackTest;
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
        boolean retried416 = false;
        int redirectCount = 0;

        while (true) {
            if (pauseRequested.get()) throw new PauseStopException();
            if (cancelRequested.get() || shutdownRequested.get()) throw new CancelStopException();

            AiProviderSecurity.UrlCheckResult check = AiProviderSecurity.validateDownloadUrl(currentUrl, false);
            if (!check.ok) {
                throw new DownloadFailureException(check.code, check.message);
            }

            DownloadConnection conn;
            if (resolveDns) {
                InetAddress pinnedIp;
                try {
                    pinnedIp = resolveVerifiedTargetAddress(check.host);
                } catch (SecurityException se) {
                    throw new DownloadFailureException(
                            "PRIVATE_HOST_BLOCKED",
                            "آدرس دانلود به IP خصوصی یا مسدودشده ارجاع می‌دهد."
                    );
                } catch (Exception e) {
                    throw new DownloadFailureException(
                            "NETWORK_UNAVAILABLE",
                            "امکان برقراری ارتباط با سرور دانلود وجود ندارد."
                    );
                }

                if (connectionFactory instanceof PinnedDownloadConnectionFactory) {
                    conn = ((PinnedDownloadConnectionFactory) connectionFactory)
                            .openPinned(check.normalizedUrl, pinnedIp, currentOffset);
                } else {
                    conn = connectionFactory.open(check.normalizedUrl, currentOffset);
                }
            } else {
                conn = connectionFactory.open(check.normalizedUrl, currentOffset);
            }

            if (pauseRequested.get()) {
                closeQuietly(conn);
                throw new PauseStopException();
            }
            if (cancelRequested.get() || shutdownRequested.get()) {
                closeQuietly(conn);
                throw new CancelStopException();
            }

            activeConnection = conn;
            int status;
            try {
                status = conn.getResponseCode();
            } catch (IOException | RuntimeException e) {
                closeQuietly(conn);
                activeConnection = null;
                throw e;
            }

            if (status == HttpURLConnection.HTTP_MOVED_TEMP
                    || status == HttpURLConnection.HTTP_MOVED_PERM
                    || status == 307
                    || status == 308
                    || status == HttpURLConnection.HTTP_SEE_OTHER) {
                List<String> locations = conn.getHeaderFields("Location");
                closeQuietly(conn);
                activeConnection = null;
                if (locations == null || locations.size() != 1 || locations.get(0) == null || locations.get(0).trim().isEmpty()) {
                    throw new DownloadFailureException("REDIRECT_ERROR", "مسیر ریدایرکت سرور دانلود نامعتبر یا تکراری است.");
                }
                if (redirectCount >= MAX_REDIRECT_HOPS) {
                    throw new DownloadFailureException("TOO_MANY_REDIRECTS", "تعداد تغییر مسیرهای دانلود بیش از حد مجاز است.");
                }
                redirectCount++;
                URL resolved = new URL(new URL(currentUrl), locations.get(0).trim());
                currentUrl = resolved.toString();
                continue;
            }

            if (status == 416 && currentOffset > 0L && !retried416) {
                closeQuietly(conn);
                activeConnection = null;
                deleteQuietly(partFile);
                currentOffset = 0L;
                retried416 = true;
                // Re-enter the verified loop so retries re-run URL validation, DNS resolution/pinning, and redirects.
                continue;
            }

            if (status == HttpURLConnection.HTTP_OK) {
                List<String> unexpectedRanges = conn.getHeaderFields("Content-Range");
                if (unexpectedRanges != null && !unexpectedRanges.isEmpty()) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "RANGE_MISMATCH",
                            "پاسخ 200 نباید دارای هدر Content-Range باشد."
                    );
                }
                long contentLen = conn.getContentLengthLong();
                if (contentLen >= 0L && contentLen != expectedBytes) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "SIZE_MISMATCH",
                            "حجم اعلام‌شده توسط سرور با اندازه مدل مطابقت ندارد."
                    );
                }
                if (currentOffset > 0L) {
                    // Server ignored Range header and sent full entity from byte 0
                    deleteQuietly(partFile);
                }
                return new RedirectResult(conn, 0L);
            }

            if (status == HttpURLConnection.HTTP_PARTIAL) {
                if (currentOffset <= 0L || currentOffset >= expectedBytes) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "RANGE_MISMATCH",
                            "سرور بدون درخواست معتبر ادامه دانلود پاسخ جزئی برگرداند."
                    );
                }
                List<String> contentRanges = conn.getHeaderFields("Content-Range");
                if (contentRanges == null || contentRanges.size() != 1) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "RANGE_MISMATCH",
                            "هدر Content-Range در پاسخ 206 وجود ندارد یا تکراری است."
                    );
                }
                if (!isValidContentRange(contentRanges.get(0), currentOffset, expectedBytes)) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "RANGE_MISMATCH",
                            "بازه پاسخ سرور (Content-Range) با فایل نیمه‌تمام مطابقت ندارد."
                    );
                }
                long expectedRemaining = expectedBytes - currentOffset;
                long contentLen = conn.getContentLengthLong();
                if (contentLen >= 0L && contentLen != expectedRemaining) {
                    closeQuietly(conn);
                    activeConnection = null;
                    deleteQuietly(partFile);
                    throw new DownloadFailureException(
                            "SIZE_MISMATCH",
                            "حجم ادامه فایل با اندازه کل مدل مطابقت ندارد."
                    );
                }
                return new RedirectResult(conn, currentOffset);
            }

            closeQuietly(conn);
            activeConnection = null;
            throw new DownloadFailureException("HTTP_" + status, "سرور دانلود کد خطای " + status + " برگرداند.");
        }
    }

    private InetAddress resolveVerifiedTargetAddress(String host) throws Exception {
        if (!bypassPublicIpCheckForLoopbackTest) {
            return AiProviderSecurity.resolveAndVerifyPublicAddresses(host, dnsResolver)[0];
        }
        String cleanHost = AiProviderSecurity.normalizeHost(host);
        if (AiProviderSecurity.isBlockedHostLiteral(cleanHost)) {
            throw new SecurityException("PRIVATE_HOST_BLOCKED");
        }
        InetAddress[] addrs = dnsResolver.resolve(cleanHost);
        if (addrs == null || addrs.length == 0) {
            throw new java.net.UnknownHostException("Endpoint host could not be resolved");
        }
        for (InetAddress addr : addrs) {
            if (AiProviderSecurity.isBlockedAddress(addr) && !addr.isLoopbackAddress()) {
                throw new SecurityException("PRIVATE_HOST_BLOCKED");
            }
        }
        return addrs[0];
    }

    static boolean isValidContentRange(String header, long expectedStart, long expectedTotal) {
        if (header == null || expectedStart < 0L || expectedTotal <= 0L || expectedStart >= expectedTotal) {
            return false;
        }
        Matcher m = CONTENT_RANGE_206_PATTERN.matcher(header.trim());
        if (!m.matches()) {
            return false;
        }
        try {
            long start = Long.parseLong(m.group(1));
            long end = Long.parseLong(m.group(2));
            long total = Long.parseLong(m.group(3));
            if (total != expectedTotal) {
                return false;
            }
            if (start != expectedStart || end < start || end != expectedTotal - 1L) {
                return false;
            }
            long rangeLength = Math.addExact(end - start, 1L);
            return rangeLength == (expectedTotal - expectedStart);
        } catch (NumberFormatException | ArithmeticException e) {
            return false;
        }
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
                if (read > expectedBytes - writtenTotal) {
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

    /**
     * Production HTTPS/1.1 download connection factory with genuine socket-level DNS pinning:
     *  - Connects a raw TCP Socket directly to the already-verified InetSocketAddress(pinnedAddress, port),
     *    completely eliminating HttpsURLConnection's second internal DNS lookup and TOCTOU rebinding window.
     *  - Preserves TLS SNI (SNIHostName), HTTPS endpoint identification, system trust validation,
     *    and strict HostnameVerifier checks against the original HTTPS URL host.
     */
    public static final class DefaultDownloadConnectionFactory implements PinnedDownloadConnectionFactory {
        private static final int CONNECT_TIMEOUT_MS = 20_000;
        private static final int READ_TIMEOUT_MS = 30_000;
        private static final int MAX_HEADER_COUNT = 256;
        private static final int MAX_HEADER_BYTES = 64 * 1024;

        private final SSLSocketFactory sslSocketFactory;
        private final HostnameVerifier hostnameVerifier;
        private final boolean allowLoopbackForTest;

        public DefaultDownloadConnectionFactory() {
            this(
                    (SSLSocketFactory) SSLSocketFactory.getDefault(),
                    HttpsURLConnection.getDefaultHostnameVerifier(),
                    false
            );
        }

        DefaultDownloadConnectionFactory(
                SSLSocketFactory sslSocketFactory,
                HostnameVerifier hostnameVerifier,
                boolean allowLoopbackForTest
        ) {
            this.sslSocketFactory = sslSocketFactory != null
                    ? sslSocketFactory
                    : (SSLSocketFactory) SSLSocketFactory.getDefault();
            this.hostnameVerifier = hostnameVerifier != null
                    ? hostnameVerifier
                    : HttpsURLConnection.getDefaultHostnameVerifier();
            this.allowLoopbackForTest = allowLoopbackForTest;
        }

        @Override
        public DownloadConnection open(String urlStr, long rangeStart) throws IOException {
            AiProviderSecurity.UrlCheckResult check = AiProviderSecurity.validateDownloadUrl(urlStr, false);
            if (!check.ok) {
                throw new IOException(check.code + ": " + check.message);
            }
            InetAddress pinned;
            try {
                pinned = AiProviderSecurity.resolveAndVerifyPublicAddresses(check.host, null)[0];
            } catch (IOException ioe) {
                throw ioe;
            } catch (Exception e) {
                throw new IOException("DNS verification failed for " + check.host, e);
            }
            return openPinned(check.normalizedUrl, pinned, rangeStart);
        }

        @Override
        public DownloadConnection openPinned(String urlStr, InetAddress pinnedAddress, long rangeStart) throws IOException {
            if (pinnedAddress == null) {
                throw new IllegalArgumentException("Pinned IP address is required");
            }
            URI uri;
            try {
                uri = new URI(urlStr);
            } catch (Exception e) {
                throw new IOException("Malformed download URL", e);
            }
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
            if (!"https".equals(scheme)) {
                throw new SecurityException("HTTPS_REQUIRED");
            }
            String host = AiProviderSecurity.normalizeHost(uri.getHost());
            if (host.isEmpty() || hasControlOrWhitespace(host)) {
                throw new IOException("Invalid download host");
            }
            if (AiProviderSecurity.isBlockedHostLiteral(host)) {
                throw new SecurityException("PRIVATE_HOST_BLOCKED");
            }
            if (AiProviderSecurity.isBlockedAddress(pinnedAddress)
                    && !(allowLoopbackForTest && pinnedAddress.isLoopbackAddress())) {
                throw new SecurityException("PRIVATE_HOST_BLOCKED");
            }

            int port = uri.getPort() != -1 ? uri.getPort() : 443;
            if (port < 1 || port > 65535) {
                throw new IOException("Invalid download port");
            }

            String rawPath = uri.getRawPath();
            if (rawPath == null || rawPath.isEmpty()) {
                rawPath = "/";
            }
            String rawQuery = uri.getRawQuery();
            String requestTarget = (rawQuery != null && !rawQuery.isEmpty()) ? (rawPath + "?" + rawQuery) : rawPath;
            if (hasControlOrWhitespace(requestTarget)) {
                throw new IOException("Invalid download request target");
            }

            String hostFormatted = host.contains(":") ? ("[" + host + "]") : host;
            String hostHeader = (port == 443) ? hostFormatted : (hostFormatted + ":" + port);

            Socket rawSocket = new Socket();
            SSLSocket sslSocket = null;
            try {
                // Connect raw TCP socket directly to the verified IP (never triggers hostname DNS lookup)
                rawSocket.connect(new InetSocketAddress(pinnedAddress, port), CONNECT_TIMEOUT_MS);
                rawSocket.setSoTimeout(READ_TIMEOUT_MS);

                Socket wrapped = sslSocketFactory.createSocket(rawSocket, host, port, true);
                if (!(wrapped instanceof SSLSocket)) {
                    closeSocketQuietly(wrapped);
                    throw new IOException("SSLSocketFactory did not return an SSLSocket");
                }
                sslSocket = (SSLSocket) wrapped;
                sslSocket.setUseClientMode(true);
                sslSocket.setSoTimeout(READ_TIMEOUT_MS);

                SSLParameters sslParams = sslSocket.getSSLParameters();
                if (!isIpLiteral(host)) {
                    sslParams.setServerNames(Collections.singletonList(new SNIHostName(host)));
                }
                sslParams.setEndpointIdentificationAlgorithm("HTTPS");
                sslSocket.setSSLParameters(sslParams);

                sslSocket.startHandshake();

                if (!hostnameVerifier.verify(host, sslSocket.getSession())) {
                    throw new SSLPeerUnverifiedException("Hostname verification failed for " + host);
                }

                SocketAddress remoteAddr = sslSocket.getRemoteSocketAddress();
                InetAddress actualIp = (remoteAddr instanceof InetSocketAddress)
                        ? ((InetSocketAddress) remoteAddr).getAddress()
                        : null;
                if (actualIp == null || !pinnedAddress.equals(actualIp)) {
                    throw new SecurityException("Connected socket IP mismatch");
                }

                OutputStream out = sslSocket.getOutputStream();
                StringBuilder req = new StringBuilder(512);
                req.append("GET ").append(requestTarget).append(" HTTP/1.1\r\n");
                req.append("Host: ").append(hostHeader).append("\r\n");
                req.append("User-Agent: PAGSmartSheet-OfflineAI/5.3\r\n");
                req.append("Accept: application/octet-stream, */*\r\n");
                req.append("Accept-Encoding: identity\r\n");
                req.append("Connection: close\r\n");
                if (rangeStart > 0L) {
                    req.append("Range: bytes=").append(rangeStart).append("-\r\n");
                }
                req.append("\r\n");
                out.write(req.toString().getBytes(StandardCharsets.ISO_8859_1));
                out.flush();

                BufferedInputStream bufferedIn = new BufferedInputStream(sslSocket.getInputStream(), 16 * 1024);
                ParsedHttpResponse parsed = parseHttpResponse(bufferedIn);
                return new PinnedHttpDownloadConnection(sslSocket, rawSocket, actualIp, parsed);
            } catch (IOException ioe) {
                closeSocketQuietly(sslSocket);
                closeSocketQuietly(rawSocket);
                throw ioe;
            } catch (RuntimeException re) {
                closeSocketQuietly(sslSocket);
                closeSocketQuietly(rawSocket);
                throw re;
            } catch (Exception e) {
                closeSocketQuietly(sslSocket);
                closeSocketQuietly(rawSocket);
                throw new IOException("Pinned HTTPS connection error", e);
            }
        }

        private static boolean hasControlOrWhitespace(String s) {
            if (s == null) return true;
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c <= 0x20 || c == 0x7F) {
                    return true;
                }
            }
            return false;
        }

        private static boolean isIpLiteral(String host) {
            if (host == null) return false;
            return host.contains(":") || host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$");
        }

        private static void closeSocketQuietly(Socket socket) {
            if (socket != null) {
                try {
                    socket.close();
                } catch (Exception ignored) {
                }
            }
        }

        private static ParsedHttpResponse parseHttpResponse(BufferedInputStream in) throws IOException {
            int[] totalHeaderBytes = new int[]{0};
            while (true) {
                String statusLine = readAsciiLine(in, 8192, totalHeaderBytes);
                if (statusLine == null) {
                    throw new EOFException("Empty HTTP response from server");
                }
                if (!statusLine.regionMatches(true, 0, "HTTP/", 0, 5)) {
                    throw new IOException("Invalid HTTP status line");
                }
                int sp1 = statusLine.indexOf(' ');
                if (sp1 <= 0) {
                    throw new IOException("Malformed HTTP status line");
                }
                int sp2 = statusLine.indexOf(' ', sp1 + 1);
                String codeStr = sp2 > sp1 ? statusLine.substring(sp1 + 1, sp2) : statusLine.substring(sp1 + 1);
                int statusCode;
                try {
                    statusCode = Integer.parseInt(codeStr.trim());
                } catch (NumberFormatException nfe) {
                    throw new IOException("Invalid HTTP status code");
                }
                if (statusCode < 100 || statusCode > 599) {
                    throw new IOException("Out-of-range HTTP status code: " + statusCode);
                }

                Map<String, List<String>> headers = new LinkedHashMap<>();
                int headerCount = 0;
                while (true) {
                    String line = readAsciiLine(in, 16384, totalHeaderBytes);
                    if (line == null) {
                        throw new EOFException("Unexpected EOF while reading HTTP headers");
                    }
                    if (line.isEmpty()) {
                        break;
                    }
                    headerCount++;
                    if (headerCount > MAX_HEADER_COUNT) {
                        throw new IOException("Too many HTTP response headers");
                    }
                    if (line.charAt(0) == ' ' || line.charAt(0) == '\t') {
                        throw new IOException("Obsolete folded HTTP header rejected");
                    }
                    int colon = line.indexOf(':');
                    if (colon <= 0) {
                        throw new IOException("Malformed HTTP response header");
                    }
                    String rawName = line.substring(0, colon);
                    if (hasControlOrWhitespace(rawName)) {
                        throw new IOException("Invalid HTTP header name");
                    }
                    String key = rawName.toLowerCase(Locale.ROOT);
                    String val = line.substring(colon + 1).trim();
                    headers.computeIfAbsent(key, k -> new ArrayList<>()).add(val);
                }

                // Skip 1xx interim informational responses (e.g., 100 Continue) cleanly
                if (statusCode >= 100 && statusCode < 200) {
                    continue;
                }

                boolean isChunked = hasChunkedTransferEncoding(headers.get("transfer-encoding"));
                long contentLength = parseSingleContentLength(headers.get("content-length"));
                if (isChunked && contentLength >= 0L) {
                    throw new IOException("Conflicting Transfer-Encoding and Content-Length headers");
                }

                InputStream bodyStream;
                if (statusCode == 204 || statusCode == 304) {
                    bodyStream = new ByteArrayInputStream(new byte[0]);
                } else if (isChunked) {
                    bodyStream = new ChunkedBodyInputStream(in);
                    contentLength = -1L;
                } else if (contentLength >= 0L) {
                    bodyStream = new ExactLengthInputStream(in, contentLength);
                } else {
                    bodyStream = in;
                }
                return new ParsedHttpResponse(statusCode, headers, contentLength, bodyStream);
            }
        }

        private static String readAsciiLine(BufferedInputStream in, int maxLineLen, int[] totalBytes) throws IOException {
            byte[] buf = new byte[256];
            int pos = 0;
            boolean sawAny = false;
            while (true) {
                int b = in.read();
                if (b == -1) {
                    return sawAny ? new String(buf, 0, pos, StandardCharsets.ISO_8859_1) : null;
                }
                sawAny = true;
                totalBytes[0]++;
                if (totalBytes[0] > MAX_HEADER_BYTES) {
                    throw new IOException("HTTP response headers exceeded size limit");
                }
                if (b == '\n') {
                    if (pos > 0 && buf[pos - 1] == '\r') {
                        pos--;
                    }
                    return new String(buf, 0, pos, StandardCharsets.ISO_8859_1);
                }
                if (pos >= maxLineLen) {
                    throw new IOException("HTTP header line too long");
                }
                if (pos == buf.length) {
                    byte[] next = new byte[Math.min(maxLineLen, buf.length * 2)];
                    System.arraycopy(buf, 0, next, 0, pos);
                    buf = next;
                }
                buf[pos++] = (byte) b;
            }
        }

        private static boolean hasChunkedTransferEncoding(List<String> values) throws IOException {
            if (values == null || values.isEmpty()) return false;
            boolean chunked = false;
            for (String v : values) {
                if (v == null) continue;
                for (String token : v.split(",")) {
                    String t = token.trim().toLowerCase(Locale.ROOT);
                    if (t.isEmpty() || "identity".equals(t)) continue;
                    if ("chunked".equals(t)) {
                        if (chunked) {
                            throw new IOException("Duplicate chunked Transfer-Encoding");
                        }
                        chunked = true;
                    } else {
                        throw new IOException("Unsupported Transfer-Encoding: " + t);
                    }
                }
            }
            return chunked;
        }

        private static long parseSingleContentLength(List<String> values) throws IOException {
            if (values == null || values.isEmpty()) return -1L;
            long resolved = -1L;
            for (String v : values) {
                if (v == null) {
                    throw new IOException("Invalid null Content-Length header");
                }
                String trimmed = v.trim();
                if (!trimmed.matches("^[0-9]+$")) {
                    throw new IOException("Invalid Content-Length header");
                }
                long parsed;
                try {
                    parsed = Long.parseLong(trimmed);
                } catch (NumberFormatException e) {
                    throw new IOException("Content-Length overflow", e);
                }
                if (resolved != -1L && resolved != parsed) {
                    throw new IOException("Conflicting Content-Length headers");
                }
                resolved = parsed;
            }
            return resolved;
        }

        private static final class ParsedHttpResponse {
            final int statusCode;
            final Map<String, List<String>> headers;
            final long contentLength;
            final InputStream bodyStream;

            ParsedHttpResponse(
                    int statusCode,
                    Map<String, List<String>> headers,
                    long contentLength,
                    InputStream bodyStream
            ) {
                this.statusCode = statusCode;
                this.headers = headers;
                this.contentLength = contentLength;
                this.bodyStream = bodyStream;
            }
        }

        private static final class PinnedHttpDownloadConnection implements DownloadConnection {
            private final SSLSocket sslSocket;
            private final Socket rawSocket;
            private final InetAddress connectedAddress;
            private final ParsedHttpResponse response;

            PinnedHttpDownloadConnection(
                    SSLSocket sslSocket,
                    Socket rawSocket,
                    InetAddress connectedAddress,
                    ParsedHttpResponse response
            ) {
                this.sslSocket = sslSocket;
                this.rawSocket = rawSocket;
                this.connectedAddress = connectedAddress;
                this.response = response;
            }

            @Override
            public int getResponseCode() {
                return response.statusCode;
            }

            @Override
            public String getHeaderField(String name) {
                if (name == null) return null;
                List<String> vals = response.headers.get(name.toLowerCase(Locale.ROOT));
                if (vals == null || vals.isEmpty()) return null;
                return vals.get(vals.size() - 1);
            }

            @Override
            public List<String> getHeaderFields(String name) {
                if (name == null) return Collections.emptyList();
                List<String> vals = response.headers.get(name.toLowerCase(Locale.ROOT));
                if (vals == null || vals.isEmpty()) return Collections.emptyList();
                return Collections.unmodifiableList(vals);
            }

            @Override
            public long getContentLengthLong() {
                return response.contentLength;
            }

            @Override
            public InputStream getInputStream() {
                return response.bodyStream;
            }

            @Override
            public InputStream getErrorStream() {
                return response.statusCode >= 400 ? response.bodyStream : null;
            }

            @Override
            public InetAddress getConnectedAddress() {
                return connectedAddress;
            }

            @Override
            public void disconnect() {
                closeSocketQuietly(sslSocket);
                closeSocketQuietly(rawSocket);
            }
        }

        private static final class ExactLengthInputStream extends FilterInputStream {
            private long remaining;

            ExactLengthInputStream(InputStream in, long expectedLength) {
                super(in);
                this.remaining = expectedLength;
            }

            @Override
            public int read() throws IOException {
                if (remaining <= 0L) return -1;
                int b = in.read();
                if (b == -1) {
                    throw new EOFException("Truncated HTTP response stream (" + remaining + " bytes remaining)");
                }
                remaining--;
                return b;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                if (len == 0) return 0;
                if (remaining <= 0L) return -1;
                int toRead = (int) Math.min(len, remaining);
                int n = in.read(b, off, toRead);
                if (n == -1) {
                    throw new EOFException("Truncated HTTP response stream (" + remaining + " bytes remaining)");
                }
                remaining -= n;
                return n;
            }
        }

        private static final class ChunkedBodyInputStream extends InputStream {
            private final BufferedInputStream in;
            private long chunkRemaining = 0L;
            private boolean needChunkHeader = true;
            private boolean eof = false;

            ChunkedBodyInputStream(BufferedInputStream in) {
                this.in = in;
            }

            @Override
            public int read() throws IOException {
                byte[] single = new byte[1];
                int n = read(single, 0, 1);
                return n == -1 ? -1 : (single[0] & 0xFF);
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                if (eof) return -1;
                if (len == 0) return 0;
                while (true) {
                    if (needChunkHeader) {
                        String line = readChunkLine();
                        if (line == null) {
                            throw new EOFException("Unexpected EOF waiting for HTTP chunk size");
                        }
                        int semi = line.indexOf(';');
                        String hex = (semi >= 0 ? line.substring(0, semi) : line).trim();
                        if (!hex.matches("^[0-9a-fA-F]+$")) {
                            throw new IOException("Malformed HTTP chunk size: " + hex);
                        }
                        long size;
                        try {
                            size = Long.parseLong(hex, 16);
                        } catch (NumberFormatException nfe) {
                            throw new IOException("HTTP chunk size overflow: " + hex, nfe);
                        }
                        if (size < 0L) {
                            throw new IOException("Negative HTTP chunk size");
                        }
                        if (size == 0L) {
                            // Consume optional trailer lines through blank line
                            while (true) {
                                String trailer = readChunkLine();
                                if (trailer == null || trailer.isEmpty()) break;
                            }
                            eof = true;
                            return -1;
                        }
                        chunkRemaining = size;
                        needChunkHeader = false;
                    }
                    int toRead = (int) Math.min(len, chunkRemaining);
                    int n = in.read(b, off, toRead);
                    if (n == -1) {
                        throw new EOFException("Truncated HTTP chunk payload");
                    }
                    chunkRemaining -= n;
                    if (chunkRemaining == 0L) {
                        expectCrlf();
                        needChunkHeader = true;
                    }
                    return n;
                }
            }

            private String readChunkLine() throws IOException {
                StringBuilder sb = new StringBuilder(32);
                boolean any = false;
                while (true) {
                    int c = in.read();
                    if (c == -1) {
                        return any ? sb.toString() : null;
                    }
                    any = true;
                    if (c == '\n') {
                        int len = sb.length();
                        if (len > 0 && sb.charAt(len - 1) == '\r') {
                            sb.setLength(len - 1);
                        }
                        return sb.toString();
                    }
                    if (sb.length() >= 4096) {
                        throw new IOException("Chunk header line too long");
                    }
                    sb.append((char) c);
                }
            }

            private void expectCrlf() throws IOException {
                int c1 = in.read();
                if (c1 == '\r') {
                    int c2 = in.read();
                    if (c2 != '\n') throw new IOException("Invalid chunk terminator");
                } else if (c1 != '\n') {
                    throw new IOException("Invalid chunk terminator");
                }
            }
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
