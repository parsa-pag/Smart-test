package com.smarttestsheet.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Security-hardened, zero-dependency ContentProvider scoped exclusively to
 * app-private cacheDir/camera_captures/ for temporary ACTION_IMAGE_CAPTURE outputs.
 * Never exposes filesDir, media/, or arbitrary filesystem paths.
 */
public class CameraCaptureProvider extends ContentProvider {
    public static final String SUBDIR = "camera_captures";
    private static final long STALE_TEMP_MS = 2L * 60L * 60L * 1000L; // 2 hours
    private static final Pattern SAFE_CAPTURE_NAME =
            Pattern.compile("^cam_[0-9]{10,16}_[a-z0-9]{4,12}\\.jpg$");
    private static final SecureRandom RNG = new SecureRandom();
    private static final String[] DEFAULT_PROJECTION = {
            OpenableColumns.DISPLAY_NAME,
            OpenableColumns.SIZE
    };

    public static String getAuthority(Context context) {
        return context.getPackageName() + ".camera_capture";
    }

    public static File getCaptureDir(Context context) {
        File dir = new File(context.getApplicationContext().getCacheDir(), SUBDIR);
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    public static File createTempCameraFile(Context context) throws IOException {
        pruneStaleTempFiles(context);
        File dir = getCaptureDir(context);
        String nonce = String.format(Locale.US, "%08x", RNG.nextInt());
        String name = "cam_" + System.currentTimeMillis() + "_" + nonce + ".jpg";
        if (!SAFE_CAPTURE_NAME.matcher(name).matches()) {
            throw new IOException("Generated capture filename rejected");
        }
        File file = resolveSafeFile(context, name);
        if (!file.exists() && !file.createNewFile()) {
            throw new IOException("Unable to create temporary camera file");
        }
        return file;
    }

    public static Uri uriForFile(Context context, File file) throws IOException {
        String name = file.getName();
        if (!SAFE_CAPTURE_NAME.matcher(name).matches()) {
            throw new SecurityException("Invalid capture filename");
        }
        // Validate canonical path before issuing URI
        resolveSafeFile(context, name);
        return new Uri.Builder()
                .scheme("content")
                .authority(getAuthority(context))
                .appendPath(name)
                .build();
    }

    public static void deleteQuietly(File file) {
        if (file == null) return;
        try {
            if (file.exists()) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        } catch (Exception ignored) {
        }
    }

    public static void pruneStaleTempFiles(Context context) {
        try {
            File dir = getCaptureDir(context);
            File[] files = dir.listFiles();
            if (files == null) return;
            long cutoff = System.currentTimeMillis() - STALE_TEMP_MS;
            for (File f : files) {
                if (f.isFile() && f.lastModified() < cutoff) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Exception ignored) {
        }
    }

    public static boolean isOwnedCaptureFile(Context context, File file) {
        if (context == null || file == null) return false;
        try {
            if (!SAFE_CAPTURE_NAME.matcher(file.getName()).matches()) return false;
            File safe = resolveSafeFile(context, file.getName());
            return safe.getCanonicalPath().equals(file.getCanonicalPath());
        } catch (Exception e) {
            return false;
        }
    }

    private static File resolveSafeFile(Context context, String name) throws IOException {
        if (name == null || !SAFE_CAPTURE_NAME.matcher(name).matches()) {
            throw new SecurityException("Capture path rejected");
        }
        File dir = getCaptureDir(context);
        String dirCanonical = dir.getCanonicalPath();
        String prefix = dirCanonical.endsWith(File.separator)
                ? dirCanonical
                : dirCanonical + File.separator;
        File target = new File(dir, name);
        if (!target.getCanonicalPath().startsWith(prefix)) {
            throw new SecurityException("Path traversal blocked");
        }
        return target;
    }

    private File resolveFromUri(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null || uri == null) {
            throw new FileNotFoundException("Provider unavailable");
        }
        String name = uri.getLastPathSegment();
        if (name == null || uri.getPathSegments() == null || uri.getPathSegments().size() != 1) {
            throw new FileNotFoundException("Invalid URI");
        }
        try {
            return resolveSafeFile(ctx, name);
        } catch (IOException | SecurityException e) {
            throw new FileNotFoundException("Blocked URI");
        }
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        try {
            File file = resolveFromUri(uri);
            String[] cols = (projection != null && projection.length > 0) ? projection : DEFAULT_PROJECTION;
            MatrixCursor cursor = new MatrixCursor(cols, 1);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                    row[i] = file.getName();
                } else if (OpenableColumns.SIZE.equals(cols[i])) {
                    row[i] = file.isFile() ? file.length() : 0L;
                } else {
                    row[i] = null;
                }
            }
            cursor.addRow(row);
            return cursor;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override
    public String getType(Uri uri) {
        return "image/jpeg";
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Insert not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        try {
            File file = resolveFromUri(uri);
            return file.exists() && file.delete() ? 1 : 0;
        } catch (FileNotFoundException e) {
            return 0;
        }
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Update not supported");
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveFromUri(uri);
        int fileMode;
        if ("r".equals(mode)) {
            fileMode = ParcelFileDescriptor.MODE_READ_ONLY;
        } else if ("w".equals(mode) || "wt".equals(mode)) {
            fileMode = ParcelFileDescriptor.MODE_WRITE_ONLY
                    | ParcelFileDescriptor.MODE_CREATE
                    | ParcelFileDescriptor.MODE_TRUNCATE;
        } else if ("wa".equals(mode)) {
            fileMode = ParcelFileDescriptor.MODE_WRITE_ONLY
                    | ParcelFileDescriptor.MODE_CREATE
                    | ParcelFileDescriptor.MODE_APPEND;
        } else if ("rw".equals(mode)) {
            fileMode = ParcelFileDescriptor.MODE_READ_WRITE
                    | ParcelFileDescriptor.MODE_CREATE;
        } else if ("rwt".equals(mode)) {
            fileMode = ParcelFileDescriptor.MODE_READ_WRITE
                    | ParcelFileDescriptor.MODE_CREATE
                    | ParcelFileDescriptor.MODE_TRUNCATE;
        } else {
            throw new IllegalArgumentException("Invalid mode: " + mode);
        }
        return ParcelFileDescriptor.open(file, fileMode);
    }
}
