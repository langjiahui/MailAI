package com.mailai.mobile.ui

import com.mailai.mobile.appText
import android.app.Application
import android.net.Uri
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.mailai.mobile.MailApplication
import com.mailai.mobile.R
import com.mailai.mobile.care.CareDesk
import com.mailai.mobile.care.CareMode
import com.mailai.mobile.care.MailCare
import com.mailai.mobile.assistant.*
import com.mailai.mobile.data.*
import com.mailai.mobile.mail.*
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.mail.AuthenticationFailedException
import javax.net.ssl.SSLException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class MailViewModel(app: Application, private val savedState: SavedStateHandle) :
    AndroidViewModel(app) {
    private val connection = ConnectionMonitor(app)
    var online by mutableStateOf(connection.online.value)
        private set

    var operationHint by mutableStateOf("")
        private set

    val repo = (app as MailApplication).repository
    internal val care = CareDesk(app, repo, viewModelScope)
    internal var sendCountdown by mutableIntStateOf(0)
        private set

    internal fun openCare(mode: CareMode) {
        if (busy || assistant.busy) return
        val owner = account ?: return
        val mail = selected?.takeIf { page == "reader" }
        assistant.navigation()
        care.open(mode, owner, accounts, mail, drafts)
    }

    private val _feedback = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val feedback = _feedback.asSharedFlow()
    var accounts by mutableStateOf<List<Account>>(emptyList())
        private set

    var account by mutableStateOf<Account?>(null)
        private set

    var backgroundRequested by mutableStateOf(false)

    fun consumeBackgroundRequest() {
        backgroundRequested = false
    }

    var updatesRequested by mutableStateOf(false)
        private set

    fun consumeUpdateRequest() {
        updatesRequested = false
    }

    var page by mutableStateOf("inbox")
        private set

    var editingAccount by mutableStateOf<Account?>(null)
        private set

    var folder by mutableStateOf("INBOX")
        private set

    var folders by mutableStateOf(listOf("INBOX"))
        private set

    var mails by mutableStateOf<List<MailItem>>(emptyList())
        private set

    var drafts by mutableStateOf<List<Draft>>(emptyList())
        private set

    var selected by mutableStateOf<MailItem?>(null)
        private set

    var contacts by mutableStateOf<List<MailContact>>(emptyList())
        private set

    var draft by mutableStateOf<Draft?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    var cancellable by mutableStateOf(true)
        private set

    var status by mutableStateOf("")
        private set

    var error by mutableStateOf(false)
        private set

    private var saveMessage by mutableIntStateOf(0)
    val saveStatus: String get() = if (saveMessage == 0) "" else appText(saveMessage)
    val canRetrySave: Boolean get() = saveMessage == R.string.mail_keep_draft
    val operationCanceled: Boolean get() = status == appText(R.string.mail_operation_canceled)

    var ready by mutableStateOf(false)
        private set

    var availableFile by mutableStateOf<Pair<Account, Attachment>?>(null)
    var limit by mutableIntStateOf(50)
        private set

    internal var filter by mutableStateOf(MailFilter.ALL)
    var stars by mutableStateOf<Set<String>>(emptySet())
        private set

    var readerOrigin = savedState.get<String>("readerOrigin") ?: "inbox"
        private set

    var unreadOnly by mutableStateOf(false)
    var query by mutableStateOf("")
    private var op: Operation? = null
    private var job: Job? = null
    private var retry by mutableStateOf<(() -> Unit)?>(null)
    val canRetry
        get() = retry != null

    private val saves = Mutex()
    private val assistantState = lazy { AssistantController(app, viewModelScope) }
    internal val assistant
        get() = assistantState.value

    private var assistantUndo by mutableStateOf<Pair<Draft, Draft>?>(null)
    internal val canUndoAssistant
        get() =
            assistantUndo?.let { (before, after) ->
                draft?.id == after.id &&
                    draft?.body == after.body &&
                    draft?.styles == after.styles &&
                    page == "compose" &&
                    draft?.state in setOf(SendState.DRAFT, SendState.FAILED)
            } ?: false

    private val notificationRoutes = Mutex()
    private var latestSave: Job? = null
    private var composerOrigin = savedState.get<String>("composerOrigin") ?: "inbox"

    private fun setComposerOrigin(value: String) {
        composerOrigin = value
        savedState["composerOrigin"] = value
    }

    private fun composerDestination() =
        if (composerOrigin == "reader" && selected == null) "inbox" else composerOrigin

    init {
        viewModelScope.launch { connection.online.collect { online = it } }
        viewModelScope.launch {
            val location = savedState.get<Array<String>>("location")
            try {
                accounts = repo.initialize()
                account =
                    accounts.find { it.id == location?.getOrNull(1) } ?: accounts.firstOrNull()
                if (account == null) page = "add"
                else {
                    folder = location?.getOrNull(2)?.takeIf { it.isNotBlank() } ?: "INBOX"
                    loadCache()
                    when (location?.firstOrNull()) {
                        "compose" -> {
                            val restored =
                                withContext(Dispatchers.IO) {
                                    repo
                                        .store(requireNotNull(account))
                                        .draft(location.getOrNull(3).orEmpty())
                                }
                            if (restored != null) {
                                draft = restored
                                if (composerOrigin == "reader")
                                    selected = mails.find { it.key == location.getOrNull(4) }
                                page = "compose"
                                saveMessage = draftStatus(restored)
                            }
                        }
                        "reader" -> {
                            selected = mails.find { it.key == location.getOrNull(4) }
                            if (selected != null) page = "reader"
                        }
                    }
                }
                ready = true
                // Restoring a composer must never reconnect SMTP or submit a saved draft.
                if (account != null && page == "inbox" && online) refresh()
                else if (
                    page == "reader" &&
                        (selected?.body == null || (selected?.contentVersion == 0 && online))
                )
                    fetchBody()
            } catch (t: Throwable) {
                status = appText(R.string.mail_cannot_read_local_data_please_keep)
                error = true
                ready = true
            }
        }
    }

    /**
     * Save only navigation identifiers in Android's task state, never email text or credentials.
     */
    fun rememberLocation() {
        if (ready)
            savedState["location"] =
                arrayOf(
                    page,
                    account?.id.orEmpty(),
                    folder,
                    draft?.id.orEmpty(),
                    selected?.key.orEmpty(),
                )
    }

    fun onBackground() {
        rememberLocation()
        val a = account ?: return
        val d = draft ?: return
        if (page == "compose" && !busy && d.state in setOf(SendState.DRAFT, SendState.FAILED))
            save(d, a)
    }

    private var assistantSettingsOrigin = "settings"

    internal fun openAssistantSettings() {
        if (busy || page == "assistant-settings" || assistant.busy) return
        assistantSettingsOrigin = page
        assistant.navigation()
        assistant.prepareSettings()
        page = "assistant-settings"
    }

    internal fun closeAssistantSettings() {
        if (assistant.loading) return
        assistant.stop()
        page = assistantSettingsOrigin.takeIf { it != "assistant-settings" } ?: "settings"
    }

    internal fun assistantBackground() {
        if (sendCountdown > 0) cancel()
        care.stop()
        if (assistantState.isInitialized()) assistant.background()
    }

    internal fun openAssistant(start: Int? = null, end: Int? = null) {
        if (busy) return
        val a = account
        if (a == null) {
            assistant.open(AssistantContext("", appText(R.string.mail_this_device), "", "", ""))
            return
        }
        val d =
            draft?.takeIf {
                page == "compose" && it.state in setOf(SendState.DRAFT, SendState.FAILED)
            }
        val m = selected?.takeIf { page == "reader" }
        val text = d?.body ?: m?.let { MailCare.snippet(it, it.body.orEmpty()) }.orEmpty()
        assistant.open(
            AssistantContext(
                a.id,
                a.email,
                d?.id ?: m?.key.orEmpty(),
                d?.subject ?: m?.let { MailCare.subject(it) }.orEmpty(),
                text,
                d,
                if (d != null) start?.coerceIn(0, text.length) ?: 0 else 0,
                if (d != null)
                    end?.coerceIn(start?.coerceIn(0, text.length) ?: 0, text.length) ?: text.length
                else text.length,
            )
        )
    }

    internal fun adoptAssistant() {
        if (busy || assistant.busy || !assistant.complete || assistant.text.isBlank()) return
        val source = assistant.source ?: return
        val a = account ?: return
        val result = assistant.text
        val task = assistant.task ?: return
        if (a.id != source.accountId) {
            assistant.adoptionFailed(appText(R.string.mail_account_changed_reopen_xiaoyou_in_the))
            return
        }
        val before = draft
        val next =
            try {
                when (task) {
                    AssistantTask.POLISH ->
                        AssistantDraftEdits.polish(requireNotNull(before), source, result).copy(version = before.version + 1)
                    AssistantTask.REPLY -> {
                        val m = requireNotNull(selected)
                        check(
                            page == "reader" &&
                                m.key == source.sourceId &&
                                AssistantContext(a.id, a.email, m.key, MailCare.subject(m), MailCare.snippet(m, m.body.orEmpty()))
                                    .sourceVersion == source.sourceVersion
                        ) {
                            appText(R.string.mail_the_original_message_changed_generate_a)
                        }
                        val signature =
                            ReadingPreferences(getApplication())
                                .signature(a.id)
                                .takeIf { it.isNotBlank() }
                                ?.let { "\n\n$it" }
                                .orEmpty()
                        Draft(
                            to = replyGroups(m, a.email, false, listOf(a.username)).to,
                            subject =
                                if (m.subject.startsWith("Re:", true)) m.subject
                                else "Re: ${m.subject}",
                            body = result + signature,
                            replyId = m.messageId,
                        )
                    }
                    else -> return
                }
            } catch (e: Exception) {
                assistant.adoptionFailed(e.message ?: appText(R.string.mail_draft_changed_generate_again_your_edits))
                return
            }
        assistant.applying(true)
        run(appText(R.string.mail_saving_xiaoyou_draft), false) { _, _ ->
            try {
                latestSave?.join()
                saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(next) } }
                if (task == AssistantTask.REPLY) setComposerOrigin("reader")
                assistantUndo =
                    if (task == AssistantTask.POLISH && before != null) before to next else null
                draft = next
                page = "compose"
                saveMessage = R.string.mail_draft_saved_on_this_device
                assistant.applied()
                try {
                    loadCache()
                } catch (_: Exception) {}
                status = if (task == AssistantTask.POLISH) appText(R.string.mail_edit_saved_undo_it_in_the) else appText(R.string.mail_reply_saved_to_drafts_review_before)
            } catch (e: Exception) {
                assistant.adoptionFailed(appText(R.string.mail_could_not_save_your_draft_and))
                throw e
            }
        }
    }

    internal fun undoAssistant() {
        if (busy || !canUndoAssistant) return
        val a = account ?: return
        val (before, _) = assistantUndo ?: return
        val current = draft ?: return
        val restored = current.copy(body = before.body, styles = before.styles, version = current.version + 1)
        run(appText(R.string.mail_restoring_the_original_wording), false) { _, _ ->
            latestSave?.join()
            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(restored) } }
            draft = restored
            assistantUndo = null
            saveMessage = R.string.mail_draft_saved_on_this_device
            status = appText(R.string.mail_original_wording_restored)
        }
    }

    private fun draftStatus(d: Draft) =
        when (d.state) {
            SendState.UNCERTAIN,
            SendState.TRANSMITTING -> R.string.mail_delivery_unconfirmed_check_your_mailbox_first
            SendState.SENT -> R.string.mail_accepted_by_server_recorded_on_this
            SendState.CONNECTING -> R.string.mail_connecting_to_outgoing_server_do_not
            SendState.FAILED -> R.string.mail_not_submitted_draft_saved_edit_before
            else -> R.string.mail_draft_saved_on_this_device
        }

    private fun requireOnline() {
        check(online) { appText(R.string.mail_offline_cached_messages_and_drafts_are) }
    }

    fun resumeCache() {
        if (!ready || busy) return
        viewModelScope.launch {
            try {
                latestSave?.join()
                loadCache()
                // Keep in-memory unsaved edits. Terminal send states come from the durable record.
                val a = account
                val current = draft
                if (page == "compose" && a != null && current != null) {
                    val persisted = withContext(Dispatchers.IO) { repo.store(a).draft(current.id) }
                    if (
                        draft == current &&
                            persisted?.state in setOf(SendState.SENT, SendState.UNCERTAIN)
                    ) {
                        draft = persisted
                        saveMessage = draftStatus(requireNotNull(persisted))
                    }
                }
            } catch (_: Exception) {
                status = appText(R.string.mail_could_not_read_local_mail_try)
                error = true
            }
        }
    }

    fun openNotification(
        accountId: String?,
        settings: Boolean,
        messageKey: String? = null,
        backgroundSettings: Boolean = false,
        messageFolder: String = "INBOX",
    ) {
        viewModelScope.launch {
            notificationRoutes.withLock {
                snapshotFlow { ready }.first { it }
                // A notification never interrupts SMTP or drops edits from an open composer.
                job?.join()
                latestSave?.join()
                if (page == "compose") {
                    val a = account
                    val d = draft
                    if (
                        a != null &&
                            d != null &&
                            d.state in setOf(SendState.DRAFT, SendState.FAILED)
                    ) {
                        try {
                            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(d) } }
                        } catch (_: Exception) {
                            status = appText(R.string.mail_draft_not_saved_yet_keep_a)
                            error = true
                            return@withLock
                        }
                    }
                }
                if (assistantState.isInitialized()) assistant.navigation()
                care.close()
                if (settings) {
                    if (backgroundSettings) backgroundRequested = true else updatesRequested = true
                    go("settings")
                } else {
                    val target = accounts.find { it.id == accountId }
                    if (target == null) {
                        status = appText(R.string.mail_the_account_for_this_notification_is)
                        error = true
                        return@withLock
                    }
                    val box = if (messageFolder != "INBOX" && messageKey != null) {
                        val valid = withContext(Dispatchers.IO) {
                            runCatching { repo.store(target).cachedFolders().contains(messageFolder) }.getOrDefault(false)
                        }
                        if (!valid) {
                            showMessage(getApplication<Application>().getString(R.string.care_unavailable), true)
                            return@withLock
                        }
                        messageFolder
                    } else "INBOX"
                    account = target
                    folder = box
                    mails = emptyList()
                    drafts = emptyList()
                    contacts = emptyList()
                    draft = null
                    availableFile = null
                    serverSearchResults = emptyList()
                    query = ""
                    filter = MailFilter.ALL
                    unreadOnly = false
                    selected = null
                    limit = 50
                    folders = listOf("INBOX", box).distinct()
                    page = "inbox"
                    dismissStatus()
                    try {
                        loadCache()
                        if (messageKey == null) {
                            refresh() // Compatibility with notifications posted by older versions.
                        } else {
                            val item = mails.find { it.key == messageKey }
                            if (item != null) read(item)
                            else {
                                status = appText(R.string.mail_the_message_is_no_longer_cached)
                                error = true
                                retry = { refresh() }
                            }
                        }
                    } catch (e: Exception) {
                        status = message(e)
                        error = true
                    }
                }
            }
        }
    }

    private suspend fun loadCache() {
        val a = account ?: return
        val currentFolder = folder
        val result =
            withContext(Dispatchers.IO) {
                val store = repo.store(a)
                val legacy = ReadingPreferences(getApplication())
                // One-time import of stars created by earlier development builds.
                val rows = store.messages(currentFolder)
                val oldStars = legacy.stars(a.id)
                val imported = if (oldStars.isNotEmpty()) rows.filter { it.key in oldStars } else emptyList()
                imported
                    .forEach {
                        store.setStarred(currentFolder, it.key, true)
                        legacy.star(a.id, it.key, false)
                    }
                Triple(
                    if (imported.isEmpty()) rows else store.messages(currentFolder),
                    store.drafts(),
                    store.contacts() to store.cachedFolders(),
                )
            }
        if (account?.id == a.id && folder == currentFolder) {
            mails = result.first
            drafts = result.second
            stars = mails.filter { it.starred }.map { it.key }.toSet()
            selected?.let { current ->
                mails
                    .find { it.key == current.key }
                    ?.let { cached -> selected = current.copy(starred = cached.starred) }
            }
            folders = (folders + result.third.second + currentFolder).distinct()
            contacts = result.third.first.filterNot { it.email.equals(a.email, true) }
            if (currentFolder.equals("INBOX", true)) care.preview(a, mails, drafts)
        }
    }

    private fun message(t: Throwable): String {
        var cause: Throwable? = t
        repeat(8) {
            when (cause) {
                is MailSearchFailure -> return appText(R.string.mail_server_search_incomplete_try_an_email)
                is MailLoginFailure -> return appText(R.string.mail_sign_in_failed_check_the_server, cause.stage, cause.host)
                is AuthenticationFailedException -> return appText(R.string.mail_sign_in_failed_check_the_app)
                is SSLException -> return appText(R.string.mail_secure_connection_failed_check_the_server)
                is android.database.sqlite.SQLiteException -> return appText(R.string.mail_local_storage_unavailable_check_free_space)
                is SocketTimeoutException -> return appText(R.string.mail_connection_timed_out_check_that_your)
                is UnknownHostException ->
                    return if (online) appText(R.string.mail_cannot_resolve_the_mail_server_check) else appText(R.string.mail_offline_reconnect_and_try_again)
            }
            cause = cause?.cause
        }
        return when (t) {
            is IllegalArgumentException,
            is IllegalStateException -> t.message?.take(140) ?: appText(R.string.mail_could_not_finish_check_your_entries)
            else -> if (online) appText(R.string.mail_could_not_finish_check_your_connection) else appText(R.string.mail_offline_cached_content_is_still_available)
        }
    }

    private fun run(
        label: String,
        canCancel: Boolean = true,
        again: (() -> Unit)? = null,
        network: Boolean = false,
        failureMessage: (Throwable) -> String = ::message,
        block: suspend (Operation, (String) -> Unit) -> Unit,
    ) {
        if (busy) return
        val token = Operation()
        op = token
        busy = true
        cancellable = canCancel
        status = label
        error = false
        retry = again
        operationHint = ""
        val slowHint =
            viewModelScope.launch {
                delay(8000)
                if (op === token && !token.isCancelled)
                    operationHint =
                        if (!cancellable && network) appText(R.string.mail_waiting_for_the_server_do_not)
                        else if (network) appText(R.string.mail_slow_connection_still_waiting_for_a) else appText(R.string.mail_still_working_please_wait)
            }
        job =
            viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
                try {
                    block(token) { value ->
                        viewModelScope.launch {
                            if (op === token && !token.isCancelled) status = value
                        }
                    }
                } catch (e: CancellationException) {
                    if (op === token) status = appText(R.string.mail_operation_canceled)
                } catch (t: Throwable) {
                    if (op === token) {
                        status = if (token.isCancelled) appText(R.string.mail_operation_canceled) else failureMessage(t)
                        error = !token.isCancelled
                    }
                } finally {
                    slowHint.cancel()
                    // Cleanup AND the UI state transition must survive cancellation. Returning
                    // from an IO context to a cancelled Main context can otherwise skip reset.
                    withContext(NonCancellable) {
                        withContext(Dispatchers.IO) { token.release() }
                        if (op === token) {
                            if (token.isCancelled) {
                                status = appText(R.string.mail_operation_canceled)
                                error = false
                            }
                            busy = false
                            operationHint = ""
                            op = null
                        }
                    }
                }
            }
    }

    fun cancel() {
        if (!busy || !cancellable) return
        status = appText(R.string.mail_canceling)
        operationHint = ""
        cancellable = false
        op?.cancel()
        job?.cancel()
    }

    fun retry() {
        retry?.invoke()
    }

    fun dismissStatus() {
        if (!busy) {
            status = ""
            error = false
        }
    }

    fun editAccount(a: Account) {
        if (busy) return
        if (assistantState.isInitialized()) assistant.navigation()
        editingAccount = a
        page = "add"
    }

    fun go(target: String) {
        if (target == page) return
        care.close()
        if (!busy) dismissStatus()
        if (target == "add") editingAccount = null
        if (busy) {
            if (!cancellable) return
            cancel()
        }
        if (assistantState.isInitialized()) assistant.navigation()
        page = target
        if (target == "drafts")
            viewModelScope.launch {
                latestSave?.join()
                loadCache()
            }
    }

    fun choose(a: Account, box: String = "INBOX") {
        if (busy) return
        if (assistantState.isInitialized()) assistant.navigation()
        if (a.id == account?.id && box == folder) {
            filter = MailFilter.ALL
            unreadOnly = false
            query = ""
            go("inbox")
            if (online) refresh()
            return
        }
        care.close()
        account = a
        folder = box
        draft = null
        drafts = emptyList()
        contacts = emptyList()
        serverSearchResults = emptyList()
        availableFile = null
        limit = 50
        query = ""
        unreadOnly = false
        mails = emptyList()
        folders = listOf("INBOX")
        selected = null
        filter = MailFilter.ALL
        page = "inbox"
        // Mark the account transition busy before reading its cache. A fast tap must not
        // start composing against an account whose delayed refresh is about to take over.
        refresh(localFirst = true)
    }

    fun refresh(more: Boolean = false, localFirst: Boolean = false) {
        if (busy) return
        val a = account ?: return
        if (more) limit = maxOf(limit, mails.size) + 50
        val box = folder
        val count = if (more) limit else 50
        run(appText(R.string.mail_syncing_mail), again = { refresh(more = more, localFirst = localFirst) }, network = true) {
            token,
            progress ->
            if (localFirst) loadCache()
            token.check()
            requireOnline()
            repo.sync(a, box, count, token) { token.check(); loadCache() }
            token.check()
            loadCache()
            progress(appText(R.string.mail_mail_updated_cached, mails.size))
            // Folder discovery failure must not discard a successful inbox refresh.
            try {
                folders = repo.folders(a, token)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                folders = (folders + box).distinct()
            }
        }
    }

    fun add(a: Account, password: String) {
        run(appText(R.string.mail_verifying_account), network = true) { token, progress ->
            requireOnline()
            repo.add(a, password, token, progress)
            accounts = repo.initialize()
            account = a
            folder = "INBOX"
            mails = emptyList()
            page = "inbox"
            progress(appText(R.string.mail_account_added_checking_mail))
            repo.sync(a, folder, limit, token) { token.check(); loadCache() }
            loadCache()
            status = appText(R.string.mail_account_added_mail_updated)
            _feedback.tryEmit(Unit)
        }
    }

    var starPending by mutableStateOf<Set<String>>(emptySet())
        private set

    fun toggleStar(item: MailItem) {
        val a = account ?: return
        if (busy || item.key in starPending) return
        val value = item.key !in stars
        starPending = starPending + item.key
        viewModelScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val store = repo.store(a)
                    if (store.messages(item.folder).none { it.key == item.key }) store.put(item)
                    store.setStarred(item.folder, item.key, value)
                }
                if (account?.id == a.id) {
                    stars = if (value) stars + item.key else stars - item.key
                    serverSearchResults =
                        serverSearchResults.map {
                            if (it.key == item.key) it.copy(starred = value) else it
                        }
                    mails = mails.map { if (it.key == item.key) it.copy(starred = value) else it }
                    if (selected?.key == item.key) selected = selected?.copy(starred = value)
                    _feedback.tryEmit(Unit)
                }
            } catch (_: Exception) {
                showMessage(appText(R.string.mail_could_not_save_star_try_again_label), true)
            } finally {
                starPending = starPending - item.key
            }
        }
    }

    var serverSearchQuery by mutableStateOf("")
        private set

    var serverSearchResults by mutableStateOf<List<MailItem>>(emptyList())
        private set

    var serverSearchTotal by mutableIntStateOf(0)
        private set

    var serverSearchLoading by mutableStateOf(false)
        private set

    var serverSearchFailure by mutableStateOf("")
        private set

    private var serverSearchLimit = 50
    private var serverSearchAccount = ""
    private var serverSearchFolder = ""

    fun changeSearchQuery(value: String) {
        if (query == value) return
        query = value
        if (serverSearchLoading) cancel()
    }

    fun searchServer(more: Boolean = false) {
        if (busy) return
        val a = account ?: return
        val q = query.trim()
        if (q.isBlank()) return
        val box = folder
        val same =
            serverSearchQuery == q && serverSearchAccount == a.id && serverSearchFolder == box
        val count = if (more && same) (serverSearchLimit + 50).coerceAtMost(500) else 50
        serverSearchQuery = q
        serverSearchAccount = a.id
        serverSearchFolder = box
        serverSearchLimit = count
        serverSearchFailure = ""
        if (!same) {
            serverSearchResults = emptyList()
            serverSearchTotal = 0
        }
        run(appText(R.string.mail_searching_the_entire_folder), again = { searchServer(more) }, network = true) { token, _ ->
            serverSearchLoading = true
            try {
                requireOnline()
                val found = repo.search(a, box, q, count, token)
                token.check()
                if (account?.id == a.id && folder == box && query.trim() == q) {
                    val cached = mails.associateBy { it.key }
                    serverSearchResults =
                        found.messages.map { m ->
                            cached[m.key]?.takeIf { it.validity == m.validity } ?: m
                        }
                    serverSearchTotal = found.total
                    status = appText(R.string.mail_server_search_complete)
                }
            } catch (e: CancellationException) {
                serverSearchFailure = appText(R.string.mail_server_search_canceled)
                throw e
            } catch (e: Exception) {
                serverSearchFailure = message(e)
                throw e
            } finally {
                serverSearchLoading = false
            }
        }
    }

    fun matchingServerSearch(): Boolean =
        serverSearchQuery == query.trim() &&
            serverSearchAccount == account?.id &&
            serverSearchFolder == folder &&
            serverSearchQuery.isNotBlank()

    fun read(item: MailItem) {
        if (busy || (page == "reader" && selected?.key == item.key)) return
        if (assistantState.isInitialized()) assistant.navigation()
        readerOrigin = if (page == "search") "search" else "inbox"
        savedState["readerOrigin"] = readerOrigin
        selected = item
        page = "reader"
        fetchBody()
    }

    fun fetchBody(force: Boolean = false) {
        val a = account ?: return
        val item = selected ?: return
        // Cached, already-read mail needs no network operation or transient loading banner.
        if (
            !force && item.body != null && ((!item.unread && item.contentVersion >= 1) || !online)
        ) {
            dismissStatus()
            return
        }
        run(
            if (item.body == null || force || item.contentVersion == 0) appText(R.string.mail_loading_original_message) else appText(R.string.mail_updating_read_status),
            again = { fetchBody(force) },
            network = true,
        ) { token, progress ->
            if (item.body == null || force || item.contentVersion == 0) requireOnline()
            val loaded = repo.read(a, item, token, force)
            token.check()
            selected = loaded
            serverSearchResults =
                serverSearchResults.map { if (it.key == loaded.key) loaded else it }
            try {
                if (loaded.unread && online) {
                    repo.seen(a, loaded, token)
                    selected = loaded.copy(unread = false)
                }
                status = ""
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                progress(appText(R.string.mail_message_saved_read_status_did_not))
                error = true
            }
            loadCache()
        }
    }

    fun originalForOutput(
        a: Account,
        item: MailItem,
        failed: (String) -> Unit = {},
        ready: (java.io.File) -> Unit,
    ) {
        run(
            appText(R.string.mail_preparing_original_message),
            network = true,
            failureMessage = { failure -> message(failure).also(failed) },
        ) { operation, _ ->
            if (!repo.originalFile(a, item).isFile) requireOnline()
            ready(repo.exportOriginal(a, item, operation))
        }
    }

    fun showMessage(value: String, failed: Boolean = false) {
        if (busy) return
        status = value
        error = failed
        retry = null
    }

    fun saveContact(contact: MailContact) {
        val a = account ?: return
        run(appText(R.string.mail_saving_contact), false) { _, _ ->
            val address = contact.address()
            require(MimeCodec.addresses(address).size == 1) { appText(R.string.mail_enter_one_valid_email_address) }
            withContext(Dispatchers.IO) { repo.store(a).saveContact(contact) }
            loadCache()
            status = appText(R.string.mail_contact_saved)
        }
    }

    fun addRecipients(selected: List<MailContact>, field: String = "to"): Boolean {
        val d = draft ?: return false
        try {
            val next =
                when (field) {
                    "cc" -> d.copy(cc = MailAddresses.add(d.cc, selected))
                    "bcc" -> d.copy(bcc = MailAddresses.add(d.bcc, selected))
                    else -> d.copy(to = MailAddresses.add(d.to, selected))
                }
            require(
                (MailAddresses.parse(next.to) +
                        MailAddresses.parse(next.cc) +
                        MailAddresses.parse(next.bcc))
                    .distinctBy { it.email.lowercase() }
                    .size <= 50
            ) {
                appText(R.string.mail_up_to_50_recipients_in_total)
            }
            update(next)
            return true
        } catch (e: IllegalArgumentException) {
            status = e.message.orEmpty()
            error = true
            return false
        }
    }

    internal fun openFilter(value: MailFilter) {
        filter = value
        unreadOnly = value == MailFilter.UNREAD
        query = ""
        go("inbox")
    }

    fun compose(reply: Boolean = false, replyAll: Boolean = false, forward: Boolean = false) {
        if (busy || page == "compose") return
        dismissStatus()
        val a = account ?: return
        val m = selected
        if (
            forward &&
                m != null &&
                m.attachments.any { it.local.isBlank() || !repo.file(a, it.local).isFile }
        ) {
            showMessage(appText(R.string.mail_download_all_original_attachments_before_forwarding), true)
            return
        }
        if (
            forward &&
                m != null &&
                m.attachments.sumOf { it.size.coerceAtLeast(0) } > MAX_ATTACHMENT_BYTES
        ) {
            showMessage(appText(R.string.mail_the_original_attachments_exceed_25_mb), true)
            return
        }
        val signature =
            ReadingPreferences(getApplication())
                .signature(a.id)
                .takeIf { it.isNotBlank() }
                ?.let { "\n\n$it" }
                .orEmpty()
        val d =
            try {
                if (forward && m != null)
                    Draft(
                        subject =
                            if (m.subject.startsWith("Fwd:", true)) m.subject
                            else "Fwd: ${m.subject}",
                        body = signature + quotedForward(m),
                        attachments = m.attachments.map { it.copy(contentId = "") },
                    )
                else if (reply && m != null) {
                    val recipients = replyGroups(m, a.email, replyAll, listOf(a.username))
                    Draft(
                        to = recipients.to,
                        cc = recipients.cc,
                        body = signature,
                        subject =
                            if (m.subject.startsWith("Re:", true)) m.subject
                            else "Re: ${m.subject}",
                        replyId = m.messageId,
                    )
                } else Draft(body = signature)
            } catch (e: IllegalArgumentException) {
                showMessage(e.message.orEmpty(), true)
                return
            }
        setComposerOrigin(
            if ((reply || forward) && page == "reader") "reader"
            else if (page == "contacts") "contacts" else "inbox"
        )
        draft = d
        page = "compose"
        save(d, a)
    }

    fun openDraft(d: Draft) {
        if (busy) return
        setComposerOrigin("drafts")
        dismissStatus()
        draft = d
        page = "compose"
        saveMessage = draftStatus(d)
    }

    fun update(d: Draft) {
        if (
            busy ||
                draft?.id != d.id ||
                draft?.state !in setOf(SendState.DRAFT, SendState.FAILED) ||
                d.state !in setOf(SendState.DRAFT, SendState.FAILED)
        )
            return
        draft = d.copy(state = SendState.DRAFT, version = requireNotNull(draft).version + 1,
            accepted = emptyList(), rejected = emptyList(), unknown = emptyList())
        account?.let { save(requireNotNull(draft), it) }
    }

    private fun save(d: Draft, a: Account) {
        saveMessage = R.string.mail_saving_draft
        latestSave =
            viewModelScope.launch {
                saves.withLock {
                    try {
                        withContext(Dispatchers.IO) { repo.store(a).save(d) }
                        if (draft?.id == d.id && draft == d) {
                            saveMessage = R.string.mail_draft_saved_on_this_device
                            if (!busy && status == appText(R.string.mail_keep_draft_retry)) dismissStatus()
                        }
                    } catch (_: Exception) {
                        if (draft?.id == d.id && draft == d) {
                            saveMessage = R.string.mail_keep_draft
                            if (!busy) {
                                status = appText(R.string.mail_keep_draft_retry)
                                error = true
                                retry = ::retrySave
                            }
                        }
                    }
                }
            }
    }

    fun retrySave() {
        val a = account ?: return
        val d = draft ?: return
        if (d.state !in setOf(SendState.DRAFT, SendState.FAILED)) return
        run(appText(R.string.mail_saving_draft), false, again = ::retrySave) { _, _ ->
            latestSave?.join()
            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(d) } }
            saveMessage = R.string.mail_draft_saved_on_this_device
            status = saveStatus
        }
    }

    fun saveAndLeave() {
        val a = account ?: return
        val d = draft ?: return
        run(appText(R.string.mail_saving_draft), false, again = { saveAndLeave() }) { _, _ ->
            latestSave?.join()
            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(d) } }
            saveMessage = R.string.mail_draft_saved_on_this_device
            loadCache()
            page = composerDestination()
            status = appText(R.string.mail_draft_saved_continue_in_mailboxes_drafts)
            _feedback.tryEmit(Unit)
        }
    }

    fun discard() {
        val a = account ?: return
        val d = draft ?: return
        run(appText(R.string.mail_removing_draft), false) { _, _ ->
            latestSave?.join()
            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).discard(d.id) } }
            draft = null
            page = composerDestination()
            loadCache()
            status = appText(R.string.mail_draft_removed)
        }
    }

    fun attach(uri: Uri) {
        val a = account ?: return
        val d = draft ?: return
        run(appText(R.string.mail_copying_attachment_to_this_device), again = { attach(uri) }) { token, _ ->
            val attachment = repo.import(a, uri, token)
            token.check()
            require(d.attachments.sumOf { it.size } + attachment.size <= MAX_ATTACHMENT_BYTES) {
                appText(R.string.mail_attachments_must_total_25_mb_or)
            }
            val next = d.copy(attachments = d.attachments + attachment, version = d.version + 1)
            draft = next
            saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(next) } }
            saveMessage = R.string.mail_draft_and_attachments_saved_on_this
            status = appText(R.string.mail_attachment_added)
        }
    }

    fun download(file: Attachment) {
        val a = account ?: return
        val m = selected ?: return
        run(appText(R.string.mail_downloading, file.name), again = { download(file) }, network = true) { token, progress ->
            if (file.local.isBlank() || !repo.file(a, file.local).isFile) requireOnline()
            var lastProgress = 0L
            val (next, cached) =
                repo.download(a, m, file, token) { bytes ->
                    val now = System.nanoTime()
                    if (now - lastProgress >= 100_000_000L) {
                        lastProgress = now
                        progress(appText(R.string.mail_downloading_kb, bytes/1024))
                    }
                }
            token.check()
            selected = next
            availableFile = a to cached
            status = appText(R.string.mail_attachment_downloaded_you_can_open_or)
        }
    }

    fun send() {
        if (busy || draft?.state !in setOf(SendState.DRAFT, SendState.FAILED)) return
        val a = account ?: return
        val d = draft ?: return
        try {
            MimeCodec.recipients(d)
            require(d.body.isNotBlank() || d.attachments.isNotEmpty()) { appText(R.string.mail_enter_a_message_or_attach_a) }
        } catch (t: Exception) {
            retry = null
            status = message(t)
            error = true
            return
        }
        var attempted = false
        run(
            appText(R.string.mail_saving_and_preparing_to_send),
            true,
            network = true,
            failureMessage = { cause ->
                when (draft?.state) {
                    SendState.UNCERTAIN,
                    SendState.TRANSMITTING -> appText(draftStatus(requireNotNull(draft)))
                    SendState.SENT -> appText(R.string.mail_accepted_by_server_the_local_list)
                    else -> appText(R.string.mail_not_submitted_check_the_draft_before, message(cause))
                }
            },
        ) { token, progress ->
            sendCountdown = 5
            try {
                latestSave?.join()
                saves.withLock { withContext(Dispatchers.IO) { repo.store(a).save(d) } }
                requireOnline()
                for (seconds in 5 downTo 1) {
                    sendCountdown = seconds
                    status = getApplication<Application>().getString(R.string.care_delayed, seconds)
                    delay(1000)
                }
                token.check()
                requireOnline()
                if (d.followTaskId.isNotBlank()) {
                    status = getApplication<Application>().getString(R.string.care_server)
                    care.verifyFollowup(a, d, token)
                    token.check()
                    requireOnline()
                }
                cancellable = false
                sendCountdown = 0
                attempted = true
                saves.withLock { repo.send(a, d, token, progress) }
            } finally {
                sendCountdown = 0
                // Even a dropped connection/cancelled UI must reflect the durable SMTP state.
                withContext(NonCancellable) {
                    try {
                        val persisted = withContext(Dispatchers.IO) { repo.store(a).draft(d.id) }
                        if (persisted != null) {
                            draft = persisted
                            saveMessage = draftStatus(persisted)
                        } else if (attempted) {
                            draft = d.copy(state = SendState.UNCERTAIN)
                            saveMessage = R.string.mail_cannot_verify_delivery_check_your_mailbox
                        }
                    } catch (t: Exception) {
                        if (attempted) {
                            draft = d.copy(state = SendState.UNCERTAIN)
                            saveMessage = R.string.mail_cannot_verify_delivery_check_your_mailbox
                        }
                        throw t
                    }
                }
            }
            loadCache()
            if (draft?.state == SendState.SENT) {
                page = "inbox"
                status = appText(R.string.mail_message_sent_recorded_on_this_device)
                _feedback.tryEmit(Unit)
            } else {
                status = saveStatus
                error = true
            }
        }
    }

    internal fun reviewDraft(owner: Account, value: Draft) {
        if (busy || account != owner || value.state != SendState.DRAFT || page !in setOf("reader", "inbox", "compose")) {
            return
        }
        care.close()
        if (page != "compose") setComposerOrigin(page)
        draft = value
        page = "compose"
        save(value, owner)
    }

    internal fun saveCopy() {
        val a = account ?: return
        val d = draft ?: return
        if (d.state != SendState.SENT || d.sentCopyStored || page != "compose") return
        val app = getApplication<Application>()
        run(app.getString(R.string.care_append), network = true,
            failureMessage = { app.getString(R.string.care_append_failed) }) { operation, _ ->
            requireOnline()
            draft = repo.saveSentCopy(a, d.id, operation)
            status = app.getString(R.string.care_append_success)
            loadCache()
        }
    }

    internal fun removeAccount(a: Account) {
        if (busy || page != "add" || editingAccount != a) return
        run(getApplication<Application>().getString(R.string.care_remove_account), false) { _, _ ->
            latestSave?.join()
            care.clear()
            if (assistantState.isInitialized()) assistant.forget(a.id)
            repo.remove(a)
            accounts = repo.initialize()
            account = accounts.firstOrNull { it.id == account?.id } ?: accounts.firstOrNull()
            folder = "INBOX"
            folders = listOf(folder)
            editingAccount = null
            query = ""
            serverSearchQuery = ""
            serverSearchResults = emptyList()
            selected = null
            mails = emptyList()
            contacts = emptyList()
            drafts = emptyList()
            draft = null
            assistantUndo = null
            availableFile = null
            stars = emptySet()
            filter = MailFilter.ALL
            unreadOnly = false
            limit = 50
            page = if (account == null) "add" else "inbox"
            if (account != null) loadCache()
            status = ""
        }
    }

    override fun onCleared() {
        care.stop()
        if (assistantState.isInitialized()) assistant.dispose()
        connection.close()
        op?.cancel()
        super.onCleared()
    }
}
