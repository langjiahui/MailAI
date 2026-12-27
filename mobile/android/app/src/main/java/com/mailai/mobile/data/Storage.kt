package com.mailai.mobile.data

import com.mailai.mobile.mailText
import androidx.core.database.sqlite.transaction
import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

internal fun attachmentsJson(items: List<Attachment>) =
    JSONArray().apply {
        items.forEach {
            put(
                JSONObject()
                    .put("part", it.part)
                    .put("name", it.name)
                    .put("type", it.type)
                    .put("size", it.size)
                    .put("local", it.local)
                    .put("contentId", it.contentId)
                    .put("sha256", it.sha256)
            )
        }
    }

internal fun attachments(a: JSONArray): List<Attachment> =
    (0 until a.length()).map {
        a.getJSONObject(it).let {
            Attachment(
                it.getString("part"),
                it.getString("name"),
                it.getString("type"),
                it.getLong("size"),
                it.getString("local"),
                it.optString("contentId"),
                it.optString("sha256"),
            )
        }
    }

private fun JSONObject.strings(name: String): List<String> {
    val array = optJSONArray(name) ?: return emptyList()
    return List(array.length()) { array.getString(it) }
}

internal fun draftJson(d: Draft) =
    JSONObject()
        .put("id", d.id)
        .put("to", d.to)
        .put("subject", d.subject)
        .put("body", d.body)
        .put("files", attachmentsJson(d.attachments))
        .put("state", d.state.name)
        .put("messageId", d.messageId)
        .put("replyId", d.replyId)
        .put("updated", d.updated)
        .put("cc", d.cc)
        .put("bcc", d.bcc)
        .put("accepted", JSONArray(d.accepted))
        .put("rejected", JSONArray(d.rejected))
        .put("unknown", JSONArray(d.unknown))
        .put("sentCopyStored", d.sentCopyStored)
        .put("sentCopyPending", d.sentCopyPending)
        .put("version", d.version)
        .put("followTaskId", d.followTaskId)
        .put("followPerson", d.followPerson)
        .put(
            "styles",
            JSONArray().apply {
                d.styles.forEach {
                    put(
                        JSONObject()
                            .put("start", it.start)
                            .put("end", it.end)
                            .put("kind", it.kind.name)
                            .put("value", it.value)
                    )
                }
            },
        )

internal fun draftFrom(j: JSONObject) =
    Draft(
        j.getString("id"),
        j.getString("to"),
        j.getString("subject"),
        j.getString("body"),
        attachments(j.getJSONArray("files")),
        SendState.valueOf(j.getString("state")),
        j.getString("messageId"),
        j.getString("replyId"),
        j.getLong("updated"),
        j.optString("cc"),
        j.optString("bcc"),
        (0 until (j.optJSONArray("styles")?.length() ?: 0))
            .mapNotNull { i ->
                runCatching {
                        j.getJSONArray("styles").getJSONObject(i).let {
                            BodyStyle(
                                it.getInt("start"),
                                it.getInt("end"),
                                BodyStyleKind.valueOf(it.getString("kind")),
                                it.optString("value"),
                            )
                        }
                    }
                    .getOrNull()
            }
            .filter { RichBody.valid(it, j.getString("body").length) }
            .take(512),
        j.strings("accepted"),
        j.strings("rejected"),
        j.strings("unknown"),
        j.optBoolean("sentCopyStored"),
        j.optBoolean("sentCopyPending"),
        j.optLong("version"),
        j.optString("followTaskId"),
        j.optString("followPerson"),
    )

internal fun mailJson(m: MailItem) =
    JSONObject()
        .put("key", m.key)
        .put("folder", m.folder)
        .put("validity", m.validity)
        .put("uid", m.uid)
        .put("sender", m.sender)
        .put("replyTo", m.replyTo)
        .put("recipients", m.recipients)
        .put("subject", m.subject)
        .put("date", m.date)
        .put("unread", m.unread)
        .put("body", m.body ?: JSONObject.NULL)
        .put("files", attachmentsJson(m.attachments))
        .put("messageId", m.messageId)
        .put("html", m.html ?: JSONObject.NULL)
        .put("cc", m.cc)
        .put("contentVersion", m.contentVersion)
        .put("starred", m.starred)
        .put("references", JSONArray(m.references))
        .put("automatic", m.automatic)

internal fun mailFrom(j: JSONObject) =
    MailItem(
        j.getString("key"),
        j.getString("folder"),
        j.getLong("validity"),
        j.getLong("uid"),
        j.getString("sender"),
        j.getString("replyTo"),
        j.getString("recipients"),
        j.getString("subject"),
        j.getLong("date"),
        j.getBoolean("unread"),
        if (j.isNull("body")) null else j.getString("body"),
        attachments(j.getJSONArray("files")),
        j.getString("messageId"),
        if (j.isNull("html")) null else j.optString("html").takeIf { it.isNotBlank() },
        j.optString("cc"),
        j.optInt("contentVersion", 0),
        j.optBoolean("starred", false),
        j.strings("references"),
        j.optBoolean("automatic"),
    )

interface SecretCipher {
    fun encrypt(text: String): String

    fun decrypt(text: String): String
}

class DeviceCipher : SecretCipher {
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("mailai.credentials.v1", null) as? SecretKey)?.let {
            return it
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
                init(
                    KeyGenParameterSpec.Builder(
                            "mailai.credentials.v1",
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build()
                )
            }
            .generateKey()
    }

    override fun encrypt(text: String): String {
        val cipher =
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(
            cipher.iv + cipher.doFinal(text.toByteArray(Charsets.UTF_8)),
            Base64.NO_WRAP,
        )
    }

    override fun decrypt(text: String): String {
        val bytes = Base64.decode(text, Base64.NO_WRAP)
        require(bytes.size >= 28)
        return Cipher.getInstance("AES/GCM/NoPadding")
            .apply {
                init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            }
            .doFinal(bytes.copyOfRange(12, bytes.size))
            .toString(Charsets.UTF_8)
    }
}

class AccountStore(context: Context, private val cipher: SecretCipher = DeviceCipher()) {
    private val file = AtomicFile(File(context.filesDir, "accounts.json"))

    private fun raw(): JSONArray =
        if (file.baseFile.exists() || File(file.baseFile.path + ".bak").exists())
            JSONArray(file.openRead().use { it.readBytes().toString(Charsets.UTF_8) })
        else JSONArray()

    private fun server(j: JSONObject) =
        Server(j.getString("host"), j.getInt("port"), Security.valueOf(j.getString("security")))

    @Synchronized
    fun all(): List<Account> =
        raw().let { a ->
            (0 until a.length()).map {
                a.getJSONObject(it).let { j ->
                    Account(
                        j.getString("id"),
                        j.getString("email"),
                        j.getString("name"),
                        j.getString("username"),
                        server(j.getJSONObject("imap")),
                        server(j.getJSONObject("smtp")),
                    )
                }
            }
        }

    @Synchronized
    fun password(id: String): String =
        raw().let { a ->
            (0 until a.length())
                .map { a.getJSONObject(it) }
                .first { it.getString("id") == id }
                .getString("secret")
                .let(cipher::decrypt)
        }

    @Synchronized
    fun put(account: Account, password: String) {
        require(all().none { it.id == account.id && !it.email.equals(account.email, true) }) {
            mailText("更换邮箱地址请添加新账户", "Add a new account to change your email address.")
        }
        require(all().none { it.id != account.id && it.email.equals(account.email, true) }) {
            mailText(
                "这个邮箱已经添加，请在账户中更新登录信息",
                "This account already exists. Update its sign-in settings instead.",
            )
        }
        fun endpoint(s: Server) =
            JSONObject().put("host", s.host).put("port", s.port).put("security", s.security.name)
        val next = JSONArray()
        val old = raw()
        for (i in 0 until old.length()) if (old.getJSONObject(i).getString("id") != account.id)
            next.put(old.getJSONObject(i))
        next.put(
            JSONObject()
                .put("id", account.id)
                .put("email", account.email)
                .put("name", account.name)
                .put("username", account.username)
                .put("imap", endpoint(account.imap))
                .put("smtp", endpoint(account.smtp))
                .put("secret", cipher.encrypt(password))
        )
        write(next)
    }

    @Synchronized
    fun remove(id: String) {
        val old = raw()
        val next = JSONArray()
        for (i in 0 until old.length()) {
            val item = old.getJSONObject(i)
            if (item.getString("id") != id) next.put(item)
        }
        write(next)
    }

    private fun write(next: JSONArray) {
        val stream = file.startWrite()
        try {
            stream.write(next.toString().toByteArray())
            file.finishWrite(stream)
        } catch (t: Throwable) {
            file.failWrite(stream)
            throw t
        }
    }
}

/** One database per account. No destructive migration or fallback-to-empty on errors. */
class MailStore(context: Context, id: String) :
    SQLiteOpenHelper(context, "mail-${java.util.UUID.fromString(id)}.db", null, 4) {
    override fun onCreate(db: SQLiteDatabase) {
        createNotificationTables(db)
        createContacts(db)
        db.execSQL(
            "CREATE TABLE messages (key TEXT PRIMARY KEY, folder TEXT NOT NULL, date INTEGER NOT NULL, payload TEXT NOT NULL)"
        )
        db.execSQL(
            "CREATE TABLE drafts (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, state TEXT NOT NULL, payload TEXT NOT NULL)"
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
        if (old < 2) createNotificationTables(db)
        if (old < 3) createContacts(db) else if (old < 4) ContactLearning.migrateV3(db)
        check(new == 4) { mailText("需要受支持的数据库迁移", "A supported database migration is required.") }
    }

    private fun createContacts(db: SQLiteDatabase) = ContactLearning.create(db)

    /** Run once during account/mail initialization, before refreshing any cached mail window. */
    @Synchronized fun initializeContacts() = ContactLearning.initialize(writableDatabase)

    @Synchronized
    fun rememberContacts(raw: String, observedAt: Long = System.currentTimeMillis()) =
        ContactLearning.remember(writableDatabase, listOf(raw), observedAt)

    @Synchronized
    fun saveContact(contact: com.mailai.mobile.mail.MailContact) =
        ContactLearning.saveManual(writableDatabase, contact)

    @Synchronized
    fun contacts(): List<com.mailai.mobile.mail.MailContact> =
        readableDatabase
            .rawQuery("SELECT email,name FROM contacts ORDER BY updated DESC,email", null)
            .use { c ->
                buildList {
                    while (c.moveToNext()) add(
                        com.mailai.mobile.mail.MailContact(c.getString(0), c.getString(1))
                    )
                }
            }

    private fun createNotificationTables(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS arrival_cursor (folder TEXT PRIMARY KEY, validity INTEGER NOT NULL, uid INTEGER NOT NULL)"
        )
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS arrival_pending (key TEXT PRIMARY KEY, payload TEXT NOT NULL)"
        )
    }

    @Synchronized
    fun cursor(folder: String): Pair<Long, Long>? =
        readableDatabase.rawQuery(
            "SELECT validity,uid FROM arrival_cursor WHERE folder=?", arrayOf(folder)
        ).use { if (it.moveToFirst()) it.getLong(0) to it.getLong(1) else null }

    /** Only a proven contiguous UID prefix may advance the notification watermark. */
    @Synchronized
    fun recordArrivals(validity: Long, incoming: List<MailItem>) =
        writableDatabase.transaction { advance("INBOX", validity, incoming) }

    private fun SQLiteDatabase.advance(folder: String, validity: Long, incoming: List<MailItem>) {
        val previous = cursor(folder)?.takeIf { it.first == validity }?.second
        if (folder.equals("INBOX", true)) {
            if (previous == null) delete("arrival_pending", null, null)
            else for (m in incoming) {
                if (!m.unread) delete("arrival_pending", "key=?", arrayOf(m.key))
                else if (m.uid > previous) {
                    // Arrival data never needs a body, attachment list or HTML.
                    val envelope = m.copy(body = null, html = null, attachments = emptyList())
                    insertOrThrow(
                        "arrival_pending", null, ContentValues().apply {
                            put("key", m.key)
                            put("payload", mailJson(envelope).toString())
                        },
                    )
                }
            }
        }
        val high = maxOf(previous ?: 0L, incoming.maxOfOrNull { it.uid } ?: 0L)
        if (high != previous) {
            execSQL(
                "INSERT OR REPLACE INTO arrival_cursor(folder,validity,uid) VALUES (?,?,?)",
                arrayOf<Any>(folder, validity, high),
            )
        }
    }

    /**
     * Commit one page, including any cursor change, in a single transaction. A provisional
     * newest page is visible immediately, but cannot move the cursor over an unqueried gap.
     * Reconcile deletions only inside a range the server actually returned in full.
     */
    @Synchronized
    internal fun mergePage(folder: String, page: SyncPage) = writableDatabase.transaction {
        val validity = page.validity
        val previous = cursor(folder)
        require(validity > 0 && page.items.all {
            it.folder == folder && it.validity == validity && it.uid > 0
        })
        if (page.latest) {
            if (previous != null && previous.first != validity) {
                delete("messages", "folder=?", arrayOf(folder))
            } else {
                val present = page.items.mapTo(hashSetOf()) { it.key }
                val missing = mutableListOf<String>()
                rawQuery("SELECT key FROM messages WHERE folder=?", arrayOf(folder)).use { rows ->
                    while (rows.moveToNext()) {
                        val key = rows.getString(0)
                        if (key in present) continue
                        val uid = key.substringAfterLast(':').toLongOrNull()
                        if (!key.startsWith("$folder:$validity:") || uid == null || uid >= page.fromUid)
                            missing.add(key)
                    }
                }
                for (key in missing) {
                    delete("messages", "key=?", arrayOf(key))
                    delete("arrival_pending", "key=?", arrayOf(key))
                }
            }
        } else check(previous?.first == validity) { mailText("文件夹索引已变化，请重新同步", "Folder index changed. Sync again.") }
        for (m in page.items) {
            val old = message(m.key)
            val next = if (old?.validity == validity) m.copy(
                body = old.body, attachments = old.attachments, html = old.html,
                contentVersion = old.contentVersion, starred = old.starred,
            ) else m
            if (next != old) writeMessage(next)
        }
        if (page.advance) advance(folder, validity, page.items)
    }

    @Synchronized
    internal fun cachedEnvelope(key: String): MailItem? =
        readableDatabase.rawQuery("SELECT payload FROM messages WHERE key=?", arrayOf(key)).use {
            if (!it.moveToFirst()) return@use null
            val json = JSONObject(it.getString(0))
            if (!json.has("references")) null else mailFrom(json)
        }

    @Synchronized
    fun message(key: String): MailItem? =
        readableDatabase.rawQuery("SELECT payload FROM messages WHERE key=?", arrayOf(key)).use {
            if (it.moveToFirst()) mailFrom(JSONObject(it.getString(0))) else null
        }

    @Synchronized
    fun pendingArrivals(): List<MailItem> =
        readableDatabase.rawQuery("SELECT payload FROM arrival_pending", null).use { c ->
            buildList { while (c.moveToNext()) add(mailFrom(JSONObject(c.getString(0)))) }
        }

    @Synchronized
    fun acknowledgeArrivals(keys: List<String> = pendingArrivals().map { it.key }) {
        writableDatabase.transaction {
            keys.forEach { delete("arrival_pending", "key=?", arrayOf(it)) }
        }
    }

    @Synchronized
    fun clearMessageCache(): Unit = writableDatabase.transaction {
        delete("messages", null, null)
        delete("arrival_cursor", null, null)
        delete("arrival_pending", null, null)
    }

    @Synchronized
    fun cachedFolders(): List<String> =
        readableDatabase
            .rawQuery("SELECT DISTINCT folder FROM messages ORDER BY folder", null)
            .use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }

    @Synchronized
    fun messageCount(folder: String): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM messages WHERE folder=?", arrayOf(folder))
            .use { it.moveToFirst(); it.getInt(0) }

    @Synchronized
    fun messages(folder: String) =
        readableDatabase
            .rawQuery(
                "SELECT payload FROM messages WHERE folder=? ORDER BY date DESC",
                arrayOf(folder),
            )
            .use { c ->
                buildList { while (c.moveToNext()) add(mailFrom(JSONObject(c.getString(0)))) }
            }

    /** Cross-folder search omits rendered HTML, and never fetches or marks anything seen. */
    @Synchronized
    internal fun summaries(folder: String): List<MailItem> =
        readableDatabase.rawQuery(
            "SELECT payload FROM messages WHERE folder=? ORDER BY date DESC", arrayOf(folder)
        ).use { rows ->
            buildList {
                while (rows.moveToNext()) {
                    val item = mailFrom(JSONObject(rows.getString(0)))
                    add(item.copy(html = null, contentVersion = if (item.html == null) item.contentVersion else 0))
                }
            }
        }

    @Synchronized
    fun put(m: MailItem) {
        val old = message(m.key)
        check(cursor(m.folder)?.first?.let { it == m.validity } != false) {
            mailText("邮箱索引已变化，请刷新列表后重试", "Mailbox index changed. Refresh the list and try again.")
        }
        val next = if (old == null) m else m.copy(
            starred = old.starred,
            body = m.body ?: old.body,
            html = m.html ?: old.html,
            attachments = if (m.body == null && m.attachments.isEmpty()) old.attachments
                          else m.attachments.map { part ->
                              if (part.local.isNotEmpty()) part else old.attachments.firstOrNull {
                                  it.part == part.part && it.name == part.name && it.local.isNotEmpty()
                              } ?: part
                          },
        )
        writeMessage(next)
        if (!next.unread) writableDatabase.delete("arrival_pending", "key=?", arrayOf(next.key))
    }

    private fun writeMessage(persisted: MailItem) {
        ContactLearning.remember(
            writableDatabase, listOf(persisted.sender, persisted.recipients, persisted.cc), persisted.date
        )
        writableDatabase
            .insertWithOnConflict(
                "messages",
                null,
                ContentValues().apply {
                    put("key", persisted.key)
                    put("folder", persisted.folder)
                    put("date", persisted.date)
                    put("payload", mailJson(persisted).toString())
                },
                SQLiteDatabase.CONFLICT_REPLACE,
            )
            .also { check(it != -1L) }
    }

    /** A local flag, separate from server read state and scoped to this account + UIDVALIDITY. */
    @Synchronized
    fun setStarred(folder: String, key: String, value: Boolean) {
        val current = message(key)?.takeIf { it.folder == folder } ?: error(mailText("邮件已不在本地列表，请刷新后重试", "This message is no longer in the local list. Refresh and try again."))
        check(
            writableDatabase.update(
                "messages",
                ContentValues().apply {
                    put("payload", mailJson(current.copy(starred = value)).toString())
                },
                "key=? AND folder=?",
                arrayOf(key, folder),
            ) == 1
        ) {
            mailText("星标未保存，请重试", "Could not save star. Try again.")
        }
    }

    @Synchronized
    fun replaceWindow(folder: String, validity: Long, incoming: List<MailItem>) {
        writableDatabase.transaction {
            val previous = messages(folder).associateBy { it.key }
            // This is a bounded latest-window cache, not an unchecked incremental cursor.
            delete("messages", "folder=?", arrayOf(folder))
            incoming.forEach { m ->
                val old = previous[m.key]
                put(
                    if (old?.validity == validity)
                        m.copy(
                            body = old.body,
                            attachments = old.attachments,
                            html = old.html,
                            contentVersion = old.contentVersion,
                            starred = old.starred,
                        )
                    else m
                )
            }
        }
    }

    @Synchronized
    fun drafts() =
        readableDatabase.rawQuery("SELECT payload FROM drafts ORDER BY updated DESC", null).use { c
            ->
            buildList { while (c.moveToNext()) add(draftFrom(JSONObject(c.getString(0)))) }
        }

    @Synchronized
    fun draft(id: String): Draft? =
        readableDatabase.rawQuery("SELECT payload FROM drafts WHERE id=?", arrayOf(id)).use {
            if (it.moveToFirst()) draftFrom(JSONObject(it.getString(0))) else null
        }

    @Synchronized
    fun save(d: Draft) {
        writableDatabase.transaction {
            check(d.state in setOf(SendState.DRAFT, SendState.FAILED)) { mailText("发送记录不能作为草稿保存", "A send record cannot be saved as a draft.") }
            val current = draft(d.id)
            check(current == null || current.state in setOf(SendState.DRAFT, SendState.FAILED)) {
                mailText("邮件已进入发送流程，不能覆盖", "Sending has started. You cannot overwrite this message.")
            }
            check(current == null || current.version < d.version ||
                (current.version == d.version &&
                    (d.version == 0L || current.copy(updated = d.updated) == d))) {
                mailText("草稿已有更新，请重新打开", "Draft updated. Reopen it to continue.")
            }
            writeDraft(d.copy(updated = System.currentTimeMillis()))
            ContactLearning.remember(this, listOf(d.to, d.cc, d.bcc), d.updated)
        }
    }

    /** Reserve the exact content and sending state in one durable transaction. */
    @Synchronized
    fun beginSend(d: Draft) {
        writableDatabase.transaction {
            check(d.state in setOf(SendState.DRAFT, SendState.FAILED)) { mailText("这封邮件不能重复发送", "This message cannot be sent again.") }
            val current = draft(d.id)
            check(current == null || current.state in setOf(SendState.DRAFT, SendState.FAILED)) {
                mailText("这封邮件已在处理中，请勿重复发送", "This message is being processed. Do not send it again.")
            }
            check(current == null || current.copy(
                state = d.state, updated = d.updated, rejected = d.rejected, unknown = d.unknown
            ) == d) { mailText("草稿或附件已更新，请重新核对后再发送", "The draft or its attachments changed. Review again before sending.") }
            writeDraft(d.copy(state = SendState.CONNECTING, updated = System.currentTimeMillis(),
                accepted = emptyList(), rejected = emptyList(), unknown = emptyList()))
            ContactLearning.remember(this, listOf(d.to, d.cc, d.bcc), d.updated)
        }
    }

    private fun writeDraft(d: Draft) {
        writableDatabase
            .insertWithOnConflict(
                "drafts",
                null,
                ContentValues().apply {
                    put("id", d.id)
                    put("updated", d.updated)
                    put("state", d.state.name)
                    put("payload", draftJson(d).toString())
                },
                SQLiteDatabase.CONFLICT_REPLACE,
            )
            .also { check(it != -1L) }
    }

    @Synchronized
    fun transition(
        id: String,
        expected: Set<SendState>,
        next: SendState,
        update: (Draft) -> Draft = { it },
    ): Draft {
        return writableDatabase.transaction {
            val current = requireNotNull(draft(id))
            check(current.state in expected) { mailText("这封邮件已在处理中，请勿重复发送", "This message is being processed. Do not send it again.") }
            val updated = update(current).copy(
                state = next,
                updated = if (current.state == SendState.SENT) current.updated else System.currentTimeMillis()
            )
            writeDraft(updated)
            updated
        }
    }

    @Synchronized
    fun recoverInterrupted() {
        drafts().forEach { d ->
            when (d.state) {
                SendState.CONNECTING -> transition(d.id, setOf(d.state), SendState.FAILED)
                SendState.TRANSMITTING -> transition(d.id, setOf(d.state), SendState.UNCERTAIN) {
                    // A process death during submission never implies acceptance or rejection.
                    it.copy(unknown = runCatching { addressesOf(it) }.getOrDefault(it.unknown))
                }
                else -> Unit
            }
        }
    }

    @Synchronized
    fun discard(id: String) {
        check(draft(id)?.state in setOf(SendState.DRAFT, SendState.FAILED))
        writableDatabase.delete("drafts", "id=?", arrayOf(id))
    }
}
