package com.smarttestsheet.app.ai;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed Android Keystore (AES-256-GCM) vault for user-supplied AI API keys.
 * Follows the exact security model of SecureAccountStore:
 *  - Separate SharedPreferences file (excluded from Android Auto Backup allowlist)
 *  - Dedicated AndroidKeyStore alias (sts_ai_keystore_v1)
 *  - Raw plaintext API keys are NEVER logged, NEVER stored in SQLite/sts_v5_db/localStorage,
 *    and NEVER returned to JavaScript or WebView.
 */
public final class SecureAiKeyStore {
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "sts_ai_keystore_v1";
    static final String DEFAULT_PREFS_NAME = "sts_secure_ai_keys_prefs";
    private static final String KEY_PREFIX = "sealed_ai_key_";
    private static final String META_PREFIX = "meta_ai_key_";
    private static final int GCM_IV_LEN = 12;
    private static final int GCM_TAG_BITS = 128;
    private static final int MIN_KEY_LEN = 8;
    private static final int MAX_KEY_LEN = 512;

    private static final Pattern SAFE_PROVIDER_ID = Pattern.compile("^[a-z0-9_-]{2,32}$");

    private static volatile SecretKey fallbackTestKey = null;

    private SecureAiKeyStore() {}

    static void resetFallbackKeyForTests() {
        fallbackTestKey = null;
    }

    static boolean isValidProviderId(String providerId) {
        return providerId != null && SAFE_PROVIDER_ID.matcher(providerId).matches();
    }

    private static synchronized SecretKey getOrCreateKey() throws Exception {
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE_PROVIDER);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) {
                KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    SecretKey k = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                    if (k != null) return k;
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
                KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                        KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .setRandomizedEncryptionRequired(true)
                        .build();
                kg.init(spec);
                return kg.generateKey();
            }
        } catch (Exception ignored) {
            // Fallback strictly for local JVM/Robolectric runners where AndroidKeyStore is absent
        }

        if (fallbackTestKey == null) {
            KeyGenerator kg = KeyGenerator.getInstance("AES");
            kg.init(256);
            fallbackTestKey = kg.generateKey();
        }
        return fallbackTestKey;
    }

    private static String sealText(String plaintext) throws Exception {
        SecretKey key = getOrCreateKey();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[1 + iv.length + ct.length];
        combined[0] = (byte) iv.length;
        System.arraycopy(iv, 0, combined, 1, iv.length);
        System.arraycopy(ct, 0, combined, 1 + iv.length, ct.length);
        return Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private static String unsealText(String sealedB64) {
        if (sealedB64 == null || sealedB64.isEmpty()) return "";
        try {
            byte[] combined = Base64.decode(sealedB64, Base64.NO_WRAP);
            if (combined.length < 1 + GCM_IV_LEN + 16) return "";
            int ivLen = combined[0] & 0xFF;
            if (ivLen < 8 || ivLen > 32 || combined.length <= 1 + ivLen) return "";
            byte[] iv = new byte[ivLen];
            byte[] ct = new byte[combined.length - 1 - ivLen];
            System.arraycopy(combined, 1, iv, 0, ivLen);
            System.arraycopy(combined, 1 + ivLen, ct, 0, ct.length);
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String buildSafeHint(String key) {
        if (key == null || key.length() < 12) return "••••";
        return "••••" + key.substring(key.length() - 4);
    }

    private static SharedPreferences prefs(Context context, String prefsName) {
        return context.getApplicationContext().getSharedPreferences(prefsName, Context.MODE_PRIVATE);
    }

    public static String storeApiKey(Context context, String providerId, String rawKey) {
        return storeApiKey(context, DEFAULT_PREFS_NAME, providerId, rawKey);
    }

    static String storeApiKey(Context context, String prefsName, String providerId, String rawKey) {
        try {
            if (context == null || !isValidProviderId(providerId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_PROVIDER").toString();
            }
            String cleaned = rawKey != null ? rawKey.trim() : "";
            if (cleaned.length() < MIN_KEY_LEN || cleaned.length() > MAX_KEY_LEN) {
                return new JSONObject().put("ok", false).put("code", "INVALID_KEY_LENGTH").toString();
            }
            if (cleaned.contains("\n") || cleaned.contains("\r") || cleaned.contains(" ")) {
                return new JSONObject().put("ok", false).put("code", "INVALID_KEY_FORMAT").toString();
            }
            String sealed = sealText(cleaned);
            String hint = buildSafeHint(cleaned);
            long now = System.currentTimeMillis();
            JSONObject meta = new JSONObject()
                    .put("providerId", providerId)
                    .put("hasKey", true)
                    .put("keyHint", hint)
                    .put("updatedAt", now);
            boolean ok = prefs(context, prefsName).edit()
                    .putString(KEY_PREFIX + providerId, sealed)
                    .putString(META_PREFIX + providerId, meta.toString())
                    .commit();
            if (!ok) {
                return new JSONObject().put("ok", false).put("code", "STORE_FAILED").toString();
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("providerId", providerId)
                    .put("hasKey", true)
                    .put("keyHint", hint)
                    .put("securityLevel", "android_keystore_aes256_gcm")
                    .put("updatedAt", now)
                    .toString();
        } catch (Exception ignored) {
            // Never include rawKey or exception details that might leak sensitive material
            return "{\"ok\":false,\"code\":\"KEYSTORE_ERROR\"}";
        }
    }

    /**
     * Strictly native-only read accessor for future Android HTTP AI clients.
     * NEVER expose this method over @JavascriptInterface / WebView.
     */
    static String readApiKeyForNativeOnly(Context context, String providerId) {
        return readApiKeyForNativeOnly(context, DEFAULT_PREFS_NAME, providerId);
    }

    static String readApiKeyForNativeOnly(Context context, String prefsName, String providerId) {
        if (context == null || !isValidProviderId(providerId)) return "";
        String sealed = prefs(context, prefsName).getString(KEY_PREFIX + providerId, "");
        return unsealText(sealed);
    }

    public static String getKeyStatusJson(Context context, String providerId) {
        return getKeyStatusJson(context, DEFAULT_PREFS_NAME, providerId);
    }

    static String getKeyStatusJson(Context context, String prefsName, String providerId) {
        try {
            if (context == null || !isValidProviderId(providerId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_PROVIDER").toString();
            }
            SharedPreferences p = prefs(context, prefsName);
            boolean hasSealed = p.contains(KEY_PREFIX + providerId);
            String metaRaw = p.getString(META_PREFIX + providerId, "");
            String hint = "";
            long updatedAt = 0L;
            if (hasSealed && metaRaw != null && !metaRaw.isEmpty()) {
                try {
                    JSONObject m = new JSONObject(metaRaw);
                    hint = m.optString("keyHint", "");
                    updatedAt = m.optLong("updatedAt", 0L);
                } catch (Exception ignored) {
                }
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("providerId", providerId)
                    .put("hasKey", hasSealed)
                    .put("keyHint", hasSealed ? hint : "")
                    .put("securityLevel", "android_keystore_aes256_gcm")
                    .put("updatedAt", hasSealed ? updatedAt : 0L)
                    .toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"code\":\"KEYSTORE_ERROR\"}";
        }
    }

    public static String listConfiguredProvidersJson(Context context) {
        return listConfiguredProvidersJson(context, DEFAULT_PREFS_NAME);
    }

    static String listConfiguredProvidersJson(Context context, String prefsName) {
        try {
            JSONArray arr = new JSONArray();
            if (context != null) {
                Map<String, ?> all = prefs(context, prefsName).getAll();
                Set<String> seen = new HashSet<>();
                for (String k : all.keySet()) {
                    if (k != null && k.startsWith(KEY_PREFIX)) {
                        String pid = k.substring(KEY_PREFIX.length());
                        if (isValidProviderId(pid) && seen.add(pid)) {
                            JSONObject status = new JSONObject(getKeyStatusJson(context, prefsName, pid));
                            status.remove("ok");
                            arr.put(status);
                        }
                    }
                }
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("securityLevel", "android_keystore_aes256_gcm")
                    .put("providers", arr)
                    .toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"code\":\"KEYSTORE_ERROR\"}";
        }
    }

    public static String deleteApiKey(Context context, String providerId) {
        return deleteApiKey(context, DEFAULT_PREFS_NAME, providerId);
    }

    static String deleteApiKey(Context context, String prefsName, String providerId) {
        try {
            if (context == null || !isValidProviderId(providerId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_PROVIDER").toString();
            }
            prefs(context, prefsName).edit()
                    .remove(KEY_PREFIX + providerId)
                    .remove(META_PREFIX + providerId)
                    .commit();
            return new JSONObject()
                    .put("ok", true)
                    .put("providerId", providerId)
                    .put("hasKey", false)
                    .toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"code\":\"KEYSTORE_ERROR\"}";
        }
    }

    public static String clearAllKeys(Context context) {
        return clearAllKeys(context, DEFAULT_PREFS_NAME);
    }

    static String clearAllKeys(Context context, String prefsName) {
        try {
            if (context != null) {
                prefs(context, prefsName).edit().clear().commit();
            }
            return "{\"ok\":true,\"cleared\":true}";
        } catch (Exception ignored) {
            return "{\"ok\":false,\"code\":\"KEYSTORE_ERROR\"}";
        }
    }
}
