package com.smarttestsheet.app;

import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Reliable, offline, OOM-safe native image decoder and normalizer.
 * Supports JPEG, PNG, WebP, GIF, and Samsung/Xiaomi HEIC/HEIF photographs via
 * Android ImageDecoder (API 28+) with automatic EXIF orientation and sRGB normalization,
 * plus pure-Java EXIF fallback for API 26-27.
 */
public final class SmartImageProcessor {
    public static final int MAX_INPUT_BYTES = 25 * 1024 * 1024; // 25 MB for modern 50MP-200MP phones
    public static final int MAX_FULL_BYTES = 1200 * 1024;       // <= 1.2 MB stored JPEG for fast offline/E2EE sync
    public static final int MAX_THUMB_BYTES = SmartMediaStore.MAX_THUMB_BYTES;
    public static final int MAX_FULL_DIM = 1920;
    public static final int MAX_THUMB_DIM = 360;
    private static final int HEADER_INSPECT_BYTES = 4096;

    private SmartImageProcessor() {
    }

    public static final class ProcessException extends Exception {
        public final String code;

        public ProcessException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    public static final class ProcessedImage {
        public final byte[] fullBytes;
        public final byte[] thumbBytes;
        public final int width;
        public final int height;
        public final int thumbWidth;
        public final int thumbHeight;
        public final String sourceMime;
        public final String normalizedMime;
        public final boolean normalized;
        public final long origBytes;

        ProcessedImage(byte[] fullBytes, byte[] thumbBytes, int width, int height,
                       int thumbWidth, int thumbHeight, String sourceMime, long origBytes) {
            this.fullBytes = fullBytes;
            this.thumbBytes = thumbBytes;
            this.width = width;
            this.height = height;
            this.thumbWidth = thumbWidth;
            this.thumbHeight = thumbHeight;
            this.sourceMime = sourceMime;
            this.normalizedMime = "image/jpeg";
            this.normalized = !"image/jpeg".equals(sourceMime);
            this.origBytes = origBytes;
        }

        public JSONObject toResultJson(String source) {
            JSONObject obj = new JSONObject();
            try {
                obj.put("ok", true)
                        .put("source", source != null ? source : "gallery")
                        .put("sourceMime", sourceMime)
                        .put("mime", normalizedMime)
                        .put("normalized", normalized)
                        .put("origBytes", origBytes)
                        .put("bytes", fullBytes.length)
                        .put("thumbBytes", thumbBytes.length)
                        .put("w", width)
                        .put("h", height)
                        .put("thumbW", thumbWidth)
                        .put("thumbH", thumbHeight)
                        .put("fullDataUrl", "data:image/jpeg;base64," + Base64.encodeToString(fullBytes, Base64.NO_WRAP))
                        .put("thumbDataUrl", "data:image/jpeg;base64," + Base64.encodeToString(thumbBytes, Base64.NO_WRAP));
            } catch (Exception ignored) {
            }
            return obj;
        }
    }

    public static ProcessedImage processUri(Context context, Uri uri) throws ProcessException {
        if (context == null || uri == null) {
            throw new ProcessException("INVALID_URI", "آدرس تصویر نامعتبر است.");
        }
        ContentResolver cr = context.getContentResolver();
        File procDir = new File(context.getApplicationContext().getCacheDir(), "img_proc");
        if (!procDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            procDir.mkdirs();
        }
        File temp = new File(procDir, "in_" + System.nanoTime() + ".bin");
        long total = 0L;
        try (InputStream is = cr.openInputStream(uri)) {
            if (is == null) {
                throw new ProcessException("READ_FAILED", "امکان خواندن فایل تصویر وجود ندارد.");
            }
            try (FileOutputStream fos = new FileOutputStream(temp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_INPUT_BYTES) {
                        throw new ProcessException("TOO_LARGE", "حجم تصویر بیش از حد مجاز (۲۵ مگابایت) است.");
                    }
                    fos.write(buf, 0, n);
                }
                fos.flush();
            }
            if (total <= 0L) {
                throw new ProcessException("EMPTY_FILE", "فایل تصویر انتخاب‌شده خالی است.");
            }
            return decodeAndNormalizeFile(temp, total);
        } catch (ProcessException pe) {
            throw pe;
        } catch (SecurityException se) {
            throw new ProcessException("PERMISSION_DENIED", "دسترسی به فایل تصویر مسدود شد. لطفاً دوباره تصویر را انتخاب کنید.");
        } catch (IOException ioe) {
            throw new ProcessException("READ_FAILED", "خطا در خواندن فایل تصویر از حافظه.");
        } finally {
            if (temp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                temp.delete();
            }
        }
    }

    public static ProcessedImage processBytes(byte[] raw, File cacheDir) throws ProcessException {
        if (raw == null || raw.length == 0) {
            throw new ProcessException("EMPTY_FILE", "فایل تصویر انتخاب‌شده خالی است.");
        }
        if (raw.length > MAX_INPUT_BYTES) {
            throw new ProcessException("TOO_LARGE", "حجم تصویر بیش از حد مجاز (۲۵ مگابایت) است.");
        }
        File procDir = cacheDir != null ? cacheDir : new File(System.getProperty("java.io.tmpdir", "."));
        if (!procDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            procDir.mkdirs();
        }
        File temp = new File(procDir, "in_b_" + System.nanoTime() + ".bin");
        try (FileOutputStream fos = new FileOutputStream(temp)) {
            fos.write(raw);
            fos.flush();
            return decodeAndNormalizeFile(temp, raw.length);
        } catch (ProcessException pe) {
            throw pe;
        } catch (IOException e) {
            throw new ProcessException("IO_ERROR", "خطا در پردازش موقت تصویر.");
        } finally {
            if (temp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                temp.delete();
            }
        }
    }

    public static ProcessedImage decodeAndNormalizeFile(File file, long origBytes) throws ProcessException {
        byte[] header = readHeader(file, HEADER_INSPECT_BYTES);
        String sourceMime = SmartMediaStore.detectImageFormat(header);
        if (sourceMime == null) {
            throw new ProcessException("UNSUPPORTED_FORMAT",
                    "فرمت فایل پشتیبانی نمی‌شود یا محتوای آن تصویر معتبر (JPG / PNG / WebP / GIF / HEIC / HEIF) نیست.");
        }
        if ("image/heic-sequence".equals(sourceMime) || "image/heif-sequence".equals(sourceMime)) {
            throw new ProcessException("HEIC_SEQUENCE_UNSUPPORTED",
                    "تصاویر متحرک یا توالی HEIC/HEIF پشتیبانی نمی‌شوند. لطفاً یک عکس ثابت انتخاب کنید.");
        }
        if ("image/avif".equals(sourceMime)) {
            throw new ProcessException("AVIF_UNSUPPORTED",
                    "فرمت AVIF در حال حاضر پشتیبانی نمی‌شود. لطفاً تصویر JPG، PNG، WebP، GIF یا HEIC انتخاب کنید.");
        }

        Bitmap decoded = null;
        Bitmap normalized = null;
        Bitmap thumb = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                decoded = decodeWithImageDecoder(file, sourceMime);
            } else {
                decoded = decodeLegacyBitmapFactory(file, sourceMime);
            }
            if (decoded == null || decoded.getWidth() <= 0 || decoded.getHeight() <= 0) {
                throw new ProcessException("DECODE_FAILED", "فایل تصویر خراب است یا قابل رمزگشایی نیست.");
            }

            // Composite onto solid white background so transparent PNG/WebP/GIF convert cleanly to JPEG
            normalized = toWhiteBackgroundScaled(decoded, MAX_FULL_DIM);
            if (normalized != decoded) {
                decoded.recycle();
                decoded = null;
            }

            byte[] fullBytes = compressFullJpeg(normalized);
            int finalW = normalized.getWidth();
            int finalH = normalized.getHeight();
            if (fullBytes == null || fullBytes.length == 0 || fullBytes.length > MAX_FULL_BYTES) {
                throw new ProcessException("COMPRESS_FAILED", "حتی پس از فشرده‌سازی، حجم تصویر بیش از حد مجاز است.");
            }

            // If compressFullJpeg had to downscale dimensions, read actual encoded bounds
            BitmapFactory.Options outBounds = new BitmapFactory.Options();
            outBounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(fullBytes, 0, fullBytes.length, outBounds);
            if (outBounds.outWidth > 0 && outBounds.outHeight > 0) {
                finalW = outBounds.outWidth;
                finalH = outBounds.outHeight;
            }

            thumb = toWhiteBackgroundScaled(normalized, MAX_THUMB_DIM);
            byte[] thumbBytes = compressJpeg(thumb, 76);
            if (thumbBytes.length > MAX_THUMB_BYTES) {
                thumbBytes = compressJpeg(thumb, 58);
            }
            if (thumbBytes.length > MAX_THUMB_BYTES) {
                Bitmap smaller = toWhiteBackgroundScaled(thumb, 240);
                if (smaller != thumb) {
                    thumb.recycle();
                    thumb = smaller;
                }
                thumbBytes = compressJpeg(thumb, 60);
            }
            if (thumbBytes.length == 0 || thumbBytes.length > MAX_THUMB_BYTES) {
                throw new ProcessException("COMPRESS_FAILED", "ساخت پیش‌نمایش تصویر ناموفق بود.");
            }

            return new ProcessedImage(
                    fullBytes,
                    thumbBytes,
                    finalW,
                    finalH,
                    thumb.getWidth(),
                    thumb.getHeight(),
                    sourceMime,
                    origBytes
            );
        } catch (ProcessException pe) {
            throw pe;
        } catch (OutOfMemoryError oom) {
            throw new ProcessException("OUT_OF_MEMORY", "حافظه دستگاه برای پردازش این تصویر کافی نیست. لطفاً تصویر کوچک‌تری انتخاب کنید.");
        } finally {
            if (thumb != null && thumb != normalized && !thumb.isRecycled()) thumb.recycle();
            if (normalized != null && normalized != decoded && !normalized.isRecycled()) normalized.recycle();
            if (decoded != null && !decoded.isRecycled()) decoded.recycle();
        }
    }

    private static Bitmap decodeWithImageDecoder(File file, String sourceMime) throws ProcessException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null;
        try {
            ImageDecoder.Source src = ImageDecoder.createSource(file);
            return ImageDecoder.decodeBitmap(src, (decoder, info, source) -> {
                int w = info.getSize().getWidth();
                int h = info.getSize().getHeight();
                if (w > 0 && h > 0) {
                    int maxEdge = Math.max(w, h);
                    if (maxEdge > MAX_FULL_DIM) {
                        float scale = (float) MAX_FULL_DIM / (float) maxEdge;
                        int tw = Math.max(1, Math.round(w * scale));
                        int th = Math.max(1, Math.round(h * scale));
                        decoder.setTargetSize(tw, th);
                    }
                }
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                decoder.setMemorySizePolicy(ImageDecoder.MEMORY_POLICY_LOW_RAM);
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
            });
        } catch (IOException | RuntimeException e) {
            // Fall back to BitmapFactory on devices where vendor ImageDecoder rejects edge-case HEIC/JPEG files
            try {
                Bitmap fallback = decodeLegacyBitmapFactory(file, sourceMime);
                if (fallback != null) return fallback;
            } catch (ProcessException ignored) {
            }
            if ("image/heic".equals(sourceMime) || "image/heif".equals(sourceMime)) {
                throw new ProcessException("HEIC_DECODE_FAILED",
                        "این فایل HEIC/HEIF روی این دستگاه قابل رمزگشایی نیست. لطفاً از گزینه «گرفتن عکس با دوربین» استفاده کنید یا عکس را با فرمت JPG انتخاب نمایید.");
            }
            throw new ProcessException("DECODE_FAILED", "فایل تصویر خراب است یا فرمت آن قابل خواندن نیست.");
        }
    }

    private static Bitmap decodeLegacyBitmapFactory(File file, String sourceMime) throws ProcessException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            if ("image/heic".equals(sourceMime) || "image/heif".equals(sourceMime)) {
                throw new ProcessException("HEIC_UNSUPPORTED_OS",
                        "نسخه اندروید این دستگاه از رمزگشایی آفلاین HEIC/HEIF پشتیبانی نمی‌کند. لطفاً از دوربین برنامه استفاده کنید یا تصویر JPG/PNG انتخاب نمایید.");
            }
            throw new ProcessException("DECODE_FAILED", "فایل تصویر خراب یا نامعتبر است.");
        }

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = computeSampleSize(bounds.outWidth, bounds.outHeight, MAX_FULL_DIM);
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
        if (bmp == null) {
            throw new ProcessException("DECODE_FAILED", "امکان رمزگشایی تصویر وجود ندارد.");
        }

        if ("image/jpeg".equals(sourceMime)) {
            int orientation = readJpegExifOrientation(file);
            if (orientation != 1) {
                Bitmap rotated = applyExifOrientation(bmp, orientation);
                if (rotated != bmp) {
                    bmp.recycle();
                    bmp = rotated;
                }
            }
        }
        return bmp;
    }

    private static int computeSampleSize(int w, int h, int maxDim) {
        int sample = 1;
        int longest = Math.max(w, h);
        while (longest / sample > maxDim * 2) {
            sample *= 2;
        }
        return Math.max(1, sample);
    }

    private static Bitmap toWhiteBackgroundScaled(Bitmap src, int maxDim) {
        int sw = src.getWidth();
        int sh = src.getHeight();
        float scale = Math.min(1f, (float) maxDim / (float) Math.max(sw, sh));
        int tw = Math.max(1, Math.round(sw * scale));
        int th = Math.max(1, Math.round(sh * scale));
        Bitmap out = Bitmap.createBitmap(tw, th, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawColor(Color.WHITE);
        Matrix m = new Matrix();
        m.setScale((float) tw / (float) sw, (float) th / (float) sh);
        canvas.drawBitmap(src, m, null);
        return out;
    }

    private static byte[] compressJpeg(Bitmap bmp, int quality) {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, quality, bos);
        return bos.toByteArray();
    }

    private static byte[] compressFullJpeg(Bitmap normalized) {
        byte[] out = compressJpeg(normalized, 84);
        if (out.length <= MAX_FULL_BYTES) return out;

        int[][] tries = {
                {1600, 78},
                {1280, 74},
                {1024, 68},
                {800, 62},
                {640, 56}
        };
        for (int[] t : tries) {
            Bitmap resized = toWhiteBackgroundScaled(normalized, t[0]);
            out = compressJpeg(resized, t[1]);
            if (resized != normalized && !resized.isRecycled()) {
                resized.recycle();
            }
            if (out.length <= MAX_FULL_BYTES) {
                return out;
            }
        }
        return out;
    }

    private static byte[] readHeader(File file, int maxBytes) throws ProcessException {
        try (FileInputStream fis = new FileInputStream(file)) {
            int toRead = (int) Math.min(Math.max(file.length(), 0L), maxBytes);
            byte[] buf = new byte[toRead];
            int off = 0;
            while (off < toRead) {
                int n = fis.read(buf, off, toRead - off);
                if (n < 0) break;
                off += n;
            }
            if (off < toRead) {
                byte[] trimmed = new byte[off];
                System.arraycopy(buf, 0, trimmed, 0, off);
                return trimmed;
            }
            return buf;
        } catch (IOException e) {
            throw new ProcessException("READ_FAILED", "خطا در خواندن سرآیند فایل تصویر.");
        }
    }

    /**
     * Pure-Java EXIF Orientation reader (tag 0x0112 inside APP1 TIFF IFD0).
     * Works identically on API 26+ and Robolectric with zero extra dependencies.
     */
    public static int readJpegExifOrientation(File file) {
        try {
            byte[] data = readHeader(file, 65536);
            return readJpegExifOrientation(data);
        } catch (Exception e) {
            return 1;
        }
    }

    public static int readJpegExifOrientation(byte[] data) {
        if (data == null || data.length < 14) return 1;
        if ((data[0] & 0xFF) != 0xFF || (data[1] & 0xFF) != 0xD8) return 1;
        int pos = 2;
        while (pos + 4 <= data.length) {
            if ((data[pos] & 0xFF) != 0xFF) return 1;
            int marker = data[pos + 1] & 0xFF;
            pos += 2;
            if (marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
            if (marker == 0xDA || marker == 0xD9) break; // SOS or EOI
            if (pos + 2 > data.length) break;
            int segLen = ((data[pos] & 0xFF) << 8) | (data[pos + 1] & 0xFF);
            if (segLen < 2 || pos + segLen > data.length) break;
            if (marker == 0xE1 && segLen >= 14
                    && data[pos + 2] == 'E' && data[pos + 3] == 'x'
                    && data[pos + 4] == 'i' && data[pos + 5] == 'f'
                    && data[pos + 6] == 0 && data[pos + 7] == 0) {
                int tiff = pos + 8;
                int tiffEnd = pos + segLen;
                if (tiff + 8 > tiffEnd) return 1;
                boolean le;
                if (data[tiff] == 'I' && data[tiff + 1] == 'I') le = true;
                else if (data[tiff] == 'M' && data[tiff + 1] == 'M') le = false;
                else return 1;
                int magic = readU16(data, tiff + 2, le);
                if (magic != 0x002A) return 1;
                int ifd0Off = readU32(data, tiff + 4, le);
                int ifd = tiff + ifd0Off;
                if (ifd < tiff || ifd + 2 > tiffEnd) return 1;
                int count = readU16(data, ifd, le);
                for (int i = 0; i < count; i++) {
                    int entry = ifd + 2 + i * 12;
                    if (entry + 12 > tiffEnd) break;
                    int tag = readU16(data, entry, le);
                    if (tag == 0x0112) {
                        int val = readU16(data, entry + 8, le);
                        return (val >= 1 && val <= 8) ? val : 1;
                    }
                }
                return 1;
            }
            pos += segLen;
        }
        return 1;
    }

    private static int readU16(byte[] b, int off, boolean le) {
        if (le) return (b[off] & 0xFF) | ((b[off + 1] & 0xFF) << 8);
        return ((b[off] & 0xFF) << 8) | (b[off + 1] & 0xFF);
    }

    private static int readU32(byte[] b, int off, boolean le) {
        if (le) {
            return (b[off] & 0xFF)
                    | ((b[off + 1] & 0xFF) << 8)
                    | ((b[off + 2] & 0xFF) << 16)
                    | ((b[off + 3] & 0xFF) << 24);
        }
        return ((b[off] & 0xFF) << 24)
                | ((b[off + 1] & 0xFF) << 16)
                | ((b[off + 2] & 0xFF) << 8)
                | (b[off + 3] & 0xFF);
    }

    public static Bitmap applyExifOrientation(Bitmap src, int orientation) {
        Matrix m = new Matrix();
        switch (orientation) {
            case 2: m.setScale(-1, 1); break;
            case 3: m.setRotate(180); break;
            case 4: m.setRotate(180); m.postScale(-1, 1); break;
            case 5: m.setRotate(90); m.postScale(-1, 1); break;
            case 6: m.setRotate(90); break;
            case 7: m.setRotate(-90); m.postScale(-1, 1); break;
            case 8: m.setRotate(-90); break;
            default: return src;
        }
        try {
            return Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, true);
        } catch (OutOfMemoryError e) {
            return src;
        }
    }
}
