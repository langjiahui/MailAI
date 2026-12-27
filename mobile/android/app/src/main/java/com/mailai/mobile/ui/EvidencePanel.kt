@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package com.mailai.mobile.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.mailai.mobile.R
import com.mailai.mobile.care.*
import com.mailai.mobile.data.*
import com.mailai.mobile.mail.MailAddresses
import com.mailai.mobile.mail.replyGroups
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
private fun QueryFilters(value: Lookup, change: (Lookup) -> Unit) {
    var edit by remember { mutableStateOf<String?>(null) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (value.keyword.isNotBlank()) {
            InputChip(true, { edit = "keyword" }, { Text(value.keyword) })
        }
        if (value.person.isNotBlank()) {
            val label = when (value.direction) {
                "from" -> R.string.care_from
                "to" -> R.string.care_to
                else -> R.string.care_person
            }
            InputChip(true, { edit = "person" }, {
                Text(stringResource(label, value.person))
            })
        }
        FilterChip(value.days > 0 || value.lastWeek, { edit = "period" }, {
            Text(if (value.lastWeek) stringResource(R.string.care_last_week)
                else (if (value.days > 0) value.days else 7).let { pluralStringResource(R.plurals.care_days, it, it) })
        })
        FilterChip(value.unread, { change(value.copy(unread = !value.unread)) },
            { Text(stringResource(R.string.care_unread)) })
        FilterChip(value.files, { change(value.copy(files = !value.files)) },
            { Text(stringResource(R.string.care_files)) })
    }
    edit?.let { field ->
        val person = field == "person"
        var text by remember { mutableStateOf(if (person) value.person else value.keyword) }
        fun accept(next: Lookup) { change(next); edit = null }
        AlertDialog(
            onDismissRequest = { edit = null },
            title = { Text(stringResource(R.string.care_filter)) },
            text = {
                if (field == "period") Column(Modifier.verticalScroll(rememberScrollState())) {
                    CareLink(R.string.care_last_week) { accept(value.copy(lastWeek = true, days = 0)) }
                    listOf(1, 7, 30).forEach { days ->
                        TextButton(onClick = { accept(value.copy(days = days, lastWeek = false)) }) {
                            Text(pluralStringResource(R.plurals.care_days, days, days))
                        }
                    }
                } else OutlinedTextField(text, { text = it.take(100) }, singleLine = true)
            },
            confirmButton = {
                if (field != "period") CareLink(R.string.care_apply) {
                    accept(if (person) value.copy(person = text.trim()) else value.copy(keyword = text.trim()))
                }
            },
            dismissButton = {
                CareLink(R.string.care_clear) {
                    accept(when (field) {
                        "person" -> value.copy(person = "", direction = "")
                        "period" -> value.copy(days = 0, lastWeek = false)
                        else -> value.copy(keyword = "")
                    })
                }
            },
        )
    }
}

@Composable
private fun SourceRow(row: AccountMail, desk: CareDesk, index: Int, number: Int, preview: (AccountMail) -> Unit) {
    val all = desk.mode == CareMode.ALL
    val m = row.mail
    val selected = index >= 0
    val heading = when {
        selected -> "[" + (index + 1) + "] "
        all -> number.toString() + ". "
        else -> ""
    }
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!all) Checkbox(
            checked = selected,
            onCheckedChange = { desk.toggle(row) },
            enabled = !desk.working && !m.body.isNullOrBlank() && (selected || desk.selected.size < 6),
            modifier = Modifier.testTag("pick-" + row.key),
        )
        Column(
            Modifier.weight(1f).clickable(onClickLabel = stringResource(R.string.care_source)) { preview(row) }
                .padding(horizontal = 4.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            if (all) CareDetail(row.account.email)
            SourceHeading(m, prefix = heading)
            if (!selected) {
                if (m.body.isNullOrBlank()) CareDetail(stringResource(R.string.care_body_missing))
                else CareDetail(MailCare.snippet(m, m.body.take(200)), 2)
                val files = m.attachments.filter { it.contentId.isBlank() }
                if (files.isNotEmpty()) CareDetail(files.joinToString(" · ") { it.name }, 2)
            }
        }
        MailIcon(MailGlyph.Chevron, modifier = Modifier.size(16.dp))
    }
}

@Composable
internal fun EvidencePanel(vm: MailViewModel, preview: (AccountMail) -> Unit) {
    val desk = vm.care
    val a = desk.owner ?: return
    val all = desk.mode == CareMode.ALL
    val origin = desk.source
    var query by remember { mutableStateOf("") }
    var lookup by remember {
        mutableStateOf(Lookup(person = origin?.let { MailAddresses.sender(it.sender).email }.orEmpty()))
    }
    val focus = LocalFocusManager.current
    var undo by remember { mutableStateOf<Lookup?>(null) }
    var askServer by remember(lookup) { mutableStateOf(false) }
    var localOnly by remember(lookup) { mutableStateOf(false) }
    val remote = desk.remote?.takeIf { !localOnly && it.filter == lookup && it.folder == vm.folder }
    val rows = remote?.rows ?: desk.rows
    val selected = desk.selected
    val day = desk.day
    val matches by produceState<List<AccountMail>?>(null, lookup, rows, selected, day.now, remote != null) {
        val filters = lookup
        val excluded = selected.map { it.key }.toSet()
        value = null
        value = withContext(Dispatchers.Default) {
            val match = filters.predicate(day.now, server = remote != null)
            rows.filter { it.key !in excluded && match(it) }
        }
    }
    var page by remember(lookup, selected) { mutableIntStateOf(0) }
    val perPage = if (all) 20 else 8
    fun apply() {
        focus.clearFocus()
        undo = lookup
        lookup = Lookup.parse(query, lookup)
        query = ""
        page = 0
    }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding()
            .padding(horizontal = 20.dp, vertical = 8.dp).testTag("care-evidence"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (!all) CareDetail(a.email)
        if (remote == null) CareDetail(pluralStringResource(R.plurals.care_scope, rows.size, rows.size))
        else CareDetail(stringResource(R.string.care_folder_result, boxName(remote.folder), remote.rows.size, remote.total))
        if (!all && selected.isNotEmpty()) {
            CareTitle(stringResource(R.string.care_selected, selected.size))
            selected.forEachIndexed { index, row -> SourceRow(row, desk, index, index + 1, preview) }
            if (origin != null && selected.any { it.mail.key == origin.key })
                AttachmentMaterials(vm, origin, desk::excerpt)
            AskSources(vm)
            Spacer(Modifier.height(4.dp))
            CareTitle(stringResource(R.string.care_more_sources))
        }
        OutlinedTextField(
            value = query, onValueChange = { query = it.take(220) }, singleLine = true, enabled = !desk.working,
            modifier = Modifier.fillMaxWidth().testTag("care-query"),
            label = { Text(stringResource(R.string.care_scope_find)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { apply() }),
            trailingIcon = { CareLink(R.string.care_filter, tag = "care-apply", enabled = !desk.working) { apply() } },
        )
        QueryFilters(lookup) {
            if (!desk.working) {
                undo = lookup
                lookup = it
            }
        }
        FlowRow {
            if (undo != null) CareLink(R.string.care_undo_filter, enabled = !desk.working) {
                lookup = requireNotNull(undo)
                undo = null
            }
            if (!all && remote == null && lookup.serverPhrase.isNotBlank() && lookup.serverPhrase.length <= 128) {
                CareLink(R.string.care_folder_action, MailGlyph.Search, "care-server-search", !desk.working) { askServer = true }
            }
            if (remote != null) {
                CareLink(R.string.care_folder_local, enabled = !desk.working) {
                    localOnly = true
                    page = 0
                }
                if (remote.rows.size < remote.total) {
                    if (remote.limit < 500) CareLink(R.string.care_folder_more, enabled = !desk.working) {
                        desk.searchFolder(lookup, vm.folder, true)
                    } else CareDetail(stringResource(R.string.care_folder_limit))
                }
            }
        }
        if (askServer) CareConfirm(
            stringResource(R.string.care_folder_action),
            stringResource(R.string.care_folder_prompt, lookup.serverPhrase, a.email, boxName(vm.folder)),
            { askServer = false },
        ) {
            askServer = false
            page = 0
            localOnly = false
            desk.searchFolder(lookup, vm.folder)
        }
        val found = matches
        if (found == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        else if (found.isEmpty()) CareDetail(stringResource(if (remote == null) R.string.care_invoices else R.string.care_no_more))
        else {
            CareDetail(pluralStringResource(R.plurals.care_matches, found.size, found.size))
            val offset = page * perPage
            found.subList(minOf(offset, found.size), minOf(offset + perPage, found.size)).forEachIndexed { i, value ->
                key(value.key) { SourceRow(value, desk, -1, offset + i + 1, preview) }
            }
            FlowRow {
                if (page > 0) CareLink(R.string.care_newer) { page-- }
                if (offset + perPage < found.size) CareLink(R.string.care_show_older) { page++ }
            }
        }
    }
}

@Composable
private fun AskSources(vm: MailViewModel) {
    val desk = vm.care
    val a = desk.owner ?: return
    val origin = desk.source
    val canReply = origin != null && desk.selected.any { it.mail.key == origin.key }
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val answer = desk.answer
    var approve by remember(desk.selected, desk.attached, answer) { mutableStateOf<Boolean?>(null) }
    if (desk.model.isBlank()) {
        CareDetail(stringResource(R.string.care_support))
        return
    }
    if (answer != null) {
        CareTitle(stringResource(R.string.care_evidence))
        SelectionContainer { Text(answer.text, modifier = Modifier.testTag("care-answer")) }
        val text = remember(answer) {
            val refs = desk.selected.mapIndexed { index, row ->
                "[" + (index + 1) + "] " + MailCare.subject(row.mail) + "  " + careTime(row.mail.date)
            }
            MailCare.masked(answer.text) + "\n\n" + refs.joinToString("\n")
        }
        FlowRow {
            if (answer.draft && origin != null && canReply) CareLink(
                R.string.care_compose, tag = "care-compose", enabled = !desk.working && !vm.busy,
            ) {
                desk.reviewAnswer(answer) {
                    if (vm.selected == origin && vm.page == "reader" && vm.account == a) {
                        val signature = ReadingPreferences(context).signature(a.id).takeIf { it.isNotBlank() }?.let { "\n\n" + it }.orEmpty()
                        vm.reviewDraft(a, Draft(
                            to = replyGroups(origin, a.email, false, listOf(a.username)).to,
                            subject = if (origin.subject.startsWith("Re:", true)) origin.subject else "Re: " + origin.subject,
                            body = answer.text + signature, replyId = origin.messageId,
                        ))
                    } else desk.feedback = context.getString(R.string.care_stale)
                }
            }
            CareLink(R.string.care_note, tag = "care-note", enabled = !desk.working) {
                val m = desk.selected.first().mail
                desk.change(null, CareTask(m.key, m.folder, text, kind = CareKind.NOTE))
            }
            ShareWorkSummary(text)
        }
    }
    OutlinedTextField(
        value = desk.question, onValueChange = { desk.question = it.take(500) },
        label = { Text(stringResource(if (answer == null) R.string.care_question else R.string.care_follow)) },
        modifier = Modifier.fillMaxWidth().testTag("care-question"), maxLines = 5, enabled = !desk.working,
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
            onClick = { focus.clearFocus(); approve = false }, enabled = !desk.working && desk.question.isNotBlank(),
            modifier = Modifier.testTag("care-ask"),
        ) { Text(stringResource(R.string.care_ask)) }
        if (canReply) CareLink(R.string.care_reply, tag = "care-reply", enabled = !desk.working) {
            focus.clearFocus()
            approve = true
        }
    }
    approve?.let { draft ->
        val attached = desk.attached.isNotBlank()
        val limit = SourceQuestion.cut(desk.selected.size, attached)
        AlertDialog(
            onDismissRequest = { approve = null },
            title = { Text(stringResource(R.string.care_ask_model)) },
            text = {
                Column(
                    Modifier.fillMaxWidth().heightIn(max = 400.dp).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(stringResource(R.string.care_disclosure, desk.model))
                    desk.selected.forEachIndexed { n, row ->
                        SourceHeading(row.mail, prefix = "[" + (n + 1) + "] ")
                        minOf(limit, row.mail.body.orEmpty().length).let { length ->
                            CareDetail(pluralStringResource(R.plurals.care_chars, length, length))
                        }
                    }
                    CareDetail(stringResource(if (attached) R.string.care_file_on else R.string.care_file_off))
                    if (attached) Text(desk.attached)
                    if (answer != null) CareDetail(stringResource(R.string.care_previous))
                    if (draft) Text(stringResource(R.string.care_reply) + " · " + origin?.let { MailCare.subject(it) }.orEmpty())
                    if (desk.question.isNotBlank()) Text(MailCare.masked(desk.question))
                }
            },
            confirmButton = {
                CareLink(R.string.care_continue, tag = "care-approve") { approve = null; desk.ask(draft) }
            },
            dismissButton = { CareLink(R.string.care_cancel, tag = "care-decline") { approve = null } },
        )
    }
}
