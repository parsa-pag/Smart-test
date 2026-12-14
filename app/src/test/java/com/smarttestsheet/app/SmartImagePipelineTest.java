package com.smarttestsheet.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartImagePipelineTest {
    private Context context;
    private SmartMediaStore store;

    @Before
    public void setUp() {
        context = RuntimeEnvironment.getApplication();
        store = new SmartMediaStore(context);
    }

    private static byte[] makeFtyp(String major, String[] compat, boolean extended) {
        int size = (extended ? 24 : 16) + compat.length * 4;
        byte[] b = new byte[size];
        if (extended) {
            writeU32BE(b, 0, 1);
            writeFourCC(b, 4, "ftyp");
            writeU32BE(b, 8, 0);
            writeU32BE(b, 12, size);
            writeFourCC(b, 16, major);
            writeU32BE(b, 20, 0);
            for (int i = 0; i < compat.length; i++) writeFourCC(b, 24 + i * 4, compat[i]);
        } else {
            writeU32BE(b, 0, size);
            writeFourCC(b, 4, "ftyp");
            writeFourCC(b, 8, major);
            writeU32BE(b, 12, 0);
            for (int i = 0; i < compat.length; i++) writeFourCC(b, 16 + i * 4, compat[i]);
        }
        return b;
    }

    private static void writeU32BE(byte[] b, int off, int v) {
        b[off] = (byte) ((v >>> 24) & 0xFF);
        b[off + 1] = (byte) ((v >>> 16) & 0xFF);
        b[off + 2] = (byte) ((v >>> 8) & 0xFF);
        b[off + 3] = (byte) (v & 0xFF);
    }

    private static void writeFourCC(byte[] b, int off, String s) {
        for (int i = 0; i < 4; i++) b[off + i] = (byte) s.charAt(i);
    }

    private static byte[] makeTestBitmapBytes(int w, int h, Bitmap.CompressFormat fmt, int quality) {
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        c.drawColor(fmt == Bitmap.CompressFormat.PNG ? Color.argb(128, 30, 144, 255) : Color.rgb(40, 100, 220));
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        bmp.compress(fmt, quality, bos);
        bmp.recycle();
        return bos.toByteArray();
    }

    private static byte[] makeJpegWithExif(int orientation, boolean littleEndian) {
        byte[] b = new byte[64];
        b[0] = (byte) 0xFF; b[1] = (byte) 0xD8;
        b[2] = (byte) 0xFF; b[3] = (byte) 0xE1;
        b[4] = 0x00; b[5] = 0x22;
        b[6] = 'E'; b[7] = 'x'; b[8] = 'i'; b[9] = 'f'; b[10] = 0; b[11] = 0;
        int t = 12;
        if (littleEndian) { b[t] = 'I'; b[t + 1] = 'I'; } else { b[t] = 'M'; b[t + 1] = 'M'; }
        putU16(b, t + 2, 0x002A, littleEndian);
        putU32(b, t + 4, 8, littleEndian);
        putU16(b, t + 8, 1, littleEndian);
        putU16(b, t + 10, 0x0112, littleEndian);
        putU16(b, t + 12, 3, littleEndian);
        putU32(b, t + 14, 1, littleEndian);
        putU16(b, t + 18, orientation, littleEndian);
        b[40] = (byte) 0xFF; b[41] = (byte) 0xD9;
        return b;
    }

    private static void putU16(byte[] b, int off, int v, boolean le) {
        if (le) { b[off] = (byte) (v & 0xFF); b[off + 1] = (byte) ((v >>> 8) & 0xFF); }
        else { b[off] = (byte) ((v >>> 8) & 0xFF); b[off + 1] = (byte) (v & 0xFF); }
    }

    private static void putU32(byte[] b, int off, int v, boolean le) {
        if (le) {
            b[off] = (byte) (v & 0xFF); b[off + 1] = (byte) ((v >>> 8) & 0xFF);
            b[off + 2] = (byte) ((v >>> 16) & 0xFF); b[off + 3] = (byte) ((v >>> 24) & 0xFF);
        } else {
            b[off] = (byte) ((v >>> 24) & 0xFF); b[off + 1] = (byte) ((v >>> 16) & 0xFF);
            b[off + 2] = (byte) ((v >>> 8) & 0xFF); b[off + 3] = (byte) (v & 0xFF);
        }
    }

    @Test
    public void detectImageFormat_handlesHeicHeifSequencesAvifAndRejectsVideos() {
        assertEquals("image/jpeg", SmartMediaStore.detectImageFormat(makeTestBitmapBytes(8, 8, Bitmap.CompressFormat.JPEG, 80)));
        assertEquals("image/png", SmartMediaStore.detectImageFormat(makeTestBitmapBytes(8, 8, Bitmap.CompressFormat.PNG, 100)));
        assertEquals("image/gif", SmartMediaStore.detectImageFormat("GIF89a00000000".getBytes(StandardCharsets.US_ASCII)));
        assertEquals("image/webp", SmartMediaStore.detectImageFormat(new byte[]{'R','I','F','F',1,2,3,4,'W','E','B','P'}));

        assertEquals("image/heic", SmartMediaStore.detectImageFormat(makeFtyp("heic", new String[]{"mif1", "heic"}, false)));
        assertEquals("image/heic", SmartMediaStore.detectImageFormat(makeFtyp("mif1", new String[]{"mif1", "heic"}, false)));
        assertEquals("image/heif", SmartMediaStore.detectImageFormat(makeFtyp("mif1", new String[]{"mif1", "miaf"}, false)));
        assertEquals("image/heic", SmartMediaStore.detectImageFormat(makeFtyp("heic", new String[]{"mif1", "heic"}, true)));
        assertEquals("image/heic-sequence", SmartMediaStore.detectImageFormat(makeFtyp("hevs", new String[]{"hevs", "msf1"}, false)));
        assertEquals("image/heif-sequence", SmartMediaStore.detectImageFormat(makeFtyp("msf1", new String[]{"msf1"}, false)));
        assertEquals("image/avif", SmartMediaStore.detectImageFormat(makeFtyp("avif", new String[]{"avif", "mif1"}, false)));

        assertNull(SmartMediaStore.detectImageFormat(makeFtyp("mp42", new String[]{"mp42", "isom"}, false)));
        assertNull(SmartMediaStore.detectImageFormat(makeFtyp("isom", new String[]{"isom", "avc1"}, false)));
        assertNull(SmartMediaStore.detectImageFormat(makeFtyp("qt  ", new String[]{"qt  "}, false)));
        assertNull(SmartMediaStore.detectImageFormat(makeFtyp("M4A ", new String[]{"M4A ", "isom"}, false)));
        assertNull(SmartMediaStore.detectImageFormat("%PDF-1.7 fake image".getBytes(StandardCharsets.US_ASCII)));
    }

    @Test
    public void putBase64_rejectsRawHeicAndSequencesAndStoresNormalizedPairAtomically() throws Exception {
        String rawHeicB64 = Base64.encodeToString(makeFtyp("heic", new String[]{"mif1", "heic"}, false), Base64.NO_WRAP);
        JSONObject heicReject = new JSONObject(store.putBase64("img_heic_raw1", "full", "image/jpeg", rawHeicB64));
        assertFalse(heicReject.getBoolean("ok"));
        assertEquals("HEIC_NEEDS_DECODE", heicReject.getString("error"));

        String seqB64 = Base64.encodeToString(makeFtyp("hevs", new String[]{"hevs", "msf1"}, false), Base64.NO_WRAP);
        JSONObject seqReject = new JSONObject(store.putBase64("img_heic_seq1", "full", "image/heic-sequence", seqB64));
        assertFalse(seqReject.getBoolean("ok"));
        assertEquals("HEIC_SEQUENCE_UNSUPPORTED", seqReject.getString("error"));

        byte[] full = makeTestBitmapBytes(300, 200, Bitmap.CompressFormat.JPEG, 85);
        byte[] thumb = makeTestBitmapBytes(80, 60, Bitmap.CompressFormat.JPEG, 75);
        JSONObject pairOk = new JSONObject(store.putNormalizedPair("img_pair_ok01", full, thumb));
        assertTrue(pairOk.getBoolean("ok"));
        assertTrue(store.exists("img_pair_ok01"));
        assertNotNull(store.getDataUrl("img_pair_ok01", "full"));
        assertNotNull(store.getDataUrl("img_pair_ok01", "thumb"));

        // Invalid thumb rolls back full (no orphaned file left behind!)
        JSONObject badPair = new JSONObject(store.putNormalizedPair("img_pair_bad1", full, "NOT_AN_IMAGE_12345".getBytes(StandardCharsets.US_ASCII)));
        assertFalse(badPair.getBoolean("ok"));
        assertFalse(store.exists("img_pair_bad1"));
    }

    @Test
    public void imageProcessor_normalizesJpegPngLargeSmallAndRejectsCorruptOrSequence() throws Exception {
        File cache = context.getCacheDir();

        // Small JPEG
        byte[] smallJpeg = makeTestBitmapBytes(64, 48, Bitmap.CompressFormat.JPEG, 85);
        SmartImageProcessor.ProcessedImage resSmall = SmartImageProcessor.processBytes(smallJpeg, cache);
        assertEquals("image/jpeg", resSmall.sourceMime);
        assertEquals("image/jpeg", resSmall.normalizedMime);
        assertTrue(resSmall.fullBytes.length > 0 && resSmall.thumbBytes.length > 0);
        assertEquals(64, resSmall.width);
        assertEquals(48, resSmall.height);

        // PNG normalized to JPEG
        byte[] png = makeTestBitmapBytes(400, 300, Bitmap.CompressFormat.PNG, 100);
        SmartImageProcessor.ProcessedImage resPng = SmartImageProcessor.processBytes(png, cache);
        assertEquals("image/png", resPng.sourceMime);
        assertEquals("image/jpeg", resPng.normalizedMime);
        assertTrue(resPng.normalized);
        assertEquals("image/jpeg", SmartMediaStore.detectMimeFromBytes(resPng.fullBytes));

        // Large image downscaled to <= MAX_FULL_DIM
        byte[] large = makeTestBitmapBytes(2600, 1300, Bitmap.CompressFormat.JPEG, 80);
        SmartImageProcessor.ProcessedImage resLarge = SmartImageProcessor.processBytes(large, cache);
        assertTrue(resLarge.width <= SmartImageProcessor.MAX_FULL_DIM);
        assertTrue(resLarge.height <= SmartImageProcessor.MAX_FULL_DIM);

        // Pure-Java EXIF orientation reader + bitmap rotation
        assertEquals(6, SmartImageProcessor.readJpegExifOrientation(makeJpegWithExif(6, true)));
        assertEquals(8, SmartImageProcessor.readJpegExifOrientation(makeJpegWithExif(8, false)));
        Bitmap landscape = Bitmap.createBitmap(120, 60, Bitmap.Config.ARGB_8888);
        Bitmap rotated = SmartImageProcessor.applyExifOrientation(landscape, 6);
        assertEquals(60, rotated.getWidth());
        assertEquals(120, rotated.getHeight());
        rotated.recycle();
        landscape.recycle();

        // Sequence rejected explicitly
        try {
            SmartImageProcessor.processBytes(makeFtyp("hevs", new String[]{"hevs", "msf1"}, false), cache);
            fail("Expected HEIC_SEQUENCE_UNSUPPORTED");
        } catch (SmartImageProcessor.ProcessException pe) {
            assertEquals("HEIC_SEQUENCE_UNSUPPORTED", pe.code);
        }

        // MP4 spoofed rejected
        try {
            SmartImageProcessor.processBytes(makeFtyp("mp42", new String[]{"mp42", "isom"}, false), cache);
            fail("Expected UNSUPPORTED_FORMAT");
        } catch (SmartImageProcessor.ProcessException pe) {
            assertEquals("UNSUPPORTED_FORMAT", pe.code);
        }

        // Empty rejected
        try {
            SmartImageProcessor.processBytes(new byte[0], cache);
            fail("Expected EMPTY_FILE");
        } catch (SmartImageProcessor.ProcessException pe) {
            assertEquals("EMPTY_FILE", pe.code);
        }
    }

    @Test
    public void cameraCaptureProvider_scopesFilesAndBlocksTraversal() throws Exception {
        File camFile = CameraCaptureProvider.createTempCameraFile(context);
        assertTrue(CameraCaptureProvider.isOwnedCaptureFile(context, camFile));
        try (FileOutputStream fos = new FileOutputStream(camFile)) {
            fos.write(makeTestBitmapBytes(32, 32, Bitmap.CompressFormat.JPEG, 80));
        }
        Uri uri = CameraCaptureProvider.uriForFile(context, camFile);
        assertEquals("content", uri.getScheme());

        CameraCaptureProvider provider = Robolectric.buildContentProvider(CameraCaptureProvider.class).create().get();
        assertEquals("image/jpeg", provider.getType(uri));
        try (Cursor c = provider.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            assertNotNull(c);
            assertTrue(c.moveToFirst());
            assertEquals(camFile.getName(), c.getString(0));
            assertTrue(c.getLong(1) > 0L);
        }
        ParcelFileDescriptor pfd = provider.openFile(uri, "r");
        assertNotNull(pfd);
        // Verify traversal and arbitrary filenames are strictly rejected
        Uri badUri = new Uri.Builder().scheme("content").authority(CameraCaptureProvider.getAuthority(context))
                .appendPath("..").appendPath("secret.db").build();
        assertNull(provider.query(badUri, null, null, null, null));
        try {
            provider.openFile(badUri, "r");
            fail("Expected FileNotFoundException for path traversal URI");
        } catch (java.io.FileNotFoundException expected) {
            // blocked as expected
        }

        assertEquals(1, provider.delete(uri, null, null));
        assertFalse(camFile.exists());
    }

    @Test
    public void mainActivity_fileChooserCompletesCallbackExactlyOnceOnCancelAndDestroy() throws Exception {
        MainActivity act = Robolectric.buildActivity(MainActivity.class).create().get();
        AtomicInteger calls = new AtomicInteger(0);
        AtomicReference<Uri[]> lastValue = new AtomicReference<>();
        ValueCallback<Uri[]> cb = uris -> {
            calls.incrementAndGet();
            lastValue.set(uris);
        };

        Field fileCbField = MainActivity.class.getDeclaredField("fileCb");
        fileCbField.setAccessible(true);
        fileCbField.set(act, cb);

        Method onActRes = MainActivity.class.getDeclaredMethod("onActivityResult", int.class, int.class, Intent.class);
        onActRes.setAccessible(true);
        onActRes.invoke(act, 1, Activity.RESULT_CANCELED, null);

        assertEquals(1, calls.get());
        assertNull(lastValue.get());
        assertNull(fileCbField.get(act));

        // Second callback completed cleanly with null when Activity is destroyed
        AtomicInteger destroyCalls = new AtomicInteger(0);
        fileCbField.set(act, (ValueCallback<Uri[]>) u -> destroyCalls.incrementAndGet());
        Method onDestroy = MainActivity.class.getDeclaredMethod("onDestroy");
        onDestroy.setAccessible(true);
        onDestroy.invoke(act);
        assertEquals(1, destroyCalls.get());
    }
}
