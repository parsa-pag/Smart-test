package com.smarttestsheet.app.ai

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.ThinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class OfflineLlmRuntime(private val context: Context) {

    interface StreamListener {
        fun onChunk(delta: String, accumulated: String)
        fun onComplete(fullText: String, backendUsed: String, fallbackNote: String)
        fun onError(code: String, message: String)
    }

    data class DeviceMemoryStatus(
        val totalRamMb: Long,
        val availRamMb: Long,
        val isLowMemory: Boolean,
        val belowRecommendedRam: Boolean
    )

    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "SmartAiOfflineLlm").apply { isDaemon = true }
    }

    private val activeRequestId = AtomicReference("")
    private val cancelRequested = AtomicBoolean(false)
    private val closed = AtomicBoolean(false)

    @Volatile
    private var engine: Engine? = null
    @Volatile
    private var engineModelPath: String = ""
    @Volatile
    private var engineBackend: String = ""
    @Volatile
    private var activeConversation: Conversation? = null
    @Volatile
    private var activeJob: Job? = null

    fun getDeviceMemoryStatus(): DeviceMemoryStatus {
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (am == null) {
                DeviceMemoryStatus(0L, 0L, isLowMemory = false, belowRecommendedRam = false)
            } else {
                val mi = ActivityManager.MemoryInfo()
                am.getMemoryInfo(mi)
                val totalMb = mi.totalMem / (1024L * 1024L)
                val availMb = mi.availMem / (1024L * 1024L)
                DeviceMemoryStatus(
                    totalRamMb = totalMb,
                    availRamMb = availMb,
                    isLowMemory = mi.lowMemory,
                    belowRecommendedRam = totalMb in 1 until 2800L
                )
            }
        } catch (_: Throwable) {
            DeviceMemoryStatus(0L, 0L, isLowMemory = false, belowRecommendedRam = false)
        }
    }

    fun isAbiSupported(): Boolean {
        val abis = Build.SUPPORTED_ABIS ?: emptyArray()
        return abis.any { it == "arm64-v8a" || it == "x86_64" }
    }

    fun getStatusJson(): JSONObject {
        val mem = getDeviceMemoryStatus()
        return JSONObject().apply {
            put("loaded", engine != null)
            put("activeBackend", engineBackend)
            put("busy", activeRequestId.get().isNotEmpty())
            put("abiSupported", isAbiSupported())
            put("totalRamMb", mem.totalRamMb)
            put("availRamMb", mem.availRamMb)
            put("isLowMemory", mem.isLowMemory)
            put("belowRecommendedRam", mem.belowRecommendedRam)
        }
    }

    fun startChat(
        requestId: String,
        modelFile: File,
        cacheDir: File,
        preferredBackend: String,
        systemPrompt: String,
        userPrompt: String,
        maxPromptChars: Int,
        listener: StreamListener
    ) {
        if (closed.get()) {
            listener.onError("RUNTIME_CLOSED", "موتور آفلاین بسته شده است.")
            return
        }
        if (!modelFile.exists() || !modelFile.isFile) {
            listener.onError("MODEL_NOT_DOWNLOADED", "مدل آفلاین هنوز دانلود نشده است.")
            return
        }
        if (!isAbiSupported()) {
            listener.onError("UNSUPPORTED_ABI", "معماری پردازنده این دستگاه برای اجرای مدل آفلاین پشتیبانی نمی‌شود.")
            return
        }

        val mem = getDeviceMemoryStatus()
        if (mem.isLowMemory || (mem.availRamMb in 1 until 350L) || (mem.totalRamMb in 1 until 1500L)) {
            listener.onError(
                "INSUFFICIENT_RAM",
                "حافظه رم آزاد دستگاه برای اجرای مدل کافی نیست (${mem.availRamMb} مگابایت آزاد). لطفاً چند برنامه پس‌زمینه را ببندید."
            )
            return
        }

        val prev = activeRequestId.getAndSet(requestId)
        if (prev.isNotEmpty() && prev != requestId) {
            cancelActiveInternal()
        }
        cancelRequested.set(false)

        executor.execute {
            if (closed.get() || cancelRequested.get() || activeRequestId.get() != requestId) {
                if (activeRequestId.get() == requestId) activeRequestId.set("")
                listener.onError("CANCELLED", "پردازش لغو شد.")
                return@execute
            }

            var conv: Conversation? = null
            try {
                if (!cacheDir.exists()) cacheDir.mkdirs()
                val reqBackend = if (preferredBackend.equals("gpu", ignoreCase = true)) "gpu" else "cpu"
                val (readyEngine, usedBackend, fallbackNote) = ensureEngine(modelFile, cacheDir, reqBackend)

                if (cancelRequested.get() || activeRequestId.get() != requestId) {
                    listener.onError("CANCELLED", "پردازش لغو شد.")
                    return@execute
                }

                val boundedSystem = clampText(systemPrompt, 1200)
                val boundedUser = clampText(userPrompt, maxPromptChars.coerceIn(256, 3000))

                val sampler = SamplerConfig(topK = 20, topP = 0.9, temperature = 0.55)
                val noThinking = ThinkingConfig(enableThinking = false)
                val convConfig = if (boundedSystem.isNotEmpty()) {
                    ConversationConfig(
                        systemInstruction = Contents.of(boundedSystem),
                        samplerConfig = sampler,
                        thinkingConfig = noThinking
                    )
                } else {
                    ConversationConfig(
                        samplerConfig = sampler,
                        thinkingConfig = noThinking
                    )
                }

                conv = readyEngine.createConversation(convConfig)
                activeConversation = conv

                val accumulated = StringBuilder()
                val maxOutputChars = 4800

                runBlocking(Dispatchers.Default) {
                    val job = Job()
                    activeJob = job
                    try {
                        conv.sendMessageAsync(boundedUser)
                            .catch { t ->
                                if (cancelRequested.get()) throw CancellationException("User cancelled")
                                throw t
                            }
                            .collect { message ->
                                if (cancelRequested.get() || activeRequestId.get() != requestId) {
                                    try {
                                        conv.cancelProcess()
                                    } catch (_: Throwable) {
                                    }
                                    throw CancellationException("User cancelled")
                                }
                                val piece = extractTextFromMessage(message)
                                if (piece.isNotEmpty()) {
                                    accumulated.append(piece)
                                    listener.onChunk(piece, accumulated.toString())
                                    if (accumulated.length >= maxOutputChars) {
                                        try {
                                            conv.cancelProcess()
                                        } catch (_: Throwable) {
                                        }
                                        throw CancellationException("Output limit reached")
                                    }
                                }
                            }
                    } finally {
                        activeJob = null
                        job.complete()
                    }
                }

                val result = accumulated.toString().trim()
                if (cancelRequested.get() && result.isEmpty()) {
                    listener.onError("CANCELLED", "تولید پاسخ آفلاین متوقف شد.")
                } else if (result.isEmpty()) {
                    listener.onError("EMPTY_RESPONSE", "مدل آفلاین پاسخی تولید نکرد.")
                } else {
                    listener.onComplete(result, usedBackend, fallbackNote)
                }
            } catch (_: CancellationException) {
                listener.onError("CANCELLED", "تولید پاسخ آفلاین متوقف شد.")
            } catch (oom: OutOfMemoryError) {
                unloadEngine()
                listener.onError("OUT_OF_MEMORY", "حافظه رم هنگام اجرای مدل آفلاین پر شد: ${oom.message ?: ""}")
            } catch (t: Throwable) {
                val msg = t.message ?: t.javaClass.simpleName
                listener.onError("INFERENCE_ERROR", "خطا در اجرای مدل آفلاین: $msg")
            } finally {
                if (conv != null) {
                    try {
                        conv.close()
                    } catch (_: Throwable) {
                    }
                }
                if (activeConversation === conv) {
                    activeConversation = null
                }
                if (activeRequestId.get() == requestId) {
                    activeRequestId.set("")
                }
            }
        }
    }

    fun cancelActive(requestId: String? = null) {
        val current = activeRequestId.get()
        if (!requestId.isNullOrBlank() && current.isNotEmpty() && current != requestId) return
        cancelRequested.set(true)
        cancelActiveInternal()
    }

    private fun cancelActiveInternal() {
        try {
            activeConversation?.cancelProcess()
        } catch (_: Throwable) {
        }
        try {
            activeJob?.cancel()
        } catch (_: Throwable) {
        }
    }

    fun unloadEngine() {
        cancelRequested.set(true)
        cancelActiveInternal()
        if (!executor.isShutdown) {
            executor.execute {
                closeEngineInternal()
            }
        }
    }

    fun unloadEngineBlocking(timeoutMs: Long = 2500L) {
        cancelRequested.set(true)
        cancelActiveInternal()
        if (executor.isShutdown) {
            closeEngineInternal()
            return
        }
        val latch = CountDownLatch(1)
        try {
            executor.execute {
                try {
                    closeEngineInternal()
                } finally {
                    latch.countDown()
                }
            }
            latch.await(timeoutMs.coerceIn(200L, 10_000L), TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        cancelRequested.set(true)
        cancelActiveInternal()
        try {
            executor.execute { closeEngineInternal() }
            executor.shutdown()
        } catch (_: Throwable) {
        }
    }

    private fun ensureEngine(
        modelFile: File,
        cacheDir: File,
        requestedBackend: String
    ): Triple<Engine, String, String> {
        val targetPath = modelFile.absolutePath
        val existing = engine
        if (existing != null && engineModelPath == targetPath && engineBackend == requestedBackend) {
            return Triple(existing, engineBackend, "")
        }

        if (existing != null) {
            closeEngineInternal()
        }

        var usedBackend = requestedBackend
        var fallbackNote = ""
        val cpuThreads = Runtime.getRuntime().availableProcessors().coerceIn(2, 4)
        val cpuBackend = Backend.CPU(threadCount = cpuThreads)
        val created: Engine = if (requestedBackend == "gpu") {
            try {
                val gpuEngine = Engine(
                    EngineConfig(
                        modelPath = targetPath,
                        backend = Backend.GPU(),
                        maxNumTokens = 2048,
                        cacheDir = cacheDir.absolutePath
                    )
                )
                gpuEngine.initialize()
                gpuEngine
            } catch (_: Throwable) {
                usedBackend = "cpu"
                fallbackNote = "شتاب‌دهنده GPU روی این دستگاه آماده نبود؛ اجرا به‌صورت خودکار روی CPU انجام شد."
                val cpuEngine = Engine(
                    EngineConfig(
                        modelPath = targetPath,
                        backend = cpuBackend,
                        maxNumTokens = 2048,
                        cacheDir = cacheDir.absolutePath
                    )
                )
                cpuEngine.initialize()
                cpuEngine
            }
        } else {
            val cpuEngine = Engine(
                EngineConfig(
                    modelPath = targetPath,
                    backend = cpuBackend,
                    maxNumTokens = 2048,
                    cacheDir = cacheDir.absolutePath
                )
            )
            cpuEngine.initialize()
            cpuEngine
        }

        engine = created
        engineModelPath = targetPath
        engineBackend = usedBackend
        return Triple(created, usedBackend, fallbackNote)
    }

    private fun closeEngineInternal() {
        val conv = activeConversation
        activeConversation = null
        if (conv != null) {
            try {
                conv.cancelProcess()
            } catch (_: Throwable) {
            }
            try {
                conv.close()
            } catch (_: Throwable) {
            }
        }
        val eng = engine
        engine = null
        engineModelPath = ""
        engineBackend = ""
        if (eng != null) {
            try {
                eng.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun extractTextFromMessage(message: Message): String {
        val parts = message.contents.contents
        if (parts.isEmpty()) return ""
        val sb = StringBuilder()
        for (part in parts) {
            if (part is Content.Text) {
                sb.append(part.text)
            }
        }
        return if (sb.isNotEmpty()) sb.toString() else message.toString()
    }

    private fun clampText(text: String, maxChars: Int): String {
        val trimmed = text.trim()
        return if (trimmed.length <= maxChars) trimmed else trimmed.take(maxChars)
    }
}
