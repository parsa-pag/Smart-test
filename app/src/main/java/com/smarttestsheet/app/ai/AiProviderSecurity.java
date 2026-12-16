package com.smarttestsheet.app.ai;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Security utilities for outbound HTTPS AI provider requests on Android:
 *  - Strict HTTPS-only enforcement with safe scheme validation
 *  - Blocks URL userinfo, loopback, private RFC1918, link-local, metadata, and local hostnames
 *  - DNS resolution check to prevent redirecting/resolving to private/loopback addresses
 *  - Secret/Authorization redaction for error messages and diagnostics
 */
public final class AiProviderSecurity {
    private static final Pattern SAFE_PROVIDER_ID = Pattern.compile("^[a-z0-9_-]{2,32}$");
    private static final Pattern SAFE_REQUEST_ID = Pattern.compile("^[A-Za-z0-9_.-]{3,80}$");
    private static final Pattern SAFE_PATH = Pattern.compile("^/[A-Za-z0-9._~:/@!$&'()*+,;=%-]{0,160}$");
    private static final Pattern BEARER_REDACT = Pattern.compile("(?i)(bearer\\s+)[A-Za-z0-9._~+/-]{8,}=*");
    private static final Pattern KEY_REDACT = Pattern.compile("(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})");

    private AiProviderSecurity() {}

    public static final class UrlCheckResult {
        public final boolean ok;
        public final String code;
        public final String message;
        public final String normalizedUrl;
        public final String host;

        private UrlCheckResult(boolean ok, String code, String message, String normalizedUrl, String host) {
            this.ok = ok;
            this.code = code;
            this.message = message;
            this.normalizedUrl = normalizedUrl;
            this.host = host;
        }

        static UrlCheckResult ok(String normalizedUrl, String host) {
            return new UrlCheckResult(true, "OK", "", normalizedUrl, host);
        }

        static UrlCheckResult fail(String code, String message) {
            return new UrlCheckResult(false, code, message, "", "");
        }
    }

    public static boolean isValidProviderId(String providerId) {
        return providerId != null && SAFE_PROVIDER_ID.matcher(providerId).matches();
    }

    public static boolean isValidRequestId(String requestId) {
        return requestId != null && SAFE_REQUEST_ID.matcher(requestId).matches();
    }

    public static UrlCheckResult validateEndpointUrl(String rawBaseUrl, String rawPath, boolean resolveDns) {
        if (rawBaseUrl == null || rawBaseUrl.trim().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint URL is required");
        }
        String trimmedBase = rawBaseUrl.trim();
        String path = (rawPath == null || rawPath.trim().isEmpty()) ? "" : rawPath.trim();
        if (!path.isEmpty() && (!SAFE_PATH.matcher(path).matches() || path.contains("..") || path.contains("//"))) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint path is invalid");
        }

        URI baseUri;
        try {
            baseUri = new URI(trimmedBase);
        } catch (Exception e) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Malformed endpoint URL");
        }

        String scheme = baseUri.getScheme() != null ? baseUri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"https".equals(scheme)) {
            return UrlCheckResult.fail("HTTPS_REQUIRED", "Only HTTPS provider endpoints are allowed");
        }
        if (baseUri.getRawUserInfo() != null && !baseUri.getRawUserInfo().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Credentials inside endpoint URL are not allowed");
        }
        if (baseUri.getRawQuery() != null || baseUri.getRawFragment() != null) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Base URL must not contain query parameters or fragments");
        }

        String host = baseUri.getHost();
        if (host == null || host.trim().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint host is missing");
        }
        String cleanHost = host.trim().toLowerCase(Locale.ROOT);
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) {
            cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        }

        int port = baseUri.getPort();
        if (port != -1 && (port < 1 || port > 65535)) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint port is invalid");
        }

        if (isBlockedHostLiteral(cleanHost)) {
            return UrlCheckResult.fail("PRIVATE_HOST_BLOCKED", "Local, loopback, or private network endpoints are blocked");
        }

        if (resolveDns) {
            try {
                InetAddress[] addrs = InetAddress.getAllByName(cleanHost);
                if (addrs == null || addrs.length == 0) {
                    return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint host could not be resolved");
                }
                for (InetAddress addr : addrs) {
                    if (isBlockedAddress(addr)) {
                        return UrlCheckResult.fail("PRIVATE_HOST_BLOCKED", "Endpoint resolves to a private or restricted IP address");
                    }
                }
            } catch (Exception e) {
                return UrlCheckResult.fail("NETWORK_UNAVAILABLE", "Unable to resolve provider host");
            }
        }

        String basePath = baseUri.getRawPath() != null ? baseUri.getRawPath().replaceAll("/+$", "") : "";
        String combinedPath = basePath + path;
        String portPart = (port == -1 || port == 443) ? "" : (":" + port);
        String hostFormatted = cleanHost.contains(":") ? ("[" + cleanHost + "]") : cleanHost;
        String normalized = "https://" + hostFormatted + portPart + combinedPath;
        return UrlCheckResult.ok(normalized, cleanHost);
    }

    static boolean isBlockedHostLiteral(String hostLower) {
        if (hostLower == null || hostLower.isEmpty()) return true;
        if ("localhost".equals(hostLower)
                || "0.0.0.0".equals(hostLower)
                || "::".equals(hostLower)
                || "::1".equals(hostLower)
                || "169.254.169.254".equals(hostLower)
                || hostLower.endsWith(".localhost")
                || hostLower.endsWith(".local")
                || hostLower.endsWith(".internal")) {
            return true;
        }
        // Fast literal IPv4 checks (avoid DNS lookup for raw numeric IPs)
        if (hostLower.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) {
            String[] parts = hostLower.split("\\.");
            int[] o = new int[4];
            for (int i = 0; i < 4; i++) {
                try {
                    o[i] = Integer.parseInt(parts[i]);
                } catch (NumberFormatException e) {
                    return true;
                }
                if (o[i] < 0 || o[i] > 255) return true;
            }
            if (o[0] == 0 || o[0] == 10 || o[0] == 127) return true;
            if (o[0] == 169 && o[1] == 254) return true;
            if (o[0] == 172 && o[1] >= 16 && o[1] <= 31) return true;
            if (o[0] == 192 && o[1] == 168) return true;
            if (o[0] == 100 && o[1] >= 64 && o[1] <= 127) return true; // CGNAT
        }
        if (hostLower.startsWith("fe80:") || hostLower.startsWith("fc") || hostLower.startsWith("fd")) {
            return true;
        }
        return false;
    }

    static boolean isBlockedAddress(InetAddress addr) {
        if (addr == null) return true;
        if (addr.isAnyLocalAddress()
                || addr.isLoopbackAddress()
                || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress()
                || addr.isMulticastAddress()) {
            return true;
        }
        byte[] raw = addr.getAddress();
        if (addr instanceof Inet4Address && raw.length == 4) {
            int b0 = raw[0] & 0xFF;
            int b1 = raw[1] & 0xFF;
            if (b0 == 0 || b0 == 10 || b0 == 127) return true;
            if (b0 == 169 && b1 == 254) return true;
            if (b0 == 172 && b1 >= 16 && b1 <= 31) return true;
            if (b0 == 192 && b1 == 168) return true;
            if (b0 == 100 && b1 >= 64 && b1 <= 127) return true;
        } else if (addr instanceof Inet6Address && raw.length == 16) {
            int b0 = raw[0] & 0xFF;
            int b1 = raw[1] & 0xFF;
            // Unique local fc00::/7 or link-local fe80::/10
            if ((b0 & 0xFE) == 0xFC) return true;
            if (b0 == 0xFE && (b1 & 0xC0) == 0x80) return true;
            // IPv4-mapped IPv6 ::ffff:a.b.c.d
            boolean isMapped = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) {
                    isMapped = false;
                    break;
                }
            }
            if (isMapped && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                int v0 = raw[12] & 0xFF;
                int v1 = raw[13] & 0xFF;
                if (v0 == 0 || v0 == 10 || v0 == 127) return true;
                if (v0 == 169 && v1 == 254) return true;
                if (v0 == 172 && v1 >= 16 && v1 <= 31) return true;
                if (v0 == 192 && v1 == 168) return true;
            }
        }
        return false;
    }

    public static String redactSecrets(String text, String rawApiKey) {
        if (text == null || text.isEmpty()) return "";
        String out = text;
        if (rawApiKey != null && rawApiKey.length() >= 4) {
            out = out.replace(rawApiKey, "[REDACTED]");
        }
        out = BEARER_REDACT.matcher(out).replaceAll("$1[REDACTED]");
        out = KEY_REDACT.matcher(out).replaceAll("[REDACTED]");
        if (out.length() > 600) {
            out = out.substring(0, 600);
        }
        return out;
    }
}
