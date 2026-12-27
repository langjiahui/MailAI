package com.mailai.mobile.data

import com.mailai.mobile.mailText
import androidx.core.content.edit
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.mailai.mobile.background.AppPreferences
import com.mailai.mobile.background.MailNotifications
import com.mailai.mobile.mail.*
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class MailRepository(
    private val context: Context,
    val accounts: AccountStore = AccountStore(context),
    private val transport: MailTransport = MailTransport.onDevice(context),
) {
    private val stores = ConcurrentHashMap<String, MailStore>()

    private val syncLocks = ConcurrentHashMap<String, Mutex>()
    private val copyLocks = ConcurrentHashMap<String, Mutex>()
    private val removed = ConcurrentHashMap.newKeySet<String>()

    fun store(a: Account): MailStore =
        stores.computeIfAbsent(a.id) {
            check(a.id !in removed) { mailText("账号已移除", "Account removed") }
            MailStore(context, a.id).apply {
                recoverInterrupted()
                initializeContacts()
            }
        }

    fun accountDir(a: Account) =
        File(context.filesDir, "accounts/${UUID.fromString(a.id)}").apply { mkdirs() }

    fun file(a: Account, name: String): File {
        require(name.matches(Regex("[a-zA-Z0-9.-]+")) && !name.contains(".."))
        return File(accountDir(a), name)
    }

    suspend fun search(a: Account, folder: String, query: String, limit: Int, op: Operation) =
        withContext(Dispatchers.IO) {
            transport.search(a, accounts.password(a.id), folder, query, limit, op)
        }

    suspend fun cached(accounts: List<Account>, folders: Set<String>? = null): List<AccountMail> =
        withContext(Dispatchers.IO) {
            accounts.distinctBy { it.id }.flatMap { a ->
                val db = store(a)
                (folders ?: db.cachedFolders().toSet()).flatMap { folder ->
                    db.summaries(folder).map { AccountMail(a, it) }
                }
            }.sortedByDescending { it.mail.date }
        }

    suspend fun replies(a: Account, messageId: String, op: Operation) =
        withContext(Dispatchers.IO) {
            transport.replies(a, accounts.password(a.id), messageId, op)
        }

    suspend fun initialize(): List<Account> =
        withContext(Dispatchers.IO) { accounts.all().also { list -> list.forEach(::store) } }

    suspend fun add(a: Account, password: String, op: Operation, status: (String) -> Unit) =
        withContext(Dispatchers.IO) {
            require(password.isNotBlank()) { mailText("请填写邮箱密码或授权码", "Enter your email password or app password.") }
            MimeCodec.addresses(a.email).also { require(it.size == 1) }
            require(accounts.all().none { it.email.equals(a.email, true) && it.id != a.id }) {
                mailText("这个邮箱已经添加", "This account has already been added.")
            }
            AccountSetup.requireMatchingProvider(a)
            transport.verify(a, password, op, status)
            op.check()
            status(mailText("正在安全保存账户…", "Saving account securely…"))
            syncLocks.computeIfAbsent(a.id) { Mutex() }.withLock {
                val previous = accounts.all().find { it.id == a.id }
                accounts.put(a, password)
                if (previous != null && (previous.imap != a.imap || previous.username != a.username))
                    store(a).clearMessageCache()
                else store(a)
            }
        }

    /** Explicit device-only removal; never issue an IMAP command or touch exported files. */
    suspend fun remove(a: Account) = withContext(Dispatchers.IO) {
        val id = UUID.fromString(a.id).toString()
        require(id == a.id)
        syncLocks.computeIfAbsent(id) { Mutex() }.withLock {
            copyLocks.computeIfAbsent(id) { Mutex() }.withLock {
                check(a in accounts.all()) { mailText("账号已变更，请重新核对", "Account changed. Check it again.") }
                check(store(a).drafts().none {
                    it.state == SendState.CONNECTING || it.state == SendState.TRANSMITTING
                }) { mailText("正在发送，请稍后移除账号", "Sending in progress. Remove this account later.") }
                com.mailai.mobile.care.CareStore.removeAccount(context, id)
                com.mailai.mobile.assistant.AssistantCache(context).use { it.removeAccount(id) }
                context.getSystemService(android.app.NotificationManager::class.java)
                    .cancel("mail.$id", 1)
                ReadingPreferences(context).data.edit(commit = true) {
                    remove("stars.$id")
                    remove("signature.$id")
                }
                AppPreferences(context).data.edit(commit = true) {
                    remove("sync.$id.time")
                    remove("sync.$id.ok")
                }
                com.mailai.mobile.background.BackgroundHealth(context).remove(id)
                val images = File(context.cacheDir, "mail-images")
                File(images, id).deleteRecursively()
                // Legacy images and disposable PDF previews predate account-specific paths.
                images.listFiles()?.filter { it.isFile }?.forEach { it.delete() }
                File(context.cacheDir, "mail-output").deleteRecursively()
                stores.remove(id)?.close()
                check(context.deleteDatabase("mail-$id.db") ||
                    !context.getDatabasePath("mail-$id.db").exists()) { mailText("未能清除本地邮件", "Could not clear local messages.") }
                val directory = File(context.filesDir, "accounts/$id")
                check(!directory.exists() || directory.deleteRecursively()) { mailText("未能清除本地附件", "Could not clear local attachments.") }
                accounts.remove(id)
                removed.add(id)
                Unit
            }
        }
    }

    suspend fun folders(a: Account, op: Operation) =
        withContext(Dispatchers.IO) { transport.folders(a, accounts.password(a.id), op) }

    suspend fun sync(
        a: Account, folder: String, limit: Int, op: Operation,
        onLatest: suspend () -> Unit = {},
    ) {
        val caller = kotlin.coroutines.coroutineContext.minusKey(kotlinx.coroutines.Job)
        withContext(Dispatchers.IO) {
            syncLocks.computeIfAbsent(a.id) { Mutex() }.withLock {
                syncLocked(a, folder, limit, op) { withContext(caller) { onLatest() } }
            }
        }
    }

    private suspend fun syncLocked(
        a: Account, folder: String, limit: Int, op: Operation,
        onLatest: suspend () -> Unit = {},
    ) {
        op.check()
        check(a in accounts.all()) { mailText("账号配置已变更，请刷新", "Account settings changed. Refresh to continue.") }
        val db = store(a)
        val known = if (limit > 50) db.messageCount(folder) else 0
        transport.syncPages(a, accounts.password(a.id), folder, limit, op,
            db.cursor(folder), known, db::cachedEnvelope) { page ->
            op.check()
            db.mergePage(folder, page)
            if (page.latest && (!page.advance || limit > 50)) onLatest()
        }
        if (folder.equals("INBOX", true)) {
            deliverPendingLocked(a)
            AppPreferences(context).syncResult(a.id, true)
        }
    }

    /** Foreground refresh and all workers share this lock: one successful check satisfies both. */
    suspend fun syncBackground(a: Account, op: Operation, force: Boolean = false) =
        withContext(Dispatchers.IO) {
            syncLocks
                .computeIfAbsent(a.id) { Mutex() }
                .withLock {
                    if (a !in accounts.all()) return@withLock
                    val prefs = AppPreferences(context)
                    if (!prefs.background || (!force && !prefs.needsSync(a.id))) return@withLock
                    val health = com.mailai.mobile.background.BackgroundHealth(context)
                    health.started(a.id)
                    try {
                        syncLocked(a, "INBOX", 50, op)
                        health.finished(a.id)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        health.finished(a.id, "interrupted")
                        throw e
                    } catch (e: Exception) {
                        if (op.isCancelled) {
                            health.finished(a.id, "interrupted")
                            throw kotlinx.coroutines.CancellationException(mailText("后台检查已取消", "Background check canceled"), e)
                        }
                        prefs.syncResult(a.id, false)
                        health.finished(
                            a.id,
                            com.mailai.mobile.background.BackgroundHealth.failure(e),
                        )
                        throw e
                    }
                }
        }

    suspend fun deliverPending(a: Account) =
        withContext(Dispatchers.IO) {
            syncLocks.computeIfAbsent(a.id) { Mutex() }.withLock {
                if (a.id !in removed) deliverPendingLocked(a)
            }
        }

    private fun deliverPendingLocked(a: Account) {
        val db = store(a)
        val pending = db.pendingArrivals()
        // Explicitly disabling background mail discards its alerts, unlike system permission
        // denial.
        if (!AppPreferences(context).background || MailNotifications.show(context, a, pending))
            db.acknowledgeArrivals(pending.map { it.key })
    }

    suspend fun read(a: Account, item: MailItem, op: Operation, force: Boolean = false) =
        withContext(Dispatchers.IO) {
            if (!force && item.body != null && item.contentVersion >= 1) item
            else {
                var inlineBytes = 0L
                transport
                    .read(a, accounts.password(a.id), item, op) { attachment, part ->
                        val cached =
                            item.attachments.firstOrNull {
                                it.part == attachment.part &&
                                    it.name == attachment.name &&
                                    it.local.isNotBlank()
                            }
                        if (cached != null && file(a, cached.local).isFile)
                            return@read attachment.copy(
                                local = cached.local,
                                size = file(a, cached.local).length(),
                            )
                        require(inlineBytes < 8L * 1024 * 1024) { mailText("内嵌图片较多，可单独下载", "Too many inline images. Download them separately.") }
                        val token = UUID.randomUUID().toString()
                        val pending = file(a, "$token.part")
                        val dest = file(a, token)
                        try {
                            val size =
                                part.inputStream.use { input ->
                                    pending.outputStream().use { output ->
                                        MimeCodec.copyBounded(
                                            input,
                                            output,
                                            minOf(3L * 1024 * 1024, 8L * 1024 * 1024 - inlineBytes),
                                            op,
                                        )
                                    }
                                }
                            op.check()
                            check(pending.renameTo(dest))
                            inlineBytes += size
                            attachment.copy(size = size, local = token)
                        } finally {
                            pending.delete()
                        }
                    }
                    .let { loaded ->
                        loaded.copy(
                            attachments =
                                loaded.attachments.map { fresh ->
                                    val cached =
                                        item.attachments.firstOrNull {
                                            it.part == fresh.part &&
                                                it.name == fresh.name &&
                                                it.local.isNotBlank()
                                        }
                                    if (
                                        fresh.local.isBlank() &&
                                            cached != null &&
                                            file(a, cached.local).isFile
                                    )
                                        fresh.copy(
                                            local = cached.local,
                                            size = file(a, cached.local).length(),
                                        )
                                    else fresh
                                }
                        )
                    }
                    .also {
                        op.check()
                        store(a).put(it)
                    }
            }
        }

    fun originalFile(a: Account, item: MailItem): File {
        val digest =
            java.security.MessageDigest.getInstance("SHA-256")
                .digest((a.imap.toString() + "\n" + a.username + "\n" + item.key).toByteArray())
                .joinToString("") { "%02x".format(it) }
        return file(a, "original-$digest.eml")
    }

    suspend fun exportOriginal(a: Account, item: MailItem, op: Operation): File =
        withContext(Dispatchers.IO) {
            op.check()
            val target = originalFile(a, item)
            if (target.isFile) return@withContext target
            val pending = File.createTempFile("original-", ".part", accountDir(a))
            try {
                pending.outputStream().use {
                    transport.original(a, accounts.password(a.id), item, op, it)
                }
                op.check()
                check(pending.renameTo(target)) { mailText("原始邮件保存失败，请重试", "Could not save the original message. Try again.") }
                target
            } finally {
                pending.delete()
            }
        }

    suspend fun seen(a: Account, item: MailItem, op: Operation) =
        withContext(Dispatchers.IO) {
            transport.seen(a, accounts.password(a.id), item, op)
            op.check()
            store(a).put(item.copy(unread = false))
        }

    suspend fun import(a: Account, uri: Uri, op: Operation): Attachment =
        withContext(Dispatchers.IO) {
            val resolver = context.contentResolver
            val name =
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    c ->
                    if (c.moveToFirst()) c.getString(0) else mailText("附件", "Attachment")
                } ?: mailText("附件", "Attachment")
            val token = UUID.randomUUID().toString()
            val pending = file(a, "$token.part")
            val dest = file(a, token)
            try {
                val size =
                    requireNotNull(resolver.openInputStream(uri)).use { input ->
                        pending.outputStream().use { output ->
                            MimeCodec.copyBounded(input, output, MAX_ATTACHMENT_BYTES, op)
                        }
                    }
                op.check()
                check(pending.renameTo(dest))
                Attachment(
                    "",
                    MimeCodec.fileName(name),
                    resolver.getType(uri) ?: "application/octet-stream",
                    size,
                    token,
                    sha256 = dest.digest(op),
                )
            } finally {
                pending.delete()
            }
        }

    suspend fun download(
        a: Account,
        item: MailItem,
        attachment: Attachment,
        op: Operation,
        progress: (Long) -> Unit,
    ): Pair<MailItem, Attachment> =
        withContext(Dispatchers.IO) {
            if (attachment.local.isNotBlank() && file(a, attachment.local).isFile)
                return@withContext item to attachment
            val token = UUID.randomUUID().toString()
            val pending = file(a, "$token.part")
            val dest = file(a, token)
            try {
                val size =
                    transport.download(
                        a,
                        accounts.password(a.id),
                        item,
                        attachment,
                        pending,
                        op,
                        progress,
                    )
                op.check()
                check(pending.renameTo(dest))
                val cached = attachment.copy(local = token, size = size, sha256 = dest.digest(op))
                val next =
                    item.copy(
                        attachments =
                            item.attachments.map { if (it.part == attachment.part) cached else it }
                    )
                store(a).put(next)
                next to cached
            } finally {
                pending.delete()
            }
        }

    /** Private attachment files are immutable. Bind the actual bytes to the approved draft. */
    private fun snapshot(a: Account, draft: Draft, op: Operation): Draft {
        val files = draft.attachments.map { item ->
            op.check()
            val source = file(a, item.local)
            require(source.isFile && source.length() in 0..MAX_ATTACHMENT_BYTES &&
                (item.size < 0 || source.length() == item.size)) { mailText("附件已变化，请重新选择", "Attachment changed. Select it again.") }
            val digest = source.digest(op)
            require(item.sha256.isEmpty() || item.sha256 == digest) { mailText("附件内容已变化，请重新选择", "Attachment contents changed. Select it again.") }
            item.copy(sha256 = digest, size = source.length())
        }
        return draft.copy(attachments = files)
    }

    private fun File.digest(op: Operation): String {
        val hash = java.security.MessageDigest.getInstance("SHA-256")
        inputStream().buffered().use { input ->
            val bytes = ByteArray(64 * 1024)
            while (true) {
                op.check()
                val n = input.read(bytes)
                if (n < 0) break
                hash.update(bytes, 0, n)
            }
        }
        return hash.digest().joinToString("") { "%02x".format(it) }
    }

    /** User-requested server filing has no path to the sending operation. */
    suspend fun saveSentCopy(a: Account, draftId: String, op: Operation): Draft =
        withContext(Dispatchers.IO) {
            copyLocks.computeIfAbsent(a.id) { Mutex() }.withLock {
                check(a in accounts.all()) { mailText("账号已变更，请重新核对", "Account changed. Check it again.") }
                val db = store(a)
                val d = requireNotNull(db.draft(draftId))
                check(d.state == SendState.SENT) { mailText("只可补存服务器确认接受的邮件", "Only messages accepted by the server can be archived.") }
                if (d.sentCopyStored) return@withLock d
                val sent = setOf(SendState.SENT)
                var appending = false
                try {
                    transport.saveSentCopy(a, accounts.password(a.id), d, { file(a, it) }, op,
                        prepare = { snapshot(a, d, op) }) {
                        db.transition(draftId, sent, SendState.SENT) {
                            check(!it.sentCopyPending && !it.sentCopyStored)
                            it.copy(sentCopyPending = true)
                        }
                        appending = true
                    }
                } catch (e: Exception) {
                    // Only an explicit negative reply proves APPEND can safely be retried.
                    if (appending && (e.cause is com.sun.mail.iap.CommandFailedException ||
                        e.cause is com.sun.mail.iap.BadCommandException)) {
                        db.transition(draftId, sent, SendState.SENT) { it.copy(sentCopyPending = false) }
                    }
                    throw e
                }
                db.transition(draftId, sent, SendState.SENT) {
                    it.copy(sentCopyStored = true, sentCopyPending = false)
                }
            }
        }

    suspend fun send(a: Account, draft: Draft, op: Operation, status: (String) -> Unit): SendState =
        withContext(Dispatchers.IO) {
            val lock = copyLocks.computeIfAbsent(a.id) { Mutex() }
            check(lock.tryLock()) { mailText(
                "正在处理本邮箱的发送记录，请勿重复提交",
                "This account is processing sent messages. Please do not submit again.",
            ) }
            try {
                sendLocked(a, draft, op, status)
            } finally {
                lock.unlock()
            }
        }

    private fun sendLocked(
        a: Account, draft: Draft, op: Operation, status: (String) -> Unit,
    ): SendState {
        op.check()
        check(a in accounts.all()) { mailText("发件账号已变更，请重新核对", "Sender account changed. Check it again.") }
        val db = store(a)
        db.beginSend(draft)
        var submitted = false
        return try {
            val frozen = snapshot(a, draft, op)
            status(mailText("正在连接发件服务器…", "Connecting to outgoing server…"))
            transport.send(a, accounts.password(a.id), frozen, { file(a, it) }, op) {
                op.check()
                db.transition(draft.id, setOf(SendState.CONNECTING), SendState.TRANSMITTING) {
                    it.copy(attachments = frozen.attachments)
                }
                submitted = true
                status(mailText("正在提交邮件，请等待服务器确认…", "Submitting message… Waiting for server confirmation."))
            }
            db.transition(draft.id, setOf(SendState.TRANSMITTING), SendState.SENT) {
                it.copy(accepted = addressesOf(draft))
            }
            SendState.SENT
        } catch (t: Throwable) {
            val receipt = DeliveryReceipt.from(draft, submitted, t)
            db.transition(draft.id, setOf(SendState.CONNECTING, SendState.TRANSMITTING),
                receipt.state) {
                it.copy(accepted = receipt.accepted, rejected = receipt.rejected,
                    unknown = receipt.unknown)
            }
            if (receipt.state == SendState.FAILED) throw t
            receipt.state
        }
    }
}

internal fun addressesOf(draft: Draft) =
    MimeCodec.recipients(draft).flatMap { (_, addresses) -> addresses.map { it.address } }

internal data class DeliveryReceipt(
    val state: SendState, val accepted: List<String> = emptyList(),
    val rejected: List<String> = emptyList(), val unknown: List<String> = emptyList(),
) {
    companion object {
        fun from(draft: Draft, submitted: Boolean, error: Throwable): DeliveryReceipt {
            if (!submitted) return DeliveryReceipt(SendState.FAILED)
            val failure = error as? javax.mail.SendFailedException
            fun emails(values: Array<javax.mail.Address>?) =
                values.orEmpty().mapNotNull { (it as? javax.mail.internet.InternetAddress)?.address }
                    .map { it.lowercase(java.util.Locale.ROOT) }.toSet()
            val sent = emails(failure?.validSentAddresses)
            val rejected = emails(failure?.invalidAddresses)
            val notSent = emails(failure?.validUnsentAddresses)
            val all = addressesOf(draft)
            val accepted = all.filter { it.lowercase(java.util.Locale.ROOT) in sent }
            val refused = all.filter { it.lowercase(java.util.Locale.ROOT) in rejected }
            val known = sent + rejected + if (rejected.isNotEmpty() || sent.isNotEmpty()) notSent else emptySet()
            val unknown = all.filter { it.lowercase(java.util.Locale.ROOT) !in known }
            // A connection loss after DATA cannot be treated as a negative receipt.
            val state = when {
                accepted.size == all.size -> SendState.SENT
                accepted.isNotEmpty() || unknown.isNotEmpty() -> SendState.UNCERTAIN
                else -> SendState.FAILED
            }
            return DeliveryReceipt(state, accepted, refused, unknown)
        }
    }
}
