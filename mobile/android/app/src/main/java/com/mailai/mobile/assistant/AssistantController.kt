package com.mailai.mobile.assistant

import com.mailai.mobile.mailText
import com.mailai.mobile.MailLanguage
import android.content.Context
import androidx.compose.runtime.*
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLException
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

/** All asynchronous work is finite and user initiated. No idle ticker or background job. */
internal class AssistantController(
    context: Context,
    private val scope: CoroutineScope,
    private val settings: AssistantSettings = AssistantSettings(context),
    private val cache: AssistantCache = AssistantCache(context),
    private val transport: AssistantTransport = AssistantClient(context.applicationContext),
) {
    var visible by mutableStateOf(false)
        private set

    var source by mutableStateOf<AssistantContext?>(null)
        private set

    var task by mutableStateOf<AssistantTask?>(null)
        private set

    var instruction by mutableStateOf("")
        private set

    var text by mutableStateOf("")
        private set

    var complete by mutableStateOf(false)
        private set

    var generating by mutableStateOf(false)
        private set

    var stopping by mutableStateOf(false)
        private set

    var loading by mutableStateOf(false)
        private set

    var applying by mutableStateOf(false)
        private set

    var message by mutableStateOf("")
        private set

    var failed by mutableStateOf(false)
        private set

    var endpoint by mutableStateOf("")
        private set

    var model by mutableStateOf("")
        private set

    var privateNetwork by mutableStateOf(false)
        private set

    var configured by mutableStateOf(false)
        private set

    var provider by mutableStateOf("")
        private set

    private var config: AssistantConfig? = null
    private var loaded = false
    private var job: Job? = null
    private var generationJob: Job? = null
    private var operation: AssistantCall? = null
    private var probeOperation: AssistantCall? = null
    private var probeJob: Job? = null
    var testing by mutableStateOf(false)
        private set

    var verificationMessage by mutableStateOf("")
        private set

    var verificationFailed by mutableStateOf(false)
        private set

    private var revision = 0L
    val busy
        get() = loading || generating || applying || testing

    fun open(value: AssistantContext) {
        if (applying) return
        if (source != value) {
            stop()
            revision++
            generating = false
            stopping = false
            operation = null
            source = value
            task = null
            instruction = ""
            text = ""
            complete = false
            message = ""
            failed = false
        }
        visible = true
        loadSettings()
    }

    private fun loadSettings() {
        if (loaded || loading) return
        loading = true
        job =
            scope.launch {
                try {
                    config = withContext(Dispatchers.IO) { settings.read() }
                    publishSettings()
                    loaded = true
                } catch (_: Exception) {
                    message = mailText("小邮配置暂时无法读取，请重新配置；邮件仍可正常使用", "Set up Xiaoyou again. You can still use your email.")
                    failed = true
                } finally {
                    loading = false
                }
            }
    }

    private fun publishSettings() {
        endpoint = config?.endpoint.orEmpty()
        provider =
            config?.provider?.takeIf { it.isNotBlank() }
                ?: AssistantProviders.detect(endpoint)?.id.orEmpty()
        model = config?.model.orEmpty()
        privateNetwork = config?.privateNetwork ?: false
        configured = config != null
    }

    fun prepareSettings() {
        if (busy) return
        message = ""
        failed = false
        loadSettings()
    }

    fun settingsEdited() {
        if (busy) return
        message = ""
        failed = false
        verificationMessage = ""
        verificationFailed = false
    }

    private fun settingsValue(
        endpoint: String,
        model: String,
        key: String,
        privateNetwork: Boolean,
        consent: Boolean,
        provider: String = "",
    ): AssistantConfig? {
        if (!consent) {
            message = mailText(
                "请确认当前操作所需文字将发送至你配置的模型服务",
                "Confirm that the selected text can be sent to the model service you configured.",
            )
            failed = true
            return null
        }
        // Never transfer the old key to a newly entered endpoint implicitly.
        val normalized =
            try {
                AssistantProviders.completionEndpoint(endpoint, privateNetwork)
            } catch (e: IllegalArgumentException) {
                message = e.message.orEmpty()
                failed = true
                return null
            }
        val value =
            AssistantConfig(
                normalized,
                model.trim(),
                key.trim().ifBlank {
                    if (normalized == config?.endpoint) config?.key.orEmpty() else ""
                },
                privateNetwork,
                provider,
            )
        try {
            value.validate()
        } catch (e: IllegalArgumentException) {
            message = e.message.orEmpty()
            failed = true
            return null
        }
        return value
    }

    fun saveSettings(
        endpoint: String,
        model: String,
        key: String,
        privateNetwork: Boolean,
        consent: Boolean,
        provider: String = "",
    ) {
        if (busy) return
        val value = settingsValue(endpoint, model, key, privateNetwork, consent, provider) ?: return
        verificationMessage = ""
        verificationFailed = false
        loading = true
        job =
            scope.launch {
                try {
                    withContext(Dispatchers.IO) { settings.save(value) }
                    config = value
                    loaded = true
                    publishSettings()
                    text = ""
                    complete = false
                    task = null
                    message = mailText(
                        "配置已保存在此设备；使用功能时才联网",
                        "Settings saved on this device. The service connects only when you use it.",
                    )
                    failed = false
                } catch (_: Exception) {
                    message = mailText("配置未保存，请重试；原有设置保留", "Could not save. Your previous settings are intact. Try again.")
                    failed = true
                } finally {
                    loading = false
                }
            }
    }

    fun testSettings(
        endpoint: String,
        model: String,
        key: String,
        privateNetwork: Boolean,
        consent: Boolean,
        provider: String = "",
    ) {
        if (busy) return
        val value = settingsValue(endpoint, model, key, privateNetwork, consent, provider)
        if (value == null) {
            verificationMessage = message
            verificationFailed = true
            message = ""
            failed = false
            return
        }
        message = ""
        failed = false
        testing = true
        verificationMessage = mailText("正在测试连接，可随时取消…", "Testing connection… You can cancel anytime.")
        verificationFailed = false
        val operation = AssistantCall()
        probeOperation = operation
        probeJob =
            scope.launch {
                try {
                    generationJob?.join()
                    val answer =
                        withContext(Dispatchers.IO) {
                            transport.generate(
                                value,
                                JSONArray()
                                    .put(
                                        JSONObject().put("role", "user").put("content", mailText("请只回复 OK。", "Reply with OK only."))
                                    ),
                                operation,
                            ) {}
                        }
                    operation.check()
                    check(answer.isNotBlank())
                    verificationMessage = mailText(
                        "连接成功，模型已返回文字；尚未保存更改",
                        "Connected. The model returned text. Changes have not been saved yet.",
                    )
                } catch (_: CancellationException) {
                    verificationMessage = mailText("测试已取消，原配置保留", "Test canceled. Your previous settings are intact.")
                } catch (e: Exception) {
                    verificationMessage = failure(e)
                    verificationFailed = true
                } finally {
                    withContext(NonCancellable) {
                        testing = false
                        probeOperation = null
                    }
                }
            }
    }

    fun clearSettings() {
        if (busy) return
        loading = true
        job =
            scope.launch {
                try {
                    generationJob?.join()
                    withContext(Dispatchers.IO) { settings.clear() }
                    config = null
                    publishSettings()
                    text = ""
                    complete = false
                    task = null
                    withContext(Dispatchers.IO) { cache.clear() }
                    message = mailText("已移除此设备的小邮配置与候选结果", "Xiaoyou settings and suggestions removed from this device.")
                    failed = false
                } catch (_: Exception) {
                    message = mailText("未能清理小邮数据，请重试", "Could not clear Xiaoyou data. Try again.")
                    failed = true
                } finally {
                    loading = false
                }
            }
    }

    fun changeInstruction(value: String) {
        if (busy) return
        instruction = value.take(500)
        text = ""
        complete = false
        message = ""
        failed = false
    }

    fun editRequest() {
        if (busy) return
        text = ""
        complete = false
        task = null
        message = ""
        failed = false
    }

    fun start(value: AssistantTask, fresh: Boolean = false) {
        if (busy) return
        val c =
            config
                ?: run {
                    message = mailText("请先在账号与设置中配置模型服务", "Set up a model service in Accounts & settings first.")
                    failed = true
                    return
                }
        val source = source ?: return
        val messages =
            try {
                AssistantPrompts.messages(source, value, instruction)
            } catch (e: IllegalArgumentException) {
                message = e.message.orEmpty()
                failed = true
                return
            }
        val key = source.cacheKey(c, value, instruction)
        val previous = generationJob
        val epoch = ++revision
        val latest = AtomicReference("")
        val call = AssistantCall()
        operation = call
        task = value
        text = ""
        complete = false
        latest.set("")
        generating = true
        stopping = false
        message = if (MailLanguage.english) "${value.label}…" else "正在${value.label}…"
        failed = false
        job =
            scope.launch {
                val slow = launch {
                    delay(8000)
                    if (epoch == revision && generating) message = mailText("服务响应较慢，可以停止后稍后重试", "The service is slow to respond. You can stop and try again later.")
                }
                var saved = false
                var finished = false
                try {
                    // A cancelled previous request must finish cleanup before a new one starts.
                    // This also prevents its late cache write from replacing the next result.
                    previous?.join()
                    val prior = withContext(Dispatchers.IO) { cache.get(key) }
                    if (!fresh && prior?.complete == true) {
                        text = prior.text
                        complete = true
                        message = mailText("上次的结果 · 保存在此设备", "Previous result · Saved on this device")
                        saved = true
                        return@launch
                    }
                    if (!fresh && prior != null) {
                        text = prior.text
                        message = mailText("上次结果未完成，正在重新生成…", "Previous result incomplete. Generating again…")
                    }
                    var checkpoint = System.nanoTime()
                    val answer =
                        withContext(Dispatchers.IO) {
                            transport.generate(c, messages, call) { chunk ->
                                call.check()
                                latest.set(chunk)
                                scope.launch { if (epoch == revision) text = chunk }
                                if (System.nanoTime() - checkpoint >= 2_000_000_000) {
                                    cache.put(source.accountId, AssistantResult(key, chunk, false))
                                    checkpoint = System.nanoTime()
                                }
                            }
                        }
                    call.check()
                    withContext(Dispatchers.IO) {
                        cache.put(source.accountId, AssistantResult(key, answer, true))
                    }
                    saved = true
                    finished = true
                    if (epoch == revision) {
                        text = answer
                        complete = true
                        message =
                            when (value) {
                                AssistantTask.SUMMARY -> mailText("要点整理好了", "Summary ready")
                                AssistantTask.REPLY -> mailText("回复拟好了", "Reply ready")
                                AssistantTask.POLISH -> mailText("文字润色好了", "Edited text ready")
                            } + mailText(" · 请核对后使用", " · Review before using")
                    }
                } catch (e: CancellationException) {
                    if (epoch == revision) {
                        message = mailText("已停止，已有文字保留；原稿未改动", "Stopped. Partial text is available and your draft is unchanged.")
                        failed = false
                    }
                } catch (e: Exception) {
                    if (epoch == revision) {
                        message = failure(e)
                        failed = true
                    }
                } finally {
                    slow.cancel()
                    call.cancel()
                    // Reset UI and persist partial output even when the parent job was cancelled.
                    // Returning from IO into a cancelled Main context otherwise skips this
                    // transition.
                    withContext(NonCancellable) {
                        var persistenceFailed = false
                        if (!saved && latest.get().isNotBlank())
                            withContext(Dispatchers.IO) {
                                try {
                                    cache.put(
                                        source.accountId,
                                        AssistantResult(key, latest.get(), false),
                                    )
                                } catch (_: Exception) {
                                    persistenceFailed = true
                                }
                            }
                        if (epoch == revision) {
                            if (!complete && latest.get().isNotBlank()) text = latest.get()
                            generating = false
                            stopping = false
                            operation = null
                            if (persistenceFailed) {
                                message = mailText(
                                    "候选未能保存到此设备，请先复制保留；原稿未改动",
                                    "Could not save this suggestion. Copy it now to keep it. Your draft is unchanged.",
                                )
                                failed = true
                            } else if (!finished && !complete && text.isNotEmpty())
                                message += mailText("（已有文字未完成）", " (partial response)")
                        }
                    }
                }
            }
        generationJob = job
    }

    fun stop() {
        if (testing) {
            verificationMessage = mailText("正在取消测试…", "Canceling test…")
            probeOperation?.cancel()
            probeJob?.cancel()
        }
        if (generating) {
            stopping = true
            message = mailText("正在停止，已有文字会保留…", "Stopping… Text received so far will be kept.")
        }
        operation?.cancel()
        if (generating) job?.cancel()
    }

    fun close() {
        if (applying || loading) return
        stop()
        visible = false
    }

    fun navigation() {
        if (applying) return
        stop()
        visible = false
    }

    fun background() {
        stop()
    }

    fun applying(value: Boolean) {
        applying = value
    }

    fun applied() {
        applying = false
        visible = false
    }

    fun adoptionFailed(value: String) {
        applying = false
        message = value
        failed = true
    }

    suspend fun forget(accountId: String) {
        if (source?.accountId == accountId) {
            navigation()
            generationJob?.join()
            source = null
            task = null
            instruction = ""
            text = ""
            complete = false
            message = ""
        }
    }

    fun dispose() {
        probeOperation?.cancel()
        probeJob?.cancel()
        operation?.cancel()
        job?.cancel()
        job?.invokeOnCompletion { cache.close() } ?: cache.close()
    }

    private fun failure(e: Exception): String =
        when (e) {
            is AssistantFailure,
            is IllegalArgumentException -> e.message.orEmpty()
            is SSLException -> mailText(
                "模型服务安全验证失败，请检查地址与证书；原稿未改动",
                "Model service verification failed. Check its address and certificate. Your draft is unchanged.",
            )
            is UnknownHostException -> mailText(
                "无法解析模型服务，请检查网络或企业内网设置",
                "Cannot resolve the model server. Check your network or intranet settings.",
            )
            is SocketTimeoutException -> mailText("模型服务响应超时，可重试；原稿未改动", "The model service timed out. Your draft is unchanged. Try again.")
            else -> mailText(
                "小邮未完成本次操作，原稿未改动；请检查网络后重试",
                "Xiaoyou could not finish. Your draft is unchanged. Check your connection and try again.",
            )
        }
}
