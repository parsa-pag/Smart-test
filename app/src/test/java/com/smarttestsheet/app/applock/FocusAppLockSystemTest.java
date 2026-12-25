package com.smarttestsheet.app.applock;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.AppOpsManager;
import android.content.Context;
import android.content.Intent;
import android.os.Process;

import com.smarttestsheet.app.BootReceiver;
import com.smarttestsheet.app.SmartTestDatabase;
import com.smarttestsheet.app.widget.WidgetThemePalette;
import com.smarttestsheet.app.widget.WidgetTimerController;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAppOpsManager;
import org.robolectric.shadows.ShadowSettings;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class FocusAppLockSystemTest {

    private Context context;
    private SmartTestDatabase db;
    private AtomicLong fakeWallMs;
    private AtomicLong fakeMonoMs;

    @Before
    public void setUp() {
        context = RuntimeEnvironment.getApplication();
        db = SmartTestDatabase.getInstance(context);
        db.clearAll();
        context.getSharedPreferences(FocusAppLockStore.PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit();
        fakeWallMs = new AtomicLong(1_770_000_000_000L);
        fakeMonoMs = new AtomicLong(100_000L);
        FocusAppLockStore.setClockForTesting(new FocusAppLockStore.Clock() {
            @Override
            public long wallNowMs() {
                return fakeWallMs.get();
            }

            @Override
            public long elapsedRealtimeMs() {
                return fakeMonoMs.get();
            }
        });
        FocusAppLockStore.resetMonoAnchorsForTesting();
        FocusAppLockService.resetStateForTesting();
        setPermissions(false, false);
    }

    @After
    public void tearDown() {
        FocusAppLockStore.setClockForTesting(null);
        FocusAppLockStore.resetMonoAnchorsForTesting();
        FocusAppLockService.resetStateForTesting();
        setPermissions(false, false);
    }

    private void setPermissions(boolean usageGranted, boolean overlayGranted) {
        AppOpsManager aom = (AppOpsManager) context.getSystemService(Context.APP_OPS_SERVICE);
        ShadowAppOpsManager shadowAom = Shadows.shadowOf(aom);
        shadowAom.setMode(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.getPackageName(),
                usageGranted ? AppOpsManager.MODE_ALLOWED : AppOpsManager.MODE_IGNORED
        );
        ShadowSettings.setCanDrawOverlays(overlayGranted);
    }

    private void writeDbWithFocus(String phase, String sessionId, boolean isPaused, boolean isPom, long endAt) throws Exception {
        JSONObject root = new JSONObject();
        root.put("settings", new JSONObject().put("theme", "midnight"));
        root.put("meta", new JSONObject().put("updatedAt", fakeWallMs.get()));
        root.put("categories", new JSONArray());
        root.put("tasks", new JSONArray());
        root.put("sessions", new JSONArray());
        root.put("exams", new JSONArray());
        root.put("studyAdjustments", new JSONArray());
        if (phase != null) {
            JSONObject focus = new JSONObject();
            focus.put("phase", phase);
            focus.put("sessionId", sessionId);
            focus.put("isPaused", isPaused);
            focus.put("isPom", isPom);
            focus.put("startAt", fakeWallMs.get() - 60_000L);
            focus.put("elapsed", 60_000L);
            focus.put("endAt", endAt);
            focus.put("taskId", "t_1");
            focus.put("studyDateKey", "2026-02-02");
            root.put("focus", focus);
        } else {
            root.put("focus", JSONObject.NULL);
        }
        db.putKv("sts_v5_db", root.toString());
    }

    private void advanceBoth(long ms) {
        fakeWallMs.addAndGet(ms);
        fakeMonoMs.addAndGet(ms);
    }

    @Test
    public void whitelistValidationAndPersistence() {
        assertTrue(FocusAppLockPolicy.isValidPackageName("com.example.calculator"));
        assertTrue(FocusAppLockPolicy.isValidPackageName("org.telegram.messenger"));
        assertFalse(FocusAppLockPolicy.isValidPackageName(""));
        assertFalse(FocusAppLockPolicy.isValidPackageName("notapackage"));
        assertFalse(FocusAppLockPolicy.isValidPackageName("com.bad;rm -rf /"));
        assertFalse(FocusAppLockPolicy.isValidPackageName("123.invalid"));

        JSONArray input = new JSONArray()
                .put("com.example.calc")
                .put("bad pkg name!")
                .put("org.mozilla.firefox");
        assertTrue(FocusAppLockManager.saveWhitelistFromJson(context, input.toString()));

        Set<String> saved = FocusAppLockStore.getWhitelist(context);
        assertEquals(2, saved.size());
        assertTrue(saved.contains("com.example.calc"));
        assertTrue(saved.contains("org.mozilla.firefox"));

        // Clearing active lock must NOT wipe user whitelist
        FocusAppLockStore.clearActiveLockAndEmergency(context);
        assertEquals(2, FocusAppLockStore.getWhitelist(context).size());
    }

    @Test
    public void safeExemptionsAndPolicyEvaluation() {
        String selfPkg = context.getPackageName();
        Set<String> safe = new HashSet<>(Arrays.asList("com.oem.launcher", "com.google.android.inputmethod.latin"));
        Set<String> whitelist = Collections.singleton("com.example.dictionary");

        // Self & critical system packages are always allowed
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", selfPkg, selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.settings", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.dialer", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.google.android.emergency", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.server.telecom", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.permissioncontroller", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.packageinstaller", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.android.systemui", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.oem.launcher", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.google.android.inputmethod.latin", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.google.android.marvin.talkback", selfPkg, whitelist, safe, null));

        // Whitelisted app is allowed
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "s1", "com.example.dictionary", selfPkg, whitelist, safe, null));

        // Non-whitelisted distraction app is blocked
        assertEquals(FocusAppLockPolicy.Decision.BLOCK, FocusAppLockPolicy.evaluate(true, "s1", "com.social.distraction", selfPkg, whitelist, safe, null));

        // Lock inactive -> everything allowed
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(false, "s1", "com.social.distraction", selfPkg, whitelist, safe, null));
        assertEquals(FocusAppLockPolicy.Decision.ALLOW, FocusAppLockPolicy.evaluate(true, "", "com.social.distraction", selfPkg, whitelist, safe, null));
    }

    @Test
    public void activationStrictlyRequiresLiveSessionAndRealPermissions() throws Exception {
        // No session
        setPermissions(true, true);
        JSONObject noSess = FocusAppLockManager.activate(context, "s_1", "midnight", 0L);
        assertFalse(noSess.getBoolean("ok"));
        assertEquals("session_not_active", noSess.getString("error"));

        // Break session (not work)
        writeDbWithFocus("break", "s_1", false, false, 0L);
        JSONObject breakRes = FocusAppLockManager.activate(context, "s_1", "midnight", 0L);
        assertFalse(breakRes.getBoolean("ok"));
        assertEquals("session_not_active", breakRes.getString("error"));

        // Active work session, missing both permissions
        writeDbWithFocus("work", "s_1", false, false, 0L);
        setPermissions(false, false);
        JSONObject noPerms = FocusAppLockManager.activate(context, "s_1", "midnight", 0L);
        assertFalse(noPerms.getBoolean("ok"));
        assertEquals("missing_permissions", noPerms.getString("error"));
        assertEquals(2, noPerms.getJSONArray("missingPermissions").length());
        assertFalse(FocusAppLockStore.getLockState(context).enabled);

        // Only usage access granted
        setPermissions(true, false);
        JSONObject onlyUsage = FocusAppLockManager.activate(context, "s_1", "midnight", 0L);
        assertFalse(onlyUsage.getBoolean("ok"));
        assertEquals("overlay", onlyUsage.getJSONArray("missingPermissions").getString(0));

        // Only overlay granted
        setPermissions(false, true);
        JSONObject onlyOverlay = FocusAppLockManager.activate(context, "s_1", "midnight", 0L);
        assertFalse(onlyOverlay.getBoolean("ok"));
        assertEquals("usageAccess", onlyOverlay.getJSONArray("missingPermissions").getString(0));

        // Both granted + active work session -> succeeds
        setPermissions(true, true);
        JSONObject ok = FocusAppLockManager.activate(context, "s_1", "ocean", 0L);
        assertTrue(ok.getBoolean("ok"));
        assertTrue(ok.getBoolean("active"));
        assertTrue(FocusAppLockStore.getLockState(context).enabled);
        assertEquals("s_1", FocusAppLockStore.getLockState(context).sessionId);
        assertEquals("ocean", FocusAppLockStore.getLockState(context).themeId);

        JSONObject status = new JSONObject(FocusAppLockManager.getStatusJson(context));
        assertTrue(status.getBoolean("supported"));
        assertTrue(status.getBoolean("active"));
        assertEquals("s_1", status.getString("sessionId"));
    }

    @Test
    public void pauseKeepsLockActiveAndEndOrCancelClearsEverything() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_pause", false, true, fakeWallMs.get() + 1_500_000L);
        assertTrue(FocusAppLockManager.activate(context, "s_pause", "forest", fakeWallMs.get() + 1_500_000L).getBoolean("ok"));

        // Pausing keeps lock active
        writeDbWithFocus("work", "s_pause", true, true, 0L);
        FocusAppLockManager.onSessionPausedChanged(context, "s_pause", true, 0L);
        assertTrue(FocusAppLockStore.getLockState(context).enabled);
        assertTrue(FocusAppLockStore.getLockState(context).paused);
        assertTrue(new JSONObject(FocusAppLockManager.getStatusJson(context)).getBoolean("active"));

        // Request emergency unlock during session
        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_pause", "com.social.app").ok);

        // Ending/cancelling clears lock and emergency state immediately
        FocusAppLockManager.onSessionEndedOrCancelled(context, "s_pause");
        assertFalse(FocusAppLockStore.getLockState(context).enabled);
        assertEquals("", FocusAppLockStore.getLockState(context).sessionId);
        FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(context, "s_pause");
        assertEquals(FocusAppLockPolicy.EMERGENCY_NONE, em.state);
        assertFalse(em.used);
    }

    @Test
    public void recoveryRejectsStaleFlagsAndRevokedPermissions() throws Exception {
        // Stale flag with empty DB
        setPermissions(true, true);
        FocusAppLockStore.saveActiveLock(context, "stale_sid", "midnight", 0L, false);
        assertFalse(FocusAppLockManager.recoverIfNeeded(context));
        assertFalse(FocusAppLockStore.getLockState(context).enabled);

        // Mismatched sessionId in DB
        writeDbWithFocus("work", "new_sid", false, false, 0L);
        FocusAppLockStore.saveActiveLock(context, "old_sid", "midnight", 0L, false);
        assertFalse(FocusAppLockManager.recoverIfNeeded(context));
        assertFalse(FocusAppLockStore.getLockState(context).enabled);

        // Matching session, permission revoked
        writeDbWithFocus("work", "live_sid", false, false, 0L);
        FocusAppLockStore.saveActiveLock(context, "live_sid", "midnight", 0L, false);
        setPermissions(true, false);
        assertFalse(FocusAppLockManager.recoverIfNeeded(context));
        assertFalse(FocusAppLockStore.getLockState(context).enabled);

        // Matching session, all permissions granted -> recovers
        setPermissions(true, true);
        FocusAppLockStore.saveActiveLock(context, "live_sid", "midnight", 0L, false);
        assertTrue(FocusAppLockManager.recoverIfNeeded(context));
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        // BootReceiver triggers recovery safely without crashing
        new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        assertTrue(FocusAppLockStore.getLockState(context).enabled);
    }

    @Test
    public void emergencyUnlockFullLifecycle30sWait5mAccessAndPermanentRelock() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_em", false, false, 0L);
        FocusAppLockManager.activate(context, "s_em", "midnight", 0L);

        String targetApp = "com.social.target";
        String otherApp = "com.social.other";
        String selfPkg = context.getPackageName();

        // 1. Start emergency countdown
        FocusAppLockStore.EmergencyRequestResult start = FocusAppLockStore.requestEmergencyUnlock(context, "s_em", targetApp);
        assertTrue(start.ok);
        assertEquals("countdown_started", start.reason);
        assertEquals(FocusAppLockPolicy.EMERGENCY_COUNTDOWN, start.snapshot.state);
        assertFalse(start.snapshot.used);
        assertEquals(30_000L, start.snapshot.remainingMs);

        // Still blocked during the 30s countdown
        assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                FocusAppLockPolicy.evaluate(true, "s_em", targetApp, selfPkg, Collections.emptySet(), Collections.emptySet(), start.snapshot));

        // 2. Advance 29s -> still counting down, NOT unlocked early
        advanceBoth(29_000L);
        FocusAppLockStore.EmergencySnapshot snap29 = FocusAppLockStore.getEmergencySnapshot(context, "s_em");
        assertEquals(FocusAppLockPolicy.EMERGENCY_COUNTDOWN, snap29.state);
        assertEquals(1_000L, snap29.remainingMs);
        assertFalse(snap29.used);
        assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                FocusAppLockPolicy.evaluate(true, "s_em", targetApp, selfPkg, Collections.emptySet(), Collections.emptySet(), snap29));

        // Duplicate request rejected while countdown is active
        FocusAppLockStore.EmergencyRequestResult dup = FocusAppLockStore.requestEmergencyUnlock(context, "s_em", targetApp);
        assertFalse(dup.ok);
        assertEquals("countdown_active", dup.reason);

        // 3. Advance 1s -> 30s complete -> 5m ACTIVE, allowance consumed, ONLY targetApp allowed
        advanceBoth(1_000L);
        FocusAppLockStore.EmergencySnapshot snap30 = FocusAppLockStore.getEmergencySnapshot(context, "s_em");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, snap30.state);
        assertTrue(snap30.used);
        assertEquals(300_000L, snap30.remainingMs);
        assertEquals(targetApp, snap30.appPackage);

        assertEquals(FocusAppLockPolicy.Decision.ALLOW_EMERGENCY,
                FocusAppLockPolicy.evaluate(true, "s_em", targetApp, selfPkg, Collections.emptySet(), Collections.emptySet(), snap30));
        assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                FocusAppLockPolicy.evaluate(true, "s_em", otherApp, selfPkg, Collections.emptySet(), Collections.emptySet(), snap30));

        // Cannot extend or start a second request during active window
        FocusAppLockStore.EmergencyRequestResult activeDup = FocusAppLockStore.requestEmergencyUnlock(context, "s_em", otherApp);
        assertFalse(activeDup.ok);
        assertEquals("already_active", activeDup.reason);

        // 4. Advance 4m59s -> still active with 1s left
        advanceBoth(299_000L);
        FocusAppLockStore.EmergencySnapshot snapAlmost = FocusAppLockStore.getEmergencySnapshot(context, "s_em");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, snapAlmost.state);
        assertEquals(1_000L, snapAlmost.remainingMs);

        // 5. Advance 1s -> exact 5m expired -> permanent relock for current session
        advanceBoth(1_000L);
        FocusAppLockStore.EmergencySnapshot snapExpired = FocusAppLockStore.getEmergencySnapshot(context, "s_em");
        assertEquals(FocusAppLockPolicy.EMERGENCY_EXPIRED, snapExpired.state);
        assertTrue(snapExpired.used);
        assertEquals(0L, snapExpired.remainingMs);
        assertEquals(FocusAppLockPolicy.Decision.BLOCK_EMERGENCY_EXPIRED,
                FocusAppLockPolicy.evaluate(true, "s_em", targetApp, selfPkg, Collections.emptySet(), Collections.emptySet(), snapExpired));

        // 6. Second emergency request in same session is permanently rejected
        FocusAppLockStore.EmergencyRequestResult second = FocusAppLockStore.requestEmergencyUnlock(context, "s_em", targetApp);
        assertFalse(second.ok);
        assertEquals("already_used", second.reason);

        // 7. Starting a NEW session clears the old session's emergency state
        writeDbWithFocus("work", "s_em_2", false, false, 0L);
        FocusAppLockManager.activate(context, "s_em_2", "midnight", 0L);
        FocusAppLockStore.EmergencySnapshot fresh = FocusAppLockStore.getEmergencySnapshot(context, "s_em_2");
        assertEquals(FocusAppLockPolicy.EMERGENCY_NONE, fresh.state);
        assertFalse(fresh.used);
    }

    @Test
    public void cancelEmergencyCountdownDoesNotConsumeAllowance() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_cancel_cd", false, false, 0L);
        FocusAppLockManager.activate(context, "s_cancel_cd", "midnight", 0L);

        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_cancel_cd", "com.social.app").ok);
        advanceBoth(10_000L);
        FocusAppLockStore.EmergencyRequestResult cancel = FocusAppLockStore.cancelEmergencyCountdown(context, "s_cancel_cd");
        assertTrue(cancel.ok);
        assertEquals("cancelled", cancel.reason);
        assertFalse(cancel.snapshot.used);

        // User can request emergency unlock again because countdown was cancelled before reaching zero
        FocusAppLockStore.EmergencyRequestResult retry = FocusAppLockStore.requestEmergencyUnlock(context, "s_cancel_cd", "com.social.app");
        assertTrue(retry.ok);
        assertEquals(30_000L, retry.snapshot.remainingMs);

        // Cannot cancel once active (countdown finished)
        advanceBoth(30_000L);
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, FocusAppLockStore.getEmergencySnapshot(context, "s_cancel_cd").state);
        assertFalse(FocusAppLockStore.cancelEmergencyCountdown(context, "s_cancel_cd").ok);
    }

    @Test
    public void emergencyCountdownSurvivesProcessRestartAndAppSwitching() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_restart", false, false, 0L);
        FocusAppLockManager.activate(context, "s_restart", "midnight", 0L);

        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_restart", "com.app.a").ok);
        advanceBoth(12_000L);

        // Simulate process kill/recreate by wiping in-memory monotonic anchors
        FocusAppLockStore.resetMonoAnchorsForTesting();
        FocusAppLockStore.EmergencySnapshot afterRestart = FocusAppLockStore.getEmergencySnapshot(context, "s_restart");
        assertEquals(FocusAppLockPolicy.EMERGENCY_COUNTDOWN, afterRestart.state);
        assertEquals(18_000L, afterRestart.remainingMs);

        // Complete remaining 18s -> unlocks ONLY com.app.a
        advanceBoth(18_000L);
        FocusAppLockStore.EmergencySnapshot unlocked = FocusAppLockStore.getEmergencySnapshot(context, "s_restart");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, unlocked.state);
        assertTrue(unlocked.used);

        // Simulate process kill during active 5m window after 2 minutes elapsed
        advanceBoth(120_000L);
        FocusAppLockStore.resetMonoAnchorsForTesting();
        FocusAppLockStore.EmergencySnapshot stillActive = FocusAppLockStore.getEmergencySnapshot(context, "s_restart");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, stillActive.state);
        assertEquals(180_000L, stillActive.remainingMs);
    }

    @Test
    public void emergencyUnlockResistsClockRollbackAndForwardJump() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_clock", false, false, 0L);
        FocusAppLockManager.activate(context, "s_clock", "midnight", 0L);

        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_clock", "com.social.app").ok);

        // Roll wall clock BACK by 1 hour during 30s countdown — monotonic anchor keeps true deadline
        fakeWallMs.addAndGet(-3_600_000L);
        fakeMonoMs.addAndGet(10_000L);
        FocusAppLockStore.EmergencySnapshot midCd = FocusAppLockStore.getEmergencySnapshot(context, "s_clock");
        assertEquals(FocusAppLockPolicy.EMERGENCY_COUNTDOWN, midCd.state);
        assertEquals(20_000L, midCd.remainingMs);

        // Advance monotonic 20s while wall clock is still rolled back -> transitions to ACTIVE with max 5m
        fakeMonoMs.addAndGet(20_000L);
        FocusAppLockStore.EmergencySnapshot active = FocusAppLockStore.getEmergencySnapshot(context, "s_clock");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, active.state);
        assertEquals(300_000L, active.remainingMs);

        // Roll wall clock BACK another 2 hours during active window and advance monotonic 5m -> MUST EXPIRE!
        fakeWallMs.addAndGet(-7_200_000L);
        fakeMonoMs.addAndGet(300_000L);
        FocusAppLockStore.EmergencySnapshot expired = FocusAppLockStore.getEmergencySnapshot(context, "s_clock");
        assertEquals(FocusAppLockPolicy.EMERGENCY_EXPIRED, expired.state);
        assertTrue(expired.used);

        // Forward-jump scenario on fresh session never grants extra access
        fakeWallMs.set(1_770_000_000_000L);
        writeDbWithFocus("work", "s_jump", false, false, 0L);
        FocusAppLockManager.activate(context, "s_jump", "midnight", 0L);
        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_jump", "com.social.app").ok);
        fakeWallMs.addAndGet(600_000L); // jump forward 10 minutes
        FocusAppLockStore.EmergencySnapshot jumped = FocusAppLockStore.getEmergencySnapshot(context, "s_jump");
        assertEquals(FocusAppLockPolicy.EMERGENCY_EXPIRED, jumped.state);
        assertTrue(jumped.used);
    }

    @Test
    public void concurrentEmergencyRequestsOnlyOneSucceeds() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_race", false, false, 0L);
        FocusAppLockManager.activate(context, "s_race", "midnight", 0L);

        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch go = new CountDownLatch(1);
        CountDownLatch done = new CountDownLatch(threads);
        AtomicInteger successCount = new AtomicInteger(0);

        for (int i = 0; i < threads; i++) {
            final String pkg = "com.app.race" + i;
            pool.submit(() -> {
                ready.countDown();
                try {
                    go.await();
                    if (FocusAppLockStore.requestEmergencyUnlock(context, "s_race", pkg).ok) {
                        successCount.incrementAndGet();
                    }
                } catch (InterruptedException ignored) {
                } finally {
                    done.countDown();
                }
            });
        }
        ready.await();
        go.countDown();
        done.await();
        pool.shutdown();

        assertEquals(1, successCount.get());
    }

    @Test
    public void stopwatchEndDuringEmergencyCountdownOrAccessClearsAllState() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_mid_cd", false, false, 0L);
        FocusAppLockManager.activate(context, "s_mid_cd", "midnight", 0L);
        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_mid_cd", "com.social.app").ok);

        // Cancel stopwatch during 30s countdown
        FocusAppLockManager.onSessionEndedOrCancelled(context, "s_mid_cd");
        assertFalse(FocusAppLockStore.getLockState(context).enabled);
        assertEquals(FocusAppLockPolicy.EMERGENCY_NONE, FocusAppLockStore.getEmergencySnapshot(context, "s_mid_cd").state);

        // End stopwatch via WidgetTimerController during 5m active emergency access
        writeDbWithFocus("work", "s_mid_access", false, false, 0L);
        FocusAppLockManager.activate(context, "s_mid_access", "midnight", 0L);
        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_mid_access", "com.social.app").ok);
        advanceBoth(30_000L);
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, FocusAppLockStore.getEmergencySnapshot(context, "s_mid_access").state);

        WidgetTimerController.handleStop(context, "s_mid_access");
        assertFalse(FocusAppLockStore.getLockState(context).enabled);
        assertEquals(FocusAppLockPolicy.EMERGENCY_NONE, FocusAppLockStore.getEmergencySnapshot(context, "s_mid_access").state);
    }

    @Test
    public void serviceStopsSafelyOnStopActionAndWithoutPermissions() throws Exception {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        assertNotNull(service);

        // Starting without permissions cleans up and refuses to stay running
        FocusAppLockStore.saveActiveLock(context, "s_srv", "midnight", 0L, false);
        Intent startIntent = new Intent(context, FocusAppLockService.class).setAction(FocusAppLockService.ACTION_START);
        service.onStartCommand(startIntent, 0, 1);
        assertFalse(FocusAppLockService.isRunning());
        assertFalse(FocusAppLockStore.getLockState(context).enabled);

        // Explicit ACTION_STOP cleans up safely
        Intent stopIntent = new Intent(context, FocusAppLockService.class).setAction(FocusAppLockService.ACTION_STOP);
        service.onStartCommand(stopIntent, 0, 2);
        assertFalse(FocusAppLockService.isRunning());
        service.onDestroy();
    }

    @Test
    public void overlayPaletteResolvesAcrossThemesWithoutCrash() {
        String[] sampleThemes = {
                "midnight", "dark", "light", "ocean", "forest", "sunset", "cyberpunk", "lavender",
                "nord", "dracula", "rose", "sage", "espresso", "cobalt", "crimson", "aurora"
        };
        for (String themeId : sampleThemes) {
            WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(themeId, WidgetThemePalette.MODE_THEME, 0);
            assertNotNull(p);
        }
        FocusAppLockOverlay overlay = new FocusAppLockOverlay(context);
        overlay.updateTheme("cyberpunk");
        overlay.hideAll(); // idempotent when not shown
    }

    @Test
    public void returningToAppClearsStaleBlockedPackageAndSuppressesOverlay() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_stale_fix", false, false, 0L);
        FocusAppLockManager.activate(context, "s_stale_fix", "midnight", 0L);

        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        // Simulate blocked third-party app previously detected in foreground
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 1_000L);
        assertEquals("com.social.distraction", service.getLastForegroundPackageForTesting());

        // User returns to PAG Smart Sheet while UsageStatsManager has NO new event
        Object mainActivityOwner = new Object();
        FocusAppLockService.onAppResumed(mainActivityOwner);
        assertTrue(FocusAppLockService.isAppInForeground());
        assertTrue(FocusAppLockService.shouldSuppressOverlay());
        assertEquals(context.getPackageName(), service.getLastForegroundPackageForTesting());

        // Overlay must refuse to render on top of PAG Smart Sheet
        FocusAppLockOverlay overlay = new FocusAppLockOverlay(context);
        overlay.showLockScreen("com.social.distraction", "s_stale_fix", "midnight", 0L, false);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertFalse(overlay.isLockOverlayShowing());

        // Overlay must ALSO refuse to render with PAG's own package name even if not marked foregrounded
        FocusAppLockService.onAppPaused(mainActivityOwner);
        assertFalse(FocusAppLockService.isAppInForeground());
        overlay.showLockScreen(context.getPackageName(), "s_stale_fix", "midnight", 0L, false);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertFalse(overlay.isLockOverlayShowing());

        service.onDestroy();
    }

    @Test
    public void onReturningToAppGraceWindowBlocksStaleTickBeforeOnResume() throws Exception {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 2_000L);

        // User taps "بازگشت به مطالعه" inside overlay before MainActivity.onResume() fires
        FocusAppLockService.onReturningToApp();
        assertTrue(FocusAppLockService.shouldSuppressOverlay());
        assertEquals(context.getPackageName(), service.getLastForegroundPackageForTesting());

        // MainActivity.onResume() arrives and transitions seamlessly to appInForeground
        Object owner = new Object();
        FocusAppLockService.onAppResumed(owner);
        assertTrue(FocusAppLockService.isAppInForeground());
        assertTrue(FocusAppLockService.shouldSuppressOverlay());

        service.onDestroy();
    }

    @Test
    public void delayedDuplicateAndOutOfOrderUsageEventsNeverOverwriteNewerState() {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        String selfPkg = context.getPackageName();

        // User opens blocked app at T=5000
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 5_000L);
        assertEquals("com.social.distraction", service.getLastForegroundPackageForTesting());
        assertEquals(5_000L, service.getLastProcessedEventTsForTesting());

        // User returns to PAG at T=6000
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, selfPkg, 6_000L);
        assertEquals(selfPkg, service.getLastForegroundPackageForTesting());

        // Delayed/out-of-order event from blocked app at T=5500 arrives late -> MUST be ignored
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 5_500L);
        assertEquals(selfPkg, service.getLastForegroundPackageForTesting());
        assertEquals(6_000L, service.getLastProcessedEventTsForTesting());

        // Duplicate identical timestamp event -> ignored
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, selfPkg, 6_000L);
        assertEquals(selfPkg, service.getLastForegroundPackageForTesting());

        // Newer event opening blocked app at T=7000 -> legitimately tracked again
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 7_000L);
        assertEquals("com.social.distraction", service.getLastForegroundPackageForTesting());

        // Blocked app pauses at T=7500 without a fresh RESUMED event -> stale pkg cleared!
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, "com.social.distraction", 7_500L);
        assertEquals("", service.getLastForegroundPackageForTesting());

        // Pause for an unrelated app does NOT affect current foreground app
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.other.app", 8_000L);
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, "com.unrelated.app", 8_100L);
        assertEquals("com.other.app", service.getLastForegroundPackageForTesting());

        service.onDestroy();
    }

    @Test
    public void configChangeRecreationDoesNotClearForegroundStateOfNewActivity() {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        Object oldActivity = new Object();
        Object newActivity = new Object();

        FocusAppLockService.onAppResumed(oldActivity);
        assertTrue(FocusAppLockService.isAppInForeground());

        // New Activity resumes before old Activity's onStop/onDestroy finishes
        FocusAppLockService.onAppResumed(newActivity);
        FocusAppLockService.onAppPaused(oldActivity);
        assertTrue(FocusAppLockService.isAppInForeground());

        // When the active new Activity actually pauses, foreground state clears normally
        FocusAppLockService.onAppPaused(newActivity);
        assertFalse(FocusAppLockService.isAppInForeground());

        service.onDestroy();
    }

    @Test
    public void leavingAppStillLegitimatelyBlocksUnapprovedApps() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_legit_block", false, false, 0L);
        FocusAppLockManager.activate(context, "s_legit_block", "midnight", 0L);

        Object owner = new Object();
        FocusAppLockService.onAppResumed(owner);
        FocusAppLockService.onAppPaused(owner);
        assertFalse(FocusAppLockService.shouldSuppressOverlay());

        FocusAppLockPolicy.Decision decision = FocusAppLockPolicy.evaluate(
                true,
                "s_legit_block",
                "com.social.distraction",
                context.getPackageName(),
                Collections.emptySet(),
                Collections.emptySet(),
                null
        );
        assertEquals(FocusAppLockPolicy.Decision.BLOCK, decision);
    }

    @Test
    public void serviceDestroyClearsTrackedForegroundPackageAndTimestamp() {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, "com.social.distraction", 9_000L);
        assertEquals("com.social.distraction", service.getLastForegroundPackageForTesting());

        service.onDestroy();
        assertEquals("", service.getLastForegroundPackageForTesting());
        assertEquals(0L, service.getLastProcessedEventTsForTesting());
        assertFalse(FocusAppLockService.isRunning());
    }

    @Test
    public void exactBugRepro_reenteringLockedAppAfterBackOrRecentsAlwaysReEnforcesLock() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_reentry", false, false, 0L);
        FocusAppLockManager.activate(context, "s_reentry", "midnight", 0L);

        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        FocusAppLockOverlay overlay = new FocusAppLockOverlay(context);
        String blockedPkg = "com.social.distraction";
        String launcherPkg = "com.android.launcher3";
        String selfPkg = context.getPackageName();
        Set<String> safe = Collections.singleton(launcherPkg);
        Set<String> whitelist = Collections.emptySet();

        // 1. User enters blocked app -> warning appears
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "MainActivity", 10_000L);
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());
        assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                FocusAppLockPolicy.evaluate(true, "s_reentry", service.getLastForegroundPackageForTesting(), selfPkg, whitelist, safe, null));
        overlay.showLockScreen(blockedPkg, "s_reentry", "midnight", 0L, false);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertTrue(overlay.isLockOverlayShowing());

        // 2. User presses Back / leaves without killing app (returns to launcher) -> visual warning hides ONLY
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, blockedPkg, "MainActivity", 11_000L);
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, launcherPkg, "Launcher", 11_020L);
        assertEquals(FocusAppLockPolicy.Decision.ALLOW,
                FocusAppLockPolicy.evaluate(true, "s_reentry", service.getLastForegroundPackageForTesting(), selfPkg, whitelist, safe, null));
        overlay.hideLockOverlay();
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertFalse(overlay.isLockOverlayShowing());
        assertEquals("", overlay.getCurrentBlockedPackage());
        // Authorization state MUST remain active!
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        // 3. Delayed ACTIVITY_STOPPED from previous task arrives -> must NOT affect state
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.ACTIVITY_STOPPED, blockedPkg, "MainActivity", 11_500L);

        // 4. User re-enters SAME blocked app from Recents / Launcher (warm task) -> warning MUST appear again!
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "MainActivity", 12_000L);
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());
        assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                FocusAppLockPolicy.evaluate(true, "s_reentry", service.getLastForegroundPackageForTesting(), selfPkg, whitelist, safe, null));
        overlay.showLockScreen(blockedPkg, "s_reentry", "midnight", 0L, false);
        Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertTrue(overlay.isLockOverlayShowing());
        assertEquals(blockedPkg, overlay.getCurrentBlockedPackage());

        // 5. Repeat enter/leave 5 more times via Back, Launcher, and Recents -> NEVER bypassed
        long ts = 13_000L;
        for (int i = 0; i < 5; i++) {
            service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, blockedPkg, "MainActivity", ts);
            overlay.hideLockOverlay();
            Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            assertFalse(overlay.isLockOverlayShowing());

            service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, launcherPkg, "Launcher", ts + 20L);
            service.applyUsageEvent(android.app.usage.UsageEvents.Event.ACTIVITY_STOPPED, blockedPkg, "MainActivity", ts + 100L);
            service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "MainActivity", ts + 500L);

            assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());
            assertEquals(FocusAppLockPolicy.Decision.BLOCK,
                    FocusAppLockPolicy.evaluate(true, "s_reentry", blockedPkg, selfPkg, whitelist, safe, null));
            overlay.showLockScreen(blockedPkg, "s_reentry", "midnight", 0L, false);
            Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            assertTrue("Overlay must re-appear on re-entry iteration " + i, overlay.isLockOverlayShowing());
            ts += 2_000L;
        }

        overlay.hideAll();
        service.onDestroy();
    }

    @Test
    public void fastBounceBackAfterDismissingOverlayCancelsGraceWindowImmediately() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_bounce", false, false, 0L);
        FocusAppLockManager.activate(context, "s_bounce", "midnight", 0L);

        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        String blockedPkg = "com.social.distraction";

        // Enter blocked app
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "Main", 1_000L);
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());

        // Tap "بازگشت به مطالعه" (dismiss warning visually, sets short grace window)
        FocusAppLockService.onReturningToApp();
        assertTrue(FocusAppLockService.isReturningToApp());
        assertEquals(context.getPackageName(), service.getLastForegroundPackageForTesting());

        // Stale event from T=1000 must NOT cancel grace window
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "Main", 1_000L);
        assertTrue(FocusAppLockService.isReturningToApp());

        // Brand-new re-entry into blocked app at T=1400 (within 2.5s!) MUST cancel grace window immediately
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "Main", 1_400L);
        assertFalse(FocusAppLockService.isReturningToApp());
        assertFalse(FocusAppLockService.shouldSuppressOverlay());
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());

        service.onDestroy();
    }

    @Test
    public void activityStoppedAndOldActivityPauseNeverClearNewActivityInSameBlockedApp() {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        String blockedPkg = "com.social.distraction";

        // Open FeedActivity
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "FeedActivity", 1_000L);
        // Transition to SearchActivity inside the same blocked package
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, blockedPkg, "FeedActivity", 1_500L);
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "SearchActivity", 1_510L);
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());

        // Old FeedActivity emits ACTIVITY_STOPPED and delayed ACTIVITY_PAUSED AFTER SearchActivity resumed
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.ACTIVITY_STOPPED, blockedPkg, "FeedActivity", 2_000L);
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, blockedPkg, "FeedActivity", 2_050L);

        // SearchActivity MUST remain tracked as blocked!
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());

        // Only pausing SearchActivity itself clears foreground state
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, blockedPkg, "SearchActivity", 2_500L);
        assertEquals("", service.getLastForegroundPackageForTesting());

        service.onDestroy();
    }

    @Test
    public void delayedPauseWithLaterTsDoesNotDropNewerResumeEvent() {
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        String blockedPkg = "com.social.distraction";
        String launcherPkg = "com.android.launcher3";

        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, launcherPkg, "Launcher", 1_000L);
        // Delayed PAUSE from launcher arrives with T=1500 before RESUME of blocked app at T=1490
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, launcherPkg, "Launcher", 1_500L);
        assertEquals("", service.getLastForegroundPackageForTesting());

        // Blocked app RESUME at T=1490 is strictly newer than lastResumedTs (1000) -> MUST be accepted!
        service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, blockedPkg, "Main", 1_490L);
        assertEquals(blockedPkg, service.getLastForegroundPackageForTesting());

        service.onDestroy();
    }

    @Test
    public void screenOffAndOnTriggersWideLookbackAndPreservesLockState() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_screen", false, false, 0L);
        FocusAppLockManager.activate(context, "s_screen", "midnight", 0L);

        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        service.onStartCommand(new Intent(context, FocusAppLockService.class).setAction(FocusAppLockService.ACTION_START), 0, 1);
        assertFalse(service.isWideLookbackNeededForTesting());

        service.triggerScreenReceiverForTesting(Intent.ACTION_SCREEN_OFF);
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        service.triggerScreenReceiverForTesting(Intent.ACTION_SCREEN_ON);
        assertTrue(service.isWideLookbackNeededForTesting());
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        service.onDestroy();
    }

    @Test
    public void switchingActivitiesDoesNotResetEmergencyFiveMinuteTimer() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_em_switch", false, false, 0L);
        FocusAppLockManager.activate(context, "s_em_switch", "midnight", 0L);

        String targetApp = "com.social.target";
        assertTrue(FocusAppLockStore.requestEmergencyUnlock(context, "s_em_switch", targetApp).ok);
        advanceBoth(30_000L); // unlock active for 5 minutes

        FocusAppLockStore.EmergencySnapshot initial = FocusAppLockStore.getEmergencySnapshot(context, "s_em_switch");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, initial.state);
        assertEquals(300_000L, initial.remainingMs);

        // User advances 2m while switching between activities, launcher, and Recents repeatedly
        FocusAppLockService service = Robolectric.buildService(FocusAppLockService.class).create().get();
        for (int i = 0; i < 4; i++) {
            service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_FOREGROUND, targetApp, "Act" + i, 10_000L + i * 100L);
            service.applyUsageEvent(android.app.usage.UsageEvents.Event.MOVE_TO_BACKGROUND, targetApp, "Act" + i, 10_050L + i * 100L);
            advanceBoth(30_000L);
        }

        FocusAppLockStore.EmergencySnapshot afterSwitches = FocusAppLockStore.getEmergencySnapshot(context, "s_em_switch");
        assertEquals(FocusAppLockPolicy.EMERGENCY_ACTIVE, afterSwitches.state);
        assertEquals(180_000L, afterSwitches.remainingMs);

        // Remaining 3 minutes pass -> permanently relocked for session
        advanceBoth(180_000L);
        FocusAppLockStore.EmergencySnapshot expired = FocusAppLockStore.getEmergencySnapshot(context, "s_em_switch");
        assertEquals(FocusAppLockPolicy.EMERGENCY_EXPIRED, expired.state);
        assertEquals(FocusAppLockPolicy.Decision.BLOCK_EMERGENCY_EXPIRED,
                FocusAppLockPolicy.evaluate(true, "s_em_switch", targetApp, context.getPackageName(),
                        Collections.emptySet(), Collections.emptySet(), expired));

        service.onDestroy();
    }

    @Test
    public void serviceRestartRestoresActiveLockSessionAndRevocationStopsWithoutBreakingDb() throws Exception {
        setPermissions(true, true);
        writeDbWithFocus("work", "s_restart_srv", false, false, 0L);
        FocusAppLockManager.activate(context, "s_restart_srv", "ocean", 0L);

        // First service instance stops/dies
        FocusAppLockService first = Robolectric.buildService(FocusAppLockService.class).create().get();
        first.onDestroy();
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        // Restarted service with null sticky intent restores monitoring cleanly
        FocusAppLockService second = Robolectric.buildService(FocusAppLockService.class).create().get();
        second.onStartCommand(null, 0, 1);
        assertTrue(FocusAppLockService.isRunning());
        assertTrue(FocusAppLockStore.getLockState(context).enabled);

        // Revoke overlay permission -> service stops gracefully, DB focus session remains intact!
        setPermissions(true, false);
        second.onStartCommand(new Intent(context, FocusAppLockService.class).setAction(FocusAppLockService.ACTION_START), 0, 2);
        assertFalse(FocusAppLockService.isRunning());
        assertFalse(FocusAppLockStore.getLockState(context).enabled);
        JSONObject dbAfter = new JSONObject(db.getKv("sts_v5_db"));
        assertEquals("work", dbAfter.getJSONObject("focus").getString("phase"));
        assertEquals("s_restart_srv", dbAfter.getJSONObject("focus").getString("sessionId"));

        second.onDestroy();
    }
}
