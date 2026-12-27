package com.mailai.mobile.mail

import com.mailai.mobile.mailText
import com.mailai.mobile.MailLanguage
import com.mailai.mobile.data.*
import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPStore
import java.io.File
import java.net.InetAddress
import java.util.Properties
import javax.mail.*
import javax.mail.internet.InternetAddress
import javax.net.ssl.SSLSocketFactory

class MailLoginFailure(val stage: String, val host: String, cause: AuthenticationFailedException) :
    Exception(if (MailLanguage.english) "$stage verification failed" else "$stage 验证失败", cause)

class MailSearchFailure(cause: MessagingException) : MessagingException(mailText("服务器搜索未完成", "Server search incomplete"), cause)

class MailTransport
internal constructor(
    private val resolve: (String) -> InetAddress = { NetworkPolicy.resolveMail(it) },
    private val tls: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory,
    private val routes: (() -> MailRoute)? = null,
) {
    companion object {
        fun onDevice(context: android.content.Context): MailTransport {
            val networks = MailNetworks(context.applicationContext)
            return MailTransport(routes = networks::route)
        }
    }

    private fun session(server: Server, protocol: String, op: Operation): Session {
        require(server.port in 1..65535)
        val route = routes?.invoke() ?: MailRoute(resolve) {}
        val address = route.resolve(server.host)
        op.check()
        val p =
            Properties().apply {
                setProperty("mail.$protocol.connectiontimeout", "15000")
                setProperty("mail.$protocol.timeout", "20000")
                setProperty("mail.$protocol.writetimeout", "20000")
                setProperty(
                    "mail.$protocol.ssl.enable",
                    (server.security == Security.TLS).toString(),
                )
                setProperty(
                    "mail.$protocol.starttls.enable",
                    (server.security == Security.STARTTLS).toString(),
                )
                setProperty(
                    "mail.$protocol.starttls.required",
                    (server.security == Security.STARTTLS).toString(),
                )
                // Hostname verification is enforced by PinnedTlsFactory/JSSE against server.host.
                // JavaMail sees the pinned IP, so its second hostname check would be incorrect.
                setProperty("mail.$protocol.ssl.checkserveridentity", "false")
                setProperty("mailai.connectHost", address.hostAddress)
                setProperty("mail.$protocol.ssl.protocols", "TLSv1.2 TLSv1.3")
                setProperty("mail.$protocol.socketFactory.fallback", "false")
                put("mail.$protocol.socketFactory", PinnedSocketFactory(address, op, route.bind))
                put(
                    "mail.$protocol.ssl.socketFactory",
                    PinnedTlsFactory(server.host, address, op, tls, route.bind),
                )
                setProperty("mail.smtp.auth", "true")
                setProperty("mail.smtp.sendpartial", "false")
                setProperty("mail.smtp.quitwait", "false")
                setProperty("mail.imap.peek", "true")
                setProperty("mail.imap.fetchsize", "65536")
                setProperty("mail.imap.connectionpoolsize", "1")
                setProperty("mail.mime.decodefilename", "true")
            }
        return Session.getInstance(p)
    }

    private inline fun <T> imap(a: Account, password: String, op: Operation, block: (IMAPStore) -> T): T {
        val session = session(a.imap, "imap", op)
        val store = session.getStore("imap") as IMAPStore
        try {
            store.connect(
                session.getProperty("mailai.connectHost"),
                a.imap.port,
                a.username,
                password,
            )
            op.check()
            return block(store)
        } finally {
            runCatching { store.close() }
        }
    }

    fun verify(a: Account, password: String, op: Operation, status: (String) -> Unit) {
        status(mailText("正在验证收信服务器…", "Verifying incoming server…"))
        try {
            imap(a, password, op) {
                it.getFolder("INBOX").let { f ->
                    f.open(Folder.READ_ONLY)
                    f.close(false)
                }
            }
        } catch (e: AuthenticationFailedException) {
            throw MailLoginFailure(mailText("收信", "Incoming"), a.imap.host, e)
        }
        op.check()
        status(mailText("正在验证发信服务器…", "Verifying outgoing server…"))
        val session = session(a.smtp, "smtp", op)
        val transport = session.getTransport("smtp")
        try {
            transport.connect(
                session.getProperty("mailai.connectHost"),
                a.smtp.port,
                a.username,
                password,
            )
            op.check()
        } catch (e: AuthenticationFailedException) {
            throw MailLoginFailure(mailText("发信", "Outgoing"), a.smtp.host, e)
        } finally {
            runCatching { transport.close() }
        }
    }

    fun folders(a: Account, password: String, op: Operation): List<String> =
        imap(a, password, op) { store ->
            store.defaultFolder
                .list("*")
                .filter { it.type and Folder.HOLDS_MESSAGES != 0 }
                .map { it.fullName }
                .sortedBy { if (it.equals("INBOX", true)) "" else it }
        }

    private fun envelope(folder: IMAPFolder, m: Message): MailItem {
        val uid = folder.getUID(m)
        val validity = folder.uidValidity
        return MailItem(
            "${folder.fullName}:$validity:$uid",
            folder.fullName,
            validity,
            uid,
            MailAddresses.display(
                m.getHeader("From")?.joinToString(", ") ?: m.from?.joinToString().orEmpty()
            ),
            m.replyTo
                ?.joinToString { (it as? InternetAddress)?.address ?: it.toString() }
                .orEmpty(),
            MailAddresses.display(
                m.getHeader("To")?.joinToString(", ")
                    ?: m.getRecipients(Message.RecipientType.TO)?.joinToString().orEmpty()
            ),
            MailHeaderCodec.decode(m.getHeader("Subject")?.firstOrNull() ?: mailText("（无主题）", "(No subject)")),
            (m.sentDate ?: m.receivedDate)?.time ?: 0L,
            !m.isSet(Flags.Flag.SEEN),
            messageId = m.getHeader("Message-ID")?.firstOrNull().orEmpty(),
            references = listOf("In-Reply-To", "References")
                .flatMap { name -> m.getHeader(name)?.toList().orEmpty() }
                .flatMap { raw ->
                    Regex("<[^<>\\s]{1,512}>").findAll(raw.take(16384)).map { it.value }
                }.distinct().takeLast(100),
            automatic = m.getHeader("Auto-Submitted")?.any {
                it.substringBefore(';').trim().let { tag -> tag.isNotEmpty() && !tag.equals("no", true) }
            } == true || m.getHeader("X-Autoreply") != null || m.getHeader("X-Autorespond") != null,
            cc =
                MailAddresses.display(
                    m.getHeader("Cc")?.joinToString(", ")
                        ?: m.getRecipients(Message.RecipientType.CC)?.joinToString().orEmpty()
                ),
        )
    }

    data class SearchPage(val total: Int, val messages: List<MailItem>)

    /** IMAP SEARCH runs on the whole folder; only the newest bounded matches are fetched. */
    fun search(
        a: Account,
        password: String,
        folder: String,
        query: String,
        limit: Int,
        op: Operation,
    ): SearchPage {
        val q = query.trim()
        require(q.isNotBlank() && q.length <= 128 && q.none { it.isISOControl() }) {
            mailText("关键词需为 1–128 个字符", "Enter 1–128 characters.")
        }
        require(limit in 1..500) { mailText("搜索显示数量超出范围", "Search result limit out of range.") }
        val terms = arrayOf<javax.mail.search.SearchTerm>(
            javax.mail.search.FromStringTerm(q),
            javax.mail.search.SubjectTerm(q),
            javax.mail.search.BodyTerm(q),
            javax.mail.search.RecipientStringTerm(Message.RecipientType.TO, q),
            javax.mail.search.RecipientStringTerm(Message.RecipientType.CC, q),
        )
        return searchPage(a, password, folder, javax.mail.search.OrTerm(terms), limit, op)
    }

    private fun requireMessageId(value: String) {
        require(value.matches(Regex("<[^<>\\s]{1,512}>")) && value.none { it.isISOControl() }) {
            mailText("原邮件缺少有效标识，无法核对回复", "Missing original message ID. Replies cannot be verified.")
        }
    }

    internal fun replies(a: Account, password: String, messageId: String, op: Operation): SearchPage {
        requireMessageId(messageId)
        val query = javax.mail.search.OrTerm(
            javax.mail.search.HeaderTerm("In-Reply-To", messageId),
            javax.mail.search.HeaderTerm("References", messageId),
        )
        val page = searchPage(a, password, "INBOX", query, 500, op)
        // Some servers implement a broad substring search. Never infer a response from a substring.
        check(page.messages.all { messageId in it.references }) { mailText("回复引用不完整，请在邮箱内核对", "Incomplete reply references. Check the mailbox.") }
        return page
    }

    /** IMAPFolder.search silently fetches every body if SEARCH is unsupported. Never fall back. */
    private fun searchServer(f: IMAPFolder, term: javax.mail.search.SearchTerm): IntArray =
        try {
            f.doCommand { protocol ->
                (protocol as com.sun.mail.imap.protocol.IMAPProtocol).search(term)
            } as IntArray
        } catch (e: MessagingException) {
            if (e.cause is com.sun.mail.iap.CommandFailedException ||
                e.cause is com.sun.mail.iap.BadCommandException ||
                e.cause is javax.mail.search.SearchException) throw MailSearchFailure(e)
            throw e
        }

    private fun searchPage(
        a: Account, password: String, folder: String, term: javax.mail.search.SearchTerm,
        limit: Int, op: Operation,
    ): SearchPage = imap(a, password, op) { store ->
        val f = store.getFolder(folder) as IMAPFolder
        try {
            f.open(Folder.READ_ONLY)
            val numbers = searchServer(f, term)
            op.check()
            val window = numbers.sortedDescending().take(limit).map { f.getMessage(it) }.toTypedArray()
            SearchPage(numbers.size, fetchEnvelopes(f, window, op))
        } finally {
            if (f.isOpen) runCatching { f.close(false) }
        }
    }

    private fun fetchEnvelopes(
        f: IMAPFolder, messages: Array<Message>, op: Operation,
    ): List<MailItem> {
        op.check()
        if (messages.isEmpty()) return emptyList()
        f.fetch(messages, FetchProfile().apply {
            add(FetchProfile.Item.ENVELOPE)
            add(FetchProfile.Item.FLAGS)
            add(UIDFolder.FetchProfileItem.UID)
            listOf("Message-ID", "Subject", "From", "To", "Cc", "References", "In-Reply-To",
                "Auto-Submitted", "X-Autoreply", "X-Autorespond").forEach { add(it) }
        })
        return messages.map {
            op.check()
            envelope(f, it).also { item -> check(item.uid > 0) { mailText("邮件索引不完整，请重试", "Incomplete message index. Try again.") } }
        }
    }

    /**
     * A UID's headers cannot change within its UIDVALIDITY. Refresh flags for the visible
     * window, then request full envelopes only for unknown UIDs (including pre-upgrade rows
     * whose reply metadata has never been loaded).
     */
    private fun refreshEnvelopes(
        f: IMAPFolder, messages: Array<Message>, op: Operation,
        cached: (String) -> MailItem?,
    ): List<MailItem> {
        f.fetch(messages, FetchProfile().apply {
            add(UIDFolder.FetchProfileItem.UID)
            add(FetchProfile.Item.FLAGS)
        })
        val known = mutableMapOf<Long, MailItem>()
        val unknown = messages.filter { message ->
            op.check()
            val uid = f.getUID(message)
            check(uid > 0)
            val existing = cached("${f.fullName}:${f.uidValidity}:$uid")
            if (existing != null) {
                known[uid] = existing.copy(unread = !message.isSet(Flags.Flag.SEEN),
                    html = null, body = null, attachments = emptyList())
            }
            existing == null
        }
        return known.values + fetchEnvelopes(f, unknown.toTypedArray(), op)
    }

    /**
     * Reuse one read-only session. Publish the latest page first. Resolve UID holes with the
     * server (UIDs are not consecutive) and checkpoint each oldest-first batch before advancing
     * to the top page. A cancelled batch will be requested again, never skipped.
     */
    internal suspend fun syncPages(
        a: Account, password: String, folder: String, limit: Int, op: Operation,
        cursor: Pair<Long, Long>?, cachedCount: Int = 0,
        cached: ((String) -> MailItem?)? = null, commit: suspend (SyncPage) -> Unit,
    ) = imap(a, password, op) { store ->
        require(limit > 0)
        val f = store.getFolder(folder) as IMAPFolder
        try {
            f.open(Folder.READ_ONLY)
            val validity = f.uidValidity
            val count = f.messageCount
            check(validity > 0 && count >= 0) { mailText("无法确认邮箱索引，已保留缓存", "Cannot verify mailbox index. Your cache is intact.") }
            val start = maxOf(1, count - minOf(limit, 50) + 1)
            val previous = cursor?.takeIf { it.first == validity }?.second
            val newest = when {
                count == 0 -> emptyList()
                previous != null && cached != null ->
                    refreshEnvelopes(f, f.getMessages(start, count), op, cached)
                else -> fetchEnvelopes(f, f.getMessages(start, count), op)
            }
            val first = newest.minOfOrNull { it.uid } ?: 0L
            val gap = start > 1 && previous != null && first - previous > 1
            val latest = SyncPage(validity, newest, latest = true,
                advance = !gap, fromUid = if (start == 1) 0 else first)
            op.check()
            commit(latest)
            if (gap) {
                op.check()
                val skipped = f.getMessagesByUID(requireNotNull(previous) + 1, first - 1)
                    .sortedBy { f.getUID(it) }
                for (batch in skipped.chunked(50)) {
                    val items = fetchEnvelopes(f, batch.toTypedArray(), op)
                    check(items.all { it.uid > previous && it.uid < first })
                    commit(SyncPage(validity, items))
                }
                op.check()
                commit(latest.copy(latest = false, advance = true))
            }
            // Only an explicit request for older messages expands the historical window.
            if (limit > 50 && start > 1) {
                val from = maxOf(1, count - limit + 1)
                // Existing pages are local. Expanding a 10,000-item cache only requires the
                // next page, not 200 redundant requests for its entire history.
                val depth = if (previous != null) maxOf(50, cachedCount) else 50
                var end = maxOf(0, count - depth)
                while (end >= from) {
                    val begin = maxOf(from, end - 49)
                    val items = fetchEnvelopes(f, f.getMessages(begin, end), op)
                    commit(SyncPage(validity, items, advance = false))
                    end = begin - 1
                }
            }
        } finally {
            if (f.isOpen) runCatching { f.close(false) }
        }
    }

    fun sync(
        a: Account,
        password: String,
        folder: String,
        limit: Int,
        op: Operation,
    ): Pair<Long, List<MailItem>> =
        imap(a, password, op) { store ->
            val f = store.getFolder(folder) as IMAPFolder
            try {
                f.open(Folder.READ_ONLY)
                val count = f.messageCount
                val messages =
                    if (count == 0) emptyArray()
                    else f.getMessages(maxOf(1, count - limit + 1), count)
                f.uidValidity to fetchEnvelopes(f, messages, op)
            } finally {
                if (f.isOpen) f.close(false)
            }
        }

    private fun <T> existing(
        a: Account,
        password: String,
        item: MailItem,
        op: Operation,
        write: Boolean = false,
        block: (Message) -> T,
    ): T =
        imap(a, password, op) { store ->
            val f = store.getFolder(item.folder) as IMAPFolder
            try {
                f.open(if (write) Folder.READ_WRITE else Folder.READ_ONLY)
                check(f.uidValidity == item.validity) { mailText("邮箱索引已变化，请刷新列表后重试", "Mailbox index changed. Refresh the list and try again.") }
                val m = requireNotNull(f.getMessageByUID(item.uid)) { mailText("邮件已被移动或删除，请刷新列表", "Message moved or deleted. Refresh the list.") }
                block(m)
            } finally {
                if (f.isOpen) f.close(false)
            }
        }

    fun original(
        a: Account,
        password: String,
        item: MailItem,
        op: Operation,
        output: java.io.OutputStream,
    ) {
        existing(a, password, item, op) { message ->
            var written = 0L
            val bounded =
                object : java.io.OutputStream() {
                    override fun write(value: Int) {
                        write(byteArrayOf(value.toByte()), 0, 1)
                    }

                    override fun write(bytes: ByteArray, offset: Int, length: Int) {
                        op.check()
                        require(written + length <= 100L * 1024 * 1024) { mailText(
                            "原始邮件超过 100MB，无法在手机上导出",
                            "Original message exceeds 100 MB and cannot be exported on mobile.",
                        ) }
                        output.write(bytes, offset, length)
                        written += length
                    }
                }
            // IMAPMessage.writeTo streams the original MIME, including complete
            // headers and attachments. Do not reconstruct an EML from the cache.
            message.writeTo(bounded)
            op.check()
        }
    }

    fun read(
        a: Account,
        password: String,
        item: MailItem,
        op: Operation,
        inline: ((Attachment, Part) -> Attachment)? = null,
    ): MailItem =
        existing(a, password, item, op) { m ->
            val content = MimeCodec.content(m)
            val files =
                content.files.map { file ->
                    if (
                        inline != null &&
                            file.contentId.isNotBlank() &&
                            file.type.startsWith("image/") &&
                            content.html != null
                    ) {
                        try {
                            inline(file, MimeCodec.part(m, file.part))
                        } catch (e: java.util.concurrent.CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            file
                        }
                    } else file
                }
            op.check()
            envelope(m.folder as IMAPFolder, m)
                .copy(
                    body = content.text,
                    attachments = files,
                    html = content.html,
                    contentVersion = 1,
                    starred = item.starred,
                )
        }

    fun seen(a: Account, password: String, item: MailItem, op: Operation) =
        existing(a, password, item, op, true) { it.setFlag(Flags.Flag.SEEN, true) }

    fun download(
        a: Account,
        password: String,
        item: MailItem,
        attachment: Attachment,
        dest: File,
        op: Operation,
        progress: (Long) -> Unit,
    ): Long =
        existing(a, password, item, op) { message ->
            val part = MimeCodec.part(message, attachment.part)
            require(part.size <= MAX_ATTACHMENT_BYTES) { mailText("附件超过 25 MB 限制", "Attachment exceeds the 25 MB limit.") }
            part.inputStream.use { input ->
                dest.outputStream().use { output ->
                    MimeCodec.copyBounded(input, output, MAX_ATTACHMENT_BYTES, op, progress)
                }
            }
        }

    /**
     * Explicit copy only, never SMTP. Check Message-ID first, including after a lost APPEND
     * acknowledgement. A failed server search or an ambiguous Sent folder cannot trigger APPEND.
     */
    internal fun saveSentCopy(
        a: Account, password: String, draft: Draft, file: (String) -> File, op: Operation,
        prepare: () -> Draft, onAppending: () -> Unit,
    ) = imap(a, password, op) { store ->
        require(draft.state == SendState.SENT)
        requireMessageId(draft.messageId)
        val folders = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>()
            .filter { it.type and Folder.HOLDS_MESSAGES != 0 }
        val special = folders.filter { it.attributes.any { flag -> flag.equals("\\Sent", true) } }
        val f = (special.ifEmpty {
            folders.filter { it.name.lowercase(java.util.Locale.ROOT) in
                setOf("sent", "sent items", "sent messages", "已发送", "已发送邮件", "发件备份") }
        }).singleOrNull() ?: error(mailText("未能唯一确定已发送文件夹，请手动核对", "Cannot identify a single Sent folder. Check it manually."))
        try {
            f.open(Folder.READ_ONLY)
            val ids = searchServer(f, javax.mail.search.HeaderTerm("Message-ID", draft.messageId))
            if (ids.isNotEmpty()) {
                check(ids.any { n -> f.getMessage(n).getHeader("Message-ID")
                    ?.any { it.trim() == draft.messageId } == true }) { mailText("邮件标识无法确认，请手动核对", "Cannot verify message ID. Check it manually.") }
                return@imap
            }
            check(!draft.sentCopyPending) { mailText(
                "上次补存结果不明，请先核对服务器，避免重复副本",
                "The last save is unconfirmed. Check the server before saving another copy.",
            ) }
            val message = MimeCodec.outgoing(Session.getInstance(Properties()), a, prepare(), file)
            message.sentDate = java.util.Date(draft.updated)
            message.setFlag(Flags.Flag.SEEN, true)
            message.saveChanges()
            op.check()
            onAppending()
            f.appendMessages(arrayOf(message))
        } finally {
            if (f.isOpen) runCatching { f.close(false) }
        }
    }

    /** onSubmitting must durably record TRANSMITTING before DATA can leave this process. */
    fun send(
        a: Account,
        password: String,
        draft: Draft,
        file: (String) -> File,
        op: Operation,
        onSubmitting: () -> Unit,
    ) {
        val s = session(a.smtp, "smtp", op)
        val message = MimeCodec.outgoing(s, a, draft, file)
        val transport = s.getTransport("smtp")
        try {
            transport.connect(
                s.getProperty("mailai.connectHost"),
                a.smtp.port,
                a.username,
                password,
            )
            op.check()
            onSubmitting()
            transport.sendMessage(message, message.allRecipients)
        } finally {
            runCatching { transport.close() }
        }
    }
}
