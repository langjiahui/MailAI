package com.mailai.mobile.ui

import com.mailai.mobile.appText
import androidx.core.net.toUri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.res.stringResource
import com.mailai.mobile.care.MailCare
import com.mailai.mobile.care.CareMode
import com.mailai.mobile.R
import com.mailai.mobile.data.*
import com.mailai.mobile.mail.*
import java.text.SimpleDateFormat
import java.util.*

internal val Light =
    lightColorScheme(
        primary = Color(0xFF005D46),
        onPrimary = Color.White,
        primaryContainer = Color(0xFFDFF2E9),
        onPrimaryContainer = Color(0xFF243226),
        secondary = Color(0xFF55624F),
        onSecondary = Color.White,
        secondaryContainer = Color(0xFFEAF5EF),
        onSecondaryContainer = Color(0xFF005D46),
        outline = Color(0xFF788273),
        background = Color(0xFFF3F8FB),
        onBackground = Color(0xFF14243B),
        surface = Color.White,
        surfaceVariant = Color(0xFFECF2F6),
        surfaceContainerHighest = Color(0xFFE5E8E1),
        surfaceContainer = Color(0xFFECF2F6),
        surfaceContainerHigh = Color(0xFFE8EEF3),
        surfaceContainerLow = Color(0xFFF1F6F9),
        surfaceTint = Color(0xFF005D46),
        onSurface = Color(0xFF14243B),
        onSurfaceVariant = Color(0xFF627287),
        outlineVariant = Color(0xFFE8EEF3),
    )
internal val Dark =
    darkColorScheme(
        primary = Color(0xFFC5D4BD),
        onPrimary = Color(0xFF20271D),
        primaryContainer = Color(0xFF005D46),
        onPrimaryContainer = Color(0xFFC5D4BD),
        secondary = Color(0xFFB7C7AF),
        onSecondary = Color(0xFF20301F),
        secondaryContainer = Color(0xFF005D46),
        onSecondaryContainer = Color(0xFFDAE5D2),
        outline = Color(0xFF788273),
        background = Color(0xFF131A17),
        onBackground = Color(0xFFECEEE7),
        surface = Color(0xFF1D2722),
        surfaceVariant = Color(0xFF252A26),
        surfaceContainerHighest = Color(0xFF353C34),
        surfaceContainer = Color(0xFF252A26),
        surfaceContainerHigh = Color(0xFF2E352E),
        surfaceContainerLow = Color(0xFF1D221D),
        surfaceTint = Color(0xFFC5D4BD),
        onSurface = Color(0xFFECEEE7),
        onSurfaceVariant = Color(0xFFABB2A6),
        outlineVariant = Color(0xFF32392F),
    )

@Composable
fun MailScreen(vm: MailViewModel, open: (Account, Attachment, Boolean) -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val reading = remember { ReadingPreferences(context) }
    var theme by remember { mutableStateOf(reading.theme) }
    DisposableEffect(reading) {
        val listener =
            android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
                theme = reading.theme
            }
        reading.data.registerOnSharedPreferenceChangeListener(listener)
        onDispose { reading.data.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val dark =
        when (theme) {
            "dark" -> true
            "light" -> false
            else -> isSystemInDarkTheme()
        }
    MaterialTheme(colorScheme = if (dark) Dark else Light) {
        MailSystemBars()
        if (vm.ready && vm.accounts.isNotEmpty()) PocketVisits()
        NotificationPermissionEffect(vm)
        val view = LocalView.current
        val focus = LocalFocusManager.current
        val keyboard = LocalSoftwareKeyboardController.current
        LaunchedEffect(vm.busy, vm.page) {
            // Keep actions and feedback visible when a submitted form starts network work.
            focus.clearFocus()
            keyboard?.hide()
        }
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        LaunchedEffect(vm, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                vm.feedback.collect {
                    view.performHapticFeedback(
                        if (android.os.Build.VERSION.SDK_INT >= 30)
                            android.view.HapticFeedbackConstants.CONFIRM
                        else android.view.HapticFeedbackConstants.VIRTUAL_KEY
                    )
                }
            }
        }
        val inboxList =
            rememberSaveable(vm.account?.id, vm.folder, saver = LazyListState.Saver) {
                LazyListState()
            }
        val pageStates = rememberSaveableStateHolder()
        var leave by remember { mutableStateOf(false) }
        var confirmSend by remember(vm.account?.id, vm.page, vm.draft?.id, vm.draft?.version) { mutableStateOf(false) }
        fun back() {
            if (vm.busy) {
                vm.cancel()
                return
            }
            when (vm.page) {
                "compose" ->
                    if (vm.draft?.state in setOf(SendState.SENT, SendState.UNCERTAIN))
                        vm.go("drafts")
                    else leave = true
                "reader" -> vm.go(vm.readerOrigin)
                "assistant-settings" -> vm.closeAssistantSettings()
                "search" -> {
                    vm.query = ""
                    vm.go("inbox")
                }
                "drafts",
                "settings",
                "contacts" -> vm.go(if (vm.accounts.isEmpty()) "add" else "boxes")
                "inbox" -> vm.go("boxes")
                "add" -> if (vm.accounts.isNotEmpty()) vm.go("boxes")
                else -> vm.go("inbox")
            }
        }
        BackHandler(enabled = vm.page != "inbox" || vm.busy) { back() }
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(Modifier.safeDrawingPadding().imePadding().fillMaxSize()) {
                Column(Modifier.fillMaxSize()) {
                    if (!vm.ready)
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text(appText(R.string.mail_loading_accounts_on_this_device))
                        }
                    else
                        AnimatedContent(
                            vm.page,
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                            transitionSpec = {
                                val forward = pageDepth(targetState) > pageDepth(initialState)
                                val entering =
                                    tween<androidx.compose.ui.unit.IntOffset>(
                                        240,
                                        easing = FastOutSlowInEasing,
                                    )
                                val leaving =
                                    tween<androidx.compose.ui.unit.IntOffset>(
                                        200,
                                        easing = FastOutSlowInEasing,
                                    )
                                val incoming =
                                    if (targetState == "compose")
                                        slideInVertically(entering) { it / 12 }
                                    else
                                        slideInHorizontally(entering) {
                                            if (forward) it / 10 else -it / 16
                                        }
                                val outgoing =
                                    if (initialState == "compose")
                                        slideOutVertically(leaving) { it / 12 }
                                    else
                                        slideOutHorizontally(leaving) {
                                            if (forward) -it / 16 else it / 10
                                        }
                                ((incoming + fadeIn(tween(180), initialAlpha = .96f)) togetherWith
                                        (outgoing + fadeOut(tween(80))))
                                    .using(SizeTransform(clip = false) { _, _ -> snap() })
                            },
                            label = appText(R.string.mail_page_transition),
                        ) { page ->
                            // Each page owns its scroll state. Outgoing content fills the same
                            // frame;
                            // navigation actions are guarded against duplicate routes in the view
                            // model.
                            Box(
                                Modifier.fillMaxSize()
                                    .background(MaterialTheme.colorScheme.background)
                            ) {
                                pageStates.SaveableStateProvider(page) {
                                    when (page) {
                                        "add" -> AddAccount(vm, ::back)
                                        "boxes" -> Mailboxes(vm)
                                        "reader" -> Reader(vm, ::back)
                                        "compose" -> Composer(vm, ::back) { confirmSend = true }
                                        "drafts" -> Drafts(vm)
                                        "settings" -> PreferencesScreen(vm)
                                        "assistant-settings" -> AssistantSettingsScreen(vm)
                                        "contacts" -> ContactsScreen(vm)
                                        "search" -> SearchScreen(vm)
                                        else -> RefinedInbox(vm, inboxList)
                                    }
                                }
                            }
                        }
                }
                if (vm.busy)
                    LinearProgressIndicator(
                        Modifier.fillMaxWidth().height(2.dp).align(Alignment.TopCenter)
                    )
                OperationBubble(
                    vm,
                    Modifier.align(Alignment.BottomCenter)
                        .padding(horizontal = 16.dp)
                        .padding(bottom = 82.dp),
                )
            }
        }
        if (leave)
            androidx.compose.ui.window.Dialog(onDismissRequest = { leave = false }) {
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = MaterialTheme.colorScheme.surface,
                    tonalElevation = 0.dp,
                ) {
                    Column(
                        Modifier.fillMaxWidth()
                            .heightIn(max = 540.dp)
                            .verticalScroll(rememberScrollState())
                            .padding(22.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text(appText(R.string.mail_keep_this_draft), fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            appText(R.string.mail_the_message_and_attachments_will_be),
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Button(
                            onClick = {
                                leave = false
                                vm.saveAndLeave()
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            shape = RoundedCornerShape(14.dp),
                        ) {
                            Text(appText(R.string.mail_save_and_go_back))
                        }
                        TextButton(
                            onClick = { leave = false },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        ) {
                            Text(appText(R.string.mail_keep_editing))
                        }
                        TextButton(
                            onClick = {
                                leave = false
                                vm.discard()
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        ) {
                            Text(appText(R.string.mail_discard_draft), color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
        AssistantSheet(vm)
        CarePanel(vm)
        if (confirmSend)
            AlertDialog(
                onDismissRequest = { confirmSend = false },
                title = { Text(appText(R.string.mail_send_this_message)) },
                text = {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        Text(appText(R.string.mail_sender_address, vm.account?.email))
                        Spacer(Modifier.height(12.dp))
                        Text(appText(R.string.mail_to_address, vm.draft?.to))
                        vm.draft?.cc?.takeIf { it.isNotBlank() }?.let { Text(appText(R.string.mail_cc_address, it)) }
                        vm.draft?.bcc?.takeIf { it.isNotBlank() }?.let { Text(appText(R.string.mail_bcc_address, it)) }
                        Text(appText(R.string.mail_send_attachment_count, vm.draft?.attachments?.size ?: 0))
                        vm.draft?.let { d ->
                            val owner = vm.account
                            d.attachments.forEach { Text(it.name, style = MaterialTheme.typography.bodySmall) }
                            if (owner != null) RiskList(remember(d, owner, vm.selected) { MailCare.outgoing(d, owner, vm.selected) })
                        }
                        Text(stringResource(R.string.care_revoke_hint), style = MaterialTheme.typography.bodySmall)
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            confirmSend = false
                            vm.send()
                        }
                    ) {
                        Text(appText(R.string.mail_send))
                    }
                },
                dismissButton = { TextButton(onClick = { confirmSend = false }) { Text(appText(R.string.mail_keep_editing)) } },
            )
        vm.availableFile?.let { (account, attachment) ->
            AlertDialog(
                onDismissRequest = { vm.availableFile = null },
                title = { Text(attachment.name) },
                text = { Text(appText(R.string.mail_downloaded_to_this_device_make_sure)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            vm.availableFile = null
                            open(account, attachment, false)
                        }
                    ) {
                        Text(appText(R.string.mail_open))
                    }
                },
                dismissButton = {
                    Row {
                        TextButton(
                            onClick = {
                                vm.availableFile = null
                                open(account, attachment, true)
                            }
                        ) {
                            Text(appText(R.string.mail_share))
                        }
                        TextButton(onClick = { vm.availableFile = null }) { Text(appText(R.string.mail_close)) }
                    }
                },
            )
        }
    }
}

@Composable
private fun Heading(title: String, sub: String = "") {
    Column(Modifier.padding(horizontal = 22.dp, vertical = 10.dp)) {
        Text(title, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
        if (sub.isNotBlank())
            Text(sub, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun Nav(
    label: String,
    back: () -> Unit,
    enabled: Boolean = true,
    actions: @Composable FlowRowScope.() -> Unit = {},
) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        TextButton(
            onClick = back,
            enabled = enabled,
            modifier = Modifier.semantics { contentDescription = appText(R.string.mail_back) },
        ) {
            Text("‹  $label")
        }
        actions()
    }
}

@Composable
private fun Empty(title: String, text: String) {
    Column(
        Modifier.fillMaxWidth().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, fontSize = 18.sp)
        Spacer(Modifier.height(12.dp))
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
    }
}

private fun date(value: Long) =
    if (value == 0L) ""
    else SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(value))

internal fun boxName(value: String) =
    when (value.lowercase(Locale.ROOT)) {
        "inbox" -> appText(R.string.mail_inbox)
        "sent",
        "sent items",
        "sent messages" -> appText(R.string.mail_sent)
        "drafts" -> appText(R.string.mail_drafts)
        "trash",
        "deleted items",
        "deleted messages" -> appText(R.string.mail_trash)
        "archive",
        "archives" -> appText(R.string.mail_archive)
        "junk",
        "spam" -> appText(R.string.mail_spam)
        else -> value
    }

@Composable
private fun Mailboxes(vm: MailViewModel) {
    Column(Modifier.fillMaxSize()) {
        PageHeader(appText(R.string.mail_folders), { vm.go("inbox") }) {
            AddHeaderAction(appText(R.string.mail_add_account), !vm.busy) { vm.go("add") }
        }
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (vm.accounts.size > 1)
                MailCard {
                    MenuRow(stringResource(R.string.care_inbox), icon = MailGlyph.Inbox, enabled = !vm.busy) {
                        vm.openCare(CareMode.ALL)
                    }
                }
            MailCard {
                vm.accounts.forEachIndexed { i, a ->
                    if (i > 0)
                        HorizontalDivider(
                            Modifier.padding(horizontal = 16.dp),
                            color = MaterialTheme.colorScheme.outlineVariant,
                        )
                    AccountRow(
                        a,
                        a.id == vm.account?.id,
                        !vm.busy,
                        choose = { vm.choose(a) },
                        edit = { vm.editAccount(a) },
                    )
                }
            }
            MailCard {
                Column(Modifier.padding(6.dp)) {
                    MenuRow(
                        appText(R.string.mail_inbox),
                        count =
                            if (vm.folder.equals("INBOX", true)) vm.mails.size.toString() else "",
                        icon = MailGlyph.Inbox,
                        selected = vm.filter == MailFilter.ALL && vm.folder.equals("INBOX", true),
                        enabled = !vm.busy,
                    ) {
                        vm.account?.let { vm.choose(it) }
                        vm.openFilter(MailFilter.ALL)
                    }
                    MenuRow(
                        appText(R.string.mail_unread),
                        count = vm.mails.count { it.unread }.toString(),
                        icon = MailGlyph.Mail,
                        enabled = !vm.busy,
                    ) {
                        vm.openFilter(MailFilter.UNREAD)
                    }
                    MenuRow(
                        appText(R.string.mail_starred),
                        count = vm.mails.count { it.key in vm.stars }.toString(),
                        icon = MailGlyph.Star,
                        enabled = !vm.busy,
                    ) {
                        vm.openFilter(MailFilter.STARRED)
                    }
                    MenuRow(
                        appText(R.string.mail_with_attachments),
                        count = vm.mails.count { it.visibleAttachments().isNotEmpty() }.toString(),
                        icon = MailGlyph.Attachment,
                        enabled = !vm.busy,
                    ) {
                        vm.openFilter(MailFilter.ATTACHMENTS)
                    }
                    HorizontalDivider(
                        Modifier.padding(horizontal = 12.dp),
                        color = MaterialTheme.colorScheme.outlineVariant,
                    )
                    MenuRow(
                        appText(R.string.mail_drafts_activity),
                        appText(R.string.mail_saved_on_this_device),
                        vm.drafts.size.toString(),
                        !vm.busy,
                        icon = MailGlyph.Draft,
                    ) {
                        vm.go("drafts")
                    }
                    vm.folders
                        .filterNot { it.equals("INBOX", true) }
                        .forEach { folder ->
                            MenuRow(boxName(folder), icon = MailGlyph.Folder, enabled = !vm.busy) {
                                vm.account?.let { vm.choose(it, folder) }
                            }
                        }
                }
            }
            Text(
                appText(R.string.mail_unread_starred_and_attachment_counts_reflect),
                Modifier.padding(horizontal = 4.dp),
                fontSize = 11.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            MailCard {
                MenuRow(appText(R.string.mail_contacts), appText(R.string.mail_recent_and_phone_contacts), icon = MailGlyph.Contacts) { vm.go("contacts") }
                HorizontalDivider(
                    Modifier.padding(horizontal = 16.dp),
                    color = MaterialTheme.colorScheme.outlineVariant,
                )
                MenuRow(appText(R.string.mail_accounts_settings), icon = MailGlyph.Settings) { vm.go("settings") }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Reader(vm: MailViewModel, back: () -> Unit) {
    var lastMail by remember { mutableStateOf(vm.selected) }
    val m = vm.selected ?: lastMail ?: return
    SideEffect { if (vm.selected != null) lastMail = vm.selected }
    val readingScroll = rememberSaveable(m.key, saver = ScrollState.Saver) { ScrollState(0) }
    var details by remember(m.key) { mutableStateOf(false) }
    var output by remember(m.key) { mutableStateOf<String?>(null) }
    var outputAccount by remember(m.key) { mutableStateOf<Account?>(null) }
    var outputMail by remember(m.key) { mutableStateOf<MailItem?>(null) }
    var attachmentList by remember(m.key) { mutableStateOf(false) }
    var link by remember(vm.account?.id, m.key) { mutableStateOf<String?>(null) }
    var riskyFile by remember(vm.account?.id, m.key) { mutableStateOf<Attachment?>(null) }
    val risks = remember(m) { MailCare.risks(m) }
    val privateCode = remember(m) { MailCare.hasCode(m) }
    var revealed by remember(vm.account?.id, m.key) { mutableStateOf(false) }
    val masked = privateCode && !revealed
    if (revealed) LaunchedEffect(m.key) { kotlinx.coroutines.delay(30000); revealed = false }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, m.key) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) revealed = false
        }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    val context = androidx.compose.ui.platform.LocalContext.current
    val sender = remember(m.sender) { MailAddresses.sender(m.sender) }
    val files =
        m.attachments.filter {
            it.contentId.isBlank() || !it.type.startsWith("image/", true) || it.local.isBlank()
        }
    if (details)
        MailPeopleDialog(
            vm,
            m,
            onOutput = { mode ->
                outputAccount = vm.account
                outputMail = m
                details = false
                output = mode
            },
        ) {
            details = false
        }
    if (output != null && outputAccount != null && outputMail != null)
        MailOutputSheet(vm, outputAccount!!, outputMail!!, output!!) { output = null }
    if (attachmentList)
        MailBottomSheet(title = appText(R.string.mail_attachments_label, files.size), onDismiss = { attachmentList = false }) {
            Column(Modifier.fillMaxWidth().testTag("attachment-sheet")) {
                LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
                    items(files, key = { it.part }) { file ->
                        Surface(
                            onClick = {
                                attachmentList = false
                                if (risks.isNotEmpty()) riskyFile = file else vm.download(file)
                            },
                            enabled = !vm.busy,
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                        ) {
                            Row(
                                Modifier.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                FileLabel(file.name, file.size, Modifier.weight(1f))
                                MailIcon(
                                    if (file.local.isBlank()) MailGlyph.Download
                                    else MailGlyph.Chevron,
                                    if (file.local.isBlank()) appText(R.string.mail_download) else appText(R.string.mail_open),
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                }
            }
        }
    riskyFile?.let { file ->
        CareConfirm(stringResource(R.string.care_unsafe_confirm), file.name, { riskyFile = null }) {
            riskyFile = null
            if (vm.selected?.key == m.key) vm.download(file)
        }
    }
    link?.let { url ->
        AlertDialog(
            onDismissRequest = { link = null },
            title = { Text(appText(R.string.mail_open_link), fontSize = 18.sp) },
            text = {
                Column(Modifier.heightIn(max = 180.dp).verticalScroll(rememberScrollState())) {
                    val uri = url.toUri()
                    if (!uri.scheme.equals("https", true) || uri.userInfo != null || risks.isNotEmpty())
                        Text(stringResource(R.string.care_unsafe_link), color = MaterialTheme.colorScheme.error)
                    Text(uri.host.orEmpty(), fontWeight = FontWeight.SemiBold)
                    SelectionContainer { Text(url, fontSize = 14.sp, lineHeight = 22.sp) }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        link = null
                        try {
                            context.startActivity(
                                android.content.Intent(
                                    android.content.Intent.ACTION_VIEW,
                                    url.toUri(),
                                )
                            )
                        } catch (_: android.content.ActivityNotFoundException) {
                            vm.showMessage(appText(R.string.mail_no_app_can_open_this_link), true)
                        }
                    }
                ) {
                    Text(appText(R.string.mail_open))
                }
            },
            dismissButton = { TextButton(onClick = { link = null }) { Text(appText(R.string.mail_cancel)) } },
        )
    }
    val reading = remember { ReadingPreferences(context) }
    Column(Modifier.fillMaxSize()) {
        PageHeader(appText(R.string.mail_message_details), back) {
            XiaoyouButton(vm)
            if (androidx.compose.ui.platform.LocalDensity.current.fontScale <= 1.5f)
                IconButton(onClick = { vm.toggleStar(m) }) {
                    MailIcon(
                        MailGlyph.Star,
                        if (m.key in vm.stars) appText(R.string.mail_unstar) else appText(R.string.mail_star),
                        tint =
                            if (m.key in vm.stars) Color(0xFFD58C12)
                            else MaterialTheme.colorScheme.onSurface,
                    )
                }
            IconButton(onClick = { details = true }) {
                MailIcon(MailGlyph.More, appText(R.string.mail_details), tint = MaterialTheme.colorScheme.onSurface)
            }
        }
        Surface(
            Modifier.weight(1f).fillMaxWidth().padding(horizontal = 8.dp),
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(20.dp),
        ) {
            BoxWithConstraints {
                val compactHeader =
                    androidx.compose.ui.platform.LocalDensity.current.fontScale > 1.5f
                val headerHeight = maxHeight * .45f
                Column(Modifier.fillMaxSize()) {
                    Column(
                        Modifier.fillMaxWidth()
                            .heightIn(max = headerHeight)
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp)
                    ) {
                        Row(
                            Modifier.fillMaxWidth()
                                .clickable { details = true }
                                .padding(
                                    top = if (compactHeader) 8.dp else 14.dp,
                                    bottom = if (compactHeader) 6.dp else 10.dp,
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            ContactAvatar(sender.label)
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        sender.label,
                                        Modifier.weight(1f),
                                        fontSize = if (compactHeader) 14.sp else 15.sp,
                                        lineHeight = if (compactHeader) 18.sp else 20.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (!compactHeader)
                                        Text(
                                            date(m.date),
                                            fontSize = 11.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                }
                                Text(
                                    if (compactHeader)
                                        peopleSummary(m, vm.account?.email.orEmpty()) + "  ›"
                                    else sender.email,
                                    Modifier.padding(top = 3.dp),
                                    fontSize = if (compactHeader) 11.sp else 12.sp,
                                    lineHeight = if (compactHeader) 14.sp else 18.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            MailIcon(MailGlyph.Expand, modifier = Modifier.size(18.dp))
                        }
                        if (!compactHeader)
                            Text(
                                peopleSummary(m, vm.account?.email.orEmpty()) + "  ›",
                                Modifier.fillMaxWidth()
                                    .clickable { details = true }
                                    .padding(bottom = 10.dp),
                                fontSize = 12.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Text(
                            if (masked) MailCare.subject(m) else m.subject,
                            Modifier.clickable { details = true }
                                .padding(
                                    top = if (compactHeader) 8.dp else 12.dp,
                                    bottom = if (compactHeader) 6.dp else 8.dp,
                                ),
                            fontSize = if (compactHeader) 16.sp else 20.sp,
                            lineHeight = if (compactHeader) 20.sp else 28.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = if (compactHeader) 1 else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        RiskList(risks)
                        if (privateCode) PrivateCode(remember(m) { MailCare.otp(m) }, revealed) { revealed = true }
                    }
                    if (m.html != null && !masked)
                        HtmlMailBody(
                            vm,
                            m,
                            Modifier.fillMaxWidth().weight(1f),
                            onLink = { link = it },
                        )
                    else
                        Column(
                            Modifier.fillMaxWidth()
                                .weight(1f)
                                .verticalScroll(readingScroll)
                                .padding(horizontal = 16.dp, vertical = 12.dp)
                        ) {
                            val body = remember(m.body, masked) {
                                if (masked) m.body?.let { MailCare.snippet(m, it) } else m.body
                            }
                            val brief = remember(body) { body?.let(MailCare::ownPart) }
                            var history by remember(m.key) { mutableStateOf(false) }
                            SelectionContainer {
                                Text(
                                    (if (history) body else brief) ?: if (vm.busy) appText(R.string.mail_loading_message) else appText(R.string.mail_message_body_unavailable_connect_and_try),
                                    fontSize = reading.bodySize.sp,
                                    lineHeight = (reading.bodySize + 10).sp,
                                )
                            }
                            if (brief != body) TextButton(onClick = { history = !history }) {
                                MailIcon(if (history) MailGlyph.Expand else MailGlyph.Chevron)
                                Text(stringResource(R.string.care_history))
                            }
                            if (!vm.busy && (m.body == null || m.contentVersion == 0 || vm.error))
                                TextButton(onClick = { vm.fetchBody(true) }) {
                                    Text(if (vm.error) appText(R.string.mail_retry_read) else appText(R.string.mail_reload_original))
                                }
                        }
                    if (vm.canRetry && vm.error && m.html != null)
                        TextButton(onClick = vm::retry, enabled = !vm.busy) { Text(appText(R.string.mail_retry_read)) }
                    if (files.isNotEmpty())
                        Surface(
                            onClick = { attachmentList = true },
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                MailIcon(MailGlyph.Attachment, modifier = Modifier.size(18.dp))
                                Text(appText(R.string.mail_attachments_title, files.size), fontSize = 13.sp)
                                Text(
                                    files.first().name,
                                    Modifier.weight(1f),
                                    fontSize = 12.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                MailIcon(MailGlyph.Chevron, modifier = Modifier.size(16.dp))
                            }
                        }
                }
            }
        }
        Surface(
            Modifier.fillMaxWidth().padding(8.dp),
            shape = RoundedCornerShape(28.dp),
            color = MaterialTheme.colorScheme.surface,
        ) {
            val narrow = narrowMailLabels() && com.mailai.mobile.MailLanguage.english
            Row(
                Modifier.padding(5.dp).height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                listOf(
                        Triple(appText(R.string.mail_reply), MailGlyph.Reply, { vm.compose(true) }),
                        Triple(appText(R.string.mail_reply_all), MailGlyph.ReplyAll, { vm.compose(true, replyAll = true) }),
                        Triple(appText(R.string.mail_forward), MailGlyph.Forward, { vm.compose(forward = true) }),
                    )
                    .forEach { (title, glyph, action) ->
                        // Allow Reply all to wrap at its space and keep Forward on one line.
                        val weight = if (narrow && glyph == MailGlyph.Forward) 1.34f else 1f
                        FilledTonalButton(
                            onClick = action,
                            enabled = !vm.busy && m.body != null,
                            shape = RoundedCornerShape(24.dp),
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 10.dp),
                            modifier = Modifier.weight(weight).fillMaxHeight().heightIn(min = 48.dp),
                        ) {
                            if (
                                androidx.compose.ui.platform.LocalDensity.current.fontScale <= 1.1f
                            ) {
                                MailIcon(
                                    glyph,
                                    modifier = Modifier.size(18.dp),
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                                Spacer(Modifier.width(5.dp))
                            }
                            Text(
                                title,
                                fontSize = 13.sp,
                                lineHeight = 18.sp,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            )
                        }
                    }
            }
        }
    }
}

@Composable
private fun Composer(vm: MailViewModel, back: () -> Unit, send: () -> Unit) {
    ComposeEditor(vm, back, send)
}

@Composable
private fun paperFields() =
    TextFieldDefaults.colors(
        focusedContainerColor = Color.Transparent,
        unfocusedContainerColor = Color.Transparent,
        disabledContainerColor = Color.Transparent,
        unfocusedIndicatorColor = Color.Transparent,
        focusedIndicatorColor = Color.Transparent,
        disabledIndicatorColor = Color.Transparent,
    )

@Composable
private fun Drafts(vm: MailViewModel) {
    Column(Modifier.fillMaxSize()) {
        PageHeader(appText(R.string.mail_drafts_activity), { vm.go("boxes") })
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item {
                Text(
                    vm.account?.email.orEmpty(),
                    Modifier.padding(horizontal = 22.dp),
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    appText(R.string.mail_resume_a_draft_or_check_delivery),
                    Modifier.padding(horizontal = 22.dp, vertical = 4.dp),
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (vm.drafts.isEmpty()) item { Empty(appText(R.string.mail_no_drafts), appText(R.string.mail_messages_save_automatically_as_you_type)) }
            items(vm.drafts, key = { it.id }) { d ->
                MailCard(Modifier.padding(horizontal = 22.dp)) {
                    Column(
                        Modifier.fillMaxWidth()
                            .clickable(enabled = !vm.busy) { vm.openDraft(d) }
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Text(
                            d.subject.ifBlank { appText(R.string.mail_no_subject) },
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            d.to.ifBlank { appText(R.string.mail_no_recipients_yet) },
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (d.body.isNotBlank())
                            Text(
                                d.body.replace('\n', ' '),
                                fontSize = 13.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        val protected = d.state == SendState.UNCERTAIN
                        val tone =
                            if (protected) MaterialTheme.colorScheme.error
                            else MaterialTheme.colorScheme.primary
                        Surface(color = tone.copy(alpha = .08f), shape = RoundedCornerShape(6.dp)) {
                            Text(
                                when (d.state) {
                                    SendState.SENT -> appText(R.string.mail_sent_on_this_device)
                                    SendState.UNCERTAIN -> appText(R.string.mail_delivery_unconfirmed_do_not_resend)
                                    SendState.FAILED -> appText(R.string.mail_not_submitted_edit_and_retry)
                                    SendState.CONNECTING,
                                    SendState.TRANSMITTING -> appText(R.string.mail_sending_content_saved)
                                    else -> appText(R.string.mail_draft, date(d.updated))
                                },
                                Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                fontSize = 12.sp,
                                color = tone,
                            )
                        }
                    }
                }
            }
            item {
                Text(
                    appText(R.string.mail_on_this_device_only),
                    Modifier.fillMaxWidth().padding(22.dp),
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun AddAccount(vm: MailViewModel, back: () -> Unit) {
    val editing = vm.editingAccount
    var email by rememberSaveable(editing?.id) { mutableStateOf(editing?.email.orEmpty()) }
    var name by rememberSaveable(editing?.id) { mutableStateOf(editing?.name.orEmpty()) }
    var username by rememberSaveable(editing?.id) { mutableStateOf(editing?.username.orEmpty()) }
    var password by remember(editing?.id) { mutableStateOf("") }
    var imap by rememberSaveable(editing?.id) { mutableStateOf(editing?.imap?.host.orEmpty()) }
    var smtp by rememberSaveable(editing?.id) { mutableStateOf(editing?.smtp?.host.orEmpty()) }
    var ip by
        rememberSaveable(editing?.id) { mutableStateOf((editing?.imap?.port ?: 993).toString()) }
    var sp by
        rememberSaveable(editing?.id) { mutableStateOf((editing?.smtp?.port ?: 465).toString()) }
    var itls by
        rememberSaveable(editing?.id) {
            mutableStateOf(editing?.imap?.security != Security.STARTTLS)
        }
    var stls by
        rememberSaveable(editing?.id) {
            mutableStateOf(editing?.smtp?.security != Security.STARTTLS)
        }
    var validation by remember { mutableStateOf("") }
    var advanced by rememberSaveable(editing?.id) { mutableStateOf(false) }
    var custom by
        rememberSaveable(editing?.id) {
            mutableStateOf(editing != null && AccountSetup.profile(editing.email) == null)
        }
    var visiblePassword by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val profile = AccountSetup.profile(email)
    val hasAddress = email.contains('@') && AccountSetup.domain(email).contains('.')
    val showServers = custom
    val canSubmit = hasAddress && password.isNotBlank() && imap.isNotBlank() && smtp.isNotBlank()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        if (vm.accounts.isNotEmpty()) {
            PageHeader(if (editing == null) appText(R.string.mail_add_account) else appText(R.string.mail_account_settings), back)
        }
        Column(
            Modifier.padding(horizontal = 24.dp).padding(top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Image(
                    painterResource(R.drawable.mailai_brand),
                    contentDescription = null,
                    modifier = Modifier.size(44.dp),
                )
                Text("MailAI", fontSize = 16.sp, fontWeight = FontWeight.Medium)
            }
            Text(
                if (editing == null) appText(R.string.mail_add_your_email_account) else appText(R.string.mail_update_sign_in),
                fontSize = 27.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Text(appText(R.string.mail_start_sending_and_receiving_mail), fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Column(
            Modifier.padding(horizontal = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            AccountField(
                appText(R.string.mail_email_address),
                email,
                { next ->
                    if (AccountSetup.domain(next) != AccountSetup.domain(email)) {
                        val detected = AccountSetup.suggested(next)
                        username = ""
                        imap = detected?.imap.orEmpty()
                        smtp = detected?.smtp.orEmpty()
                        ip = "993"
                        sp = "465"
                        itls = true
                        stls = true
                        custom = false
                        validation = ""
                    }
                    email = next
                },
                !vm.busy && editing == null,
                KeyboardType.Email,
            )
            AccountField(
                title = appText(R.string.mail_password_or_app_password),
                value = password,
                change = {
                    password = it
                    validation = ""
                },
                enabled = !vm.busy,
                password = !visiblePassword,
                trailingIcon = {
                    TextButton(
                        onClick = { visiblePassword = !visiblePassword },
                        enabled = !vm.busy,
                    ) {
                        Text(if (visiblePassword) appText(R.string.mail_hide) else appText(R.string.mail_show), fontSize = 12.sp)
                    }
                },
                keyboard = KeyboardType.Password,
                done = true,
            )
            if (hasAddress && imap.isNotBlank() && smtp.isNotBlank()) {
                Surface(
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .55f),
                    shape = RoundedCornerShape(14.dp),
                ) {
                    Column(
                        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                if (profile != null) profile.label else appText(R.string.mail_mail_servers),
                                modifier = Modifier.weight(1f),
                                fontSize = 12.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            TextButton(onClick = { custom = !custom }, enabled = !vm.busy) {
                                Text(if (custom) appText(R.string.mail_collapse) else appText(R.string.mail_edit), fontSize = 12.sp)
                            }
                        }
                        if (!showServers) {
                            ServerSummary(appText(R.string.mail_incoming), imap)
                            ServerSummary(appText(R.string.mail_outgoing), smtp)
                            if (profile == null && editing == null)
                                Text(
                                    appText(R.string.mail_suggested_for_this_domain_check_before),
                                    fontSize = 11.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                        }
                    }
                }
            }
            AnimatedVisibility(showServers || (hasAddress && (imap.isBlank() || smtp.isBlank()))) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    AccountField(
                        appText(R.string.mail_incoming_server),
                        imap,
                        {
                            imap = it
                            validation = ""
                        },
                        !vm.busy,
                        KeyboardType.Uri,
                    )
                    AccountField(
                        appText(R.string.mail_outgoing_server),
                        smtp,
                        {
                            smtp = it
                            validation = ""
                        },
                        !vm.busy,
                        KeyboardType.Uri,
                        done = true,
                    )
                }
            }
            if (validation.isNotBlank())
                Text(
                    validation,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            Button(
                onClick = {
                    keyboard?.hide()
                    val inPort = ip.toIntOrNull()
                    val outPort = sp.toIntOrNull()
                    if (
                        inPort == null ||
                            outPort == null ||
                            inPort !in 1..65535 ||
                            outPort !in 1..65535
                    ) {
                        validation = appText(R.string.mail_enter_valid_ports_1_65535_in)
                        advanced = true
                    } else {
                        val account =
                            Account(
                                id = editing?.id ?: UUID.randomUUID().toString(),
                                email = email.trim(),
                                name = name.trim(),
                                username = username.trim().ifBlank { email.trim() },
                                imap =
                                    Server(
                                        imap.trim(),
                                        inPort,
                                        if (itls) Security.TLS else Security.STARTTLS,
                                    ),
                                smtp =
                                    Server(
                                        smtp.trim(),
                                        outPort,
                                        if (stls) Security.TLS else Security.STARTTLS,
                                    ),
                            )
                        try {
                            AccountSetup.requireMatchingProvider(account)
                            validation = ""
                            vm.add(account, password)
                        } catch (e: IllegalArgumentException) {
                            validation = e.message.orEmpty()
                            custom = true
                        }
                    }
                },
                enabled = !vm.busy && canSubmit,
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                shape = RoundedCornerShape(14.dp),
                colors =
                    ButtonDefaults.buttonColors(
                        disabledContainerColor =
                            if (vm.busy) MaterialTheme.colorScheme.primary
                            else MaterialTheme.colorScheme.onSurface.copy(alpha = .12f),
                        disabledContentColor =
                            if (vm.busy) MaterialTheme.colorScheme.onPrimary
                            else MaterialTheme.colorScheme.onSurface.copy(alpha = .38f),
                    ),
            ) {
                if (vm.busy) {
                    CircularProgressIndicator(
                        Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.onPrimary,
                    )
                    Spacer(Modifier.width(8.dp))
                }
                Text(
                    if (vm.busy) appText(R.string.mail_connecting) else if (editing == null) appText(R.string.mail_connect) else appText(R.string.mail_save_and_connect),
                    fontSize = 15.sp,
                )
            }
            Text(
                if (!hasAddress) appText(R.string.mail_your_password_is_encrypted_and_stored)
                else if (profile != null && !custom) appText(R.string.mail_enable_imap_smtp_in_webmail_then)
                else appText(R.string.mail_connections_are_encrypted_change_ports_or),
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            TextButton(onClick = { advanced = !advanced }, enabled = !vm.busy) {
                Text(if (advanced) appText(R.string.mail_hide_advanced_settings) else appText(R.string.mail_advanced_settings))
            }
            AnimatedVisibility(advanced) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    AccountField(appText(R.string.mail_sender_name_optional), name, { name = it }, !vm.busy)
                    AccountField(appText(R.string.mail_username_defaults_to_email), username, { username = it }, !vm.busy)
                    AccountField(appText(R.string.mail_imap_port), ip, { ip = it }, !vm.busy, KeyboardType.Number)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = itls,
                            onCheckedChange = {
                                itls = it
                                ip = if (it) "993" else "143"
                            },
                            enabled = !vm.busy,
                        )
                        Text(if (itls) appText(R.string.mail_incoming_tls) else appText(R.string.mail_incoming_starttls), fontSize = 13.sp)
                    }
                    AccountField(appText(R.string.mail_smtp_port), sp, { sp = it }, !vm.busy, KeyboardType.Number)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = stls,
                            onCheckedChange = {
                                stls = it
                                sp = if (it) "465" else "587"
                            },
                            enabled = !vm.busy,
                        )
                        Text(if (stls) appText(R.string.mail_outgoing_tls) else appText(R.string.mail_outgoing_starttls), fontSize = 13.sp)
                    }
                    Text(
                        appText(R.string.mail_imap_smtp_only_accounts_requiring_oauth),
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (editing != null) RemoveMailbox(vm, editing)
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun AccountField(
    title: String,
    value: String,
    change: (String) -> Unit,
    enabled: Boolean,
    keyboard: KeyboardType = KeyboardType.Text,
    password: Boolean = false,
    done: Boolean = false,
    trailingIcon: (@Composable () -> Unit)? = null,
) {
    val focus = LocalFocusManager.current
    val ime = LocalSoftwareKeyboardController.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            title,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedTextField(
            value = value,
            onValueChange = change,
            enabled = enabled,
            singleLine = true,
            textStyle = LocalTextStyle.current.copy(fontSize = 16.sp),
            shape = RoundedCornerShape(14.dp),
            colors =
                OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedContainerColor =
                        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .35f),
                    disabledContainerColor =
                        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = .25f),
                    focusedBorderColor = MaterialTheme.colorScheme.primary.copy(alpha = .65f),
                    unfocusedBorderColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .12f),
                    disabledBorderColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .08f),
                ),
            visualTransformation =
                if (password) PasswordVisualTransformation()
                else androidx.compose.ui.text.input.VisualTransformation.None,
            trailingIcon = trailingIcon,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = keyboard,
                    imeAction = if (done) ImeAction.Done else ImeAction.Next,
                ),
            keyboardActions =
                KeyboardActions(
                    onNext = { focus.moveFocus(FocusDirection.Next) },
                    onDone = { ime?.hide() },
                ),
            modifier =
                Modifier.fillMaxWidth().heightIn(min = 54.dp).semantics {
                    contentDescription = title
                },
        )
    }
}

@Composable
private fun ServerSummary(label: String, host: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(host, fontSize = 13.sp, modifier = Modifier.weight(1f))
    }
}

private fun pageDepth(page: String): Int =
    when (page) {
        "boxes" -> 0
        "inbox",
        "drafts",
        "settings",
        "add" -> 1
        "reader",
        "search" -> 2
        "compose" -> 3
        "assistant-settings" -> 4
        else -> 0
    }

internal fun listDate(value: Long): String {
    if (value == 0L) return ""
    val today =
        Calendar.getInstance()
            .apply {
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            .timeInMillis
    return when {
        value >= today -> SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(value))
        value >= today - 24 * 60 * 60 * 1000L -> appText(R.string.mail_yesterday)
        else -> SimpleDateFormat("MM-dd", Locale.getDefault()).format(Date(value))
    }
}
