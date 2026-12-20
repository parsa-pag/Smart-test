package com.smarttestsheet.app.widget;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import com.smarttestsheet.app.MainActivity;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Safe, immutable PendingIntent factory for widget navigation and actions.
 * Only allowlisted routes and explicit internal components are permitted.
 */
public final class WidgetDeepLink {

    public static final String EXTRA_ROUTE = "sts_widget_route";
    public static final String EXTRA_TASK_ID = "sts_widget_task_id";

    public static final String ROUTE_TODAY = "today";
    public static final String ROUTE_PLAN = "plan";
    public static final String ROUTE_ADD_TASK = "add_task";
    public static final String ROUTE_TASK_DETAIL = "task_detail";
    public static final String ROUTE_STATS = "stats";
    public static final String ROUTE_SETTINGS_EXAM = "settings_exam";
    public static final String ROUTE_STREAK = "streak";
    public static final String ROUTE_AI_TEACHER = "ai_teacher";
    public static final String ROUTE_AI_PLANNER = "ai_planner";
    public static final String ROUTE_AI_QUIZ = "ai_quiz";
    public static final String ROUTE_AI_FLASHCARDS = "ai_flashcards";

    private static final Set<String> ALLOWED_ROUTES = new HashSet<>(Arrays.asList(
            ROUTE_TODAY, ROUTE_PLAN, ROUTE_ADD_TASK, ROUTE_TASK_DETAIL,
            ROUTE_STATS, ROUTE_SETTINGS_EXAM, ROUTE_STREAK,
            ROUTE_AI_TEACHER, ROUTE_AI_PLANNER, ROUTE_AI_QUIZ, ROUTE_AI_FLASHCARDS
    ));

    private WidgetDeepLink() {}

    public static boolean isAllowedRoute(String route) {
        return route != null && ALLOWED_ROUTES.contains(route.trim());
    }

    public static String sanitizeRoute(String route) {
        if (route == null) return ROUTE_TODAY;
        String clean = route.trim();
        return ALLOWED_ROUTES.contains(clean) ? clean : ROUTE_TODAY;
    }

    public static String sanitizeTaskId(String taskId) {
        if (taskId == null) return "";
        String clean = taskId.trim();
        if (clean.length() > 64) return "";
        if (!clean.matches("^[A-Za-z0-9_.-]+$")) return "";
        return clean;
    }

    public static PendingIntent createAppPendingIntent(
            Context context, int requestCode, String route, String taskId
    ) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra(EXTRA_ROUTE, sanitizeRoute(route));
        String cleanTaskId = sanitizeTaskId(taskId);
        if (!cleanTaskId.isEmpty()) {
            intent.putExtra(EXTRA_TASK_ID, cleanTaskId);
        }
        return PendingIntent.getActivity(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    public static PendingIntent createActionPendingIntent(
            Context context, int requestCode, String action, int appWidgetId, String extraSessionId, String extraTaskId, String extraSubjectId
    ) {
        Intent intent = new Intent(context, WidgetActionReceiver.class);
        intent.setAction(action);
        intent.setPackage(context.getPackageName());
        if (appWidgetId > 0) {
            intent.putExtra(WidgetActionReceiver.EXTRA_WIDGET_ID, appWidgetId);
        }
        if (extraSessionId != null && !extraSessionId.trim().isEmpty()) {
            intent.putExtra(WidgetActionReceiver.EXTRA_SESSION_ID, extraSessionId.trim());
        }
        String cleanTaskId = sanitizeTaskId(extraTaskId);
        if (!cleanTaskId.isEmpty()) {
            intent.putExtra(WidgetActionReceiver.EXTRA_TASK_ID, cleanTaskId);
        }
        String cleanSubjectId = sanitizeTaskId(extraSubjectId);
        if (!cleanSubjectId.isEmpty()) {
            intent.putExtra(WidgetActionReceiver.EXTRA_SUBJECT_ID, cleanSubjectId);
        }
        return PendingIntent.getBroadcast(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
