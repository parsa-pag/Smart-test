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
    private static final Pattern SAFE_PATH = Pattern.compile("^/[A-Za-z0-9._~:/@!$&'()*+,;=%-]{0,160}(?:\\?[A-Za-z0-9._~=&-]{1,80})?$");
    private static final Pattern FORBIDDEN_PATH_QUERY = Pattern.compile("(?i)(?:\\?|&)(?:key|api_key|apikey|token|access_token)=");
    private static final Pattern BEARER_REDACT = Pattern.compile("(?i)(bearer\\s+)[A-Za-z0-9._~+/-]{8,}=*");
    private static final Pattern X_GOOG_KEY_REDACT = Pattern.compile("(?i)(x-goog-api-key\\s*[:=]\\s*)[A-Za-z0-9._~+/-]{8,}");
    private static final Pattern KEY_REDACT = Pattern.compile("(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})");

    private AiProviderSecurity() {}

    public interface DnsResolver {
        InetAddress[] resolve(String host) throws Exception;
    }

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

    static String normalizeHost(String rawHost) {
        if (rawHost == null) return "";
        String cleanHost = rawHost.trim().toLowerCase(Locale.ROOT);
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) {
            cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        }
        // Strip trailing DNS root dots (e.g. "localhost." or "metadata.google.internal.")
        while (cleanHost.endsWith(".")) {
            cleanHost = cleanHost.substring(0, cleanHost.length() - 1);
        }
        return cleanHost;
    }

    public static InetAddress[] resolveAndVerifyPublicAddresses(String host, DnsResolver resolver) throws Exception {
        String cleanHost = normalizeHost(host);
        if (isBlockedHostLiteral(cleanHost)) {
            throw new SecurityException("PRIVATE_HOST_BLOCKED");
        }
        DnsResolver activeResolver = resolver != null ? resolver : InetAddress::getAllByName;
        InetAddress[] addrs = activeResolver.resolve(cleanHost);
        if (addrs == null || addrs.length == 0) {
            throw new java.net.UnknownHostException("Endpoint host could not be resolved");
        }
        for (InetAddress addr : addrs) {
            if (isBlockedAddress(addr)) {
                throw new SecurityException("PRIVATE_HOST_BLOCKED");
            }
        }
        return addrs;
    }

    static InetAddress resolveAndVerifyPublicAddress(String host, DnsResolver resolver) throws Exception {
        return resolveAndVerifyPublicAddresses(host, resolver)[0];
    }

    public static UrlCheckResult validateEndpointUrl(String rawBaseUrl, String rawPath, boolean resolveDns) {
        if (rawBaseUrl == null || rawBaseUrl.trim().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint URL is required");
        }
        String trimmedBase = rawBaseUrl.trim();
        String path = (rawPath == null || rawPath.trim().isEmpty()) ? "" : rawPath.trim();
        if (!path.isEmpty() && (!SAFE_PATH.matcher(path).matches() || path.contains("..") || path.contains("//") || FORBIDDEN_PATH_QUERY.matcher(path).find())) {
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
        String cleanHost = normalizeHost(host);
        if (cleanHost.isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "Endpoint host is missing");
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
                resolveAndVerifyPublicAddress(cleanHost, InetAddress::getAllByName);
            } catch (SecurityException se) {
                return UrlCheckResult.fail("PRIVATE_HOST_BLOCKED", "Endpoint resolves to a private or restricted IP address");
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

    /**
     * Validates HTTPS model download / CDN redirect URLs.
     * Unlike base API endpoint URLs, download CDNs frequently append signed query tokens,
     * so query strings are permitted while userinfo, fragments, non-HTTPS schemes, and
     * private/loopback/link-local hosts or DNS resolutions remain strictly blocked.
     */
    public static UrlCheckResult validateDownloadUrl(String rawUrl, boolean resolveDns) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "آدرس دانلود مدل خالی است.");
        }
        String trimmed = rawUrl.trim();
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (Exception e) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "آدرس دانلود مدل نامعتبر است.");
        }

        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"https".equals(scheme)) {
            return UrlCheckResult.fail("HTTPS_REQUIRED", "دانلود مدل فقط از مسیر امن HTTPS مجاز است.");
        }
        if (uri.getRawUserInfo() != null && !uri.getRawUserInfo().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "وجود اطلاعات کاربری در آدرس دانلود مجاز نیست.");
        }
        if (uri.getRawFragment() != null) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "آدرس دانلود نباید دارای fragment باشد.");
        }

        String host = uri.getHost();
        if (host == null || host.trim().isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "دامنه آدرس دانلود نامعتبر است.");
        }
        String cleanHost = normalizeHost(host);
        if (cleanHost.isEmpty()) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "دامنه آدرس دانلود نامعتبر است.");
        }

        int port = uri.getPort();
        if (port != -1 && (port < 1 || port > 65535)) {
            return UrlCheckResult.fail("INVALID_ENDPOINT", "پورت آدرس دانلود نامعتبر است.");
        }
        if (isBlockedHostLiteral(cleanHost)) {
            return UrlCheckResult.fail("PRIVATE_HOST_BLOCKED", "دانلود از شبکه داخلی یا آدرس خصوصی مسدود است.");
        }

        if (resolveDns) {
            try {
                resolveAndVerifyPublicAddress(cleanHost, InetAddress::getAllByName);
            } catch (SecurityException se) {
                return UrlCheckResult.fail("PRIVATE_HOST_BLOCKED", "آدرس دانلود به IP خصوصی یا مسدودشده ارجاع می‌دهد.");
            } catch (Exception e) {
                return UrlCheckResult.fail("NETWORK_UNAVAILABLE", "امکان برقراری ارتباط با سرور دانلود وجود ندارد.");
            }
        }
        return UrlCheckResult.ok(trimmed, cleanHost);
    }

    private static boolean isBlockedIpv4Octets(int o0, int o1, int o2, int o3) {
        if (o0 == 0) return true; // 0.0.0.0/8 "This network" (RFC 1122/791)
        if (o0 == 10) return true; // 10.0.0.0/8 Private-Use (RFC 1918)
        if (o0 == 100 && o1 >= 64 && o1 <= 127) return true; // 100.64.0.0/10 Shared Address Space / CGNAT (RFC 6598)
        if (o0 == 127) return true; // 127.0.0.0/8 Loopback (RFC 1122)
        if (o0 == 169 && o1 == 254) return true; // 169.254.0.0/16 Link-Local (RFC 3927)
        if (o0 == 172 && o1 >= 16 && o1 <= 31) return true; // 172.16.0.0/12 Private-Use (RFC 1918)
        if (o0 == 192 && o1 == 0 && o2 == 0) return true; // 192.0.0.0/24 IETF Protocol Assignments (RFC 6890)
        if (o0 == 192 && o1 == 0 && o2 == 2) return true; // 192.0.2.0/24 Documentation TEST-NET-1 (RFC 5737)
        if (o0 == 192 && o1 == 88 && o2 == 99) return true; // 192.88.99.0/24 Deprecated 6to4 Relay Anycast (RFC 7526)
        if (o0 == 192 && o1 == 168) return true; // 192.168.0.0/16 Private-Use (RFC 1918)
        if (o0 == 198 && (o1 == 18 || o1 == 19)) return true; // 198.18.0.0/15 Benchmarking (RFC 2544)
        if (o0 == 198 && o1 == 51 && o2 == 100) return true; // 198.51.100.0/24 Documentation TEST-NET-2 (RFC 5737)
        if (o0 == 203 && o1 == 0 && o2 == 113) return true; // 203.0.113.0/24 Documentation TEST-NET-3 (RFC 5737)
        if (o0 >= 224) return true; // 224.0.0.0/4 Multicast & 240.0.0.0/4 Reserved/Broadcast (RFC 5771 / RFC 1112)
        return false;
    }

    static boolean isBlockedHostLiteral(String hostRaw) {
        String hostLower = normalizeHost(hostRaw);
        if (hostLower.isEmpty()) return true;
        // Reject IPv6 zone IDs (e.g. %eth0) and single-label/internal hostnames
        if (hostLower.contains("%")) return true;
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
        // Reject single-integer or hex IPv4 literals (e.g. 2130706433 or 0x7f000001)
        if (!hostLower.contains(":") && (hostLower.matches("^[0-9]+$") || hostLower.matches("^0x[0-9a-f]+$"))) {
            return true;
        }
        // Fast literal IPv4 checks (avoid DNS lookup for raw numeric IPs and reject octal leading-zero octets)
        if (hostLower.matches("^[0-9]{1,4}(\\.[0-9]{1,4}){3}$")) {
            String[] parts = hostLower.split("\\.");
            int[] o = new int[4];
            for (int i = 0; i < 4; i++) {
                if (parts[i].length() > 1 && parts[i].startsWith("0")) {
                    // Reject ambiguous octal-style IPv4 octets (e.g. 0177.0.0.1)
                    return true;
                }
                try {
                    o[i] = Integer.parseInt(parts[i]);
                } catch (NumberFormatException e) {
                    return true;
                }
                if (o[i] < 0 || o[i] > 255) return true;
            }
            if (isBlockedIpv4Octets(o[0], o[1], o[2], o[3])) return true;
        }
        // Reject any IPv4-mapped IPv6 host literals (::ffff:... or 0:0:0:0:0:ffff:...)
        if (hostLower.startsWith("::ffff:") || hostLower.matches("^0{1,4}(:0{1,4}){4}:ffff:.*")) {
            return true;
        }
        if (hostLower.startsWith("fe80:")
                || hostLower.startsWith("fec0:")
                || hostLower.startsWith("fc")
                || hostLower.startsWith("fd")
                || hostLower.startsWith("ff")) {
            return true;
        }
        if (hostLower.contains(":")) {
            try {
                // Any string containing ':' is an IPv6 literal (never triggers DNS resolution)
                InetAddress parsedIpv6 = InetAddress.getByName(hostLower);
                if (isBlockedAddress(parsedIpv6)) {
                    return true;
                }
            } catch (Exception e) {
                return true;
            }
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
            int b2 = raw[2] & 0xFF;
            int b3 = raw[3] & 0xFF;
            return isBlockedIpv4Octets(b0, b1, b2, b3);
        } else if (addr instanceof Inet6Address && raw.length == 16) {
            // 16-bit big-endian hextets
            int w0 = ((raw[0] & 0xFF) << 8) | (raw[1] & 0xFF);
            int w1 = ((raw[2] & 0xFF) << 8) | (raw[3] & 0xFF);
            int w2 = ((raw[4] & 0xFF) << 8) | (raw[5] & 0xFF);

            // Reject IPv4-mapped IPv6 (::ffff:0:0/96) and IPv4-compatible IPv6 (::/96) explicitly
            boolean top10Zero = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) {
                    top10Zero = false;
                    break;
                }
            }
            if (top10Zero && ((raw[10] == 0 && raw[11] == 0) || ((raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF))) {
                return true;
            }

            // Only accept genuinely globally routable IPv6 Global Unicast Addresses (2000::/3).
            // This inherently rejects 0000::/8 (::, ::1, ::/96, ::ffff:0:0/96, NAT64 64:ff9b::/96, 64:ff9b:1::/48,
            // Discard-Only 100::/64), fc00::/7 (ULA), fe80::/10 (Link-Local), fec0::/10 (Site-Local),
            // ff00::/8 (Multicast), SRv6 5f00::/16, and all other non-2000::/3 reserved/unassigned space.
            if ((w0 & 0xE000) != 0x2000) {
                return true;
            }

            // Reject special-purpose / non-global allocations inside 2000::/3:
            if (w0 == 0x2001) {
                if (w1 == 0x0000) return true; // 2001::/32 Teredo (RFC 4380)
                if (w1 == 0x0002 && w2 == 0x0000) return true; // 2001:2::/48 Benchmarking (RFC 5180)
                if (w1 == 0x0003) return true; // 2001:3::/32 AMT (RFC 7450)
                if (w1 == 0x0004 && w2 == 0x0112) return true; // 2001:4:112::/48 AS112-v6 (RFC 7535)
                if ((w1 & 0xFFF0) == 0x0010) return true; // 2001:10::/28 ORCHID deprecated (RFC 4843)
                if ((w1 & 0xFFF0) == 0x0020) return true; // 2001:20::/28 ORCHIDv2 (RFC 7343)
                if ((w1 & 0xFFF0) == 0x0030) return true; // 2001:30::/28 Drone Remote ID DETs (RFC 9374)
                if (w1 == 0x0DB8) return true; // 2001:db8::/32 Documentation (RFC 3849)
            }
            if (w0 == 0x2002) {
                return true; // 2002::/16 Deprecated 6to4 (RFC 3056 / RFC 7526)
            }
            if (w0 == 0x3FFF && (w1 & 0xF000) == 0x0000) {
                return true; // 3fff::/20 Documentation (RFC 9637)
            }
            return false;
        }
        return true;
    }

    /**
     * Redacts API keys and bearer tokens WITHOUT truncating length.
     * Use strictly for SSE streaming chunks so long valid JSON/Persian deltas stay intact.
     */
    public static String redactSecretsUnlimited(String text, String rawApiKey) {
        if (text == null || text.isEmpty()) return "";
        String out = text;
        if (rawApiKey != null && rawApiKey.length() >= 4) {
            out = out.replace(rawApiKey, "[REDACTED]");
        }
        out = BEARER_REDACT.matcher(out).replaceAll("$1[REDACTED]");
        out = X_GOOG_KEY_REDACT.matcher(out).replaceAll("$1[REDACTED]");
        out = KEY_REDACT.matcher(out).replaceAll("[REDACTED]");
        return out;
    }

    /**
     * Redacts secrets AND truncates to 600 chars for error messages/diagnostic bodies.
     */
    public static String redactSecrets(String text, String rawApiKey) {
        String out = redactSecretsUnlimited(text, rawApiKey);
        if (out.length() > 600) {
            out = out.substring(0, 600);
        }
        return out;
    }
}
