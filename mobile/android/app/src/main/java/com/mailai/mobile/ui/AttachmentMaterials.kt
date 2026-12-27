package com.mailai.mobile.ui

import android.content.Intent
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.annotation.RequiresApi
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.mailai.mobile.MailLanguage
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.mailai.mobile.data.Attachment
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.visibleAttachments
import com.mailai.mobile.materials.MaterialExcerpt
import java.io.File
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@RequiresApi(35)
private fun readPage(file: File, number: Int): MaterialExcerpt.Preview {
    require(file.length() in 1L..(15L * 1024 * 1024))
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
        PdfRenderer(fd).use { pdf ->
            require(number in 1..pdf.pageCount)
            pdf.openPage(number - 1).use { page ->
                MaterialExcerpt.page(page.textContents.joinToString("\n") { it.text })
            }
        }
    }
}

@Composable
internal fun AttachmentMaterials(vm: MailViewModel, mail: MailItem, onSelection: (String) -> Unit) {
    val account = vm.account ?: return
    val files = mail.visibleAttachments()
    if (files.isEmpty()) return
    val chinese = !MailLanguage.english
    fun label(zh: String, en: String) = if (chinese) zh else en
    val update by rememberUpdatedState(onSelection)
    key(account.id, mail.key, files) {
        var target by remember { mutableStateOf<Attachment?>(null) }
        var expanded by remember { mutableStateOf(false) }
        var position by remember { mutableStateOf("1") }
        var count by remember { mutableStateOf("10") }
        var preview by remember { mutableStateOf("") }
        var message by remember { mutableStateOf("") }
        var selected by remember { mutableStateOf(false) }
        var loading by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        DisposableEffect(Unit) { onDispose { update("") } }
        fun clear() {
            preview = ""
            message = ""
            selected = false
            update("")
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            TextButton(onClick = { expanded = !expanded }, enabled = !loading) {
                Text(if (selected) label("已选附件片段 · 修改", "Edit included excerpt")
                    else if (expanded) label("收起附件", "Hide attachments")
                    else label("选择附件片段", "Choose an excerpt"))
            }
            if (!expanded) return@Column
            Text(label("只在本机预览，选用后才加入问题。", "Preview privately. Only an accepted excerpt is included."),
                style = MaterialTheme.typography.bodySmall)
            files.forEach { file ->
                val type = file.name.substringAfterLast('.', "").lowercase(Locale.ROOT)
                val unavailable = when {
                    file.local.isBlank() -> label("请先在原信下载", "Download in the message first")
                    type == "pdf" && Build.VERSION.SDK_INT < 35 -> label("需 Android 15 或以上", "Requires Android 15")
                    type !in listOf("txt","md","csv","tsv","pdf") -> label("暂不支持此类型", "Unsupported format")
                    else -> null
                }
                TextButton(enabled = unavailable == null && !loading, onClick = {
                    clear()
                    target = file
                    position = "1"
                }) {
                    Text(listOfNotNull(if (file == target) "✓ " + file.name else file.name, unavailable).joinToString(" · "))
                }
            }
            target?.let { file ->
                val pdf = file.name.endsWith(".pdf", ignoreCase = true)
                OutlinedTextField(position, {
                    clear(); position = it.filter(Char::isDigit).take(6)
                }, enabled = !loading, label = { Text(if (pdf) label("页码", "Page") else label("起始行", "First line")) },
                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                if (!pdf) OutlinedTextField(count, {
                    clear(); count = it.filter(Char::isDigit).take(3)
                }, enabled = !loading, label = { Text(label("行数（1–100）", "Line count (1–100)")) },
                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                TextButton(enabled = !loading && (position.toIntOrNull() ?: 0) > 0 &&
                    (pdf || (count.toIntOrNull() ?: 0) in 1..100), onClick = {
                    val start = position.toInt()
                    val lines = count.toIntOrNull() ?: 1
                    clear()
                    loading = true
                    scope.launch {
                        try {
                            val result = withContext(Dispatchers.IO) {
                                val local = vm.repo.file(account, file.local)
                                if (pdf && Build.VERSION.SDK_INT >= 35) readPage(local, start)
                                else MaterialExcerpt.lines(local, start, lines)
                            }
                            if (account.id != vm.account?.id) return@launch
                            require(result.text.isNotBlank())
                            val range = if (pdf) label("第 $start 页", "Page $start")
                                else label("第 $start–${result.end} 行", "Lines $start–${result.end}")
                            val cut = if (result.cut) label("（已截断）", " (truncated)") else ""
                            val filename = MaterialExcerpt.scrub(file.name).replace('\n',' ').take(140)
                            preview = "$filename · $range$cut\n${result.text}"
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (_: Exception) {
                            message = label("未读取到文字。请核对范围、编码和文件，暂不支持扫描件或加密文件。", "No text. Check range, encoding or file. Scans and locked files are unsupported.")
                        } finally {
                            loading = false
                        }
                    }
                }) { Text(if (loading) label("读取中…", "Reading…") else label("本机预览", "Preview locally")) }
                if (message.isNotEmpty()) Text(message, style = MaterialTheme.typography.bodySmall)
                if (preview.isNotBlank()) {
                    SelectionContainer {
                        Text(preview, modifier = Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState()))
                    }
                    if (!selected) Button(onClick = { update(preview); selected = true }) {
                        Text(label("使用此片段", "Include this excerpt"))
                    } else TextButton(onClick = { clear(); target = null }) {
                        Text(label("移除片段", "Remove excerpt"))
                    }
                }
            }
        }
    }
}

@Composable
internal fun ShareWorkSummary(text: String) {
    val context = LocalContext.current
    val zh = !MailLanguage.english
    val preview = remember(text) { MaterialExcerpt.scrub(text).take(32000) }
    var confirming by remember(text) { mutableStateOf(false) }
    val title = if (zh) "分享文字" else "Share text"
    TextButton(onClick = { confirming = true }, enabled = preview.isNotBlank()) { Text(title) }
    if (confirming) AlertDialog(
        onDismissRequest = { confirming = false },
        title = { Text(if (zh) "只分享以下文字" else "Share only this text") },
        text = { Text(preview, Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) },
        confirmButton = {
            TextButton(onClick = {
                confirming = false
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, preview)
                context.startActivity(Intent.createChooser(send, title))
            }) { Text(title) }
        },
        dismissButton = { TextButton(onClick = { confirming = false }) { Text(if (zh) "取消" else "Cancel") } },
    )
}
