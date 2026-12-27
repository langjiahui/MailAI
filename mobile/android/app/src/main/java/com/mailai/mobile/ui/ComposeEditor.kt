package com.mailai.mobile.ui

import com.mailai.mobile.appText
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mailai.mobile.R
import com.mailai.mobile.data.SendState

/** Keeps sending and attachment import on the existing guarded, persistent draft path. */
@Composable
internal fun ComposeEditor(vm: MailViewModel, back: () -> Unit, send: () -> Unit) {
    var lastDraft by remember { mutableStateOf(vm.draft) }
    val draft = vm.draft ?: lastDraft ?: return
    SideEffect { if (vm.draft != null) lastDraft = vm.draft }
    val scroll = rememberSaveable(draft.id, saver = ScrollState.Saver) { ScrollState(0) }
    val subjectFocus = remember { FocusRequester() }
    val bodyFocus = remember { FocusRequester() }
    var bodyFocused by remember { mutableStateOf(false) }
    var subjectFocused by remember { mutableStateOf(false) }
    var showCopies by
        rememberSaveable(draft.id) {
            mutableStateOf(draft.cc.isNotBlank() || draft.bcc.isNotBlank())
        }
    val editable = !vm.busy && draft.state in setOf(SendState.DRAFT, SendState.FAILED)
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) vm.attach(uri)
        }
    val colors = MaterialTheme.colorScheme
    val compact = compactMailWindow()
    val stackedLabels = narrowMailLabels()
    val imeVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val shortKeyboard = imeVisible && mailWindowHeight() < 480.dp
    val shortEditing = shortKeyboard && bodyFocused
    val paper = colors.surface
    val wash = colors.background
    Column(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(wash, paper)))) {
        if (!shortEditing)
            Row(
                Modifier.fillMaxWidth()
                    .padding(start = 4.dp, end = 16.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = back,
                    enabled = !vm.busy,
                    modifier = Modifier.testTag("compose-back"),
                ) {
                    ComposeIcon(R.drawable.ic_compose_back, appText(R.string.mail_back))
                }
                Text(
                    appText(if (compact) R.string.mail_short_compose else R.string.mail_compose),
                    Modifier.weight(1f).testTag("compose-title"),
                    fontSize = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
                if (shortKeyboard) {
                    IconButton(
                        onClick = { picker.launch(arrayOf("image/*")) },
                        enabled = editable,
                        modifier = Modifier.size(48.dp).testTag("compose-photo"),
                    ) {
                        ComposeIcon(R.drawable.ic_compose_photo, appText(R.string.mail_add_image))
                    }
                    IconButton(
                        onClick = { picker.launch(arrayOf("*/*")) },
                        enabled = editable,
                        modifier = Modifier.size(48.dp).testTag("compose-attachment"),
                    ) {
                        ComposeIcon(R.drawable.ic_compose_attach, appText(R.string.mail_add_attachment_25_mb_total))
                    }
                } else if (!compact)
                    IconButton(onClick = { picker.launch(arrayOf("*/*")) }, enabled = editable) {
                        ComposeIcon(R.drawable.ic_compose_attach, appText(R.string.mail_attach_file))
                    }
                Button(
                    onClick = send,
                    enabled = editable,
                    shape = RoundedCornerShape(50),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    modifier = Modifier.heightIn(min = 48.dp).testTag("compose-send"),
                ) {
                    ComposeIcon(R.drawable.ic_compose_send, null, Modifier.size(19.dp))
                    Spacer(Modifier.width(7.dp))
                    Text(appText(R.string.mail_send), fontSize = 14.sp, lineHeight = 20.sp, maxLines = 1, softWrap = false)
                }
            }
        BoxWithConstraints(Modifier.weight(1f)) {
            // The editor has its own text scroll; the page can still reveal all header fields on
            // IME.
            val editorHeight =
                if (shortKeyboard) (maxHeight - 52.dp).coerceIn(48.dp, 240.dp)
                else
                    (maxHeight * .56f).coerceIn(
                        minOf(112.dp, (maxHeight - 56.dp).coerceAtLeast(64.dp)),
                        640.dp,
                    )
            Column(
                Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(if (stackedLabels) 6.dp else 12.dp),
            ) {
                Text(
                    appText(R.string.mail_composer_from, vm.account?.email.orEmpty()),
                    Modifier.fillMaxWidth().padding(top = 4.dp),
                    fontSize = 12.sp,
                    lineHeight = if (stackedLabels) 16.sp else LocalTextStyle.current.lineHeight,
                    color = colors.onSurfaceVariant,
                    maxLines = if (stackedLabels) Int.MAX_VALUE else 1,
                    overflow = TextOverflow.Ellipsis,
                )
                DeliveryInfo(vm, draft)
                RecipientEditor(vm, draft, editable) { subjectFocus.requestFocus() }
                TextButton(
                    onClick = { showCopies = !showCopies },
                    modifier = Modifier.heightIn(min = 44.dp),
                ) {
                    Text(
                        if (showCopies) appText(R.string.mail_hide_cc_bcc)
                        else if (draft.cc.isNotBlank() || draft.bcc.isNotBlank()) appText(R.string.mail_cc_bcc_added)
                        else appText(R.string.mail_cc_bcc),
                        fontSize = 12.sp,
                    )
                }
                androidx.compose.animation.AnimatedVisibility(showCopies) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        RecipientEditor(vm, draft, editable, "cc") { subjectFocus.requestFocus() }
                        RecipientEditor(vm, draft, editable, "bcc") { subjectFocus.requestFocus() }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (!stackedLabels)
                        Text(appText(R.string.mail_subject), Modifier.width(composerLabelWidth()), fontSize = 15.sp)
                    TextField(
                        value = draft.subject,
                        label = if (stackedLabels) ({ Text(appText(R.string.mail_subject)) }) else null,
                        onValueChange = { value ->
                            vm.draft
                                ?.takeIf { it.id == draft.id }
                                ?.let { vm.update(it.copy(subject = value)) }
                        },
                        placeholder = { Text(appText(R.string.mail_enter_subject), fontSize = 15.sp) },
                        readOnly = !editable,
                        // Let long subjects wrap for review. Editing keeps a single-line header.
                        singleLine = !stackedLabels || subjectFocused,
                        maxLines = if (stackedLabels && !subjectFocused) 3 else 1,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = { bodyFocus.requestFocus() }),
                        modifier =
                            Modifier.weight(1f)
                                .focusRequester(subjectFocus)
                                .onFocusChanged { subjectFocused = it.isFocused }
                                .testTag("compose-subject")
                                .semantics { contentDescription = appText(R.string.mail_subject) },
                        colors = composePaperColors(),
                        textStyle = LocalTextStyle.current.copy(fontSize = 16.sp),
                    )
                }
                if (draft.attachments.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        draft.attachments.forEach { attachment ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = colors.surfaceVariant,
                            ) {
                                Row(
                                    Modifier.fillMaxWidth().padding(start = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    FileLabel(attachment.name, attachment.size, Modifier.weight(1f))
                                    TextButton(
                                        onClick = {
                                            vm.update(
                                                draft.copy(
                                                    attachments = draft.attachments - attachment
                                                )
                                            )
                                        },
                                        enabled = editable,
                                    ) {
                                        Text(appText(R.string.mail_remove), fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
                Surface(shape = RoundedCornerShape(18.dp), color = paper) {
                    RichComposeBody(
                        draft,
                        editable,
                        editorHeight,
                        bodyFocus,
                        { bodyFocused = it },
                        { edited ->
                            vm.draft
                                ?.takeIf { it.id == draft.id }
                                ?.let {
                                    vm.update(it.copy(body = edited.body, styles = edited.styles))
                                }
                        },
                        notice = { vm.showMessage(it) },
                        polish = { start, end -> vm.openAssistant(start, end) },
                        undoAssistant = if (vm.canUndoAssistant) ({ vm.undoAssistant() }) else null,
                        leadingControls =
                            if (shortEditing)
                                ({
                                    IconButton(
                                        onClick = back,
                                        enabled = !vm.busy,
                                        modifier = Modifier.size(48.dp).testTag("compose-back"),
                                    ) {
                                        ComposeIcon(R.drawable.ic_compose_back, appText(R.string.mail_back))
                                    }
                                    IconButton(
                                        onClick = { picker.launch(arrayOf("image/*")) },
                                        enabled = editable,
                                        modifier = Modifier.size(48.dp).testTag("compose-photo"),
                                    ) {
                                        ComposeIcon(R.drawable.ic_compose_photo, appText(R.string.mail_add_image))
                                    }
                                    IconButton(
                                        onClick = { picker.launch(arrayOf("*/*")) },
                                        enabled = editable,
                                        modifier =
                                            Modifier.size(48.dp).testTag("compose-attachment"),
                                    ) {
                                        ComposeIcon(R.drawable.ic_compose_attach, appText(R.string.mail_add_attachment_25_mb_total))
                                    }
                                })
                            else null,
                        trailingControls =
                            if (shortEditing)
                                ({
                                    Button(
                                        onClick = send,
                                        enabled = editable,
                                        shape = RoundedCornerShape(50),
                                        contentPadding = PaddingValues(horizontal = 12.dp),
                                        modifier =
                                            Modifier.heightIn(min = 48.dp).testTag("compose-send"),
                                    ) {
                                        Text(appText(R.string.mail_send), fontSize = 14.sp, maxLines = 1, softWrap = false)
                                    }
                                })
                            else null,
                    )
                }
                Spacer(Modifier.height(2.dp))
            }
        }
        // Persistent save failures remain actionable; success stays quiet and compact.
        val saveFailed = vm.canRetrySave || draft.state == SendState.UNCERTAIN
        if (!imeVisible || saveFailed)
            Row(
                Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    vm.saveStatus,
                    Modifier.weight(1f).padding(vertical = 6.dp).semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    fontSize = 11.sp,
                    lineHeight = 15.sp,
                    color = if (saveFailed) colors.error else colors.onSurfaceVariant,
                    maxLines = if (saveFailed) 3 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (vm.canRetrySave) {
                    TextButton(onClick = vm::retrySave, enabled = !vm.busy) { Text(appText(R.string.mail_retry_save)) }
                }
            }
        if (!shortKeyboard)
            Row(
                Modifier.fillMaxWidth()
                    .background(paper)
                    .padding(horizontal = 12.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (compact && imeVisible) {
                    IconButton(
                        onClick = { picker.launch(arrayOf("image/*")) },
                        enabled = editable,
                        modifier =
                            Modifier.weight(1f).heightIn(min = 48.dp).testTag("compose-photo"),
                    ) {
                        ComposeIcon(R.drawable.ic_compose_photo, appText(R.string.mail_add_image))
                    }
                    IconButton(
                        onClick = { picker.launch(arrayOf("*/*")) },
                        enabled = editable,
                        modifier =
                            Modifier.weight(1f).heightIn(min = 48.dp).testTag("compose-attachment"),
                    ) {
                        ComposeIcon(R.drawable.ic_compose_attach, appText(R.string.mail_add_attachment_25_mb_total))
                    }
                } else {
                    TextButton(
                        onClick = { picker.launch(arrayOf("image/*")) },
                        enabled = editable,
                        modifier =
                            (if (compact) Modifier.weight(1f) else Modifier)
                                .heightIn(min = 48.dp)
                                .testTag("compose-photo"),
                    ) {
                        ComposeIcon(R.drawable.ic_compose_photo, null, Modifier.size(21.dp))
                        Spacer(Modifier.width(7.dp))
                        Text(
                            appText(R.string.mail_image),
                            fontSize = 13.sp,
                            lineHeight = 18.sp,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                    TextButton(
                        onClick = { picker.launch(arrayOf("*/*")) },
                        enabled = editable,
                        modifier =
                            (if (compact) Modifier.weight(1f) else Modifier)
                                .heightIn(min = 48.dp)
                                .testTag("compose-attachment")
                                .semantics { contentDescription = appText(R.string.mail_files_25_mb_total) },
                    ) {
                        ComposeIcon(R.drawable.ic_compose_attach, null, Modifier.size(21.dp))
                        Spacer(Modifier.width(7.dp))
                        Text(
                            appText(R.string.mail_short_files),
                            fontSize = 13.sp,
                            lineHeight = 18.sp,
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }
                if (!compact)
                    Text(
                        appText(R.string.mail_25_mb_total),
                        Modifier.weight(1f).padding(end = 4.dp),
                        fontSize = 11.sp,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.End,
                    )
            }
    }
}

@Composable
internal fun ComposeIcon(
    resource: Int,
    description: String?,
    modifier: Modifier = Modifier,
) {
    Icon(painterResource(resource), contentDescription = description, modifier = modifier.size(24.dp))
}

@Composable
private fun composePaperColors() =
    TextFieldDefaults.colors(
        focusedContainerColor = Color.Transparent,
        unfocusedContainerColor = Color.Transparent,
        disabledContainerColor = Color.Transparent,
        focusedIndicatorColor = Color.Transparent,
        unfocusedIndicatorColor = Color.Transparent,
        disabledIndicatorColor = Color.Transparent,
    )

/** Soft fills separate editable areas without drawing a grid around the content. */
@Composable internal fun composerFieldColor() = MaterialTheme.colorScheme.surfaceVariant

@Composable internal fun composerLabelWidth() = maxOf(60f, 56f * LocalDensity.current.fontScale).dp
