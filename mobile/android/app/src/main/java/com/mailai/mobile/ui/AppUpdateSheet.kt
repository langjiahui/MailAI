package com.mailai.mobile.ui

import android.content.ClipData
import android.content.Intent
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mailai.mobile.BuildConfig
import com.mailai.mobile.MailLanguage
import com.mailai.mobile.background.AppPreferences
import com.mailai.mobile.background.BackgroundSchedule
import com.mailai.mobile.mailText
import com.mailai.mobile.update.AppUpdates
import com.mailai.mobile.update.UpdateFailureStage
import com.mailai.mobile.update.UpdateNotice
import com.mailai.mobile.update.UpdateState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Keep release engineering metadata out of the short, readable product summary. */
internal fun updateHighlights(notes: String): List<String> {
    val metadata = listOf("基准版本", "变更类型", "目标版本", "判断依据", "versionCode", "标签")
    var hiddenSection = false
    return notes
        .lineSequence()
        .mapNotNull { raw ->
            val line = raw.trim()
            if (line.startsWith("#")) {
                hiddenSection = listOf("验证", "发布", "边界", "基准").any { line.contains(it) }
                null
            } else if (
                hiddenSection ||
                    !line.startsWith("- ") ||
                    metadata.any { line.removePrefix("- ").startsWith(it) }
            )
                null
            else
                line.removePrefix("- ").replace("**", "").replace("`", "").trim().takeIf {
                    it.isNotEmpty()
                }
        }
        .distinct()
        .toList()
}

internal fun updateHeading(state: UpdateState): String =
    when {
        state.checking -> mailText("正在检查更新", "Checking for updates")
        state.verifying -> mailText("正在验证安装包", "Verifying package")
        state.downloading -> mailText("正在下载更新", "Downloading update")
        state.queued -> if (state.waitingForWifi) mailText("等待 Wi-Fi", "Waiting for Wi-Fi") else mailText("等待网络连接", "Waiting for a connection")
        state.failed ->
            when (state.failureStage) {
                UpdateFailureStage.CHECK -> mailText("检查失败", "Update check failed")
                UpdateFailureStage.VERIFY -> mailText("安装包需要重新下载", "Download the update again")
                else -> mailText("下载未完成", "Download incomplete")
            }
        state.ready -> mailText("更新已准备好", "Ready to install")
        state.candidate != null -> mailText("有可用更新", "Update available")
        state.checkedAt > 0 && state.notice == UpdateNotice.UP_TO_DATE -> UpdateNotice.UP_TO_DATE.text
        else -> mailText("检查可用更新", "Check for updates")
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppUpdateSheet(updates: AppUpdates, prefs: AppPreferences, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val state by updates.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var revision by remember { mutableIntStateOf(0) }
    var installing by remember { mutableStateOf(false) }
    var installMessage by remember { mutableStateOf("") }
    var mobileConfirmation by rememberSaveable { mutableStateOf(false) }
    DisposableEffect(prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> revision++ }
        prefs.data.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.data.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val autoCheck = remember(revision) { prefs.autoCheck }
    val autoDownload = remember(revision) { prefs.autoDownload }
    fun installVerified() {
        if (installing) return
        installing = true
        installMessage = mailText("正在核对安装包…", "Checking package…")
        scope.launch {
            try {
                val apk = updates.verifiedApk()
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", apk)
                context.startActivity(
                    Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        .apply {
                            clipData = ClipData.newUri(context.contentResolver, mailText("MailAI 更新", "MailAI update"), uri)
                        }
                )
                installMessage = mailText("请在系统页面确认安装；取消后可再次安装", "Confirm installation in the system prompt. You can try again if you cancel.")
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                installMessage = if (updates.state.value.failed) "" else mailText("无法打开安装页面，请重试或从 GitHub 下载", "Cannot open the installer. Try again or download from GitHub.")
            } finally {
                installing = false
            }
        }
    }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            if (context.packageManager.canRequestPackageInstalls()) installVerified()
            else installMessage = mailText("尚未允许安装更新，可再次点击安装并授权", "Permission required. Tap Install again to allow updates.")
        }
    fun install() {
        if (context.packageManager.canRequestPackageInstalls()) installVerified()
        else {
            installMessage = mailText("请允许安装更新，返回后将继续安装", "Allow installations and return to continue.")
            try {
                permission.launch(
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        "package:${context.packageName}".toUri(),
                    )
                )
            } catch (_: Exception) {
                installMessage = mailText("无法打开安装权限设置，请在系统设置中允许 MailAI 安装应用", "Allow MailAI to install apps in system settings.")
            }
        }
    }
    fun download() {
        installMessage = ""
        val network = context.getSystemService(ConnectivityManager::class.java)
        if (network.activeNetwork != null && network.isActiveNetworkMetered)
            mobileConfirmation = true
        else updates.download(replaceQueued = true)
    }
    LaunchedEffect(Unit) {
        if (!state.ready && !state.checking && !state.downloading && !state.queued)
            updates.checkNow()
    }
    MailBottomSheet(title = mailText("应用更新", "App updates"), onDismiss = onDismiss) {
        UpdatePanelContent(
            state,
            BuildConfig.VERSION_NAME,
            autoCheck,
            autoDownload,
            installing,
            installMessage,
            onCheck = {
                installMessage = ""
                updates.checkNow()
            },
            onDownload = ::download,
            onInstall = ::install,
            onCancel = { if (state.checking) updates.cancelCheck() else updates.cancelDownload() },
            onBrowser = {
                val url =
                    if (state.failureStage == UpdateFailureStage.CHECK || state.candidate == null)
                        "https://github.com/langjiahui/MailAI/releases"
                    else state.candidate!!.page
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
                } catch (_: Exception) {
                    installMessage = mailText("无法打开浏览器，请检查是否已安装浏览器", "Cannot open a browser. Check that one is installed.")
                }
            },
            onAutoCheck = {
                prefs.autoCheck = it
                BackgroundSchedule.configure(context)
            },
            onAutoDownload = {
                prefs.autoDownload = it
                BackgroundSchedule.configure(context)
                if (it) updates.download(true)
                else if (state.queued && state.automatic) updates.cancelDownload()
            },
        )
    }
    if (mobileConfirmation)
        AlertDialog(
            onDismissRequest = { mobileConfirmation = false },
            title = { Text(mailText("使用当前网络下载？", "Download on this network?")) },
            text = {
                val size = fileSize(state.candidate?.size ?: 0)
                Text(mailText("安装包约 ${size}，当前网络可能产生流量费用。", "About $size. Data charges may apply."))
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        mobileConfirmation = false
                        updates.download(replaceQueued = true)
                    }
                ) {
                    Text(mailText("下载", "Download"))
                }
            },
            dismissButton = { TextButton(onClick = { mobileConfirmation = false }) { Text(mailText("取消", "Cancel")) } },
        )
}

/** A scrollable reading area and a separate, always reachable action area. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ColumnScope.UpdatePanelContent(
    state: UpdateState,
    installedVersion: String,
    autoCheck: Boolean,
    autoDownload: Boolean,
    installing: Boolean = false,
    installMessage: String = "",
    onCheck: () -> Unit,
    onDownload: () -> Unit,
    onInstall: () -> Unit,
    onCancel: () -> Unit,
    onBrowser: () -> Unit,
    onAutoCheck: (Boolean) -> Unit,
    onAutoDownload: (Boolean) -> Unit,
) {
    var expandedNotes by rememberSaveable(state.candidate?.code, MailLanguage.english) { mutableStateOf(false) }
    var expandedPreferences by rememberSaveable { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val candidate = state.candidate
    val busy = state.checking || state.downloading || state.queued || installing
    val checkFailure = state.failed && state.failureStage == UpdateFailureStage.CHECK
    val percent = (state.progress * 100).toInt().coerceIn(0, 100)
    // In a short window leave room for the scrollable summary as well as the primary action.
    val inlineActions = mailWindowHeight() < 480.dp
    val secondaryActions: @Composable () -> Unit = {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            if (state.checking || state.downloading || state.queued)
                TextButton(onClick = onCancel) {
                    Text(if (state.checking) mailText("取消检查", "Cancel check")
                        else mailText("取消下载", "Cancel download"))
                }
            if (state.queued && state.waitingForWifi)
                TextButton(onClick = onDownload) {
                    Text(mailText("使用当前网络下载", "Use current network"))
                }
            if (!busy && candidate != null && !checkFailure)
                TextButton(onClick = onCheck) { Text(mailText("重新检查", "Recheck")) }
            if (!busy)
                TextButton(onClick = onBrowser) {
                    Text(if (state.failed) mailText("从 GitHub 下载", "Get it on GitHub")
                        else mailText("完整发布说明", "Full release notes"))
                }
        }
    }
    Column(
        Modifier.weight(1f, fill = false)
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Spacer(Modifier.height(2.dp))
        Text(
            updateHeading(state),
            fontSize = 24.sp,
            fontWeight = FontWeight.SemiBold,
            modifier =
                Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("update-heading"),
        )
        if (inlineActions) secondaryActions()
        if (state.message.isNotBlank() && !state.checking && !state.downloading && !state.ready)
            Text(
                state.message,
                fontSize = 14.sp,
                color = if (state.failed) colors.error else colors.onSurfaceVariant,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        Text(mailText("当前版本 $installedVersion", "Installed version $installedVersion"), fontSize = 13.sp, color = colors.onSurfaceVariant)
        if (candidate != null) {
            Surface(color = colors.surfaceContainer, shape = MaterialTheme.shapes.large) {
                Column(
                    Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        if (checkFailure) mailText("上次发现 ${candidate.version}", "Last available version ${candidate.version}")
                        else if (candidate.version == installedVersion) mailText("此版本有更新安装包", "Updated package available")
                        else "MailAI ${candidate.version}",
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Text(
                        mailText("${fileSize(candidate.size)} · 覆盖安装，保留邮箱和草稿", "${fileSize(candidate.size)} · Keeps your accounts and drafts"),
                        fontSize = 12.sp,
                        color = colors.onSurfaceVariant,
                    )
                    if (candidate.version == installedVersion)
                        Text(mailText("可直接安装，无需逐级升级", "Install directly without intermediate updates."), fontSize = 12.sp, color = colors.onSurfaceVariant)
                }
            }
        }
        if (state.checking || state.verifying) LinearProgressIndicator(Modifier.fillMaxWidth())
        else if (state.downloading) {
            LinearProgressIndicator(
                progress = { state.progress.coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                mailText("$percent% · 可以关闭此页，下载会继续", "$percent% · You can close this screen while downloading."),
                fontSize = 12.sp,
                color = colors.onSurfaceVariant,
            )
        }
        if (installMessage.isNotBlank())
            Text(
                installMessage,
                fontSize = 13.sp,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        if (candidate != null) {
            val highlights = remember(candidate.notes) { updateHighlights(candidate.notes) }
            if (highlights.isNotEmpty()) {
                Text(mailText("本次更新", "What’s new"), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                // Release notes come from the publisher's manifest. Keep originals
                // accessible even when a publisher has only supplied Chinese text.
                val originalNotes = MailLanguage.english && highlights.any { line ->
                    line.any { it in '\u4e00'..'\u9fff' }
                }
                val lines = when {
                    expandedNotes -> highlights
                    originalNotes -> emptyList()
                    else -> highlights.take(3)
                }
                lines.forEach {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("·", color = colors.onSurfaceVariant)
                        Text(
                            it,
                            Modifier.weight(1f),
                            fontSize = 14.sp,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
                if (highlights.size > 3 || originalNotes)
                    TextButton(onClick = { expandedNotes = !expandedNotes }) {
                        Text(when {
                            expandedNotes -> mailText("收起更新内容", "Show less")
                            originalNotes -> "Read original notes in Chinese"
                            else -> mailText("展开更新内容", "Show more")
                        })
                    }
            }
        }
        if (state.checkedAt > 0) {
            val lastCheck = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(state.checkedAt))
            Text(
                mailText("上次成功检查 $lastCheck", "Last checked $lastCheck"),
                fontSize = 12.sp,
                color = colors.onSurfaceVariant,
            )
        }
        HorizontalDivider(color = colors.outlineVariant)
        TextButton(
            onClick = { expandedPreferences = !expandedPreferences },
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (expandedPreferences) mailText("收起更新偏好", "Hide preferences") else mailText("更新偏好", "Update preferences"), Modifier.weight(1f))
            Text(if (expandedPreferences) "−" else "+")
        }
        if (expandedPreferences) {
            UpdatePreference(
                mailText("自动检查更新", "Check automatically"),
                mailText("每天检查一次正式版本", "Check for stable releases daily"),
                autoCheck, onAutoCheck,
            )
            UpdatePreference(
                mailText("Wi-Fi 自动下载", "Download on Wi-Fi"),
                mailText("下载完成后，由你确认安装", "You confirm before installing."),
                autoDownload, onAutoDownload,
            )
        }
        Spacer(Modifier.height(4.dp))
    }
    HorizontalDivider(color = colors.outlineVariant)
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 10.dp)
            .testTag("update-actions")
    ) {
        val label =
            when {
                installing -> mailText("正在准备安装…", "Preparing to install…")
                state.checking -> UpdateNotice.CHECKING.text
                state.verifying -> UpdateNotice.VERIFYING.text
                state.downloading -> mailText("正在下载 $percent%", "Downloading $percent%")
                state.queued -> if (state.waitingForWifi) mailText("连接 Wi-Fi 后下载", "Download on Wi-Fi") else mailText("联网后继续下载", "Resume when online")
                checkFailure -> mailText("重试检查", "Check again")
                state.ready -> mailText("安装更新", "Install update")
                candidate != null -> if (state.failed) mailText("重新下载", "Download again") else mailText("下载更新", "Download update")
                else -> mailText("检查更新", "Check for updates")
            }
        Button(
            onClick = {
                when {
                    checkFailure || candidate == null -> onCheck()
                    state.ready -> onInstall()
                    else -> onDownload()
                }
            },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("update-primary"),
        ) {
            Text(label)
        }
        if (!inlineActions) secondaryActions()
    }
}

@Composable
private fun UpdatePreference(
    title: String,
    detail: String,
    checked: Boolean,
    change: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .toggleable(checked, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 14.sp)
            Text(detail, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked, onCheckedChange = null)
    }
}
