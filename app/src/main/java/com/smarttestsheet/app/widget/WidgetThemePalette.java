package com.smarttestsheet.app.widget;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.util.LruCache;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * Resolves native Android widget color palettes for all 41 PAG Smart Sheet themes
 * and supports dark, light, transparent, and accent-based appearance modes.
 */
public final class WidgetThemePalette {

    public static final String MODE_THEME = "theme";
    public static final String MODE_DARK = "dark";
    public static final String MODE_LIGHT = "light";
    public static final String MODE_TRANSPARENT = "transparent";
    public static final String MODE_ACCENT = "accent";

    public static final class ThemeSpec {
        public final String id;
        public final int solidBg;
        public final int primary;
        public final int accent;
        public final boolean isLight;

        ThemeSpec(String id, String solidBg, String primary, String accent, boolean isLight) {
            this.id = id;
            this.solidBg = parseColorSafe(solidBg, isLight ? 0xFFF8FAFC : 0xFF090F24);
            this.primary = parseColorSafe(primary, 0xFF38BDF8);
            this.accent = parseColorSafe(accent, this.primary);
            this.isLight = isLight;
        }
    }

    public static final class ResolvedPalette {
        public final String themeId;
        public final String mode;
        public final int bgStart;
        public final int bgEnd;
        public final int surfaceCard;
        public final int surfacePill;
        public final int borderColor;
        public final int primary;
        public final int accent;
        public final int textPrimary;
        public final int textSecondary;
        public final int textMuted;
        public final int onAccent;
        public final int success;
        public final int warning;
        public final int danger;
        public final int progressTrack;
        public final boolean isLight;

        ResolvedPalette(
                String themeId, String mode,
                int bgStart, int bgEnd, int surfaceCard, int surfacePill, int borderColor,
                int primary, int accent,
                int textPrimary, int textSecondary, int textMuted, int onAccent,
                int success, int warning, int danger, int progressTrack, boolean isLight
        ) {
            this.themeId = themeId;
            this.mode = mode;
            this.bgStart = bgStart;
            this.bgEnd = bgEnd;
            this.surfaceCard = surfaceCard;
            this.surfacePill = surfacePill;
            this.borderColor = borderColor;
            this.primary = primary;
            this.accent = accent;
            this.textPrimary = textPrimary;
            this.textSecondary = textSecondary;
            this.textMuted = textMuted;
            this.onAccent = onAccent;
            this.success = success;
            this.warning = warning;
            this.danger = danger;
            this.progressTrack = progressTrack;
            this.isLight = isLight;
        }
    }

    private static final Map<String, ThemeSpec> THEME_MAP;
    private static final LruCache<String, Bitmap> BG_CACHE = new LruCache<>(24);

    static {
        Map<String, ThemeSpec> m = new HashMap<>(48);
        reg(m, "gta_vice", "#0c1324", "#f07194", "#f07194", false);
        reg(m, "cyberpunk_2077", "#05040d", "#facc15", "#00f5d4", false);
        reg(m, "red_dead", "#180a08", "#e04f3e", "#f0624d", false);
        reg(m, "forza_horizon", "#0c1021", "#fb923c", "#fb923c", false);
        reg(m, "assassins_creed", "#f8f6f2", "#be123c", "#be123c", true);
        reg(m, "minecraft", "#111d13", "#84cc16", "#84cc16", false);
        reg(m, "need_for_speed", "#050814", "#38bdf8", "#60a5fa", false);
        reg(m, "ghost_of_tsushima", "#121010", "#f87171", "#f87171", false);
        reg(m, "obsidian_luxury", "#070709", "#e5c15d", "#e5c15d", false);
        reg(m, "royal_gold", "#0d0a04", "#d4af37", "#e5be49", false);
        reg(m, "emerald_royal", "#031612", "#34d399", "#34d399", false);
        reg(m, "midnight_sapphire", "#020617", "#60a5fa", "#60a5fa", false);
        reg(m, "burgundy", "#1d050b", "#fb7185", "#fb7185", false);
        reg(m, "champagne", "#fbf8f1", "#92400e", "#9a4f0a", true);
        reg(m, "platinum", "#f1f4f8", "#334155", "#334155", true);
        reg(m, "neon_galaxy", "#110826", "#c084fc", "#c084fc", false);
        reg(m, "quantum", "#04101a", "#22d3ee", "#22d3ee", false);
        reg(m, "matrix", "#020804", "#4ade80", "#4ade80", false);
        reg(m, "holographic", "#0d1124", "#67e8f9", "#67e8f9", false);
        reg(m, "dark_matter", "#020305", "#38bdf8", "#38bdf8", false);
        reg(m, "electric_storm", "#060b1c", "#facc15", "#facc15", false);
        reg(m, "digital_pulse", "#030711", "#38bdf8", "#10b981", false);
        reg(m, "northern_lights", "#04101d", "#34d399", "#34d399", false);
        reg(m, "ocean_deep", "#03233a", "#2dd4bf", "#2dd4bf", false);
        reg(m, "forest", "#051a13", "#34d399", "#34d399", false);
        reg(m, "sakura", "#fff5f7", "#be185d", "#be185d", true);
        reg(m, "desert", "#fbf2e3", "#9a3412", "#9a3412", true);
        reg(m, "lavender", "#f4f3ff", "#5b4cdb", "#5b4cdb", true);
        reg(m, "alpine", "#f2fafa", "#115e59", "#115e59", true);
        reg(m, "sunset", "#220a3a", "#fb923c", "#fb923c", false);
        reg(m, "mint", "#ecfdf5", "#047857", "#047857", true);
        reg(m, "swiss_minimal", "#f7f7f7", "#dc2626", "#c81e1e", true);
        reg(m, "arctic_white", "#f4f9ff", "#0369a1", "#0369a1", true);
        reg(m, "graphite", "#16181c", "#94a3b8", "#e2e8f0", false);
        reg(m, "soft_pastel", "#fffaf5", "#0f766e", "#0f766e", true);
        reg(m, "midnight", "#090f24", "#38bdf8", "#38bdf8", false);
        reg(m, "midnight-blue", "#040a1a", "#2563eb", "#60a5fa", false);
        reg(m, "amoled", "#000000", "#22d3ee", "#22d3ee", false);
        reg(m, "minimal_light", "#ffffff", "#2563eb", "#1d4ed8", true);
        reg(m, "minimal_dark", "#101215", "#60a5fa", "#93c5fd", false);
        reg(m, "sand", "#fdf8ec", "#92400e", "#92400e", true);
        THEME_MAP = Collections.unmodifiableMap(m);
    }

    private WidgetThemePalette() {}

    private static void reg(Map<String, ThemeSpec> map, String id, String solid, String primary, String accent, boolean isLight) {
        map.put(id, new ThemeSpec(id, solid, primary, accent, isLight));
    }

    public static int getSupportedThemeCount() {
        return THEME_MAP.size();
    }

    public static boolean isKnownTheme(String id) {
        return id != null && THEME_MAP.containsKey(id.trim());
    }

    public static ThemeSpec getThemeSpec(String rawId) {
        if (rawId != null) {
            String key = rawId.trim();
            ThemeSpec spec = THEME_MAP.get(key);
            if (spec != null) return spec;
        }
        return THEME_MAP.get("midnight");
    }

    public static String normalizeAppearanceMode(String raw) {
        if (raw == null) return MODE_THEME;
        switch (raw.trim().toLowerCase()) {
            case MODE_DARK: return MODE_DARK;
            case MODE_LIGHT: return MODE_LIGHT;
            case MODE_TRANSPARENT: return MODE_TRANSPARENT;
            case MODE_ACCENT: return MODE_ACCENT;
            default: return MODE_THEME;
        }
    }

    public static ResolvedPalette resolve(String themeId, String appearanceMode, int transparencyPct) {
        String mode = normalizeAppearanceMode(appearanceMode);
        ThemeSpec spec = getThemeSpec(themeId);
        int clampedTrans = Math.max(0, Math.min(70, transparencyPct));
        int baseAlpha = Math.round(255f * (100 - clampedTrans) / 100f);

        int bgStart;
        int bgEnd;
        int surfaceCard;
        int surfacePill;
        int borderColor;
        int primary = spec.primary;
        int accent = spec.accent;
        int textPrimary;
        int textSecondary;
        int textMuted;
        int onAccent;
        int success;
        int warning;
        int danger;
        int progressTrack;
        boolean isLight;

        switch (mode) {
            case MODE_LIGHT:
                isLight = true;
                bgStart = withAlpha(0xFFFFFFFF, Math.max(210, baseAlpha));
                bgEnd = withAlpha(0xFFF1F5F9, Math.max(210, baseAlpha));
                surfaceCard = 0x100F172A;
                surfacePill = 0x140F172A;
                borderColor = 0x220F172A;
                primary = ensureContrastOnLight(spec.primary);
                accent = ensureContrastOnLight(spec.accent);
                textPrimary = 0xFF0F172A;
                textSecondary = 0xFF334155;
                textMuted = 0xFF64748B;
                onAccent = isColorLight(accent) ? 0xFF0F172A : 0xFFFFFFFF;
                success = 0xFF059669;
                warning = 0xFFD97706;
                danger = 0xFFDC2626;
                progressTrack = 0x1F0F172A;
                break;

            case MODE_DARK:
                isLight = false;
                bgStart = withAlpha(0xFF141824, Math.max(200, baseAlpha));
                bgEnd = withAlpha(0xFF0A0D16, Math.max(200, baseAlpha));
                surfaceCard = 0x18FFFFFF;
                surfacePill = 0x22FFFFFF;
                borderColor = 0x2BFFFFFF;
                textPrimary = 0xFFF8FAFC;
                textSecondary = 0xFFCBD5E1;
                textMuted = 0xFF94A3B8;
                onAccent = isColorLight(accent) ? 0xFF090F24 : 0xFFFFFFFF;
                success = 0xFF34D399;
                warning = 0xFFFBBF24;
                danger = 0xFFF87171;
                progressTrack = 0x29FFFFFF;
                break;

            case MODE_TRANSPARENT: {
                isLight = false;
                int glassAlpha = Math.round(255f * (100 - Math.max(35, clampedTrans)) / 100f);
                bgStart = withAlpha(blendColors(spec.solidBg, 0xFF0B1020, 0.55f), Math.max(60, glassAlpha));
                bgEnd = withAlpha(blendColors(spec.solidBg, 0xFF050811, 0.7f), Math.max(48, glassAlpha));
                surfaceCard = 0x1EFFFFFF;
                surfacePill = 0x2BFFFFFF;
                borderColor = 0x45FFFFFF;
                primary = ensureContrastOnDark(spec.primary);
                accent = ensureContrastOnDark(spec.accent);
                textPrimary = 0xFFFFFFFF;
                textSecondary = 0xE6F1F5F9;
                textMuted = 0xB8CBD5E1;
                onAccent = isColorLight(accent) ? 0xFF090F24 : 0xFFFFFFFF;
                success = 0xFF6EE7B7;
                warning = 0xFFFDE68A;
                danger = 0xFFFCA5A5;
                progressTrack = 0x38FFFFFF;
                break;
            }

            case MODE_ACCENT: {
                int deepAccent = blendColors(spec.primary, 0xFF0B1020, 0.42f);
                int brightAccent = blendColors(spec.accent, 0xFF0F172A, 0.18f);
                isLight = isColorLight(brightAccent) && isColorLight(deepAccent);
                bgStart = withAlpha(brightAccent, Math.max(200, baseAlpha));
                bgEnd = withAlpha(deepAccent, Math.max(200, baseAlpha));
                surfaceCard = isLight ? 0x18000000 : 0x26FFFFFF;
                surfacePill = isLight ? 0x22000000 : 0x30FFFFFF;
                borderColor = isLight ? 0x24000000 : 0x45FFFFFF;
                accent = isLight ? 0xFF0F172A : 0xFFFFFFFF;
                primary = accent;
                textPrimary = isLight ? 0xFF0F172A : 0xFFFFFFFF;
                textSecondary = isLight ? 0xDD1E293B : 0xE6FFFFFF;
                textMuted = isLight ? 0xAA334155 : 0xBFFFFFFF;
                onAccent = isLight ? 0xFFFFFFFF : 0xFF0F172A;
                success = isLight ? 0xFF047857 : 0xFF6EE7B7;
                warning = isLight ? 0xFFB45309 : 0xFFFDE68A;
                danger = isLight ? 0xFFB91C1C : 0xFFFECACA;
                progressTrack = isLight ? 0x28000000 : 0x36FFFFFF;
                break;
            }

            case MODE_THEME:
            default: {
                isLight = spec.isLight;
                if (isLight) {
                    bgStart = withAlpha(blendColors(spec.solidBg, 0xFFFFFFFF, 0.35f), Math.max(210, baseAlpha));
                    bgEnd = withAlpha(blendColors(spec.solidBg, 0xFF000000, 0.05f), Math.max(210, baseAlpha));
                    surfaceCard = 0x100F172A;
                    surfacePill = 0x160F172A;
                    borderColor = withAlpha(blendColors(spec.primary, 0xFF0F172A, 0.6f), 42);
                    primary = ensureContrastOnLight(spec.primary);
                    accent = ensureContrastOnLight(spec.accent);
                    textPrimary = 0xFF0F172A;
                    textSecondary = 0xFF334155;
                    textMuted = 0xFF64748B;
                    onAccent = isColorLight(accent) ? 0xFF0F172A : 0xFFFFFFFF;
                    success = 0xFF059669;
                    warning = 0xFFB45309;
                    danger = 0xFFDC2626;
                    progressTrack = 0x1E0F172A;
                } else {
                    bgStart = withAlpha(blendColors(spec.solidBg, spec.primary, 0.14f), Math.max(200, baseAlpha));
                    bgEnd = withAlpha(blendColors(spec.solidBg, 0xFF000000, 0.16f), Math.max(200, baseAlpha));
                    surfaceCard = 0x16FFFFFF;
                    surfacePill = 0x20FFFFFF;
                    borderColor = withAlpha(blendColors(spec.accent, 0xFFFFFFFF, 0.55f), 52);
                    primary = ensureContrastOnDark(spec.primary);
                    accent = ensureContrastOnDark(spec.accent);
                    textPrimary = 0xFFF8FAFC;
                    textSecondary = 0xFFD1DBE8;
                    textMuted = 0xFF94A3B8;
                    onAccent = isColorLight(accent) ? 0xFF090F24 : 0xFFFFFFFF;
                    success = 0xFF34D399;
                    warning = 0xFFFBBF24;
                    danger = 0xFFF87171;
                    progressTrack = 0x28FFFFFF;
                }
                break;
            }
        }

        return new ResolvedPalette(
                spec.id, mode,
                bgStart, bgEnd, surfaceCard, surfacePill, borderColor,
                primary, accent,
                textPrimary, textSecondary, textMuted, onAccent,
                success, warning, danger, progressTrack, isLight
        );
    }

    /**
     * Generates (or retrieves from LRU cache) a rounded gradient card bitmap for RemoteViews.
     * Kept compact (<= 480x280 px) so binder IPC stays fast and memory usage stays tiny.
     */
    public static Bitmap createCardBackground(ResolvedPalette p, int widthPx, int heightPx, float cornerRadiusPx) {
        int w = Math.max(64, Math.min(480, widthPx));
        int h = Math.max(48, Math.min(320, heightPx));
        float r = Math.max(8f, Math.min(Math.min(w, h) / 2f, cornerRadiusPx));
        String key = p.themeId + "|" + p.mode + "|" + p.bgStart + "|" + p.bgEnd + "|" + p.borderColor
                + "|" + w + "x" + h + "|" + Math.round(r);
        Bitmap cached = BG_CACHE.get(key);
        if (cached != null && !cached.isRecycled()) {
            return cached;
        }
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        fillPaint.setShader(new LinearGradient(0f, 0f, w, h, p.bgStart, p.bgEnd, Shader.TileMode.CLAMP));
        float inset = 1.5f;
        RectF rect = new RectF(inset, inset, w - inset, h - inset);
        canvas.drawRoundRect(rect, r, r, fillPaint);

        // Subtle top accent sheen for visual depth without looking cluttered
        Paint glowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        glowPaint.setShader(new LinearGradient(
                0f, 0f, 0f, h * 0.45f,
                withAlpha(p.accent, p.isLight ? 16 : 24),
                0x00000000,
                Shader.TileMode.CLAMP
        ));
        canvas.drawRoundRect(rect, r, r, glowPaint);

        Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        strokePaint.setStyle(Paint.Style.STROKE);
        strokePaint.setStrokeWidth(2f);
        strokePaint.setColor(p.borderColor);
        canvas.drawRoundRect(rect, r, r, strokePaint);

        BG_CACHE.put(key, bmp);
        return bmp;
    }

    public static Bitmap createPillBackground(int fillColor, int strokeColor, int widthPx, int heightPx) {
        int w = Math.max(32, Math.min(260, widthPx));
        int h = Math.max(24, Math.min(96, heightPx));
        String key = "pill|" + fillColor + "|" + strokeColor + "|" + w + "x" + h;
        Bitmap cached = BG_CACHE.get(key);
        if (cached != null && !cached.isRecycled()) {
            return cached;
        }
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        float r = h / 2f;
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setColor(fillColor);
        RectF rect = new RectF(1f, 1f, w - 1f, h - 1f);
        canvas.drawRoundRect(rect, r, r, fill);
        if (Color.alpha(strokeColor) > 0) {
            Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeWidth(1.5f);
            stroke.setColor(strokeColor);
            canvas.drawRoundRect(rect, r, r, stroke);
        }
        BG_CACHE.put(key, bmp);
        return bmp;
    }

    public static int parseColorSafe(String raw, int fallback) {
        if (raw == null) return fallback;
        try {
            return Color.parseColor(raw.trim());
        } catch (Exception e) {
            return fallback;
        }
    }

    public static int withAlpha(int color, int alpha) {
        return Color.argb(
                Math.max(0, Math.min(255, alpha)),
                Color.red(color),
                Color.green(color),
                Color.blue(color)
        );
    }

    public static int blendColors(int from, int to, float ratio) {
        float t = Math.max(0f, Math.min(1f, ratio));
        int a = Math.round(Color.alpha(from) + (Color.alpha(to) - Color.alpha(from)) * t);
        int r = Math.round(Color.red(from) + (Color.red(to) - Color.red(from)) * t);
        int g = Math.round(Color.green(from) + (Color.green(to) - Color.green(from)) * t);
        int b = Math.round(Color.blue(from) + (Color.blue(to) - Color.blue(from)) * t);
        return Color.argb(a, r, g, b);
    }

    public static boolean isColorLight(int color) {
        double lum = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255.0;
        return lum > 0.6;
    }

    private static int ensureContrastOnLight(int color) {
        return isColorLight(color) ? blendColors(color, 0xFF0F172A, 0.45f) : color;
    }

    private static int ensureContrastOnDark(int color) {
        double lum = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255.0;
        return lum < 0.35 ? blendColors(color, 0xFFFFFFFF, 0.45f) : color;
    }
}
