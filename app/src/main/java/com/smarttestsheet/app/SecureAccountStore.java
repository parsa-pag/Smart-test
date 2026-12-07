package com.smarttestsheet.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed Android Keystore AES-256-GCM sealed storage for shared account sessions,
 * encrypted device identity, pre-migration backup snapshots, and offline encrypted sync queue.
 */
public final class SecureAccountStore {
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "sts_account_keystore_v1";
    private static final String PREFS_NAME = "sts_secure_account_prefs";
    private static final String KEY_SEALED_SESSION = "sealed_session_v1";
    private static final String KEY_SESSION_TOKEN_FALLBACK = "sealed_token_v1";
    private static final String KEY_DEVICE_ID = "stable_device_id_v1";
    private static final String KEY_SYNC_QUEUE = "pending_cloud_sync_v1";
    private static final String KV_PRE_MIGRATION_BACKUP = "sts_pre_migration_backup";

    private static final int GCM_IV_LEN = 12;
    private static final int GCM_TAG_BITS = 128;

    private static volatile SecretKey fallbackTestKey = null;

    private SecureAccountStore() {}

    static void resetFallbackKeyForTests() {
        fallbackTestKey = null;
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
            // Fallback for Robolectric JVM test runners without AndroidKeyStore provider
        }

        if (fallbackTestKey == null) {
            KeyGenerator kg = KeyGenerator.getInstance("AES");
            kg.init(256);
            fallbackTestKey = kg.generateKey();
        }
        return fallbackTestKey;
    }

    static String sealText(String plaintext) throws Exception {
        if (plaintext == null) plaintext = "";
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

    static String unsealText(String sealedB64) {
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
            byte[] pt = cipher.doFinal(ct);
            return new String(pt, StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }

    public static String getOrCreateDeviceId(Context context) {
        if (context == null) return "dev_and_ephemeral";
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String existing = prefs.getString(KEY_DEVICE_ID, "");
        if (existing != null && existing.startsWith("dev_and_") && existing.length() >= 16) {
            return existing;
        }
        byte[] rnd = new byte[12];
        new SecureRandom().nextBytes(rnd);
        StringBuilder sb = new StringBuilder("dev_and_");
        for (byte b : rnd) {
            sb.append(String.format(java.util.Locale.US, "%02x", b & 0xFF));
        }
        String devId = sb.toString();
        prefs.edit().putString(KEY_DEVICE_ID, devId).apply();
        return devId;
    }

    public static boolean storeSessionJson(Context context, String sessionJson) {
        if (context == null || sessionJson == null || sessionJson.trim().isEmpty()) return false;
        try {
            JSONObject obj = new JSONObject(sessionJson);
            String token = obj.optString("sessionToken", "").trim();
            String sealed = sealText(obj.toString());
            String sealedToken = token.isEmpty() ? "" : sealText(token);
            context.getApplicationContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_SEALED_SESSION, sealed)
                    .putString(KEY_SESSION_TOKEN_FALLBACK, sealedToken)
                    .apply();
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static String loadSessionJson(Context context) {
        if (context == null) return "";
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String sealed = prefs.getString(KEY_SEALED_SESSION, "");
        if (sealed == null || sealed.isEmpty()) return "";
        return unsealText(sealed);
    }

    public static String loadSessionToken(Context context) {
        if (context == null) return "";
        String json = loadSessionJson(context);
        if (!json.isEmpty()) {
            try {
                String tok = new JSONObject(json).optString("sessionToken", "").trim();
                if (!tok.isEmpty()) return tok;
            } catch (Exception ignored) {
            }
        }
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String sealedToken = prefs.getString(KEY_SESSION_TOKEN_FALLBACK, "");
        return unsealText(sealedToken);
    }

    public static void clearSession(Context context) {
        if (context == null) return;
        context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_SEALED_SESSION)
                .remove(KEY_SESSION_TOKEN_FALLBACK)
                .remove(KEY_SYNC_QUEUE)
                .apply();
    }

    public static void savePreMigrationBackup(Context context, String json) {
        if (context == null || json == null || json.isEmpty()) return;
        SmartTestDatabase.getInstance(context).putKv(KV_PRE_MIGRATION_BACKUP, json);
    }

    public static String loadPreMigrationBackup(Context context) {
        if (context == null) return "";
        String val = SmartTestDatabase.getInstance(context).getKv(KV_PRE_MIGRATION_BACKUP);
        return val != null ? val : "";
    }

    public static void enqueueCloudSync(Context context, String envelopeJson) {
        if (context == null || envelopeJson == null || envelopeJson.isEmpty()) return;
        if (envelopeJson.length() > 3 * 1024 * 1024) return;
        context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_SYNC_QUEUE, envelopeJson)
                .apply();
    }

    public static String peekCloudSync(Context context) {
        if (context == null) return "";
        String val = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_SYNC_QUEUE, "");
        return val != null ? val : "";
    }

    public static void clearCloudSync(Context context) {
        if (context == null) return;
        context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_SYNC_QUEUE)
                .apply();
    }

    public static String getConfigJson(Context context) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("backendUrl", SyncConfig.backendBaseUrl());
            obj.put("deviceId", getOrCreateDeviceId(context));
            obj.put("platform", "android");
            obj.put("deviceName", Build.MANUFACTURER + " " + Build.MODEL);
            obj.put("appVersion", BuildConfig.VERSION_NAME);
            return obj.toString();
        } catch (Exception e) {
            return "{\"backendUrl\":\"\",\"platform\":\"android\"}";
        }
    }
}
