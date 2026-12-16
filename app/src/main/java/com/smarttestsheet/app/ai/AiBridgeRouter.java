package com.smarttestsheet.app.ai;

import android.content.Context;

import com.smarttestsheet.app.SmartTestDatabase;

/**
 * Isolated routing layer between MainActivity.AndroidBridge and Smart AI native subsystems
 * (SmartAiDatabase, SecureAiKeyStore, and SmartTestDatabase.exam_details).
 *
 * Security boundary:
 *  - Raw API keys can be stored/deleted/status-checked, NEVER read back to JavaScript.
 *  - No direct SQL or unvalidated mutations are exposed.
 */
public final class AiBridgeRouter {
    private final Context appContext;
    private final SmartAiDatabase aiDb;
    private final SmartTestDatabase mainDb;
    private final AiProviderHttpGateway httpGateway;

    public AiBridgeRouter(Context context, SmartTestDatabase mainDb) {
        this.appContext = context.getApplicationContext();
        this.aiDb = SmartAiDatabase.getInstance(this.appContext);
        this.mainDb = mainDb;
        this.httpGateway = new AiProviderHttpGateway(this.appContext);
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

    public void shutdown() {
        httpGateway.shutdown();
    }
}
