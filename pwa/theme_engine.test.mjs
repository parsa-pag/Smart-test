import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createThemeHarness(initialStorage = {}, relativeHtmlPath = 'app/src/main/assets/index.html') {
  const html = fs.readFileSync(path.join(rootDir, relativeHtmlPath), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  if (lastIifeIdx >= 0) {
    appScript =
      appScript.slice(0, lastIifeIdx) +
      `\nwindow.__STS_TEST_API = {
        THEME_REGISTRY, THEME_CATEGORIES, THEME_ALIASES, FEATURED_THEME_IDS,
        DEFAULT_THEME_ID, DEFAULT_APPEARANCE, THEME_ENGINE,
        contrastRatio, contrastTextFor, normalizeAppearance, normalizeCustomThemes,
        normalizeLoadedDB, makeDefaultDB, resolveThemeIdAlias,
        UI, DB, loadDB, saveDB, applyTheme, buildThemeCSS, startFocusSession, liveFocusSec
      };\n` +
      appScript.slice(lastIifeIdx);
  }

  const storageMap = new Map(Object.entries(initialStorage));
  const elementsById = new Map();
  const dynamicEls = new Map();
  const toasts = [];
  const barCalls = [];
  let bodyClass = 'theme-midnight';

  function makeClassList(getFn, setFn) {
    const getSet = () => new Set(String(getFn() || '').split(/\s+/).filter(Boolean));
    return {
      add(...cls) { const s = getSet(); cls.forEach(c => s.add(c)); setFn([...s].join(' ')); },
      remove(...cls) { const s = getSet(); cls.forEach(c => s.delete(c)); setFn([...s].join(' ')); },
      toggle(c, force) {
        const s = getSet();
        const next = force === undefined ? !s.has(c) : !!force;
        if (next) s.add(c); else s.delete(c);
        setFn([...s].join(' '));
        return next;
      },
      contains(c) { return getSet().has(c); }
    };
  }

  function createEl(id) {
    let clsStr = '';
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      style: { display: '' },
      attributes: {},
      children: [],
      dataset: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] !== undefined ? this.attributes[k] : null; },
      classList: makeClassList(() => clsStr, v => { clsStr = v; }),
      appendChild(c) { this.children.push(c); return c; },
      focus() {},
      setSelectionRange() {},
      remove() {}
    };
    return el;
  }

  [
    'styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle',
    'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost', 'themePreviewHost', 'themeFullscreenHost',
    'topLivePill', 'topLiveDot', 'topLiveText', 'moreBadge', 'personalThemeNameIn'
  ].forEach(id => elementsById.set(id, createEl(id)));

  elementsById.get('toastHost').appendChild = node => {
    toasts.push(node.textContent || '');
    return node;
  };

  const metaTheme = createEl('meta-theme-color');
  metaTheme.setAttribute('content', '#090f24');

  let storageWrites = 0;

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Math,
    Date,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Intl,
    Error,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    crypto: webcrypto,
    navigator: { vibrate: () => {} },
    location: { protocol: 'https:', hostname: 'smart-test-sheet.pages.dev' },
    fetch: () => Promise.resolve({ ok: false, status: 503, text: async () => '' }),
    scrollY: 0,
    innerWidth: 400,
    innerHeight: 820,
    scrollTo: () => {},
    addEventListener: () => {},
    requestAnimationFrame: cb => { if (cb) cb(); },
    AudioContext: undefined,
    webkitAudioContext: undefined,
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageWrites++; storageMap.set(k, String(v)); },
      removeItem: k => storageMap.delete(k)
    },
    AndroidBridge: {
      dbGet: k => (storageMap.has(k) ? storageMap.get(k) : null),
      dbPut: (k, v) => { storageWrites++; storageMap.set(k, String(v)); },
      dbRemove: k => storageMap.delete(k),
      setSystemBars: (hex, isLight) => barCalls.push({ hex, isLight }),
      setBarColor: () => {},
      timer: () => {},
      clearTimer: () => {},
      widget: () => {},
      pending: () => '[]',
      requestNotif: () => {},
      scheduleDaily: () => {},
      cancelDaily: () => {},
      setKeepScreenOn: () => {},
      ghCheckUpdate: () => {},
      ghFetchUsers: () => {}
    },
    document: {
      title: 'PAG Smart Sheet',
      hidden: false,
      activeElement: null,
      documentElement: { style: { setProperty() {} } },
      body: {
        get className() { return bodyClass; },
        set className(v) { bodyClass = String(v || ''); },
        classList: makeClassList(() => bodyClass, v => { bodyClass = v; }),
        appendChild: () => {}
      },
      head: {
        appendChild(node) {
          if (node && node.id) dynamicEls.set(node.id, node);
        }
      },
      createElement: tag => createEl('dyn-' + tag),
      querySelector(sel) {
        if (sel === 'meta[name="theme-color"]') return metaTheme;
        if (sel && sel.startsWith('#')) {
          const id = sel.slice(1);
          return elementsById.get(id) || dynamicEls.get(id) || null;
        }
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    }
  };
  sandbox.window = sandbox;

  vm.runInNewContext(appScript, sandbox, { filename: relativeHtmlPath });

  return {
    window: sandbox,
    api: sandbox.__STS_TEST_API,
    APP: sandbox.APP,
    elementsById,
    get appHtml() { return elementsById.get('appMain').innerHTML; },
    get previewBarHtml() { return elementsById.get('themePreviewHost').innerHTML; },
    get fullscreenHtml() { return elementsById.get('themeFullscreenHost').innerHTML; },
    get dynamicThemeCss() {
      const s = dynamicEls.get('dynamicThemeStyle');
      return s ? s.textContent : '';
    },
    get bodyClass() { return bodyClass; },
    get metaThemeColor() { return metaTheme.getAttribute('content'); },
    get storageWrites() { return storageWrites; },
    resetWriteCount() { storageWrites = 0; },
    storageMap,
    barCalls,
    toasts
  };
}

function loadAccountSyncContext() {
  return require(path.join(rootDir, 'app', 'src', 'main', 'assets', 'account_sync.js'));
}

function compositeHex(bgHex, surfaceCss) {
  const parseHex = h => {
    const f = h.replace('#', '');
    return { r: parseInt(f.slice(0, 2), 16), g: parseInt(f.slice(2, 4), 16), b: parseInt(f.slice(4, 6), 16) };
  };
  const bg = parseHex(bgHex);
  if (/^#[0-9a-f]{6}$/i.test(String(surfaceCss).trim())) return String(surfaceCss).trim();
  const m = String(surfaceCss).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/i);
  if (!m) return bgHex;
  const sr = Number(m[1]), sg = Number(m[2]), sb = Number(m[3]), a = m[4] !== undefined ? Number(m[4]) : 1;
  const mix = (s, b) => Math.round(s * a + b * (1 - a)).toString(16).padStart(2, '0');
  return `#${mix(sr, bg.r)}${mix(sg, bg.g)}${mix(sb, bg.b)}`;
}

test('all 41 themes across 5 categories exist, are distinct, pass WCAG contrast checks, and keep original default midnight untouched', () => {
  const h = createThemeHarness();
  const { THEME_REGISTRY, THEME_ENGINE, FEATURED_THEME_IDS, contrastRatio } = h.api;

  const ids = Object.keys(THEME_REGISTRY);
  assert.equal(ids.length, 41, `Expected exactly 41 built-in themes, got ${ids.length}`);
  assert.equal(FEATURED_THEME_IDS.length, 7, 'Expected 7 featured showcase themes including midnight-blue');
  assert.equal(FEATURED_THEME_IDS[0], 'midnight-blue', 'Independent midnight-blue must be first featured theme');

  const counts = { gaming: 0, luxury: 0, tech: 0, nature: 0, minimal: 0 };
  const requiredVars = [
    '--bg-page', '--bg-solid', '--bg-pattern', '--surface', '--surface-2',
    '--surface-elevated', '--surface-bar', '--surface-input', '--select-bg',
    '--divider', '--card-border-w', '--text', '--text-2', '--text-3',
    '--primary', '--secondary', '--accent', '--accent-2', '--accent-bg', '--accent-text',
    '--shadow', '--shadow-lg', '--blur-eff', '--ok-text', '--warn-text', '--bad-text',
    '--info-soft', '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--anim-dur'
  ];

  const paletteSignatures = new Set();

  for (const id of ids) {
    const t = THEME_REGISTRY[id];
    assert.ok(counts[t.category] !== undefined, `Unexpected category "${t.category}" for ${id}`);
    counts[t.category]++;
    assert.ok(t.name && t.name.length >= 2, `Missing Persian/display name for ${id}`);
    assert.ok(t.desc && t.desc.length >= 10, `Missing description for ${id}`);
    assert.equal(/rockstargames|<img|https?:\/\//i.test(t.bg), false, `External media URL disallowed in ${id}`);

    const spec = THEME_ENGINE.resolveThemeSpec(id);
    for (const v of requiredVars) {
      assert.ok(spec.vars[v] !== undefined && spec.vars[v] !== '', `Missing token ${v} on ${id}`);
    }

    // Distinct visual identity check (solid + primary + accent combo must be unique)
    const sig = `${spec.solid}|${spec.primary}|${spec.accent}|${t.cardStyle}`;
    assert.equal(paletteSignatures.has(sig), false, `Duplicate palette/style signature on ${id}: ${sig}`);
    paletteSignatures.add(sig);

    // WCAG contrast against page background solid
    const bgTextRatio = contrastRatio(spec.solid, spec.text);
    assert.ok(bgTextRatio >= 7.0, `Expected bg/text contrast >= 7.0 for ${id}, got ${bgTextRatio.toFixed(2)}`);

    // WCAG contrast against composited card surface
    const effSurfaceHex = compositeHex(spec.solid, spec.surface);
    const surfTextRatio = contrastRatio(effSurfaceHex, spec.text);
    assert.ok(surfTextRatio >= 4.5, `Expected surface/text contrast >= 4.5 for ${id} (${effSurfaceHex} vs ${spec.text}), got ${surfTextRatio.toFixed(2)}`);

    // WCAG AA button label contrast on accent
    const accentBtnRatio = contrastRatio(spec.accent, spec.accentText);
    assert.ok(accentBtnRatio >= 4.5, `Expected accent/accentText contrast >= 4.5 for ${id} (${spec.accent} vs ${spec.accentText}), got ${accentBtnRatio.toFixed(2)}`);
  }

  assert.deepEqual(counts, { gaming: 8, luxury: 7, tech: 7, nature: 9, minimal: 10 });
  // Original default theme 'midnight' must remain untouched!
  assert.equal(THEME_REGISTRY.midnight.solid, '#090f24');
  assert.equal(THEME_REGISTRY.midnight.primary, '#38bdf8');
  assert.equal(THEME_REGISTRY.midnight.secondary, '#6366f1');
  assert.equal(THEME_REGISTRY.midnight.anim, 'none');
  // Independent new theme 'midnight-blue'
  assert.ok(THEME_REGISTRY['midnight-blue']);
  assert.equal(THEME_REGISTRY['midnight-blue'].solid, '#040a1a');
  assert.equal(THEME_REGISTRY['midnight-blue'].featured, true);
  assert.equal(THEME_REGISTRY['midnight-blue'].anim, 'midnight');
  // Redesigned GTA VI / Vice City (restrained Miami Coastal Dusk palette, independent from other themes)
  assert.equal(THEME_REGISTRY.gta_vice.solid, '#0c1324');
  assert.equal(THEME_REGISTRY.gta_vice.primary, '#f07194');
  assert.equal(THEME_REGISTRY.gta_vice.secondary, '#4fa8c5');
  assert.deepEqual([...THEME_REGISTRY.gta_vice.chartPalette], ['#f07194', '#4fa8c5', '#e8915a', '#9b87c7']);
  const rawHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  assert.match(rawHtml, /body\.theme-gta_vice \.card-hero\s*\{/);
  assert.match(rawHtml, /body\.theme-gta_vice \.topbar\s*\{/);
  assert.match(rawHtml, /body\.theme-gta_vice \.bottom-nav\s*\{/);
  assert.match(rawHtml, /body\.theme-gta_vice \.stat-box\s*\{/);
  assert.match(rawHtml, /body\.theme-gta_vice \.podium-card\.r1\s*\{/);
  assert.ok(THEME_REGISTRY.platinum && THEME_REGISTRY.platinum.category === 'luxury');
  assert.ok(THEME_REGISTRY.digital_pulse && THEME_REGISTRY.digital_pulse.category === 'tech');
  assert.ok(THEME_REGISTRY.alpine && THEME_REGISTRY.alpine.category === 'nature');
  assert.ok(THEME_REGISTRY.minimal_dark && THEME_REGISTRY.minimal_dark.category === 'minimal');
  assert.equal(THEME_REGISTRY.cyberpunk_2077.cardStyle, 'sharp');
  assert.equal(THEME_REGISTRY.minecraft.cardStyle, 'blocky');
  assert.equal(THEME_REGISTRY.swiss_minimal.light, true);
});

test('legacy theme aliases migrate transparently without losing user selections', () => {
  const h = createThemeHarness();
  const { THEME_ALIASES, THEME_REGISTRY, normalizeLoadedDB, makeDefaultDB } = h.api;

  for (const [oldId, newId] of Object.entries(THEME_ALIASES)) {
    assert.ok(THEME_REGISTRY[newId], `Alias target missing: ${oldId} -> ${newId}`);
    const loaded = normalizeLoadedDB({ settings: { theme: oldId } }, makeDefaultDB());
    assert.equal(loaded.settings.theme, newId, `Expected ${oldId} to migrate to ${newId}`);
  }
});

test('dedicated «گالری تم‌ها» supports search, category tabs, sort, featured showcase, and real mini-UI cards', () => {
  const h = createThemeHarness();
  const { APP, api } = h;

  APP.openMore('themes');
  assert.match(h.appHtml, /گالری تم‌ها/);
  assert.match(h.appHtml, /data-testid="theme_search_input"/);
  assert.match(h.appHtml, /theme-mini-stats/);
  assert.match(h.appHtml, /theme-mini-maincard/);
  assert.match(h.appHtml, /theme-mini-prog/);

  // Category filtering
  APP.setThemeFilter('gaming');
  assert.match(h.appHtml, /data-theme-card="gta_vice"/);
  assert.match(h.appHtml, /data-theme-card="red_dead"/);
  assert.doesNotMatch(h.appHtml, /data-theme-card="swiss_minimal"/);

  APP.setThemeFilter('luxury');
  assert.match(h.appHtml, /data-theme-card="obsidian_luxury"/);
  assert.match(h.appHtml, /data-theme-card="champagne"/);
  assert.doesNotMatch(h.appHtml, /data-theme-card="minecraft"/);

  // Featured showcase
  APP.setThemeFilter('featured');
  assert.match(h.appHtml, /featured-wide/);
  assert.equal(api.THEME_ENGINE.filterGallery({ category: 'featured' }).length, 7);

  // Direct Light / Dark / All tone filter
  APP.setThemeFilter('all');
  APP.setThemeTone('light');
  assert.match(h.appHtml, /data-testid="theme_tone_light"/);
  assert.match(h.appHtml, /data-theme-card="swiss_minimal"/);
  assert.doesNotMatch(h.appHtml, /data-theme-card="amoled"/);
  APP.setThemeTone('dark');
  assert.match(h.appHtml, /data-theme-card="midnight"/);
  assert.match(h.appHtml, /data-theme-card="minimal_dark"/);
  assert.doesNotMatch(h.appHtml, /data-theme-card="swiss_minimal"/);
  APP.setThemeTone('all');

  // Recently used strip appears in gallery
  APP.selectTheme('alpine');
  APP.openMore('themes');
  assert.match(h.appHtml, /data-testid="theme_recent_strip"/);
  assert.equal(api.DB.settings.recentThemes[0], 'alpine');

  // Live search
  APP.setThemeFilter('all');
  APP.setThemeSearch('OLED');
  assert.match(h.appHtml, /data-theme-card="amoled"/);
  assert.match(h.appHtml, /data-theme-card="dark_matter"/);
  assert.doesNotMatch(h.appHtml, /data-theme-card="sakura"/);

  // Sort light first
  APP.setThemeSearch('');
  const lightSorted = api.THEME_ENGINE.filterGallery({ sort: 'light' });
  assert.equal(lightSorted[0].light, true);
  assert.equal(lightSorted.at(-1).light, false);
});

test('live preview applies visually without saving, cancel («بازگشت») restores previous theme, and commit («اعمال تم») persists cleanly', () => {
  const h = createThemeHarness();
  const { api, APP } = h;

  APP.openMore('themes');
  assert.match(h.bodyClass, /\btheme-midnight\b/);
  assert.equal(api.DB.settings.theme, 'midnight');
  assert.equal(h.previewBarHtml.trim(), '');

  h.resetWriteCount();
  APP.previewTheme('gta_vice', { fullscreen: true });
  assert.equal(h.storageWrites, 0, 'Preview mode must not persist DB to storage');
  assert.equal(api.DB.settings.theme, 'midnight');
  assert.match(h.bodyClass, /\btheme-gta_vice\b/);
  assert.match(h.bodyClass, /\banim-sunset\b/);
  assert.equal(h.metaThemeColor, '#0c1324');
  assert.match(h.fullscreenHtml, /data-testid="theme_fullscreen_preview"/);
  assert.match(h.fullscreenHtml, /data-testid="theme_preview_browse_btn"/);
  assert.match(h.fullscreenHtml, /اعمال تم/);
  assert.match(h.fullscreenHtml, /بازگشت/);
  assert.equal(h.previewBarHtml.trim(), '');

  // Switch from fullscreen overlay to live browse mode; preview bar stays visible
  APP.toggleThemeFullscreenPreview(false);
  assert.equal(h.fullscreenHtml.trim(), '');
  assert.match(h.previewBarHtml, /اعمال تم/);
  assert.match(h.previewBarHtml, /بازگشت/);
  assert.equal(h.storageWrites, 0, 'Toggling preview mode must not persist DB');

  // Navigate to Today tab during preview; preview bar stays visible
  APP.goTab('today');
  assert.match(h.bodyClass, /\btheme-gta_vice\b/);
  assert.match(h.previewBarHtml, /پیش‌نمایش زنده/);

  // Revert preview restores untouched original default midnight (#090f24)
  APP.cancelThemePreview();
  assert.match(h.bodyClass, /\btheme-midnight\b/);
  assert.equal(h.metaThemeColor, '#090f24');
  assert.equal(h.previewBarHtml.trim(), '');
  assert.equal(h.fullscreenHtml.trim(), '');
  assert.equal(api.DB.settings.theme, 'midnight');

  // Preview Sakura light theme & commit
  APP.previewTheme('sakura');
  assert.match(h.bodyClass, /\btheme-sakura\b/);
  assert.match(h.bodyClass, /\btheme-is-light\b/);
  APP.commitThemePreview();
  assert.equal(api.DB.settings.theme, 'sakura');
  assert.ok(api.DB.settings.appearanceUpdatedAt > 0);
  assert.equal(api.DB.settings.recentThemes[0], 'sakura');
  assert.equal(h.previewBarHtml.trim(), '');
  assert.equal(h.metaThemeColor, '#fff5f7');
  assert.equal(h.barCalls.at(-1).isLight, true);
});

test('personal saved themes can be created, applied, persisted, and deleted without modifying built-in themes', () => {
  const h1 = createThemeHarness();
  const builtInSnapshot = JSON.stringify(h1.api.THEME_REGISTRY.obsidian_luxury);

  h1.APP.openMore('themes');
  h1.APP.selectTheme('obsidian_luxury');
  h1.APP.setAppearance('accentOverride', '#38bdf8');
  h1.APP.setAppearance('cardStyle', 'sharp');
  h1.APP.setAppearance('shadowLevel', 'deep');
  h1.elementsById.get('personalThemeNameIn').value = 'تم شبانه من';
  h1.APP.savePersonalTheme();

  assert.equal(h1.api.DB.settings.customThemes.length, 1);
  const created = h1.api.DB.settings.customThemes[0];
  assert.equal(created.name, 'تم شبانه من');
  assert.equal(h1.api.DB.settings.theme, 'user:' + created.id);
  // Built-in theme remains untouched
  assert.equal(JSON.stringify(h1.api.THEME_REGISTRY.obsidian_luxury), builtInSnapshot);

  // Reload from persisted storage snapshot
  const savedSnapshot = Object.fromEntries(h1.storageMap.entries());
  const h2 = createThemeHarness(savedSnapshot);
  assert.equal(h2.api.DB.settings.customThemes.length, 1);
  assert.equal(h2.api.DB.settings.theme, 'user:' + created.id);
  assert.match(h2.bodyClass, new RegExp(`theme-user-${created.id}`));

  // Delete personal theme falls back cleanly to default midnight
  h2.APP.deletePersonalTheme(created.id);
  assert.equal(h2.api.DB.settings.customThemes.length, 0);
  assert.equal(h2.api.DB.settings.theme, 'midnight');
  assert.match(h2.bodyClass, /\btheme-midnight\b/);
});

test('expanded studio controls bgOverride, surfaceOverride, gradientLevel, cardStyle, shadowLevel, resetPersonalOverrides, error fallback, and preserves running timer', () => {
  const h = createThemeHarness();
  h.api.startFocusSession(0);
  h.api.DB.focus.startedAt = Date.now() - 25 * 60 * 1000;

  h.APP.openMore('settings');
  assert.match(h.appHtml, /data-testid="open_theme_gallery_btn"/);

  h.APP.selectTheme('cyberpunk_2077');
  h.APP.setAppearance('cardStyle', 'blocky');
  h.APP.setAppearance('shadowLevel', 'none');
  h.APP.setAppearance('primaryOverride', '#a855f7');
  h.APP.setAppearance('bgOverride', '#050814');
  h.APP.setAppearance('surfaceOverride', '#121b33');
  h.APP.setAppearance('gradientLevel', 'none');
  h.APP.setAppearance('animSpeed', 'fast');
  h.APP.setAppearance('effects', false);
  h.APP.setAppearance('animations', false);

  assert.match(h.bodyClass, /\bcard-style-blocky\b/);
  assert.match(h.bodyClass, /\bno-theme-effects\b/);
  assert.match(h.bodyClass, /\bno-theme-anim\b/);
  assert.match(h.dynamicThemeCss, /--primary:#a855f7/);
  assert.match(h.dynamicThemeCss, /--bg-solid:#050814/);
  assert.match(h.dynamicThemeCss, /--surface:#121b33/);
  assert.match(h.dynamicThemeCss, /--shadow:none/);
  assert.match(h.dynamicThemeCss, /--anim-dur:8s/);
  assert.match(h.dynamicThemeCss, /--bg-pattern:none/);

  // Running study timer remains completely intact
  assert.ok(h.api.DB.focus);
  assert.equal(h.api.DB.focus.phase, 'work');
  assert.ok(h.api.liveFocusSec() >= 1500);

  // resetPersonalOverrides clears overrides while preserving selected theme
  h.APP.resetPersonalOverrides();
  assert.equal(h.api.DB.settings.theme, 'cyberpunk_2077');
  assert.equal(h.api.DB.settings.appearance.bgOverride, '');
  assert.equal(h.api.DB.settings.appearance.surfaceOverride, '');
  assert.equal(h.api.DB.settings.appearance.gradientLevel, 'balanced');

  // Error fallback gracefully restores last valid theme
  const origResolve = h.api.THEME_ENGINE.resolveThemeSpec.bind(h.api.THEME_ENGINE);
  let threw = false;
  h.api.THEME_ENGINE.resolveThemeSpec = (id, appOverride) => {
    if (id === 'nonexistent_broken_theme') { threw = true; throw new Error('boom'); }
    return origResolve(id, appOverride);
  };
  h.api.THEME_ENGINE.applyVisuals('nonexistent_broken_theme');
  assert.equal(threw, true);
  assert.match(h.bodyClass, /\btheme-cyberpunk_2077\b/);
  h.api.THEME_ENGINE.resolveThemeSpec = origResolve;

  // Reset restores defaults
  h.APP.resetThemeDefaults();
  assert.equal(h.api.DB.settings.theme, 'midnight');
  assert.equal(h.api.DB.settings.appearance.cardStyle, 'auto');
  assert.equal(h.api.DB.settings.appearance.effects, true);
  assert.equal(h.api.DB.settings.appearance.animations, true);
});

test('SMART_MERGE syncs theme, appearance, deduplicated customThemes, and recentThemes across devices cleanly', () => {
  const syncApi = loadAccountSyncContext();
  const baseDb = syncApi.SMART_MERGE.mergeDb(
    {
      meta: { updatedAt: 5000 },
      settings: {
        dailyGoalHours: 7,
        theme: 'midnight',
        recentThemes: ['midnight', 'alpine', 'sakura'],
        customThemes: [
          { id: 'pt1', name: 'قدیمی', baseThemeId: 'midnight', bg: '#090f24', accent: '#38bdf8', createdAt: 100, updatedAt: 200 },
          { id: 'pt2', name: 'تم دستگاه A', baseThemeId: 'forest', bg: '#051a13', accent: '#34d399', createdAt: 300, updatedAt: 300 }
        ],
        appearance: { mode: 'auto', accentOverride: '', intensity: 'balanced', radius: 'default', animations: true },
        appearanceUpdatedAt: 1000
      }
    },
    {
      meta: { updatedAt: 4000 },
      settings: {
        dailyGoalHours: 4,
        theme: 'northern_lights',
        recentThemes: ['northern_lights', 'sakura', 'platinum', 'digital_pulse', 'gta_vice'],
        custom: { bg: '#04101d', accent: '#34d399', light: false },
        customThemes: [
          { id: 'pt1', name: 'جدیدتر', baseThemeId: 'gta_vice', bg: '#0b061d', accent: '#ff3ea5', createdAt: 100, updatedAt: 900 },
          { id: 'pt3', name: 'تم دستگاه B', baseThemeId: 'sakura', bg: '#fff5f7', accent: '#be185d', light: true, createdAt: 500, updatedAt: 500 }
        ],
        appearance: { mode: 'dark', accentOverride: '#22d3ee', intensity: 'vivid', radius: 'pill', animations: false },
        appearanceUpdatedAt: 4500
      }
    }
  );

  assert.equal(baseDb.settings.dailyGoalHours, 7);
  assert.equal(baseDb.settings.theme, 'northern_lights');
  assert.equal(baseDb.settings.appearance.accentOverride, '#22d3ee');
  assert.equal(baseDb.settings.appearanceUpdatedAt, 4500);
  assert.equal(baseDb.settings.customThemes.length, 3);
  const pt1 = baseDb.settings.customThemes.find(t => t.id === 'pt1');
  assert.equal(pt1.name, 'جدیدتر');
  assert.deepEqual(
    baseDb.settings.recentThemes,
    ['northern_lights', 'sakura', 'platinum', 'digital_pulse', 'gta_vice', 'midnight']
  );
});

test('Android HTML and synced PWA assets + Service Worker cache v5.6.0 stay aligned', () => {
  const androidHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const pwaHtml = fs.readFileSync(path.join(rootDir, 'pwa/index.html'), 'utf8');
  const androidSync = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/account_sync.js'), 'utf8');
  const pwaSync = fs.readFileSync(path.join(rootDir, 'pwa/account_sync.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(rootDir, 'pwa/sw.js'), 'utf8');

  assert.equal(androidSync, pwaSync);
  assert.match(pwaHtml, /manifest\.webmanifest/);
  assert.match(swJs, /pag-smart-sheet-pwa-v5\\.7\\.0/);

  const pwaHarness = createThemeHarness({}, 'pwa/index.html');
  assert.equal(Object.keys(pwaHarness.api.THEME_REGISTRY).length, 41);
  assert.deepEqual(
    Object.keys(pwaHarness.api.THEME_REGISTRY),
    Object.keys(createThemeHarness().api.THEME_REGISTRY)
  );
  assert.ok(androidHtml.includes('renderThemesGalleryView'));
  assert.ok(pwaHtml.includes('renderThemesGalleryView'));
  assert.ok(androidHtml.includes('renderFullscreenThemePreview'));
  assert.ok(pwaHtml.includes('renderFullscreenThemePreview'));
});
