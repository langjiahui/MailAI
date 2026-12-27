package com.mailai.mobile.ui

import com.mailai.mobile.R
import com.mailai.mobile.appText
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import com.mailai.mobile.data.Account
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.MailOutput
import com.mailai.mobile.mail.createMailPdf
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun outputView(context: Context) =
    WebView(context).apply {
        settings.javaScriptEnabled = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.blockNetworkLoads = true
        settings.domStorageEnabled = false
        setBackgroundColor(android.graphics.Color.WHITE)
        webViewClient =
            object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: android.webkit.WebResourceRequest,
                ) = true
            }
    }

/** Hand the current email to the Android print service. */
internal fun printMailDocument(
    context: Context,
    document: MailOutput.Document,
    failed: (String) -> Unit,
) {
    val view = outputView(context)
    val handler = Handler(Looper.getMainLooper())
    var started = false
    val timeout = Runnable {
        if (!started) {
            started = true
            view.destroy()
            failed(appText(R.string.mail_layout_took_too_long_to_load))
        }
    }
    handler.postDelayed(timeout, 20000)
    view.webViewClient =
        object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: android.webkit.WebResourceRequest,
            ) = true

            override fun onPageFinished(webView: WebView, url: String) {
                if (started) return
                started = true
                handler.removeCallbacks(timeout)
                val delegate = view.createPrintDocumentAdapter(document.name)
                val adapter =
                    object : PrintDocumentAdapter() {
                        override fun onStart() = delegate.onStart()

                        override fun onLayout(
                            old: PrintAttributes?,
                            new: PrintAttributes,
                            signal: CancellationSignal,
                            callback: LayoutResultCallback,
                            extras: Bundle?,
                        ) = delegate.onLayout(old, new, signal, callback, extras)

                        override fun onWrite(
                            pages: Array<out PageRange>,
                            destination: ParcelFileDescriptor,
                            signal: CancellationSignal,
                            callback: WriteResultCallback,
                        ) = delegate.onWrite(pages, destination, signal, callback)

                        override fun onFinish() {
                            delegate.onFinish()
                            view.destroy()
                        }
                    }
                try {
                    val manager = context.getSystemService(Context.PRINT_SERVICE) as PrintManager
                    manager.print(
                        document.name,
                        adapter,
                        PrintAttributes.Builder()
                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                            .build(),
                    )
                } catch (_: Exception) {
                    view.destroy()
                    failed(appText(R.string.mail_cannot_open_the_system_print_service))
                }
            }
        }
    view.loadDataWithBaseURL(
        "https://mailai.invalid/output",
        document.html,
        "text/html",
        "UTF-8",
        null,
    )
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun MailOutputSheet(
    vm: MailViewModel,
    account: Account,
    mail: MailItem,
    mode: String,
    close: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val printing = mode == "print"
    var document by remember(account.id, mail.key) { mutableStateOf<MailOutput.Document?>(null) }
    var error by remember { mutableStateOf("") }
    var selectedFormat by remember { mutableStateOf("pdf") }
    var pdf by remember(account.id, mail.key) { mutableStateOf<File?>(null) }
    var raw by remember { mutableStateOf<File?>(null) }
    var working by remember { mutableStateOf(false) }
    var alive by remember { mutableStateOf(true) }
    DisposableEffect(Unit) { onDispose { alive = false } }
    val preview = remember { outputView(context) }
    val surface = MaterialTheme.colorScheme.surfaceContainerLow.toArgb()
    val ink = MaterialTheme.colorScheme.onSurface.toArgb().toUInt().toString(16).takeLast(6)
    val muted =
        MaterialTheme.colorScheme.onSurfaceVariant.toArgb().toUInt().toString(16).takeLast(6)
    val accent = MaterialTheme.colorScheme.primary.toArgb().toUInt().toString(16).takeLast(6)
    val previewStyle =
        """
        <style>@media screen {
            html { background:#${surface.toUInt().toString(16).takeLast(6)}; color:#$ink; }
            header, blockquote { border-color:#$muted; }
            .note { color:#$muted; }
            main [style] { background-color:transparent!important; color:inherit!important; }
            a, main a[style] { color:#$accent!important; }
        }</style>
    """
            .trimIndent()
    DisposableEffect(preview) { onDispose { preview.destroy() } }
    LaunchedEffect(account.id, mail.key) {
        try {
            document =
                withContext(Dispatchers.IO) {
                    var total = 0L
                    MailOutput.document(mail) { cid ->
                        val attachment =
                            mail.attachments.firstOrNull {
                                it.contentId.trim('<', '>').equals(cid, true)
                            }
                        val file =
                            attachment
                                ?.takeIf { it.local.isNotBlank() }
                                ?.let { vm.repo.file(account, it.local) }
                        if (
                            file != null &&
                                file.isFile &&
                                file.length() <= 3L * 1024 * 1024 &&
                                total + file.length() <= 8L * 1024 * 1024 &&
                                attachment.type.lowercase() in
                                    setOf(
                                        "image/png",
                                        "image/jpeg",
                                        "image/gif",
                                        "image/webp",
                                        "image/bmp",
                                    )
                        ) {
                            total += file.length()
                            "data:${attachment.type};base64," +
                                android.util.Base64.encodeToString(
                                    file.readBytes(),
                                    android.util.Base64.NO_WRAP,
                                )
                        } else null
                    }
                }
        } catch (failure: Exception) {
            error = failure.message ?: appText(R.string.mail_could_not_prepare_the_message)
        }
    }
    fun shareFile(file: File, type: String, name: String) {
        try {
            val uri =
                FileProvider.getUriForFile(context, "${context.packageName}.files", file, name)
            val intent =
                Intent(Intent.ACTION_SEND).apply {
                    this.type = type
                    putExtra(Intent.EXTRA_STREAM, uri)
                    clipData = ClipData.newUri(context.contentResolver, name, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            context.startActivity(Intent.createChooser(intent, appText(R.string.mail_share_message)))
        } catch (_: android.content.ActivityNotFoundException) {
            error = appText(R.string.mail_no_app_can_receive_this_file)
        }
    }
    val saveRaw =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("message/rfc822")
        ) { uri ->
            if (uri != null && raw != null)
                scope.launch {
                    working = true
                    try {
                        withContext(Dispatchers.IO) {
                            context.contentResolver.openOutputStream(uri)?.use { output ->
                                raw!!.inputStream().use { it.copyTo(output) }
                            } ?: error(appText(R.string.mail_cannot_open_the_save_location))
                        }
                        error = appText(R.string.mail_original_message_saved)
                    } catch (_: Exception) {
                        error = appText(R.string.mail_could_not_save_the_original_message)
                    } finally {
                        working = false
                    }
                }
        }
    val savePdf =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/pdf")
        ) { uri ->
            val file = pdf
            if (uri != null && file != null)
                scope.launch {
                    working = true
                    try {
                        withContext(Dispatchers.IO) {
                            context.contentResolver.openOutputStream(uri)?.use { output ->
                                file.inputStream().use { it.copyTo(output) }
                            } ?: error(appText(R.string.mail_cannot_open_the_save_location))
                        }
                        error = appText(R.string.mail_pdf_saved)
                    } catch (_: java.io.IOException) {
                        error = appText(R.string.mail_could_not_save_pdf_try_again)
                    } catch (_: IllegalStateException) {
                        error = appText(R.string.mail_could_not_save_pdf_try_again)
                    } finally {
                        working = false
                    }
                }
        }
    fun preparePdf(output: MailOutput.Document, ready: (File) -> Unit) {
        scope.launch {
            working = true
            error = appText(R.string.mail_creating_pdf)
            try {
                val file =
                    pdf?.takeIf { it.isFile }
                        ?: withContext(Dispatchers.IO) { createMailPdf(context, output) }
                            .also { pdf = it }
                error = ""
                ready(file)
            } catch (failure: kotlinx.coroutines.CancellationException) {
                throw failure
            } catch (_: Exception) {
                error = appText(R.string.mail_could_not_create_pdf_try_again)
            } finally {
                working = false
            }
        }
    }
    fun prepareRaw(ready: (File) -> Unit) {
        vm.originalForOutput(account, mail, failed = { if (alive) error = it }) { file ->
            if (alive) {
                raw = file
                ready(file)
            }
        }
    }
    MailBottomSheet(
        title = if (printing) appText(R.string.mail_print_message) else appText(R.string.mail_share_message),
        closeLabel = appText(R.string.mail_close),
        onDismiss = close,
    ) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("mail-output-sheet"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(mail.subject.ifBlank { appText(R.string.mail_no_subject) }, style = MaterialTheme.typography.titleMedium)
                if (!printing)
                    FlowRow(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        listOf("pdf" to "PDF", "text" to appText(R.string.mail_text), "eml" to appText(R.string.mail_original)).forEach {
                            (value, label) ->
                            FilterChip(
                                selected = selectedFormat == value,
                                border = null,
                                onClick = {
                                    selectedFormat = value
                                    error = ""
                                },
                                label = { Text(label) },
                            )
                        }
                    }
                if (!printing)
                    Text(
                        when (selectedFormat) {
                            "pdf" -> appText(R.string.mail_create_a_pdf_for_attachments_only)
                            "eml" -> appText(R.string.mail_eml_includes_all_headers_the_body)
                            else -> appText(R.string.mail_copy_or_share_the_subject_headers)
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                document?.let { output ->
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.medium,
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        if (selectedFormat == "text") {
                            SelectionContainer(Modifier.padding(16.dp)) {
                                Text(output.text, style = MaterialTheme.typography.bodyMedium)
                            }
                        } else {
                            AndroidView(
                                factory = { preview },
                                update = { view ->
                                    val previewKey = output to previewStyle
                                    if (view.tag != previewKey) {
                                        view.tag = previewKey
                                        view.setBackgroundColor(surface)
                                        view.loadDataWithBaseURL(
                                            "https://mailai.invalid/output",
                                            output.html.replaceFirst(
                                                "</head>",
                                                "$previewStyle</head>",
                                            ),
                                            "text/html",
                                            "UTF-8",
                                            null,
                                        )
                                    }
                                },
                                modifier =
                                    Modifier.fillMaxWidth()
                                        .height(240.dp)
                                        .clipToBounds()
                                        .testTag("mail-output-preview"),
                            )
                        }
                    }
                }
                if (error.isNotBlank()) Text(error, style = MaterialTheme.typography.bodySmall)
                if (selectedFormat == "eml" && vm.busy)
                    Text(vm.status, style = MaterialTheme.typography.bodySmall)
            }
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            ) {
                when (selectedFormat) {
                    "pdf" -> {
                        if (printing) {
                            Button(
                                onClick = {
                                    document?.let { printMailDocument(context, it) { error = it } }
                                },
                                enabled = document != null && !working,
                            ) {
                                Text(appText(R.string.mail_print))
                            }
                        } else {
                            Button(
                                onClick = {
                                    document?.let { output ->
                                        preparePdf(output) {
                                            shareFile(it, "application/pdf", output.name + ".pdf")
                                        }
                                    }
                                },
                                enabled = document != null && !working,
                            ) {
                                Text(appText(R.string.mail_share_pdf))
                            }
                            OutlinedButton(
                                onClick = {
                                    document?.let { output ->
                                        preparePdf(output) { savePdf.launch(output.name + ".pdf") }
                                    }
                                },
                                enabled = document != null && !working,
                            ) {
                                Text(appText(R.string.mail_save_as_pdf))
                            }
                        }
                    }
                    "text" -> {
                        Button(
                            onClick = {
                                val clipboard =
                                    context.getSystemService(Context.CLIPBOARD_SERVICE)
                                        as android.content.ClipboardManager
                                clipboard.setPrimaryClip(
                                    ClipData.newPlainText(appText(R.string.mail_message), document!!.text)
                                )
                                error = appText(R.string.mail_message_text_copied)
                            },
                            enabled = document != null,
                        ) {
                            Text(appText(R.string.mail_copy_text))
                        }
                        OutlinedButton(
                            onClick = {
                                try {
                                    context.startActivity(
                                        Intent.createChooser(
                                            Intent(Intent.ACTION_SEND).apply {
                                                type = "text/plain"
                                                putExtra(Intent.EXTRA_TEXT, document!!.text)
                                            },
                                            appText(R.string.mail_share_message),
                                        )
                                    )
                                } catch (_: android.content.ActivityNotFoundException) {
                                    error = appText(R.string.mail_no_app_can_receive_this_text)
                                }
                            },
                            enabled = document != null,
                        ) {
                            Text(appText(R.string.mail_system_share))
                        }
                    }
                    "eml" -> {
                        Button(
                            onClick = {
                                prepareRaw {
                                    shareFile(
                                        it,
                                        "message/rfc822",
                                        MailOutput.fileName(mail.subject) + ".eml",
                                    )
                                }
                            },
                            enabled = !vm.busy && !working,
                        ) {
                            Text(appText(R.string.mail_share_eml))
                        }
                        OutlinedButton(
                            onClick = {
                                prepareRaw {
                                    saveRaw.launch(MailOutput.fileName(mail.subject) + ".eml")
                                }
                            },
                            enabled = !vm.busy && !working,
                        ) {
                            Text(appText(R.string.mail_save_eml))
                        }
                    }
                }
            }
        }
    }
}
