package com.mailai.mobile.ui

import com.mailai.mobile.R
import com.mailai.mobile.appText
import com.mailai.mobile.care.MailCare
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.*
import java.text.SimpleDateFormat
import java.util.*
import kotlinx.coroutines.*

@Composable
internal fun MatchText(
    text: String,
    query: String = "",
    modifier: Modifier = Modifier,
    size: Int = 14,
    weight: FontWeight = FontWeight.Normal,
    color: Color = MaterialTheme.colorScheme.onSurface,
    lines: Int = 1,
) {
    val highlighted =
        remember(text, query) {
            buildAnnotatedString {
                append(text)
                if (query.isNotBlank()) {
                    var start = text.indexOf(query.trim(), ignoreCase = true)
                    while (start >= 0) {
                        addStyle(
                            SpanStyle(background = Color(0xFFFFE6A1), color = Color(0xFF2B2C25)),
                            start,
                            start + query.trim().length,
                        )
                        start =
                            text.indexOf(
                                query.trim(),
                                start + query.trim().length,
                                ignoreCase = true,
                            )
                    }
                }
            }
        }
    Text(
        highlighted,
        modifier,
        fontSize = size.sp,
        fontWeight = weight,
        color = color,
        maxLines = lines,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
internal fun MessageRow(vm: MailViewModel, mail: MailItem, query: String = "") {
    val sender = remember(mail.sender) { MailAddresses.sender(mail.sender).label }
    Row(
        Modifier.fillMaxWidth()
            .clickable(enabled = !vm.busy) { vm.read(mail) }
            .padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ContactAvatar(sender)
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                MatchText(
                    sender,
                    query,
                    Modifier.weight(1f).padding(end = 6.dp),
                    15,
                    FontWeight.SemiBold,
                )
                Text(
                    mailListDate(mail.date),
                    fontSize = 11.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            MatchText(
                MailCare.subject(mail).ifBlank { appText(R.string.mail_no_subject) },
                query,
                Modifier.padding(top = 4.dp),
                14,
                if (mail.unread) FontWeight.Medium else FontWeight.Normal,
            )
            MatchText(
                MailCare.snippet(mail, mailSnippet(mail.body, query)),
                query,
                Modifier.padding(top = 3.dp),
                13,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val files = mail.visibleAttachments()
            if (files.isNotEmpty())
                Row(
                    Modifier.padding(top = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    MailIcon(MailGlyph.Attachment, modifier = Modifier.size(14.dp))
                    MatchText(
                        if (query.isNotBlank())
                            files.firstOrNull { it.name.contains(query, true) }?.name
                                ?: appText(R.string.mail_attachment_count, files.size)
                        else appText(R.string.mail_attachment_count, files.size),
                        query,
                        size = 11,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (mail.unread)
                Box(
                    Modifier.padding(top = 4.dp)
                        .size(7.dp)
                        .background(
                            MaterialTheme.colorScheme.primary,
                            androidx.compose.foundation.shape.CircleShape,
                        )
                )
            IconButton(onClick = { vm.toggleStar(mail) }, modifier = Modifier.size(44.dp)) {
                val starred = mail.key in vm.stars
                MailIcon(
                    MailGlyph.Star,
                    if (starred) appText(R.string.mail_unstar) else appText(R.string.mail_star),
                    tint = if (starred) Color(0xFFD58C12) else MaterialTheme.colorScheme.outline,
                )
            }
        }
    }
}

@Composable
internal fun SearchScreen(vm: MailViewModel) {
    var scope by
        androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(SearchScope.ALL) }
    val listState = rememberLazyListState()
    val keyboard = LocalSoftwareKeyboardController.current
    val query = vm.query.trim()
    LaunchedEffect(query, scope) { listState.scrollToItem(0) }
    val source = vm.mails
    val result by
        produceState<Triple<String, List<MailItem>, List<MailItem>>>(
            Triple("", emptyList(), emptyList()),
            vm.query,
            source,
        ) {
            if (query.isBlank()) {
                value = Triple("", source, emptyList())
                return@produceState
            }
            delay(180)
            value =
                Triple(
                    query,
                    source,
                    withContext(Dispatchers.Default) {
                        source.filter {
                            ensureActive()
                            it.matches(query, SearchScope.ALL)
                        }
                    },
                )
        }
    val loading = result.first != query || result.second !== source
    val localMatches = if (loading) emptyList() else result.third
    val remote = if (vm.matchingServerSearch()) vm.serverSearchResults else emptyList()
    val matches = (remote + localMatches).distinctBy { it.key }
    val remoteActive = vm.matchingServerSearch()
    fun close() {
        keyboard?.hide()
        vm.query = ""
        vm.go("inbox")
    }
    Column(Modifier.fillMaxSize().testTag("search-page")) {
        PageHeader(appText(R.string.mail_results), ::close) {
            IconButton(
                onClick = { if (query.isNotBlank()) vm.searchServer() else vm.refresh() },
                enabled = !vm.busy,
            ) {
                MailIcon(MailGlyph.Refresh, appText(R.string.mail_refresh))
            }
        }
        SearchInput(
            vm.query,
            vm::changeSearchQuery,
            appText(R.string.mail_search_mail),
            Modifier.padding(horizontal = 16.dp, vertical = 6.dp).testTag("mail-search"),
            ::close,
            {
                keyboard?.hide()
                vm.searchServer()
            },
        )
        Row(
            Modifier.horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SearchScope.entries.forEach { item ->
                val count =
                    if (item == SearchScope.ALL) matches.size
                    else matches.count { it.matches(query, item) }
                FilterChip(
                    selected = scope == item,
                    onClick = {
                        scope = item
                        keyboard?.hide()
                    },
                    label = { Text("${item.title} $count") },
                    shape = androidx.compose.foundation.shape.RoundedCornerShape(24.dp),
                    border = null,
                )
            }
        }
        if (query.isNotBlank())
            Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 4.dp)) {
                Text(
                    if (remoteActive && vm.serverSearchFailure.isNotBlank()) vm.serverSearchFailure
                    else if (vm.serverSearchLoading) appText(R.string.mail_searching_all_of, boxName(vm.folder))
                    else if (remoteActive) appText(R.string.mail_server_matches_showing, vm.serverSearchTotal, remote.size)
                    else appText(R.string.mail_local_results_search_the_full_folder),
                    fontSize = 12.sp,
                    color =
                        if (remoteActive && vm.serverSearchFailure.isNotBlank())
                            MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    if (vm.serverSearchLoading) TextButton(onClick = vm::cancel) { Text(appText(R.string.mail_cancel_search)) }
                    else
                        TextButton(
                            onClick = {
                                keyboard?.hide()
                                vm.searchServer()
                            },
                            enabled = !vm.busy,
                        ) {
                            Text(
                                if (remoteActive && vm.serverSearchFailure.isNotBlank()) appText(R.string.mail_retry)
                                else appText(R.string.mail_search_server),
                                fontSize = 12.sp,
                            )
                        }
                }
            }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
        else Spacer(Modifier.height(2.dp))
        LazyColumn(
            Modifier.weight(1f).testTag("search-results"),
            state = listState,
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (query.isBlank())
                item { SearchEmpty(appText(R.string.mail_find_mail_label), appText(R.string.mail_search_by_sender_email_subject_or)) }
            else if (!loading && matches.isEmpty())
                item {
                    SearchEmpty(
                        if (vm.serverSearchLoading) appText(R.string.mail_searching_mail) else appText(R.string.mail_no_matching_messages),
                        if (
                            remoteActive &&
                                vm.serverSearchFailure.isBlank() &&
                                !vm.serverSearchLoading
                        )
                            appText(R.string.mail_no_matches_in_this_folder_try)
                        else appText(R.string.mail_no_local_matches_search_the_server),
                    )
                    TextButton(onClick = ::close, modifier = Modifier.fillMaxWidth()) {
                        Text(appText(R.string.mail_view_all_messages))
                    }
                }
            else if (scope == SearchScope.ALL) {
                val groups =
                    listOf(
                        SearchScope.SUBJECT to matches.filter { it.matches(query, SearchScope.SUBJECT) },
                        SearchScope.SENDER to matches.filter { it.matches(query, SearchScope.SENDER) },
                        SearchScope.ATTACHMENTS to matches.filter { it.matches(query, SearchScope.ATTACHMENTS) },
                        null to
                            matches.filter { m ->
                                SearchScope.entries
                                    .filterNot { it == SearchScope.ALL }
                                    .none { m.matches(query, it) }
                            },
                    )
                groups
                    .filter { it.second.isNotEmpty() }
                    .forEach { (group, list) ->
                        item(key = group?.name ?: "other") {
                            val title = group?.title ?: appText(R.string.mail_body_and_other_matches)
                            MailCard {
                                Row(
                                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        appText(R.string.mail_title_and_count, title, list.size),
                                        Modifier.weight(1f),
                                        fontSize = 13.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    if (group != null && list.size > 3)
                                        TextButton(
                                            onClick = {
                                                scope = group
                                            }
                                        ) {
                                            Text(appText(R.string.mail_see_all), fontSize = 12.sp)
                                        }
                                }
                                (if (group == null) list else list.take(3)).forEachIndexed {
                                    index,
                                    mail ->
                                    if (index > 0)
                                        HorizontalDivider(
                                            Modifier.padding(horizontal = 16.dp),
                                            color = MaterialTheme.colorScheme.outlineVariant,
                                        )
                                    MessageRow(vm, mail, query)
                                }
                            }
                        }
                    }
            } else {
                val list = matches.filter { it.matches(query, scope) }
                if (list.isEmpty() && !loading) item { SearchEmpty(appText(R.string.mail_no_matches_in_this_category), appText(R.string.mail_try_another_category_or_keyword)) }
                items(list, key = { it.key }) { mail -> MailCard { MessageRow(vm, mail, query) } }
            }
            if (
                remoteActive &&
                    remote.size < vm.serverSearchTotal &&
                    remote.size < 500 &&
                    !vm.serverSearchLoading
            )
                item(key = "server-more") {
                    TextButton(
                        onClick = { vm.searchServer(true) },
                        enabled = !vm.busy,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(appText(R.string.mail_load_more_results))
                    }
                }
        }
    }
}

@Composable
private fun SearchEmpty(title: String, detail: String) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, fontSize = 18.sp, fontWeight = FontWeight.Medium)
        Text(
            detail,
            Modifier.padding(top = 12.dp),
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

internal fun mailListDate(value: Long): String =
    if (value <= 0) ""
    else
        SimpleDateFormat(
                if (System.currentTimeMillis() - value < 86400000L) "HH:mm" else "MM-dd",
                Locale.getDefault(),
            )
            .format(Date(value))

internal fun mailSnippet(body: String?, query: String): String {
    if (body == null) return appText(R.string.mail_tap_to_read)
    val match =
        if (query.isBlank()) 0 else body.indexOf(query.trim(), ignoreCase = true).coerceAtLeast(0)
    val start = (match - 24).coerceAtLeast(0)
    return (if (start > 0) "…" else "") +
        body.substring(start, (start + 180).coerceAtMost(body.length)).replace('\n', ' ')
}
