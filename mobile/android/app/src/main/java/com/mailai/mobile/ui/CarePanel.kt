package com.mailai.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mailai.mobile.R
import com.mailai.mobile.care.*
import com.mailai.mobile.data.AccountMail
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.MailAddresses
import java.text.DateFormat
import java.util.Date

internal fun careTime(at: Long): String =
    DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(at))

@Composable
internal fun CareTodayRow(count: Int, enabled: Boolean, open: () -> Unit) {
    Surface(
        onClick = open,
        enabled = enabled,
        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = .56f),
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("care-today"),
    ) {
        Row(
            Modifier.heightIn(min = 50.dp).padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            MailIcon(MailGlyph.Bell, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(19.dp))
            Text(stringResource(R.string.care_today, count), Modifier.weight(1f), fontSize = 14.sp,
                fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onPrimaryContainer)
            MailIcon(MailGlyph.Chevron, modifier = Modifier.size(18.dp))
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CareActions(vm: MailViewModel, reading: Boolean) {
    if (!reading) {
        MenuRow(stringResource(R.string.care_board), icon = MailGlyph.Bell) { vm.openCare(CareMode.BOARD) }
        MenuRow(stringResource(R.string.care_lookup), icon = MailGlyph.Search) { vm.openCare(CareMode.LOOKUP) }
        return
    }
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        CareLink(R.string.care_verify, MailGlyph.Search, "care-verify") { vm.openCare(CareMode.LOOKUP) }
        CareLink(R.string.care_add, MailGlyph.Bell, "care-add") { vm.openCare(CareMode.REMINDER) }
        CareLink(R.string.care_collect, MailGlyph.Folder, "care-track") { vm.openCare(CareMode.COLLECTION) }
    }
}

@Composable
internal fun CareLink(res: Int, glyph: MailGlyph? = null, tag: String? = null, enabled: Boolean = true, action: () -> Unit) {
    TextButton(
        onClick = action,
        enabled = enabled,
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
        modifier = Modifier.heightIn(min = 48.dp).then(if (tag != null) Modifier.testTag(tag) else Modifier),
    ) {
        if (glyph != null) {
            MailIcon(glyph, modifier = Modifier.size(17.dp), tint = LocalContentColor.current)
            Spacer(Modifier.width(6.dp))
        }
        Text(stringResource(res), style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
internal fun CareDetail(text: String, lines: Int = Int.MAX_VALUE) {
    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall, maxLines = lines, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun CareTitle(label: String) {
    Text(label, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
}

@Composable
internal fun PreviewSource(vm: MailViewModel, row: AccountMail, dismiss: () -> Unit) {
    val mail = row.mail
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(MailCare.subject(mail), maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(Modifier.fillMaxWidth().heightIn(max = 385.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                CareDetail(row.account.email + " · " + boxName(mail.folder))
                CareDetail(MailAddresses.display(mail.sender) + "\n" + careTime(mail.date))
                RiskList(remember(mail) { MailCare.risks(mail) })
                SelectionContainer {
                    Text(mail.body?.let { MailCare.snippet(mail, it.take(30000)) }
                        ?: stringResource(R.string.care_body_missing), modifier = Modifier.testTag("care-original-body"))
                }
                if ((mail.body?.length ?: 0) > 30000) CareDetail(stringResource(R.string.care_truncated))
                mail.attachments.filter { it.contentId.isBlank() }.forEach { CareDetail(it.name) }
            }
        },
        confirmButton = {
            CareLink(R.string.care_read_more, enabled = !vm.care.working) {
                dismiss()
                vm.care.close()
                if (row.account == vm.account && mail.folder == vm.folder && mail.body == null) {
                    vm.read(mail)
                } else vm.openNotification(row.account.id, false, mail.key, messageFolder = mail.folder)
            }
        },
        dismissButton = { CareLink(R.string.care_back, action = dismiss) },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CarePanel(vm: MailViewModel) {
    val desk = vm.care
    val mode = desk.mode ?: return
    val account = desk.owner ?: return
    if (account != vm.account) {
        LaunchedEffect(account) { desk.close() }
        return
    }
    val compact = compactMailWindow()
    val title = if (compact) when (mode) {
        CareMode.BOARD -> R.string.care_short_today
        CareMode.ALL -> R.string.care_short_inbox
        CareMode.REMINDER -> R.string.care_short_remind
        CareMode.COLLECTION -> R.string.care_short_collect
        CareMode.LOOKUP -> R.string.care_short_lookup
    } else when (mode) {
        CareMode.BOARD -> R.string.care_board
        CareMode.ALL -> R.string.care_inbox
        CareMode.REMINDER -> R.string.care_add
        CareMode.COLLECTION -> R.string.care_collect
        CareMode.LOOKUP -> if (desk.source != null) R.string.care_verify else R.string.care_lookup
    }
    key(account.id, mode, desk.source?.key) {
        var shown by remember { mutableStateOf<AccountMail?>(null) }
        MailBottomSheet(
            title = stringResource(title),
            onDismiss = { desk.close() },
            closeLabel = stringResource(R.string.care_closed),
            leading = {
                if (!compact) MailIcon(if (mode == CareMode.LOOKUP) MailGlyph.Search else if (mode == CareMode.ALL)
                    MailGlyph.Inbox else MailGlyph.Bell, tint = MaterialTheme.colorScheme.primary)
            },
        ) {
            if (desk.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (desk.feedback.isNotBlank() || desk.working) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        desk.feedback,
                        Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }.testTag("care-status"),
                        style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary,
                    )
                    if (desk.canStop && desk.feedback.isNotBlank()) CareLink(R.string.care_stop) { desk.stop() }
                }
            }
            if (!desk.loading && desk.day.account == account.id) {
                when (mode) {
                    CareMode.BOARD -> CareBoard(vm) { shown = it }
                    CareMode.LOOKUP, CareMode.ALL -> EvidencePanel(vm) { shown = it }
                    CareMode.REMINDER, CareMode.COLLECTION -> {
                        val mail = desk.source ?: return@MailBottomSheet
                        val kind = if (mode == CareMode.COLLECTION) CareKind.COLLECTION else CareKind.REMINDER
                        val task = desk.day.active.firstOrNull { it.kind == kind && it.source == mail.key }
                        CareEditor(desk, mail, task, kind, close = { desk.close() }) {
                            val receipt = desk.feedback
                            desk.close()
                            vm.showMessage(receipt)
                        }
                    }
                }
            } else if (!desk.loading) CareLink(R.string.care_check) { desk.refresh() }
        }
        shown?.let { PreviewSource(vm, it) { shown = null } }
    }
}

@Composable
internal fun SourceHeading(m: MailItem, modifier: Modifier = Modifier, prefix: String = "") {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(prefix + MailCare.subject(m).ifBlank { "—" },
            maxLines = 2, fontWeight = FontWeight.Medium, overflow = TextOverflow.Ellipsis)
        CareDetail(MailAddresses.sender(m.sender).label + " · " + careTime(m.date), 2)
    }
}
