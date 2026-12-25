package com.smarttestsheet.app.applock;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.smarttestsheet.app.MainActivity;
import com.smarttestsheet.app.R;
import com.smarttestsheet.app.widget.WidgetFormatters;
import com.smarttestsheet.app.widget.WidgetThemePalette;

/**
 * Lightweight native TYPE_APPLICATION_OVERLAY window for Focus App Lock.
 * Supports:
 *  - Full-screen lock screen with all 41 theme palettes & bundled Vazirmatn RTL typography
 *  - Stage 1: 30-second mandatory emergency waiting countdown with cancel button
 *  - Stage 2: Compact unobtrusive 5-minute temporary access floating countdown pill
 *  - Stage 3: Expired emergency message permanently relocking the app for the session
 * Guarantees zero duplicate windows and complete cleanup on hide/destroy.
 */
public final class FocusAppLockOverlay {

    private static final String[] MOTIVATIONAL_TIPS = {
            "هر دقیقه تمرکز الان، چند قدم جلوتر در مسیر هدفه ✨",
            "فقط یک جلسه تمرکز دیگه تا حس عالی پیشرفت 💪",
            "گوشی همیشه هست، ولی زمان طلایی مطالعت محدوده ⏳",
            "وقتی تمومش کنی، از خودت ممنون می‌شی 🎯"
    };

    private enum ScreenMode {
        LOCKED,
        EMERGENCY_COUNTDOWN,
        EMERGENCY_EXPIRED
    }

    private final Context appContext;
    private final WindowManager windowManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Typeface font;

    private View overlayView;
    private View badgeView;
    private String currentBlockedPkg = "";
    private String currentSessionId = "";
    private String currentThemeId = "midnight";
    private long currentPomEndAt = 0L;
    private ScreenMode currentMode = ScreenMode.LOCKED;
    private boolean tickerRunning = false;

    private TextView liveTimerView;
    private TextView emergencyCountdownView;
    private TextView badgeTimerView;

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (!tickerRunning) return;
            updateDynamicCountdowns();
            mainHandler.postDelayed(this, 500L);
        }
    };

    public FocusAppLockOverlay(Context context) {
        this.appContext = context.getApplicationContext();
        this.windowManager = (WindowManager) appContext.getSystemService(Context.WINDOW_SERVICE);
        Typeface loaded = null;
        try {
            loaded = appContext.getResources().getFont(R.font.vazirmatn);
        } catch (Exception ignored) {
        }
        this.font = loaded;
    }

    public boolean isLockOverlayShowing() {
        return overlayView != null;
    }

    public boolean isBadgeShowing() {
        return badgeView != null;
    }

    public String getCurrentBlockedPackage() {
        return currentBlockedPkg;
    }

    public void updateTheme(String themeId) {
        if (themeId == null || themeId.trim().isEmpty()) return;
        this.currentThemeId = themeId.trim();
        mainHandler.post(() -> {
            if (overlayView != null
                    && !currentBlockedPkg.isEmpty()
                    && !FocusAppLockService.shouldSuppressOverlay()) {
                renderLockOverlay(currentBlockedPkg, currentSessionId, currentThemeId, currentPomEndAt, currentMode);
            }
        });
    }

    public void showLockScreen(
            String targetPkg, String sessionId, String themeId, long pomEndAt, boolean expiredMode
    ) {
        if (targetPkg == null || targetPkg.trim().isEmpty()) return;
        // Defense in depth: never cover PAG Smart Sheet itself with the lock overlay.
        if (targetPkg.trim().equals(appContext.getPackageName())
                || FocusAppLockService.shouldSuppressOverlay()) {
            hideAll();
            return;
        }
        if (!FocusAppLockPermissions.hasOverlayPermission(appContext)) {
            hideAll();
            return;
        }
        final String cleanPkg = targetPkg.trim();
        final String cleanSid = sessionId != null ? sessionId.trim() : "";
        final String cleanTheme = (themeId != null && !themeId.trim().isEmpty()) ? themeId.trim() : currentThemeId;

        mainHandler.post(() -> {
            if (FocusAppLockService.shouldSuppressOverlay()) {
                hideLockOverlayInternal();
                hideBadgeInternal();
                stopTicker();
                currentBlockedPkg = "";
                return;
            }
            FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(appContext, cleanSid);
            ScreenMode mode;
            if (expiredMode || (cleanPkg.equals(em.appPackage) && FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(em.state))) {
                mode = ScreenMode.EMERGENCY_EXPIRED;
            } else if (FocusAppLockPolicy.EMERGENCY_COUNTDOWN.equals(em.state) && cleanPkg.equals(em.appPackage)) {
                mode = ScreenMode.EMERGENCY_COUNTDOWN;
            } else {
                mode = ScreenMode.LOCKED;
            }

            boolean viewHealthy = overlayView != null
                    && overlayView.getVisibility() == View.VISIBLE
                    && overlayView.isAttachedToWindow();
            if (viewHealthy
                    && cleanPkg.equals(currentBlockedPkg)
                    && cleanSid.equals(currentSessionId)
                    && cleanTheme.equals(currentThemeId)
                    && mode == currentMode) {
                currentPomEndAt = pomEndAt;
                updateDynamicCountdowns();
                startTickerIfNeeded();
                return;
            }
            hideBadgeInternal();
            renderLockOverlay(cleanPkg, cleanSid, cleanTheme, pomEndAt, mode);
        });
    }

    public void showEmergencyBadge(String sessionId, String themeId) {
        if (!FocusAppLockPermissions.hasOverlayPermission(appContext)) {
            hideAll();
            return;
        }
        final String cleanSid = sessionId != null ? sessionId.trim() : "";
        final String cleanTheme = (themeId != null && !themeId.trim().isEmpty()) ? themeId.trim() : currentThemeId;
        mainHandler.post(() -> {
            hideLockOverlayInternal();
            currentSessionId = cleanSid;
            currentThemeId = cleanTheme;
            if (badgeView != null) {
                updateDynamicCountdowns();
                startTickerIfNeeded();
                return;
            }
            if (windowManager == null) return;
            WidgetThemePalette.ResolvedPalette p = resolveOverlayPalette(cleanTheme);

            LinearLayout pill = new LinearLayout(appContext);
            pill.setOrientation(LinearLayout.VERTICAL);
            pill.setGravity(Gravity.CENTER_HORIZONTAL);
            pill.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
            int padH = dp(16);
            int padV = dp(8);
            pill.setPadding(padH, padV, padH, padV);

            GradientDrawable bg = new GradientDrawable(
                    GradientDrawable.Orientation.TL_BR,
                    new int[]{
                            WidgetThemePalette.withAlpha(0xFF0B1224, 236),
                            WidgetThemePalette.withAlpha(WidgetThemePalette.blendColors(0xFF0B1224, p.warning, 0.25f), 236)
                    }
            );
            bg.setCornerRadius(dp(999));
            bg.setStroke(dp(1), WidgetThemePalette.withAlpha(p.warning, 190));
            pill.setBackground(bg);

            TextView titleTv = new TextView(appContext);
            titleTv.setText("دسترسی موقت فعال است");
            titleTv.setTextColor(0xFFFFFFFF);
            titleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
            titleTv.setTypeface(font, Typeface.BOLD);
            titleTv.setGravity(Gravity.CENTER);
            pill.addView(titleTv);

            badgeTimerView = new TextView(appContext);
            badgeTimerView.setTextColor(p.warning);
            badgeTimerView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
            badgeTimerView.setTypeface(font, Typeface.BOLD);
            badgeTimerView.setGravity(Gravity.CENTER);
            pill.addView(badgeTimerView);

            pill.setOnClickListener(v -> returnToApp());

            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT
            );
            lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            lp.y = dp(40);

            try {
                windowManager.addView(pill, lp);
                badgeView = pill;
                pill.setAlpha(0f);
                pill.animate().alpha(1f).setDuration(180L).start();
                updateDynamicCountdowns();
                startTickerIfNeeded();
            } catch (Exception ignored) {
                badgeView = null;
                badgeTimerView = null;
            }
        });
    }

    public void hideLockOverlay() {
        Runnable task = () -> {
            hideLockOverlayInternal();
            if (badgeView == null) stopTicker();
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
        }
    }

    public void hideAll() {
        Runnable task = () -> {
            hideLockOverlayInternal();
            hideBadgeInternal();
            stopTicker();
            currentBlockedPkg = "";
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
        }
    }

    private void renderLockOverlay(
            String targetPkg, String sessionId, String themeId, long pomEndAt, ScreenMode mode
    ) {
        if (windowManager == null) return;
        hideLockOverlayInternal();

        currentBlockedPkg = targetPkg;
        currentSessionId = sessionId;
        currentThemeId = themeId;
        currentPomEndAt = pomEndAt;
        currentMode = mode;

        WidgetThemePalette.ResolvedPalette p = resolveOverlayPalette(themeId);
        FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(appContext, sessionId);
        String targetAppLabel = InstalledAppsLoader.getAppLabel(appContext, targetPkg);
        Drawable targetIcon = InstalledAppsLoader.getAppIconDrawable(appContext, targetPkg);

        FrameLayout root = new FrameLayout(appContext) {
            @Override
            public boolean dispatchKeyEvent(KeyEvent event) {
                if (event != null && event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
                    if (event.getAction() == KeyEvent.ACTION_UP) {
                        // Dismiss visual overlay ONLY and return safely to PAG; never alter lock state.
                        if (currentMode == ScreenMode.EMERGENCY_COUNTDOWN) {
                            FocusAppLockStore.cancelEmergencyCountdown(appContext, currentSessionId);
                        }
                        returnToApp();
                    }
                    return true;
                }
                return super.dispatchKeyEvent(event);
            }
        };
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        GradientDrawable bg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{
                        0xF7070B18,
                        WidgetThemePalette.withAlpha(WidgetThemePalette.blendColors(0xFF0A1228, p.primary, 0.22f), 250),
                        0xF9050814
                }
        );
        root.setBackground(bg);
        root.setClickable(true);
        root.setFocusable(true);
        root.setFocusableInTouchMode(true);

        ScrollView scroll = new ScrollView(appContext);
        scroll.setFillViewport(true);
        root.addView(scroll, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT
        ));

        LinearLayout content = new LinearLayout(appContext);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER);
        content.setPadding(dp(26), dp(48), dp(26), dp(36));
        scroll.addView(content, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT
        ));

        // Top branding badge
        TextView brandBadge = new TextView(appContext);
        brandBadge.setText("PAG Smart Sheet  •  قفل تمرکز");
        brandBadge.setTextColor(p.accent);
        brandBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        brandBadge.setTypeface(font, Typeface.BOLD);
        brandBadge.setPadding(dp(16), dp(7), dp(16), dp(7));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(WidgetThemePalette.withAlpha(p.accent, 34));
        pillBg.setCornerRadius(dp(999));
        pillBg.setStroke(dp(1), WidgetThemePalette.withAlpha(p.accent, 90));
        brandBadge.setBackground(pillBg);
        content.addView(brandBadge, wrapMarginBottom(dp(24)));

        // Target app icon container
        FrameLayout iconRing = new FrameLayout(appContext);
        int ringSize = dp(92);
        GradientDrawable ringBg = new GradientDrawable();
        ringBg.setShape(GradientDrawable.OVAL);
        ringBg.setColor(WidgetThemePalette.withAlpha(0xFFFFFFFF, 16));
        ringBg.setStroke(dp(2), WidgetThemePalette.withAlpha(
                mode == ScreenMode.EMERGENCY_EXPIRED ? p.danger : (mode == ScreenMode.EMERGENCY_COUNTDOWN ? p.warning : p.accent),
                170
        ));
        iconRing.setBackground(ringBg);
        ImageView iconView = new ImageView(appContext);
        if (targetIcon != null) {
            iconView.setImageDrawable(targetIcon);
        } else {
            iconView.setImageResource(R.drawable.ic_foreground);
        }
        iconView.setContentDescription(targetAppLabel);
        FrameLayout.LayoutParams ivLp = new FrameLayout.LayoutParams(dp(54), dp(54), Gravity.CENTER);
        iconRing.addView(iconView, ivLp);
        LinearLayout.LayoutParams ringLp = new LinearLayout.LayoutParams(ringSize, ringSize);
        ringLp.gravity = Gravity.CENTER_HORIZONTAL;
        ringLp.bottomMargin = dp(12);
        content.addView(iconRing, ringLp);

        // App name chip
        TextView appNameTv = new TextView(appContext);
        appNameTv.setText(targetAppLabel);
        appNameTv.setTextColor(0xFFCBD5E1);
        appNameTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
        appNameTv.setTypeface(font, Typeface.BOLD);
        appNameTv.setGravity(Gravity.CENTER);
        content.addView(appNameTv, wrapMarginBottom(dp(18)));

        // Main headline & message
        TextView headlineTv = new TextView(appContext);
        headlineTv.setTextColor(0xFFFFFFFF);
        headlineTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 25f);
        headlineTv.setTypeface(font, Typeface.BOLD);
        headlineTv.setGravity(Gravity.CENTER);

        TextView subtitleTv = new TextView(appContext);
        subtitleTv.setTextColor(0xFFD6E0F0);
        subtitleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f);
        subtitleTv.setTypeface(font, Typeface.NORMAL);
        subtitleTv.setGravity(Gravity.CENTER);
        subtitleTv.setLineSpacing(dp(4), 1.0f);

        if (mode == ScreenMode.EMERGENCY_COUNTDOWN) {
            headlineTv.setText("۳۰ ثانیه صبر کن...");
            subtitleTv.setText("بعد از پایان شمارش معکوس، این برنامه فقط ۵ دقیقه باز می‌شود.");
        } else if (mode == ScreenMode.EMERGENCY_EXPIRED) {
            headlineTv.setText("مهلت اضطراری تمام شد!");
            subtitleTv.setText("برای ادامه مطالعه، برنامه دوباره قفل شد.");
        } else {
            headlineTv.setText("وقت مطالعه‌ست! 👀");
            subtitleTv.setText(targetAppLabel + " فعلاً قفله. سریع برگرد سر درست");
        }
        content.addView(headlineTv, wrapMarginBottom(dp(10)));
        content.addView(subtitleTv, matchWrapMarginBottom(dp(20)));

        // Countdown card (either 30s emergency wait OR Pomodoro remaining time)
        emergencyCountdownView = null;
        liveTimerView = null;
        if (mode == ScreenMode.EMERGENCY_COUNTDOWN) {
            LinearLayout waitCard = buildInfoCard(p.warning);
            emergencyCountdownView = new TextView(appContext);
            emergencyCountdownView.setTextColor(p.warning);
            emergencyCountdownView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 38f);
            emergencyCountdownView.setTypeface(font, Typeface.BOLD);
            emergencyCountdownView.setGravity(Gravity.CENTER);
            waitCard.addView(emergencyCountdownView);
            TextView waitHint = new TextView(appContext);
            waitHint.setText("در حال انتظار برای دسترسی موقت ۵ دقیقه‌ای");
            waitHint.setTextColor(0xFF94A3B8);
            waitHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
            waitHint.setTypeface(font, Typeface.NORMAL);
            waitHint.setGravity(Gravity.CENTER);
            waitCard.addView(waitHint);
            content.addView(waitCard, matchWrapMarginBottom(dp(22)));
        } else if (pomEndAt > System.currentTimeMillis()) {
            LinearLayout pomCard = buildInfoCard(p.accent);
            TextView pomLbl = new TextView(appContext);
            pomLbl.setText("زمان باقی‌مانده از جلسه تمرکز");
            pomLbl.setTextColor(0xFF94A3B8);
            pomLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
            pomLbl.setTypeface(font, Typeface.NORMAL);
            pomLbl.setGravity(Gravity.CENTER);
            pomCard.addView(pomLbl);
            liveTimerView = new TextView(appContext);
            liveTimerView.setTextColor(0xFFFFFFFF);
            liveTimerView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f);
            liveTimerView.setTypeface(font, Typeface.BOLD);
            liveTimerView.setGravity(Gravity.CENTER);
            pomCard.addView(liveTimerView);
            content.addView(pomCard, matchWrapMarginBottom(dp(20)));
        }

        // Motivational tip
        TextView tipTv = new TextView(appContext);
        int tipIdx = Math.abs(targetPkg.hashCode()) % MOTIVATIONAL_TIPS.length;
        tipTv.setText(MOTIVATIONAL_TIPS[tipIdx]);
        tipTv.setTextColor(0xFF94A3B8);
        tipTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        tipTv.setTypeface(font, Typeface.NORMAL);
        tipTv.setGravity(Gravity.CENTER);
        content.addView(tipTv, matchWrapMarginBottom(dp(26)));

        // Action buttons
        if (mode == ScreenMode.EMERGENCY_COUNTDOWN) {
            Button cancelWaitBtn = buildActionButton(
                    "انصراف و بازگشت به قفل",
                    WidgetThemePalette.withAlpha(0xFFFFFFFF, 22),
                    0xFFFFFFFF,
                    WidgetThemePalette.withAlpha(0xFFFFFFFF, 60)
            );
            cancelWaitBtn.setOnClickListener(v -> {
                FocusAppLockStore.cancelEmergencyCountdown(appContext, currentSessionId);
                renderLockOverlay(currentBlockedPkg, currentSessionId, currentThemeId, currentPomEndAt, ScreenMode.LOCKED);
            });
            content.addView(cancelWaitBtn, matchHeightMarginBottom(dp(52), dp(10)));

            Button returnBtn = buildActionButton("باشه، برمی‌گردم سر درسم 📚", p.accent, p.onAccent, 0);
            returnBtn.setOnClickListener(v -> {
                FocusAppLockStore.cancelEmergencyCountdown(appContext, currentSessionId);
                returnToApp();
            });
            content.addView(returnBtn, matchHeightMarginBottom(dp(54), 0));
        } else {
            // Primary prominent return-to-study button
            Button returnBtn = buildActionButton("باشه، برمی‌گردم سر درسم 📚", p.accent, p.onAccent, 0);
            returnBtn.setOnClickListener(v -> returnToApp());
            content.addView(returnBtn, matchHeightMarginBottom(dp(56), dp(14)));

            // Secondary subtle emergency bypass button (strictly one-time per session!)
            boolean canRequestEmergency = mode == ScreenMode.LOCKED
                    && !em.used
                    && FocusAppLockPolicy.EMERGENCY_NONE.equals(em.state);
            if (canRequestEmergency) {
                Button emergencyBtn = new Button(appContext);
                emergencyBtn.setText("واقعاً لازمش دارم");
                emergencyBtn.setAllCaps(false);
                emergencyBtn.setTextColor(0xFF94A3B8);
                emergencyBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
                emergencyBtn.setTypeface(font, Typeface.NORMAL);
                emergencyBtn.setBackgroundColor(Color.TRANSPARENT);
                emergencyBtn.setMinHeight(dp(48));
                emergencyBtn.setOnClickListener(v -> {
                    FocusAppLockStore.EmergencyRequestResult res =
                            FocusAppLockStore.requestEmergencyUnlock(appContext, currentSessionId, currentBlockedPkg);
                    if (res.ok) {
                        renderLockOverlay(currentBlockedPkg, currentSessionId, currentThemeId, currentPomEndAt, ScreenMode.EMERGENCY_COUNTDOWN);
                    } else if ("already_used".equals(res.reason)) {
                        renderLockOverlay(currentBlockedPkg, currentSessionId, currentThemeId, currentPomEndAt, ScreenMode.EMERGENCY_EXPIRED);
                    }
                });
                content.addView(emergencyBtn, wrapMarginBottom(0));
            } else if (em.used) {
                TextView usedTv = new TextView(appContext);
                usedTv.setText(mode == ScreenMode.EMERGENCY_EXPIRED
                        ? "مهلت اضطراری این جلسه استفاده شده است."
                        : "دسترسی اضطراری این جلسه قبلاً مصرف شده است.");
                usedTv.setTextColor(0xFF94A3B8);
                usedTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
                usedTv.setTypeface(font, Typeface.NORMAL);
                usedTv.setGravity(Gravity.CENTER);
                usedTv.setPadding(dp(8), dp(8), dp(8), dp(4));
                content.addView(usedTv, wrapMarginBottom(0));
            } else if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state) && !targetPkg.equals(em.appPackage)) {
                TextView otherTv = new TextView(appContext);
                otherTv.setText("دسترسی موقت فعلاً فقط برای برنامه دیگری فعال است.");
                otherTv.setTextColor(0xFF94A3B8);
                otherTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
                otherTv.setTypeface(font, Typeface.NORMAL);
                otherTv.setGravity(Gravity.CENTER);
                content.addView(otherTv, wrapMarginBottom(0));
            }
        }

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
        );
        lp.gravity = Gravity.CENTER;

        try {
            windowManager.addView(root, lp);
            overlayView = root;
            content.setAlpha(0f);
            content.setScaleX(0.96f);
            content.setScaleY(0.96f);
            content.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(210L).start();
            updateDynamicCountdowns();
            startTickerIfNeeded();
        } catch (Exception ignored) {
            overlayView = null;
        }
    }

    private void updateDynamicCountdowns() {
        if (currentSessionId.isEmpty()) return;
        FocusAppLockStore.EmergencySnapshot em = FocusAppLockStore.getEmergencySnapshot(appContext, currentSessionId);

        if (currentMode == ScreenMode.EMERGENCY_COUNTDOWN && overlayView != null) {
            if (FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state) && currentBlockedPkg.equals(em.appPackage)) {
                // 30-second countdown completed! Grant temporary 5-minute access ONLY for this package
                showEmergencyBadge(currentSessionId, currentThemeId);
                return;
            }
            if (FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(em.state) && currentBlockedPkg.equals(em.appPackage)) {
                if (FocusAppLockService.shouldSuppressOverlay()) {
                    hideLockOverlayInternal();
                    stopTicker();
                    return;
                }
                renderLockOverlay(currentBlockedPkg, currentSessionId, currentThemeId, currentPomEndAt, ScreenMode.EMERGENCY_EXPIRED);
                return;
            }
            if (emergencyCountdownView != null) {
                long sec = (em.remainingMs + 999L) / 1000L;
                emergencyCountdownView.setText(formatClockMMSS(sec));
            }
        }

        if (badgeView != null) {
            if (FocusAppLockPolicy.EMERGENCY_EXPIRED.equals(em.state)) {
                String expiredPkg = em.appPackage;
                hideBadgeInternal();
                if (!expiredPkg.isEmpty()
                        && !expiredPkg.equals(appContext.getPackageName())
                        && !FocusAppLockService.shouldSuppressOverlay()) {
                    renderLockOverlay(expiredPkg, currentSessionId, currentThemeId, currentPomEndAt, ScreenMode.EMERGENCY_EXPIRED);
                }
                return;
            }
            if (!FocusAppLockPolicy.EMERGENCY_ACTIVE.equals(em.state)) {
                hideBadgeInternal();
                return;
            }
            if (badgeTimerView != null) {
                long sec = (em.remainingMs + 999L) / 1000L;
                badgeTimerView.setText("زمان باقی‌مانده: " + formatClockMMSS(sec));
            }
        }

        if (liveTimerView != null && currentPomEndAt > 0L) {
            long remSec = Math.max(0L, (currentPomEndAt - System.currentTimeMillis() + 999L) / 1000L);
            liveTimerView.setText(formatClockMMSS(remSec));
        }
    }

    private void returnToApp() {
        FocusAppLockService.onReturningToApp();
        hideLockOverlayInternal();
        hideBadgeInternal();
        stopTicker();
        currentBlockedPkg = "";
        try {
            Intent intent = new Intent(appContext, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            appContext.startActivity(intent);
        } catch (Exception ignored) {
        }
    }

    private void startTickerIfNeeded() {
        if (!tickerRunning) {
            tickerRunning = true;
            mainHandler.removeCallbacks(ticker);
            mainHandler.postDelayed(ticker, 500L);
        }
    }

    private void stopTicker() {
        tickerRunning = false;
        mainHandler.removeCallbacks(ticker);
    }

    private void hideLockOverlayInternal() {
        if (overlayView != null && windowManager != null) {
            try {
                windowManager.removeView(overlayView);
            } catch (Exception ignored) {
            }
        }
        overlayView = null;
        liveTimerView = null;
        emergencyCountdownView = null;
        currentBlockedPkg = "";
        currentMode = ScreenMode.LOCKED;
    }

    private void hideBadgeInternal() {
        if (badgeView != null && windowManager != null) {
            try {
                windowManager.removeView(badgeView);
            } catch (Exception ignored) {
            }
        }
        badgeView = null;
        badgeTimerView = null;
    }

    private WidgetThemePalette.ResolvedPalette resolveOverlayPalette(String themeId) {
        return WidgetThemePalette.resolve(themeId, WidgetThemePalette.MODE_THEME, 0);
    }

    private LinearLayout buildInfoCard(int strokeColor) {
        LinearLayout card = new LinearLayout(appContext);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER);
        card.setPadding(dp(20), dp(14), dp(20), dp(14));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(WidgetThemePalette.withAlpha(0xFFFFFFFF, 14));
        bg.setCornerRadius(dp(18));
        bg.setStroke(dp(1), WidgetThemePalette.withAlpha(strokeColor, 110));
        card.setBackground(bg);
        return card;
    }

    private Button buildActionButton(String label, int fillColor, int textColor, int strokeColor) {
        Button btn = new Button(appContext);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextColor(textColor);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15.5f);
        btn.setTypeface(font, Typeface.BOLD);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(fillColor);
        bg.setCornerRadius(dp(16));
        if (strokeColor != 0) bg.setStroke(dp(1), strokeColor);
        btn.setBackground(bg);
        return btn;
    }

    private LinearLayout.LayoutParams wrapMarginBottom(int bottomPx) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );
        lp.gravity = Gravity.CENTER_HORIZONTAL;
        lp.bottomMargin = bottomPx;
        return lp;
    }

    private LinearLayout.LayoutParams matchWrapMarginBottom(int bottomPx) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );
        lp.bottomMargin = bottomPx;
        return lp;
    }

    private LinearLayout.LayoutParams matchHeightMarginBottom(int heightPx, int bottomPx) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, heightPx
        );
        lp.bottomMargin = bottomPx;
        return lp;
    }

    private String formatClockMMSS(long totalSeconds) {
        long s = Math.max(0L, totalSeconds);
        long mins = s / 60L;
        long secs = s % 60L;
        return WidgetFormatters.toPersianDigits(String.format(java.util.Locale.US, "%02d:%02d", mins, secs));
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                appContext.getResources().getDisplayMetrics()
        ));
    }
}
