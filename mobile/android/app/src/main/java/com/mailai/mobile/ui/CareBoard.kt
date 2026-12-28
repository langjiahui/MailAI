@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package com.mailai.mobile.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mailai.mobile.R
import com.mailai.mobile.care.*
import com.mailai.mobile.data.AccountMail
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.MailAddresses
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private data class EditCare(val mail: MailItem?, val task: CareTask?, val kind: CareKind)

@Composable
internal fun CareBoard(vm: MailViewModel, preview: (AccountMail) -> Unit) {
    val desk = vm.care
    val a = desk.owner ?: return
    val day = desk.day
    val ready = !desk.working
    var edit by remember { mutableStateOf<EditCare?>(null) }
    var remove by remember { mutableStateOf<CareTask?>(null) }
    var history by remember { mutableStateOf(false) }
    val archived = remember(day) { day.tasks.filter { it.done || it.kind == CareKind.IGNORED } }
    val saved = remember(day) { day.tasks.filter { it.kind == CareKind.NOTE } }
    val overlapping = remember(day) {
        day.suggestions.filter { it.meeting }.groupingBy { it.due }.eachCount().filterValues { it > 1 }.keys
    }
    val index by produceState<Map<String, AccountMail>>(emptyMap(), desk.rows) {
        val rows = desk.rows
        value = withContext(Dispatchers.Default) { rows.associateBy { it.mail.key } }
    }
    val count = pluralStringResource(
        R.plurals.care_summary, day.active.size, day.suggestions.size, day.active.size, day.waiting.size
    )
    val heading = stringResource(R.string.care_brief)
    val requests = stringResource(R.string.care_requests)
    val mine = stringResource(R.string.care_mine)
    val waiting = stringResource(R.string.care_waiting)
    val brief = remember(day, heading, count) {
        buildString {
            appendLine(heading + " · " + careTime(day.now))
            appendLine(count)
            if (day.active.isNotEmpty()) appendLine("\n" + mine)
            day.active.take(20).forEach { appendLine("• " + careTime(it.dueAt) + "  " + MailCare.masked(it.title)) }
            if (day.suggestions.isNotEmpty()) appendLine("\n" + requests)
            day.suggestions.take(20).forEach {
                appendLine("• " + MailCare.subject(it.mail) + "  " + careTime(it.mail.date))
                appendLine("  " + MailCare.masked(it.quote))
            }
            if (day.waiting.isNotEmpty()) appendLine("\n" + waiting)
            day.waiting.take(20).forEach { appendLine("• " + MailCare.masked(it.subject) + "  " + careTime(it.updated)) }
        }.trim()
    }
    LazyColumn(
        modifier = Modifier.fillMaxWidth().testTag("care-board"),
        contentPadding = PaddingValues(start = 22.dp, end = 22.dp, top = 8.dp, bottom = 26.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                CareDetail(a.email + " · " + stringResource(R.string.care_viewed, careTime(day.now)))
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PocketBird(48.dp, assistant = true)
                    CareTitle(heading)
                }
                Text(count, color = MaterialTheme.colorScheme.primary)
                CareDetail(pluralStringResource(R.plurals.care_scope, desk.rows.size, desk.rows.size))
                FlowRow {
                    CareLink(R.string.care_check, enabled = ready) { desk.refresh() }
                    ShareWorkSummary(brief)
                    CareLink(R.string.care_lookup, MailGlyph.Search, "board-lookup", ready) { vm.openCare(CareMode.LOOKUP) }
                }
                if (day.active.isEmpty() && day.waiting.isEmpty() && day.suggestions.isEmpty())
                    CareDetail(stringResource(R.string.care_empty))
            }
        }
        if (day.active.isNotEmpty()) item { CareTitle(mine) }
        items(day.active, key = { "active:" + it.id }) { task ->
            val row = index[task.source]
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(task.title, fontWeight = FontWeight.Medium)
                CareDetail(stringResource(R.string.care_trigger) + " · " + careTime(task.dueAt))
                if (task.messageId in day.replied) CareDetail(stringResource(R.string.care_responded))
                if (task.kind == CareKind.COLLECTION) CollectionProgress(desk, task, preview)
                FlowRow {
                    if (row != null) CareLink(R.string.care_source) { preview(row) }
                    CareLink(R.string.care_done, tag = "care-done", enabled = ready) { desk.change(task, task.copy(done = true)) }
                    CareLink(R.string.care_later, enabled = ready) {
                        desk.change(task, task.copy(dueAt = maxOf(System.currentTimeMillis(), task.dueAt) + 3_600_000))
                    }
                    CareLink(R.string.care_edit, enabled = ready) { edit = EditCare(row?.mail, task, task.kind) }
                    CareLink(R.string.care_remove, enabled = ready) { remove = task }
                }
            }
        }
        if (day.suggestions.isNotEmpty()) item {
            Column {
                CareTitle(requests)
                CareDetail(stringResource(R.string.care_tip))
            }
        }
        items(day.suggestions, key = { "suggestion:" + it.mail.key }) { suggestion ->
            val m = suggestion.mail
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SourceHeading(m)
                if (suggestion.quote.isNotBlank() && suggestion.quote != m.subject)
                    Text(suggestion.quote, style = MaterialTheme.typography.bodyMedium)
                suggestion.due?.let { due ->
                    val time = if (suggestion.meeting) stringResource(R.string.care_meeting) + " · " else ""
                    Text(time + careTime(due) + " · " + java.util.TimeZone.getDefault().id,
                        color = MaterialTheme.colorScheme.primary)
                    if (suggestion.meeting && due in overlapping) CareDetail(stringResource(R.string.care_conflict))
                }
                FlowRow {
                    CareLink(R.string.care_source, tag = "care-source") { preview(AccountMail(a, m)) }
                    CareLink(R.string.care_add, MailGlyph.Bell, "care-suggest", ready) {
                        edit = EditCare(m, null, CareKind.REMINDER)
                    }
                    if (suggestion.meeting && suggestion.due != null) AddToCalendar(m, suggestion.due)
                    CareLink(R.string.care_ignore, enabled = ready) {
                        desk.change(null, CareTask(m.key, m.folder, m.subject, kind = CareKind.IGNORED))
                    }
                }
            }
        }
        if (day.waiting.isNotEmpty()) item {
            Column {
                CareTitle(waiting)
                CareDetail(stringResource(R.string.care_waiting_scope))
            }
        }
        items(day.reviews, key = { "sent:" + it.sent.id }) { local ->
            val sent = local.sent
            val checked = desk.checked?.takeIf { it.sent == sent }
            val review = checked ?: local
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(MailCare.masked(sent.subject), fontWeight = FontWeight.Medium)
                CareDetail(sent.to + " · " + careTime(sent.updated))
                if (review.partial) CareDetail(stringResource(R.string.care_partial, review.matched, review.missing.size))
                else if (review.human.isNotEmpty()) CareDetail(stringResource(R.string.care_reply_found))
                else if (review.automatic) CareDetail(stringResource(R.string.care_auto))
                FlowRow {
                    review.human.take(4).forEachIndexed { n, m ->
                        TextButton(onClick = { preview(index[m.key] ?: AccountMail(a, m)) }) {
                            Text(stringResource(R.string.care_source) + " " + (n + 1))
                        }
                    }
                    CareLink(R.string.care_server, enabled = ready) { desk.checkReplies(sent, false) }
                    if (review.human.isEmpty() && !review.automatic && sent.bcc.isBlank() &&
                        MailAddresses.parse(sent.to + "," + sent.cc).size == 1) {
                        CareLink(R.string.care_nudge, enabled = ready) { desk.checkReplies(sent, true) }
                    }
                    CareLink(R.string.care_ignore, enabled = ready) {
                        desk.change(null, CareTask(sent.id, "", sent.subject, kind = CareKind.IGNORED))
                    }
                }
            }
        }
        if (saved.isNotEmpty()) item { CareTitle(stringResource(R.string.care_notes)) }
        items(saved, key = { "note:" + it.id }) { task ->
            Column {
                CareDetail(careTime(task.since))
                SelectionContainer { Text(task.title) }
                FlowRow {
                    index[task.source]?.let { row -> CareLink(R.string.care_source) { preview(row) } }
                    ShareWorkSummary(task.title)
                    CareLink(R.string.care_remove, enabled = ready) { remove = task }
                }
            }
        }
        if (archived.isNotEmpty()) item { CareLink(R.string.care_archived, tag = "care-archived") { history = !history } }
        if (history) items(archived, key = { "archived:" + it.id }) { task ->
            Column {
                Text(MailCare.masked(task.title))
                FlowRow {
                    CareLink(R.string.care_undo, tag = "care-restore", enabled = ready) {
                        if (task.kind == CareKind.IGNORED) desk.change(task, null)
                        else edit = EditCare(index[task.source]?.mail, task, task.kind)
                    }
                    CareLink(R.string.care_remove, enabled = ready) { remove = task }
                }
            }
        }
    }
    edit?.let { e ->
        AlertDialog(
            onDismissRequest = { if (ready) edit = null },
            text = { CareEditor(desk, e.mail, e.task, e.kind, { edit = null }) { edit = null } },
            confirmButton = {},
        )
    }
    remove?.let { task ->
        AlertDialog(
            onDismissRequest = { remove = null },
            text = { Text(stringResource(R.string.care_remove_task)) },
            confirmButton = { CareLink(R.string.care_remove, enabled = ready) { desk.change(task, null) { remove = null } } },
            dismissButton = { CareLink(R.string.care_cancel) { remove = null } },
        )
    }
    desk.draftProposal?.let { value ->
        AlertDialog(
            onDismissRequest = { desk.draftProposal = null },
            title = { Text(value.subject, maxLines = 2) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    CareDetail(a.email + " → " + value.to)
                    Text(value.body)
                    CareDetail(desk.feedback)
                }
            },
            confirmButton = { CareLink(R.string.care_compose, enabled = !vm.busy) { vm.reviewDraft(a, value) } },
            dismissButton = { CareLink(R.string.care_cancel) { desk.draftProposal = null } },
        )
    }
}

@Composable
private fun CollectionProgress(desk: CareDesk, task: CareTask, preview: (AccountMail) -> Unit) {
    val a = desk.owner ?: return
    val submissions by produceState<List<Submission>?>(null, desk.rows, task) {
        val rows = desk.rows
        value = withContext(Dispatchers.Default) { MailCare.progress(task, rows.map { it.mail }) }
    }
    CareDetail(stringResource(R.string.care_deadline) + " · " + careTime(task.deadline))
    CareDetail(stringResource(R.string.care_collect_help))
    val entries = submissions
    if (entries == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    var showAll by remember { mutableStateOf(false) }
    val report = buildString {
        appendLine(task.title + " · " + careTime(task.deadline))
        entries.forEach { entry ->
            val status = if (entry.missing.isEmpty()) stringResource(R.string.care_matched)
                else stringResource(R.string.care_missing, entry.missing.joinToString())
            appendLine(entry.person + "  " + status)
        }
    }
    entries.take(if (showAll) entries.size else 3).forEach { entry ->
        Column(Modifier.padding(top = 8.dp)) {
            Text(entry.person, style = MaterialTheme.typography.labelLarge)
            CareDetail(if (entry.missing.isEmpty()) stringResource(R.string.care_matched)
                else stringResource(R.string.care_missing, entry.missing.joinToString()))
            FlowRow {
                entry.evidence.take(6).forEachIndexed { n, mail ->
                    TextButton(onClick = { preview(AccountMail(a, mail)) }) {
                        Text(stringResource(R.string.care_source) + " " + (n + 1))
                    }
                }
                if (entry.missing.isNotEmpty()) CareLink(R.string.care_nudge, enabled = !desk.working) { desk.nudge(task, entry) }
            }
        }
    }
    FlowRow {
        if (entries.size > 3) CareLink(if (showAll) R.string.care_back else R.string.care_more) { showAll = !showAll }
        ShareWorkSummary(report)
    }
}
