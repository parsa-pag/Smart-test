package com.smarttestsheet.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Base64;

import androidx.test.core.app.ApplicationProvider;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * Robolectric tests for SmartTestDatabase v4 -> v5 migration and SmartMediaStore.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartTestNotesMediaTest {

    private Context context;
    private SmartMediaStore mediaStore;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        context.getSharedPreferences("sts_kv_mirror_prefs", Context.MODE_PRIVATE).edit().clear().commit();
        mediaStore = new SmartMediaStore(context);
    }

    private static String makeTinyPngBase64() {
        byte[] png = new byte[] {
                (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
                0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
                0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
                0x08, 0x02, 0x00, 0x00, 0x00
        };
        return Base64.encodeToString(png, Base64.NO_WRAP);
    }

    private static String makeTinyJpegBase64() {
        byte[] jpg = new byte[] {
                (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0,
                0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01, 0x01, 0x00
        };
        return Base64.encodeToString(jpg, Base64.NO_WRAP);
    }

    @Test
    public void mediaStore_savesReadsReplacesAndDeletesValidImages() throws Exception {
        String id = "img_test_0001";
        JSONObject putRes = new JSONObject(mediaStore.putBase64(id, "full", "image/png", makeTinyPngBase64()));
        assertTrue(putRes.optBoolean("ok"));
        assertEquals("image/png", putRes.optString("mime"));
        assertTrue(mediaStore.exists(id));

        String dataUrl = mediaStore.getDataUrl(id, "full");
        assertNotNull(dataUrl);
        assertTrue(dataUrl.startsWith("data:image/png;base64,"));

        // Atomic replace with JPEG
        JSONObject repRes = new JSONObject(mediaStore.putBase64(id, "full", "image/jpeg", makeTinyJpegBase64()));
        assertTrue(repRes.optBoolean("ok"));
        assertEquals("image/jpeg", repRes.optString("mime"));
        assertTrue(mediaStore.getDataUrl(id, "full").startsWith("data:image/jpeg;base64,"));

        JSONArray ids = new JSONArray(mediaStore.listIdsJson());
        boolean found = false;
        for (int i = 0; i < ids.length(); i++) {
            if (id.equals(ids.getString(i))) found = true;
        }
        assertTrue(found);

        JSONObject stats = new JSONObject(mediaStore.getStatsJson());
        assertTrue(stats.optInt("count") >= 1);
        assertTrue(stats.optLong("bytes") > 0);

        assertTrue(mediaStore.delete(id));
        assertFalse(mediaStore.exists(id));
        assertNull(mediaStore.getDataUrl(id, "full"));
    }

    @Test
    public void mediaStore_rejectsSpoofedBytesAndPathTraversal() throws Exception {
        // Fake PDF renamed as image/jpeg
        String fakePdfB64 = Base64.encodeToString("%PDF-1.7\n1 0 obj\n".getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        JSONObject badMime = new JSONObject(mediaStore.putBase64("img_fake_0002", "full", "image/jpeg", fakePdfB64));
        assertFalse(badMime.optBoolean("ok"));
        assertEquals("UNSUPPORTED_FORMAT", badMime.optString("error"));

        // Path traversal attempt
        JSONObject traversal = new JSONObject(mediaStore.putBase64("../evil", "full", "image/png", makeTinyPngBase64()));
        assertFalse(traversal.optBoolean("ok"));
        assertEquals("INVALID_ID", traversal.optString("error"));

        // Invalid kind
        JSONObject badKind = new JSONObject(mediaStore.putBase64("img_kind_0003", "exec", "image/png", makeTinyPngBase64()));
        assertFalse(badKind.optBoolean("ok"));
        assertEquals("INVALID_KIND", badKind.optString("error"));
    }

    @Test
    public void database_v4ToV5UpgradePreservesRowsAndMirrorsNotesAndFlashcardRefs() throws Exception {
        SmartTestDatabase helper = SmartTestDatabase.getInstance(context);
        SQLiteDatabase db = helper.getWritableDatabase();

        // Simulate v4 flashcards schema without new columns and without notes table
        db.execSQL("DROP TABLE IF EXISTS notes");
        db.execSQL("DROP TABLE IF EXISTS flashcards");
        db.execSQL(
                "CREATE TABLE flashcards (" +
                        "id INTEGER PRIMARY KEY, " +
                        "front_text TEXT NOT NULL, " +
                        "back_text TEXT NOT NULL, " +
                        "category_id INTEGER NOT NULL DEFAULT 0, " +
                        "box INTEGER NOT NULL DEFAULT 0, " +
                        "next_review INTEGER NOT NULL DEFAULT 0)"
        );
        db.execSQL("INSERT INTO flashcards (id, front_text, back_text, category_id, box, next_review) VALUES (7, 'Q', 'A', 1, 3, 99999)");

        // Run non-destructive upgrade v4 -> v5
        helper.onUpgrade(db, 4, 5);

        // Existing row preserved with safe defaults
        try (Cursor c = db.rawQuery("SELECT front_text, box, front_image_ref, back_image_ref FROM flashcards WHERE id = 7", null)) {
            assertTrue(c.moveToFirst());
            assertEquals("Q", c.getString(0));
            assertEquals(3, c.getInt(1));
            assertEquals("", c.getString(2));
            assertEquals("", c.getString(3));
        }

        // Now persist a v5 payload containing a note + flashcard with image refs and verify mirror tables
        JSONObject payload = new JSONObject()
                .put("version", 5)
                .put("meta", new JSONObject().put("updatedAt", System.currentTimeMillis()))
                .put("categories", new JSONArray().put(new JSONObject().put("id", 101).put("name", "فیزیک").put("color", "#3b82f6")))
                .put("notes", new JSONArray().put(new JSONObject()
                        .put("id", "note_test_1")
                        .put("subjectId", 101)
                        .put("title", "فرمول انرژی")
                        .put("description", "شرح")
                        .put("answer", "E=mc^2")
                        .put("importance", "very_important")
                        .put("difficulty", "hard")
                        .put("isPinned", true)
                        .put("imageReference", "img_note_1234")
                        .put("createdAt", 1000L)
                        .put("updatedAt", 2000L)))
                .put("cards", new JSONArray().put(new JSONObject()
                        .put("id", 88)
                        .put("catId", 101)
                        .put("front", "روی کارت")
                        .put("back", "پشت کارت")
                        .put("frontImageReference", "img_fc_front")
                        .put("backImageReference", "img_fc_back")
                        .put("box", 2)
                        .put("nextTs", 50000L)
                        .put("updatedAt", 6000L)));

        helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, payload.toString());
        helper.flush();

        try (Cursor nc = db.rawQuery("SELECT subject_id, title, importance, difficulty, is_pinned, image_ref FROM notes WHERE id = 'note_test_1'", null)) {
            assertTrue(nc.moveToFirst());
            assertEquals(101L, nc.getLong(0));
            assertEquals("فرمول انرژی", nc.getString(1));
            assertEquals("very_important", nc.getString(2));
            assertEquals("hard", nc.getString(3));
            assertEquals(1, nc.getInt(4));
            assertEquals("img_note_1234", nc.getString(5));
        }

        try (Cursor fc = db.rawQuery("SELECT front_image_ref, back_image_ref, box FROM flashcards WHERE id = 88", null)) {
            assertTrue(fc.moveToFirst());
            assertEquals("img_fc_front", fc.getString(0));
            assertEquals("img_fc_back", fc.getString(1));
            assertEquals(2, fc.getInt(2));
        }
    }
}
