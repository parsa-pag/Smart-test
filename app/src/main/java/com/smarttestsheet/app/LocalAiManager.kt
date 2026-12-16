package com.smarttestsheet.app

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.StatFs
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Optional, app-private on-device chat model.
 *
 * The engine and conversation are owned by one single-thread executor. Model files
 * are downloaded outside the APK, size-checked and SHA-256 verified before loading.
 */
class LocalAiManager(
    context: Context,
    private val listener: Listener
) {
    interface Listener {
        fun onEvent(callbackId: String, payloadJson: String)
    }

    companion object {
        const val MODEL_BYTES = 344_686_592L
        const val MODEL_SHA256 = "96491bb0f78fa68098bf8f1d3628194c97041aff7894f8cc29303b3acdb877a9"
        const val MODEL_URL = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm"
        const val MODEL_NAME = "Qwen3-0.6B (INT4)"
        private const val SYSTEM_PROMPT =
            "تو دستیار گفتگویی PAG Smart Sheet هستی. فارسی روان و محترمانه صحبت کن. " +
            "کار اصلی تو گفتگوی عمومی سبک، کمک به استفاده از امکانات برنامه و همراهی در برنامه‌ریزی هفتگی است. " +
            "نقش معلم یا حل‌کننده سؤال درسی را نگیر و مسائل درسی را حل نکن؛ اگر چنین درخواستی شد، " +
            "مودبانه توضیح بده که تمرکزت روی گفتگو و برنامه‌ریزی است. " +
            "هیچ تغییری در برنامه کاربر را بدون تأیید صریح او ثبت‌شده فرض نکن. " +
            "اگر از داده‌های برنامه مطمئن نیستی، حدس نزن."
    }

    private val appContext = context.applicationContext
    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "PAG-Local-AI").apply { priority = Thread.NORM_PRIORITY - 1 }
    }
    private val modelDir = File(appContext.filesDir, "ai-models")
    private val modelFile = File(modelDir, "qwen3-0.6b-int4.litertlm")
    private val partialFile = File(modelDir, "qwen3-0.6b-int4.litertlm.part")

    @Volatile private var downloading = false
    @Volatile private var cancelRequested = false
    @Volatile private var loadedBackend = "none"

    private var engine: Engine? = null
    @Volatile private var conversation: Conversation? = null
    private var conversationSeeded = false

    private fun conversationConfig() = ConversationConfig(
        systemInstruction = Contents.of(SYSTEM_PROMPT),
        thinkingConfig = ThinkingConfig(enableThinking = false, thinkingTokenBudget = 0),
        maxOutputToken = 512
    )

    fun statusJson(): String {
        val supported64 = Build.SUPPORTED_64_BIT_ABIS.isNotEmpty()
        val manager = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memory = ActivityManager.MemoryInfo()
        manager?.getMemoryInfo(memory)
        val validFile = modelFile.isFile && modelFile.length() == MODEL_BYTES
        return JSONObject()
            .put("supported", supported64)
            .put("reason", if (supported64) "" else "این دستگاه از اجرای ۶۴ بیتی مدل پشتیبانی نمی‌کند.")
            .put("modelExists", validFile)
            .put("modelBytes", MODEL_BYTES)
            .put("downloadedBytes", if (validFile) modelFile.length() else 0L)
            .put("downloading", downloading)
            .put("loaded", conversation != null)
            .put("backend", loadedBackend)
            .put("availableMemoryBytes", memory.availMem)
            .put("freeStorageBytes", try { StatFs(appContext.filesDir.path).availableBytes } catch (_: Exception) { 0L })
            .toString()
    }

    fun downloadModel(callbackId: String) {
        if (!isSafeCallback(callbackId)) return
        if (!Build.SUPPORTED_64_BIT_ABIS.isNotEmpty()) {
            emit(callbackId, "error", "این دستگاه از اجرای ۶۴ بیتی مدل پشتیبانی نمی‌کند.")
            return
        }
        if (downloading) {
            emit(callbackId, "error", "دانلود مدل دیگری در حال انجام است.")
            return
        }
        downloading = true
        cancelRequested = false
        executor.execute {
            try {
                if (modelFile.isFile && modelFile.length() == MODEL_BYTES && sha256(modelFile) == MODEL_SHA256) {
                    emit(callbackId, "download_done", "مدل از قبل دانلود و بررسی شده است.")
                    return@execute
                }
                val available = try { StatFs(appContext.filesDir.path).availableBytes } catch (_: Exception) { 0L }
                if (available > 0 && available < MODEL_BYTES + 100L * 1024L * 1024L) {
                    throw IllegalStateException("فضای خالی کافی نیست. حداقل حدود ۴۳۰ مگابایت فضای خالی لازم است.")
                }
                modelDir.mkdirs()
                partialFile.delete()
                emit(callbackId, "download_start", "دانلود مدل آغاز شد.")
                val connection = (URL(MODEL_URL).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 30_000
                    readTimeout = 90_000
                    requestMethod = "GET"
                    setRequestProperty("Accept-Encoding", "identity")
                    setRequestProperty("User-Agent", "PAG-Smart-Sheet-Android")
                }
                try {
                    connection.connect()
                    if (connection.responseCode !in 200..299) {
                        throw IllegalStateException("سرور دانلود پاسخ معتبر نداد (HTTP " + connection.responseCode + ").")
                    }
                    val digest = MessageDigest.getInstance("SHA-256")
                    var total = 0L
                    var lastReport = 0L
                    BufferedInputStream(connection.inputStream).use { input ->
                        BufferedOutputStream(FileOutputStream(partialFile)).use { output ->
                            val buffer = ByteArray(128 * 1024)
                            while (true) {
                                if (cancelRequested) throw InterruptedException("دانلود توسط کاربر متوقف شد.")
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                                digest.update(buffer, 0, count)
                                total += count
                                if (total - lastReport >= 1024L * 1024L) {
                                    lastReport = total
                                    emit(callbackId, "download_progress", "در حال دانلود مدل", total, MODEL_BYTES)
                                }
                                if (total > MODEL_BYTES) throw IllegalStateException("حجم فایل دریافتی بیشتر از مقدار مورد انتظار است.")
                            }
                            output.flush()
                        }
                    }
                    if (total != MODEL_BYTES) {
                        throw IllegalStateException("دانلود ناقص است؛ حجم دریافت‌شده با فایل اصلی مطابقت ندارد.")
                    }
                    val actualHash = digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
                    if (!actualHash.equals(MODEL_SHA256, ignoreCase = true)) {
                        throw IllegalStateException("بررسی صحت SHA-256 ناموفق بود. فایل ناقص یا تغییرکرده است.")
                    }
                    if (modelFile.exists() && !modelFile.delete()) {
                        throw IllegalStateException("نسخه قبلی مدل قابل جایگزینی نیست.")
                    }
                    if (!partialFile.renameTo(modelFile)) {
                        throw IllegalStateException("ذخیره نهایی مدل ناموفق بود.")
                    }
                    emit(callbackId, "download_done", "مدل دانلود و صحت‌سنجی شد.", MODEL_BYTES, MODEL_BYTES)
                } finally {
                    connection.disconnect()
                }
            } catch (e: InterruptedException) {
                partialFile.delete()
                emit(callbackId, "download_cancelled", e.message ?: "دانلود متوقف شد.")
            } catch (e: Exception) {
                partialFile.delete()
                emit(callbackId, "error", e.message ?: "خطا در دانلود مدل.")
            } finally {
                downloading = false
                cancelRequested = false
            }
        }
    }

    fun cancelDownload() {
        cancelRequested = true
    }

    fun loadModel(callbackId: String) {
        if (!isSafeCallback(callbackId)) return
        executor.execute {
            try {
                ensureLoaded()
                emit(callbackId, "load_done", "مدل آماده استفاده است (پردازنده " + loadedBackend + ").")
            } catch (e: Exception) {
                emit(callbackId, "error", e.message ?: "بارگذاری مدل ناموفق بود.")
            }
        }
    }

    fun sendMessage(prompt: String, contextJson: String, callbackId: String) {
        if (!isSafeCallback(callbackId)) return
        val safePrompt = prompt.trim().take(6000)
        val safeContext = contextJson.take(9000)
        if (safePrompt.isEmpty()) {
            emit(callbackId, "error", "پیام خالی است.")
            return
        }
        executor.execute {
            try {
                ensureLoaded()
                val target = conversation ?: throw IllegalStateException("گفتگو آماده نیست.")
                emit(callbackId, "start", "در حال فکر کردن...")
                val effectivePrompt = if (!conversationSeeded && safeContext.isNotBlank()) {
                    conversationSeeded = true
                    "خلاصه گفتگو و اطلاعات مرتبط برنامه (فقط برای درک زمینه؛ آن‌ها را عیناً تکرار نکن):\n" +
                        safeContext + "\n\nپیام جدید کاربر:\n" + safePrompt
                } else {
                    safePrompt
                }
                runBlocking {
                    target.sendMessageAsync(effectivePrompt).collect { chunk ->
                        emit(callbackId, "chunk", chunk.toString())
                    }
                }
                emit(callbackId, "done", "پاسخ کامل شد.")
            } catch (e: Exception) {
                emit(callbackId, "error", e.message ?: "پاسخ‌گویی مدل با خطا روبه‌رو شد.")
            }
        }
    }

    fun resetConversation() {
        executor.execute {
            closeConversation()
            conversationSeeded = false
            if (engine != null) {
                try {
                    conversation = engine?.createConversation(conversationConfig())
                } catch (_: Exception) {
                    conversation = null
                }
            }
        }
    }

    fun deleteModel(callbackId: String) {
        if (!isSafeCallback(callbackId)) return
        executor.execute {
            closeConversation()
            closeEngine()
            val deleted = !modelFile.exists() || modelFile.delete()
            partialFile.delete()
            if (deleted) emit(callbackId, "model_deleted", "مدل از حافظه برنامه حذف شد.")
            else emit(callbackId, "error", "حذف فایل مدل ناموفق بود.")
        }
    }

    fun close() {
        cancelRequested = true
        executor.execute {
            closeConversation()
            closeEngine()
            executor.shutdown()
        }
    }

    private fun ensureLoaded() {
        if (conversation != null && engine != null) return
        if (!modelFile.isFile || modelFile.length() != MODEL_BYTES || sha256(modelFile) != MODEL_SHA256) {
            throw IllegalStateException("ابتدا مدل را دانلود و صحت‌سنجی کن.")
        }
        val manager = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memory = ActivityManager.MemoryInfo()
        manager?.getMemoryInfo(memory)
        if (memory.availMem > 0 && memory.availMem < 1_800_000_000L) {
            throw IllegalStateException("حافظه آزاد دستگاه کم است. برنامه‌های غیرضروری را ببند و دوباره امتحان کن.")
        }
        val cache = File(appContext.cacheDir, "pag-litert-cache").apply { mkdirs() }
        val system = conversationConfig()

        fun tryBackend(backend: Backend, label: String): Boolean {
            var candidate: Engine? = null
            var initialized = false
            try {
                val newEngine = Engine(
                    EngineConfig(
                        modelPath = modelFile.absolutePath,
                        backend = backend,
                        cacheDir = cache.absolutePath
                    )
                )
                candidate = newEngine
                runBlocking { newEngine.initialize() }
                initialized = true
                val candidateConversation = newEngine.createConversation(system)
                engine = newEngine
                conversation = candidateConversation
                loadedBackend = label
                return true
            } catch (_: Exception) {
                if (initialized) {
                    try { candidate?.close() } catch (_: Exception) {}
                }
                return false
            } catch (_: LinkageError) {
                if (initialized) {
                    try { candidate?.close() } catch (_: Exception) {}
                }
                return false
            }
        }

        // Try GPU acceleration first, then always retain a CPU fallback.
        val gpuReady = try { tryBackend(Backend.GPU(), "GPU") } catch (_: LinkageError) { false }
        if (!gpuReady && !tryBackend(Backend.CPU(), "CPU")) {
            throw IllegalStateException("مدل روی این دستگاه بارگذاری نشد. ممکن است سخت‌افزار یا حافظه کافی نباشد.")
        }
    }

    private fun closeConversation() {
        try { conversation?.close() } catch (_: Exception) {}
        conversation = null
        conversationSeeded = false
    }

    private fun closeEngine() {
        try { engine?.close() } catch (_: Exception) {}
        engine = null
        loadedBackend = "none"
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(128 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun isSafeCallback(id: String): Boolean =
        id.matches(Regex("^[A-Za-z0-9_]{1,40}$"))

    private fun emit(
        callbackId: String,
        event: String,
        message: String,
        downloaded: Long? = null,
        total: Long? = null
    ) {
        if (!isSafeCallback(callbackId)) return
        val json = JSONObject()
            .put("event", event)
            .put("message", message)
        if (downloaded != null) json.put("downloadedBytes", downloaded)
        if (total != null) json.put("totalBytes", total)
        listener.onEvent(callbackId, json.toString())
    }
}
