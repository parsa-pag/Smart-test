package com.smarttestsheet.app.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.RadioGroup;
import android.widget.SeekBar;
import android.widget.Spinner;
import android.widget.TextView;

import com.smarttestsheet.app.R;

import java.util.ArrayList;
import java.util.List;

/**
 * Per-instance widget configuration and reconfiguration activity.
 * Allows customizing appearance mode, transparency, daily target visibility,
 * AI suggestion visibility, lock-screen privacy masking, default subject,
 * and dashboard sections independently per appWidgetId.
 */
public class WidgetConfigActivity extends Activity {

    private int appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private String providerClassName = "";

    private RadioGroup appearanceGroup;
    private SeekBar transSeek;
    private TextView transLabel;
    private CheckBox showTargetCb;
    private CheckBox showAiTipCb;
    private CheckBox showLockScreenCb;
    private LinearLayout subjectSection;
    private Spinner subjectSpinner;
    private LinearLayout dashboardSections;
    private CheckBox secTimerCb;
    private CheckBox secProgressCb;
    private CheckBox secNextTaskCb;
    private CheckBox secCountdownCb;
    private CheckBox secWeeklyCb;

    private final List<String> subjectIds = new ArrayList<>();
    private final List<String> subjectNames = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setResult(RESULT_CANCELED);

        Intent intent = getIntent();
        if (intent != null) {
            appWidgetId = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID
            );
        }
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }

        setContentView(R.layout.activity_widget_config);

        AppWidgetManager awm = AppWidgetManager.getInstance(this);
        AppWidgetProviderInfo info = awm.getAppWidgetInfo(appWidgetId);
        if (info != null && info.provider != null) {
            providerClassName = info.provider.getClassName();
        }

        bindViews();
        populateFromCurrentState();
        wireListeners();
    }

    private void bindViews() {
        appearanceGroup = findViewById(R.id.cfgAppearanceGroup);
        transSeek = findViewById(R.id.cfgTransSeek);
        transLabel = findViewById(R.id.cfgTransLabel);
        showTargetCb = findViewById(R.id.cfgShowTarget);
        showAiTipCb = findViewById(R.id.cfgShowAiTip);
        showLockScreenCb = findViewById(R.id.cfgShowLockScreen);
        subjectSection = findViewById(R.id.cfgSubjectSection);
        subjectSpinner = findViewById(R.id.cfgSubjectSpinner);
        dashboardSections = findViewById(R.id.cfgDashboardSections);
        secTimerCb = findViewById(R.id.cfgSecTimer);
        secProgressCb = findViewById(R.id.cfgSecProgress);
        secNextTaskCb = findViewById(R.id.cfgSecNextTask);
        secCountdownCb = findViewById(R.id.cfgSecCountdown);
        secWeeklyCb = findViewById(R.id.cfgSecWeekly);
    }

    private void populateFromCurrentState() {
        WidgetConfigStore.WidgetConfig cfg = WidgetConfigStore.load(this, appWidgetId);
        WidgetSnapshot snap = WidgetDataRepository.load(this);

        TextView titleView = findViewById(R.id.cfgTitle);
        if (titleView != null && !providerClassName.isEmpty()) {
            titleView.setText("تنظیمات " + resolveWidgetTitle(providerClassName));
        }

        int checkedId = R.id.cfgModeTheme;
        switch (cfg.appearanceMode) {
            case WidgetThemePalette.MODE_DARK:
                checkedId = R.id.cfgModeDark;
                break;
            case WidgetThemePalette.MODE_LIGHT:
                checkedId = R.id.cfgModeLight;
                break;
            case WidgetThemePalette.MODE_TRANSPARENT:
                checkedId = R.id.cfgModeTransparent;
                break;
            case WidgetThemePalette.MODE_ACCENT:
                checkedId = R.id.cfgModeAccent;
                break;
            default:
                checkedId = R.id.cfgModeTheme;
                break;
        }
        appearanceGroup.check(checkedId);

        transSeek.setProgress(cfg.transparencyPct);
        updateTransparencyLabel(cfg.transparencyPct);

        showTargetCb.setChecked(cfg.showTarget);
        showAiTipCb.setChecked(cfg.showAiSuggestion);
        showLockScreenCb.setChecked(cfg.showOnLockScreen);

        boolean isTimer = TimerWidgetProvider.class.getName().equals(providerClassName);
        boolean isDashboard = DashboardWidgetProvider.class.getName().equals(providerClassName);

        if (isTimer || isDashboard) {
            subjectSection.setVisibility(View.VISIBLE);
            subjectIds.clear();
            subjectNames.clear();
            subjectIds.add("");
            subjectNames.add("پیش‌فرض (بدون انتخاب درس)");
            int selectedIdx = 0;
            for (WidgetSnapshot.SubjectItem s : snap.subjects) {
                if (s == null || s.id.isEmpty()) continue;
                subjectIds.add(s.id);
                subjectNames.add(s.name.isEmpty() ? s.id : s.name);
                if (s.id.equals(cfg.defaultSubjectId)) {
                    selectedIdx = subjectIds.size() - 1;
                }
            }
            ArrayAdapter<String> adapter = new ArrayAdapter<>(
                    this,
                    android.R.layout.simple_spinner_item,
                    subjectNames
            );
            adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
            subjectSpinner.setAdapter(adapter);
            subjectSpinner.setSelection(selectedIdx);
        } else {
            subjectSection.setVisibility(View.GONE);
        }

        if (isDashboard) {
            dashboardSections.setVisibility(View.VISIBLE);
            secTimerCb.setChecked(cfg.secTimer);
            secProgressCb.setChecked(cfg.secProgress);
            secNextTaskCb.setChecked(cfg.secNextTask);
            secCountdownCb.setChecked(cfg.secCountdown);
            secWeeklyCb.setChecked(cfg.secWeekly);
        } else {
            dashboardSections.setVisibility(View.GONE);
        }
    }

    private void wireListeners() {
        transSeek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar seekBar, int progress, boolean fromUser) {
                updateTransparencyLabel(progress);
            }

            @Override
            public void onStartTrackingTouch(SeekBar seekBar) {}

            @Override
            public void onStopTrackingTouch(SeekBar seekBar) {}
        });

        Button saveBtn = findViewById(R.id.cfgSaveBtn);
        saveBtn.setOnClickListener(v -> saveAndFinish());

        Button cancelBtn = findViewById(R.id.cfgCancelBtn);
        cancelBtn.setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });
    }

    private void updateTransparencyLabel(int pct) {
        transLabel.setText("شفافیت پس‌زمینه: " + WidgetFormatters.formatPercent(pct));
    }

    private String selectedAppearanceMode() {
        int id = appearanceGroup.getCheckedRadioButtonId();
        if (id == R.id.cfgModeDark) return WidgetThemePalette.MODE_DARK;
        if (id == R.id.cfgModeLight) return WidgetThemePalette.MODE_LIGHT;
        if (id == R.id.cfgModeTransparent) return WidgetThemePalette.MODE_TRANSPARENT;
        if (id == R.id.cfgModeAccent) return WidgetThemePalette.MODE_ACCENT;
        return WidgetThemePalette.MODE_THEME;
    }

    private void saveAndFinish() {
        String selectedSubjectId = "";
        if (subjectSection.getVisibility() == View.VISIBLE && !subjectIds.isEmpty()) {
            int pos = subjectSpinner.getSelectedItemPosition();
            if (pos >= 0 && pos < subjectIds.size()) {
                selectedSubjectId = subjectIds.get(pos);
            }
        }

        WidgetConfigStore.WidgetConfig existing = WidgetConfigStore.load(this, appWidgetId);
        WidgetConfigStore.WidgetConfig updated = new WidgetConfigStore.WidgetConfig(
                selectedAppearanceMode(),
                transSeek.getProgress(),
                showTargetCb.isChecked(),
                showLockScreenCb.isChecked(),
                showAiTipCb.isChecked(),
                selectedSubjectId,
                existing.defaultTaskId,
                secTimerCb.isChecked(),
                secProgressCb.isChecked(),
                secNextTaskCb.isChecked(),
                secCountdownCb.isChecked(),
                secWeeklyCb.isChecked()
        );
        WidgetConfigStore.save(this, appWidgetId, updated);
        WidgetUpdateManager.updateSingleWidget(this, appWidgetId);
        WidgetUpdateScheduler.ensureScheduled(this);

        Intent resultValue = new Intent();
        resultValue.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId);
        setResult(RESULT_OK, resultValue);
        finish();
    }

    private String resolveWidgetTitle(String className) {
        if (TimerWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_timer_label);
        if (ScheduleWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_schedule_label);
        if (StatsWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_stats_label);
        if (CountdownWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_countdown_label);
        if (StreakWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_streak_label);
        if (AiAssistantWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_ai_label);
        if (QuickActionsWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_quick_label);
        if (DashboardWidgetProvider.class.getName().equals(className)) return getString(R.string.widget_dashboard_label);
        return getString(R.string.app_name);
    }
}
