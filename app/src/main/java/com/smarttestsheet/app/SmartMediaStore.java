package com.smarttestsheet.app;

import android.content.Context;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Private, atomic, validated on-device media store for Smart Notes and Flashcards.
 * Stores image blobs under app-private filesDir/media/ so huge Base64 strings never
 * bloat sts_v5_db or frequently synchronized JSON payloads.
 * Requires zero Android storage permissions.
 */
public class SmartMediaStore {
    public static final int MAX_FULL_BYTES = 5 * 1024 * 1024;
    public static final int MAX_THUMB_BYTES = 512 * 1024;
    public static final long MAX_TOTAL_BYTES = 200L * 1024L * 1024L;
    private static final Pattern SAFE_MEDIA_ID = Pattern.compile("^img_[A-Za-z0-9_-]{4,64}$");

    private final File mediaDir;
    private final String mediaDirCanonical;
    private final Object ioLock = new Object();

    public SmartMediaStore(Context context) {
        this.mediaDir = new File(context.getApplicationContext().getFilesDir(), "media");
        if (!this.mediaDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            this.mediaDir.mkdirs();
        }
        String canonical;
        try {
            canonical = this.mediaDir.getCanonicalPath();
        } catch (IOException e) {
            canonical = this.mediaDir.getAbsolutePath();
        }
        this.mediaDirCanonical = canonical;
    }

    public static boolean isValidMediaId(String id) {
        return id != null && SAFE_MEDIA_ID.matcher(id).matches();
    }

    private static String normalizeKind(String kind) {
        if ("thumb".equals(kind)) return "thumb";
        if ("full".equals(kind)) return "full";
        return null;
    }

    private static String detectMimeFromBytes(byte[] data) {
        if (data == null || data.length < 12) return null;
        // JPEG: FF D8 FF
        if ((data[0] & 0xFF) == 0xFF && (data[1] & 0xFF) == 0xD8 && (data[2] & 0xFF) == 0xFF) {
            return "image/jpeg";
        }
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if ((data[0] & 0xFF) == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47
                && data[4] == 0x0D && data[5] == 0x0A && data[6] == 0x1A && data[7] == 0x0A) {
            return "image/png";
        }
        // GIF: GIF87a / GIF89a
        if (data[0] == 'G' && data[1] == 'I' && data[2] == 'F' && data[3] == '8'
                && (data[4] == '7' || data[4] == '9') && data[5] == 'a') {
            return "image/gif";
        }
        // WEBP: RIFF....WEBP
        if (data[0] == 'R' && data[1] == 'I' && data[2] == 'F' && data[3] == 'F'
                && data[8] == 'W' && data[9] == 'E' && data[10] == 'B' && data[11] == 'P') {
            return "image/webp";
        }
        return null;
    }

    private File resolveSafeFile(String name) throws IOException {
        if (!mediaDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            mediaDir.mkdirs();
        }
        File target = new File(mediaDir, name);
        String targetCanonical = target.getCanonicalPath();
        String prefix = mediaDirCanonical.endsWith(File.separator)
                ? mediaDirCanonical
                : mediaDirCanonical + File.separator;
        if (!targetCanonical.startsWith(prefix)) {
            throw new SecurityException("Path traversal blocked");
        }
        return target;
    }

    private long computeTotalBytesLocked(File excludeFile) {
        File[] files = mediaDir.listFiles();
        if (files == null) return 0L;
        long total = 0L;
        String exclName = excludeFile != null ? excludeFile.getName() : null;
        for (File f : files) {
            if (!f.isFile()) continue;
            if (exclName != null && exclName.equals(f.getName())) continue;
            total += Math.max(0L, f.length());
        }
        return total;
    }

    public String putBase64(String id, String kind, String declaredMime, String base64Payload) {
        JSONObject out = new JSONObject();
        try {
            if (!isValidMediaId(id)) {
                out.put("ok", false).put("error", "INVALID_ID");
                return out.toString();
            }
            String normKind = normalizeKind(kind);
            if (normKind == null) {
                out.put("ok", false).put("error", "INVALID_KIND");
                return out.toString();
            }
            if (base64Payload == null || base64Payload.isEmpty()) {
                out.put("ok", false).put("error", "EMPTY_PAYLOAD");
                return out.toString();
            }
            int maxBytes = "thumb".equals(normKind) ? MAX_THUMB_BYTES : MAX_FULL_BYTES;
            // Fast pre-check before decoding Base64
            long estBytes = (base64Payload.length() * 3L) / 4L;
            if (estBytes > maxBytes + 1024L) {
                out.put("ok", false).put("error", "TOO_LARGE");
                return out.toString();
            }
            byte[] decoded;
            try {
                decoded = Base64.decode(base64Payload, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                out.put("ok", false).put("error", "INVALID_BASE64");
                return out.toString();
            }
            if (decoded.length == 0 || decoded.length > maxBytes) {
                out.put("ok", false).put("error", decoded.length == 0 ? "EMPTY_PAYLOAD" : "TOO_LARGE");
                return out.toString();
            }
            String detectedMime = detectMimeFromBytes(decoded);
            if (detectedMime == null) {
                out.put("ok", false).put("error", "UNSUPPORTED_FORMAT");
                return out.toString();
            }
            String safeDeclared = declaredMime == null ? "" : declaredMime.toLowerCase(Locale.US).trim();
            if (!safeDeclared.isEmpty() && !safeDeclared.equals(detectedMime)
                    && !(safeDeclared.equals("image/jpg") && detectedMime.equals("image/jpeg"))) {
                // Trust magic bytes rather than spoofing declared MIME
                safeDeclared = detectedMime;
            }

            synchronized (ioLock) {
                File target = resolveSafeFile(id + "." + normKind + ".bin");
                long used = computeTotalBytesLocked(target);
                if (used + decoded.length > MAX_TOTAL_BYTES) {
                    out.put("ok", false).put("error", "QUOTA_EXCEEDED");
                    return out.toString();
                }
                writeAtomic(target, decoded);
                out.put("ok", true)
                        .put("id", id)
                        .put("kind", normKind)
                        .put("mime", detectedMime)
                        .put("bytes", decoded.length);
                return out.toString();
            }
        } catch (Exception e) {
            try {
                out.put("ok", false).put("error", "IO_ERROR");
            } catch (Exception ignored) {
            }
            return out.toString();
        }
    }

    public String getDataUrl(String id, String kind) {
        if (!isValidMediaId(id)) return null;
        String normKind = normalizeKind(kind);
        if (normKind == null) return null;
        synchronized (ioLock) {
            try {
                File target = resolveSafeFile(id + "." + normKind + ".bin");
                if (!target.isFile() || target.length() <= 0 || target.length() > MAX_FULL_BYTES) {
                    return null;
                }
                byte[] bytes = readAllBytes(target);
                String mime = detectMimeFromBytes(bytes);
                if (mime == null) return null;
                return "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
            } catch (Exception e) {
                return null;
            }
        }
    }

    public boolean exists(String id) {
        if (!isValidMediaId(id)) return false;
        synchronized (ioLock) {
            try {
                File full = resolveSafeFile(id + ".full.bin");
                File thumb = resolveSafeFile(id + ".thumb.bin");
                return full.isFile() && full.length() > 0 || (thumb.isFile() && thumb.length() > 0);
            } catch (Exception e) {
                return false;
            }
        }
    }

    public boolean delete(String id) {
        if (!isValidMediaId(id)) return false;
        synchronized (ioLock) {
            boolean removedAny = false;
            try {
                File full = resolveSafeFile(id + ".full.bin");
                File thumb = resolveSafeFile(id + ".thumb.bin");
                if (full.exists() && full.delete()) removedAny = true;
                if (thumb.exists() && thumb.delete()) removedAny = true;
            } catch (Exception ignored) {
            }
            return removedAny;
        }
    }

    public String listIdsJson() {
        JSONArray arr = new JSONArray();
        Set<String> seen = new HashSet<>();
        synchronized (ioLock) {
            File[] files = mediaDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (name.endsWith(".full.bin")) {
                        String id = name.substring(0, name.length() - ".full.bin".length());
                        if (isValidMediaId(id) && seen.add(id)) arr.put(id);
                    } else if (name.endsWith(".thumb.bin")) {
                        String id = name.substring(0, name.length() - ".thumb.bin".length());
                        if (isValidMediaId(id) && seen.add(id)) arr.put(id);
                    }
                }
            }
        }
        return arr.toString();
    }

    public String getStatsJson() {
        JSONObject out = new JSONObject();
        Set<String> ids = new HashSet<>();
        long bytes = 0L;
        synchronized (ioLock) {
            File[] files = mediaDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile()) continue;
                    bytes += Math.max(0L, f.length());
                    String name = f.getName();
                    if (name.endsWith(".full.bin")) {
                        ids.add(name.substring(0, name.length() - ".full.bin".length()));
                    } else if (name.endsWith(".thumb.bin")) {
                        ids.add(name.substring(0, name.length() - ".thumb.bin".length()));
                    }
                }
            }
        }
        try {
            out.put("count", ids.size())
                    .put("bytes", bytes)
                    .put("maxBytes", MAX_TOTAL_BYTES);
        } catch (Exception ignored) {
        }
        return out.toString();
    }

    private void writeAtomic(File target, byte[] data) throws IOException {
        File tmp = resolveSafeFile("." + target.getName() + "." + System.nanoTime() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(data);
            fos.flush();
            try {
                fos.getFD().sync();
            } catch (Exception ignored) {
            }
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw e;
        }
        if (tmp.renameTo(target)) {
            return;
        }
        // Fallback when renameTo refuses overwrite on certain Android filesystems
        File backup = null;
        try {
            if (target.exists()) {
                backup = resolveSafeFile("." + target.getName() + ".bak");
                if (backup.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    backup.delete();
                }
                if (!target.renameTo(backup)) {
                    throw new IOException("Cannot replace target file atomically");
                }
            }
            if (!tmp.renameTo(target)) {
                if (backup != null && backup.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    backup.renameTo(target);
                }
                throw new IOException("Atomic rename failed");
            }
            if (backup != null && backup.exists()) {
                //noinspection ResultOfMethodCallIgnored
                backup.delete();
            }
        } finally {
            if (tmp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        }
    }

    private static byte[] readAllBytes(File file) throws IOException {
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream bos = new ByteArrayOutputStream((int) Math.min(file.length(), MAX_FULL_BYTES))) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = fis.read(buf)) != -1) {
                bos.write(buf, 0, n);
                if (bos.size() > MAX_FULL_BYTES) {
                    throw new IOException("File exceeded maximum allowed size");
                }
            }
            return bos.toByteArray();
        }
    }
}
