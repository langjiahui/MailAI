package com.mailai.mobile.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.mailai.mobile.R
import com.mailai.mobile.care.MailCare
import com.mailai.mobile.care.Risk
import com.mailai.mobile.data.Account
import com.mailai.mobile.data.Draft
import com.mailai.mobile.data.SendState
import com.mailai.mobile.mail.MailAddresses

@Composable
internal fun RiskList(risks: Set<Risk>) {
    if (risks.isEmpty()) return
    Column(Modifier.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        risks.forEach { risk ->
            val label = when (risk) {
                Risk.REPLY -> R.string.care_reply_to
                Risk.IDENTITY -> R.string.care_identity
                Risk.FILE -> R.string.care_unsafe
                Risk.EXTERNAL -> R.string.care_external
                Risk.GROUP -> R.string.care_group
                Risk.MISSING -> R.string.care_attachment
                Risk.SENSITIVE -> R.string.care_sensitive
                Risk.DATE -> R.string.care_date
            }
            val severe = risk in setOf(Risk.REPLY, Risk.IDENTITY, Risk.FILE, Risk.MISSING, Risk.SENSITIVE)
            val color = if (severe) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                MailIcon(if (severe) MailGlyph.Shield else MailGlyph.Info, modifier = Modifier.size(17.dp), tint = color)
                Text(stringResource(label), color = color, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
internal fun PrivateCode(code: String?, revealed: Boolean, reveal: () -> Unit) {
    val context = LocalContext.current
    var copied by remember(code) { mutableStateOf(false) }
    TextButton(onClick = {
        if (!revealed || code == null) reveal()
        else {
            val clip = ClipData.newPlainText("MailAI", code)
            clip.description.extras = PersistableBundle().apply {
                putBoolean("android.content.extra.IS_SENSITIVE", true)
            }
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            copied = true
        }
    }) {
        Text(stringResource(when {
            copied -> R.string.care_copied
            revealed && code != null -> R.string.care_copy
            else -> R.string.care_show
        }))
    }
}

@Composable
internal fun CareConfirm(title: String, detail: String, dismiss: () -> Unit, yes: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(title) },
        text = { Text(detail, Modifier.heightIn(max = 300.dp).verticalScroll(rememberScrollState())) },
        confirmButton = { TextButton(onClick = yes) { Text(stringResource(R.string.care_confirm)) } },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.care_cancel)) } },
    )
}

@Composable
internal fun RemoveMailbox(vm: MailViewModel, account: Account) {
    var confirm by remember(account) { mutableStateOf(false) }
    val label = stringResource(R.string.care_remove_account)
    TextButton(enabled = !vm.busy, onClick = { confirm = true }) {
        Text(label, color = MaterialTheme.colorScheme.error)
    }
    if (confirm) CareConfirm(label, stringResource(R.string.care_remove_confirm, account.email),
        dismiss = { confirm = false }) {
        confirm = false
        vm.removeAccount(account)
    }
}

@Composable
internal fun DeliveryInfo(vm: MailViewModel, draft: Draft) {
    val account = vm.account ?: return
    if (draft.state == SendState.SENT) {
        if (draft.sentCopyStored) Text(stringResource(R.string.care_append_success))
        else TextButton(onClick = vm::saveCopy, enabled = !vm.busy) { Text(stringResource(R.string.care_append)) }
        return
    }
    if (draft.accepted.isNotEmpty()) Text(stringResource(R.string.care_accepted, draft.accepted.joinToString()))
    if (draft.unknown.isNotEmpty()) Text(stringResource(R.string.care_unknown, draft.unknown.joinToString()))
    if (draft.rejected.isEmpty()) return
    Text(stringResource(R.string.care_rejected, draft.rejected.joinToString()), color = MaterialTheme.colorScheme.error)
    if (draft.state != SendState.UNCERTAIN) return
    var confirm by remember(draft.id) { mutableStateOf(false) }
    val label = stringResource(R.string.care_recompose)
    TextButton(onClick = { confirm = true }, enabled = !vm.busy) { Text(label) }
    if (confirm) CareConfirm(label, stringResource(R.string.care_recompose_confirm), { confirm = false }) {
        // Keep hidden recipients hidden. Redrafting must never re-add accepted or unknown recipients.
        fun rejectedOnly(raw: String) = MailAddresses.parse(raw)
            .filter { addr -> draft.rejected.any { it.equals(addr.email, true) } &&
                (draft.accepted + draft.unknown).none { it.equals(addr.email, true) } }
            .joinToString { it.address() }
        confirm = false
        if (vm.draft == draft) vm.reviewDraft(account, Draft(
            to = rejectedOnly(draft.to), cc = rejectedOnly(draft.cc), bcc = rejectedOnly(draft.bcc),
            subject = draft.subject, body = draft.body, styles = draft.styles,
            attachments = draft.attachments, replyId = draft.replyId,
        ))
    }
}
