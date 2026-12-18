package com.smarttestsheet.app.ai;

import android.content.Context;

import com.smarttestsheet.app.SmartTestDatabase;

import org.json.JSONObject;

/**
 * Isolated routing layer between MainActivity.AndroidBridge and Smart AI native subsystems
 * (SmartAiDatabase, SecureAiKeyStore, SmartTestDatabase.exam_details, OfflineModelManager, and OfflineLlmRuntime).
 *
 * Security boundary:
 *  - Raw API keys can be stored/deleted/status-checked, NEVER read back to JavaScript.
 *  - Offline AI model is verified by exact byte size + SHA-256 and never bundled in APK.
 *  - No direct SQL or unvalidated mutations are exposed.
 */
public final class AiBridgeRouter {
    private final Context appContext;
    private final SmartAiDatabase aiDb;
    private final SmartTestDatabase mainDb;
    private final AiProviderHttpGateway httpGateway;
    private final OfflineModelManager offlineModelManager;
    private final OfflineLlmRuntime offlineLlmRuntime;

    public AiBridgeRouter(Context context, SmartTestDatabase mainDb) {
        this.appContext = context.getApplicationContext();
        this.aiDb = SmartAiDatabase.getInstance(this.appContext);
        this.mainDb = mainDb;
        this.httpGateway = new AiProviderHttpGateway(this.appContext);
        this.offlineModelManager = new OfflineModelManager(this.appContext);
        this.offlineLlmRuntime = new OfflineLlmRuntime(this.appContext);
    }

    public SmartAiDatabase getAiDatabase() {
        return aiDb;
    }

    public String getStatusJson() {
        return aiDb.getStatusJson();
    }

    public String createConversation(String payloadJson) {
        return aiDb.createConversation(payloadJson);
    }

    public String listConversations(boolean includeDeleted) {
        return aiDb.listConversations(includeDeleted);
    }

    public String renameConversation(String id, String newTitle) {
        return aiDb.renameConversation(id, newTitle);
    }

    public String deleteConversation(String id) {
        return aiDb.softDeleteConversation(id);
    }

    public String restoreConversation(String id) {
        return aiDb.restoreConversation(id);
    }

    public String purgeConversation(String id) {
        return aiDb.purgeConversation(id);
    }

    public String appendMessage(String payloadJson) {
        return aiDb.appendMessage(payloadJson);
    }

    public String listMessages(String conversationId, int limit) {
        return aiDb.listMessages(conversationId, limit);
    }

    public String upsertMemory(String payloadJson) {
        return aiDb.upsertMemory(payloadJson);
    }

    public String listMemories(String categoryFilter, boolean activeOnly) {
        return aiDb.listMemories(categoryFilter, activeOnly);
    }

    public String deleteMemory(String id) {
        return aiDb.deleteMemory(id);
    }

    public String savePlanBatch(String payloadJson) {
        return aiDb.savePlanBatch(payloadJson);
    }

    public String updatePlanBatchStatus(String id, String status, String appliedTaskIdsJson, String previousSnapshotJson) {
        return aiDb.updatePlanBatchStatus(id, status, appliedTaskIdsJson, previousSnapshotJson);
    }

    public String listPlanBatches(int limit) {
        return aiDb.listPlanBatches(limit);
    }

    public String setPreference(String key, String valueJson) {
        return aiDb.setPreference(key, valueJson);
    }

    public String getPreference(String key) {
        return aiDb.getPreference(key);
    }

    public String deleteAllAiData() {
        return aiDb.deleteAllAiData();
    }

    // Key vault metadata-only surface (NO raw key getter!)
    public String setApiKey(String providerId, String rawKey) {
        return SecureAiKeyStore.storeApiKey(appContext, providerId, rawKey);
    }

    public String getApiKeyStatus(String providerId) {
        return SecureAiKeyStore.getKeyStatusJson(appContext, providerId);
    }

    public String listConfiguredApiKeys() {
        return SecureAiKeyStore.listConfiguredProvidersJson(appContext);
    }

    public String deleteApiKey(String providerId) {
        return SecureAiKeyStore.deleteApiKey(appContext, providerId);
    }

    public String clearAllApiKeys() {
        return SecureAiKeyStore.clearAllKeys(appContext);
    }

    // Independent exam_details storage stored safely inside smart_test_sheet.db (outside sts_v5_db)
    public String putExamDetail(String examId, String detailJson) {
        return mainDb.putExamDetail(examId, detailJson);
    }

    public String getExamDetail(String examId) {
        return mainDb.getExamDetailJson(examId);
    }

    public boolean hasExamDetail(String examId) {
        return mainDb.hasExamDetail(examId);
    }

    public String deleteExamDetail(String examId) {
        return mainDb.deleteExamDetail(examId);
    }

    public String listExamDetailIds() {
        return mainDb.listExamDetailIdsJson();
    }

    // Trusted native HTTPS gateway for external OpenAI-compatible AI providers
    public String startAiHttpRequest(String requestId, String specJson, AiProviderHttpGateway.EventEmitter emitter) {
        return httpGateway.startRequest(requestId, specJson, emitter);
    }

    public boolean cancelAiHttpRequest(String requestId) {
        return httpGateway.cancel(requestId);
    }

    // Offline downloadable AI model (Qwen3-0.6B .litertlm via LiteRT-LM)
    public void setOfflineStatusListener(OfflineModelManager.StatusListener listener) {
        offlineModelManager.setStatusListener(listener);
    }

    public String offlineGetStatus() {
        return offlineModelManager.buildStatusJson(offlineLlmRuntime).toString();
    }

    public String offlineStartDownload() {
        return offlineModelManager.startDownload(offlineLlmRuntime);
    }

    public String offlinePauseDownload() {
        return offlineModelManager.pauseDownload(offlineLlmRuntime);
    }

    public String offlineCancelDownload() {
        return offlineModelManager.cancelDownload(offlineLlmRuntime);
    }

    public String offlineDeleteModel() {
        return offlineModelManager.deleteModel(offlineLlmRuntime);
    }

    public String offlineSetBackend(String backend) {
        return offlineModelManager.setBackend(backend, offlineLlmRuntime);
    }

    public String offlineStartChat(String requestId, String specJson, AiProviderHttpGateway.EventEmitter emitter) {
        if (!AiProviderSecurity.isValidRequestId(requestId) || emitter == null) {
            return errorJson("INVALID_REQUEST", "شناسه درخواست یا خروجی نامعتبر است.");
        }
        if (!offlineModelManager.isReady()) {
            return errorJson("MODEL_NOT_DOWNLOADED", "مدل آفلاین هنوز دانلود و تأیید نشده است.");
        }
        JSONObject spec;
        try {
            spec = new JSONObject(specJson != null ? specJson : "{}");
        } catch (Exception e) {
            return errorJson("INVALID_REQUEST", "مشخصات درخواست آفلاین نامعتبر است.");
        }
        String systemPrompt = spec.optString("systemPrompt", "");
        String userPrompt = spec.optString("userPrompt", "");
        if (userPrompt.trim().isEmpty()) {
            return errorJson("INVALID_REQUEST", "متن پیام برای اجرای آفلاین خالی است.");
        }
        String requestedBackend = spec.optString("backend", offlineModelManager.getBackend());
        int maxPromptChars = spec.optInt("maxPromptChars", 2800);

        offlineLlmRuntime.startChat(
                requestId,
                offlineModelManager.getModelFile(),
                offlineModelManager.getCacheDir(),
                requestedBackend,
                systemPrompt,
                userPrompt,
                maxPromptChars,
                new OfflineLlmRuntime.StreamListener() {
                    @Override
                    public void onChunk(String delta, String accumulated) {
                        JSONObject evt = new JSONObject();
                        try {
                            evt.put("type", "chunk");
                            evt.put("delta", delta);
                            evt.put("accumulated", accumulated);
                        } catch (Exception ignored) {
                        }
                        emitter.emit(evt.toString());
                    }

                    @Override
                    public void onComplete(String fullText, String backendUsed, String fallbackNote) {
                        JSONObject evt = new JSONObject();
                        try {
                            evt.put("type", "done");
                            evt.put("ok", true);
                            evt.put("text", fullText);
                            evt.put("backendUsed", backendUsed);
                            evt.put("fallbackNote", fallbackNote);
                        } catch (Exception ignored) {
                        }
                        emitter.emit(evt.toString());
                    }

                    @Override
                    public void onError(String code, String message) {
                        emitter.emit(doneErrorJson(code, message));
                    }
                }
        );
        return "{\"ok\":true}";
    }

    public boolean offlineCancelChat(String requestId) {
        if (!AiProviderSecurity.isValidRequestId(requestId)) {
            return false;
        }
        offlineLlmRuntime.cancelActive(requestId);
        return true;
    }

    private static String errorJson(String code, String error) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("code", code != null ? code : "ERROR");
            obj.put("error", error != null ? error : "");
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    private static String doneErrorJson(String code, String error) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("type", "done");
            obj.put("ok", false);
            obj.put("code", code != null ? code : "INFERENCE_ERROR");
            obj.put("error", error != null ? error : "");
        } catch (Exception ignored) {
        }
        return obj.toString();
    }

    public void shutdown() {
        httpGateway.shutdown();
        offlineModelManager.shutdown();
        offlineLlmRuntime.close();
    }
}

