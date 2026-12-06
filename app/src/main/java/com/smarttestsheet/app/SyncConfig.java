package com.smarttestsheet.app;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Single authoritative configuration source for repository identity,
 * GitHub API / Raw endpoints, update URLs, and secure sync transport mode.
 */
public final class SyncConfig {
    public static final String DEFAULT_OWNER = "parsa-pag";
    public static final String DEFAULT_REPO = "Smart-test";
    public static final String DEFAULT_BRANCH = "main";
    public static final String DEFAULT_USERS_DIR = "community_users";
    public static final String INDEX_FILENAME = "_index.json";

    public static final String API_HOST = "https://api.github.com";
    public static final String RAW_HOST = "https://raw.githubusercontent.com";
    public static final String GITHUB_WEB_HOST = "https://github.com";
    public static final String DEFAULT_BACKEND_URL = "https://smart-test-sync-proxy.parsagharib0.workers.dev";

    static final String DEFAULT_TOKEN_PLACEHOLDER = "GITHUB_SYNC_TOKEN_DEFAULT_VALUE";
    static final String DEFAULT_BACKEND_PLACEHOLDER = "SYNC_BACKEND_URL_DEFAULT_VALUE";

    private static final Pattern SAFE_SEGMENT = Pattern.compile("^[A-Za-z0-9._-]{1,64}$");

    private SyncConfig() {}

    public static String owner() {
        String v = BuildConfig.GITHUB_REPO_OWNER;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : DEFAULT_OWNER;
    }

    public static String repo() {
        String v = BuildConfig.GITHUB_REPO_NAME;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : DEFAULT_REPO;
    }

    public static String branch() {
        String v = BuildConfig.GITHUB_DATA_BRANCH;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : DEFAULT_BRANCH;
    }

    public static String usersDir() {
        String v = BuildConfig.GITHUB_USERS_DIR;
        return (v != null && SAFE_SEGMENT.matcher(v).matches()) ? v : DEFAULT_USERS_DIR;
    }

    public static String backendBaseUrl() {
        String configured = normalizeHttpsBackendUrl(BuildConfig.SYNC_BACKEND_URL);
        return configured.isEmpty() ? DEFAULT_BACKEND_URL : configured;
    }

    static String normalizeHttpsBackendUrl(String raw) {
        String cleaned = stripQuotes(raw);
        if (cleaned.isEmpty() || DEFAULT_BACKEND_PLACEHOLDER.equals(cleaned)) {
            return "";
        }
        try {
            URI uri = URI.create(cleaned);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || host == null || host.isEmpty()) {
                return "";
            }
            String lowerHost = host.toLowerCase(Locale.ROOT);
            if ("localhost".equals(lowerHost) || lowerHost.startsWith("127.")
                    || lowerHost.startsWith("10.") || lowerHost.startsWith("192.168.")
                    || "169.254.169.254".equals(lowerHost) || "::1".equals(lowerHost)) {
                return "";
            }
            while (cleaned.endsWith("/")) {
                cleaned = cleaned.substring(0, cleaned.length() - 1);
            }
            return cleaned;
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Resolves an optional direct GitHub PAT for local DEBUG development only.
     * Release builds MUST NOT depend on or transmit a personal GitHub PAT embedded in the APK.
     */
    public static String resolveDevOnlyGitHubToken(boolean isDebugBuild) {
        if (!isDebugBuild) {
            return "";
        }
        return normalizeToken(BuildConfig.GITHUB_SYNC_TOKEN);
    }

    static String normalizeToken(String raw) {
        String cleaned = stripQuotes(raw);
        if (cleaned.isEmpty() || DEFAULT_TOKEN_PLACEHOLDER.equals(cleaned)) {
            return "";
        }
        return cleaned;
    }

    static String stripQuotes(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        while ((trimmed.startsWith("\"") && trimmed.endsWith("\""))
                || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
            if (trimmed.length() <= 2) {
                return "";
            }
            trimmed = trimmed.substring(1, trimmed.length() - 1).trim();
        }
        return trimmed;
    }

    public static boolean isBackendConfigured() {
        return !backendBaseUrl().isEmpty();
    }

    public static boolean isWriteConfigured() {
        return isWriteConfigured(BuildConfig.DEBUG);
    }

    static boolean isWriteConfigured(boolean isDebugBuild) {
        return isBackendConfigured() || !resolveDevOnlyGitHubToken(isDebugBuild).isEmpty();
    }

    public static String syncMode() {
        return syncMode(BuildConfig.DEBUG);
    }

    static String syncMode(boolean isDebugBuild) {
        if (isBackendConfigured()) return "backend";
        if (!resolveDevOnlyGitHubToken(isDebugBuild).isEmpty()) return "debug_direct";
        return "readonly";
    }

    public static String rawIndexUrl(long cacheBuster) {
        return RAW_HOST + "/" + owner() + "/" + repo() + "/" + branch() + "/" + usersDir() + "/" + INDEX_FILENAME + "?t=" + cacheBuster;
    }

    public static String rawUserFileUrl(String fileName, long cacheBuster) {
        return RAW_HOST + "/" + owner() + "/" + repo() + "/" + branch() + "/" + usersDir() + "/" + fileName + "?t=" + cacheBuster;
    }

    public static String apiUsersDirUrl() {
        return API_HOST + "/repos/" + owner() + "/" + repo() + "/contents/" + usersDir() + "?ref=" + branch();
    }

    public static String apiUserFileUrl(String userId) {
        return API_HOST + "/repos/" + owner() + "/" + repo() + "/contents/" + usersDir() + "/" + userId + ".json";
    }

    public static String apiLatestReleaseUrl() {
        return API_HOST + "/repos/" + owner() + "/" + repo() + "/releases/latest";
    }

    public static String webLatestReleaseUrl() {
        return GITHUB_WEB_HOST + "/" + owner() + "/" + repo() + "/releases/latest";
    }

    public static String trustedReleaseDownloadPrefix() {
        return GITHUB_WEB_HOST + "/" + owner() + "/" + repo() + "/releases/download/";
    }

    public static boolean isAllowedReleaseDownloadUrl(String url) {
        if (url == null) return false;
        String trimmed = url.trim();
        return trimmed.startsWith(trustedReleaseDownloadPrefix())
                || trimmed.equals(webLatestReleaseUrl())
                || trimmed.startsWith(GITHUB_WEB_HOST + "/" + owner() + "/" + repo() + "/releases/tag/");
    }
}
