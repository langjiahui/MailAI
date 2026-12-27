package com.mailai.mobile

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.icegreen.greenmail.util.GreenMail
import com.icegreen.greenmail.util.ServerSetup
import com.mailai.mobile.background.*
import com.mailai.mobile.data.*
import com.mailai.mobile.mail.*
import java.io.IOException
import java.net.InetAddress
import java.util.Properties
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.mail.Folder
import javax.mail.Message
import javax.mail.Session
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@org.robolectric.annotation.ConscryptMode(org.robolectric.annotation.ConscryptMode.Mode.OFF)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = android.app.Application::class)
class MobileSyncTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val account = Account(email = "local@example.test", imap = Server("localhost"),
        smtp = Server("localhost", 465))
    private val accounts = AccountStore(context, object: SecretCipher {
        override fun encrypt(text: String) = text.reversed()
        override fun decrypt(text: String) = text.reversed()
    })

    private fun mail(uid: Long, validity: Long = 11) =
        MailItem("INBOX:$validity:$uid", "INBOX", validity, uid, "a@example.test",
            "a@example.test", account.email, "Subject $uid", uid, true)

    private fun transport() = MailTransport({ InetAddress.getByName("127.0.0.1") }, TransportTest.trusted)

    @Test
    fun offlineBurstFetchesNewestThenFillsGapWithoutReadingBodies() = runBlocking {
        TransportTest.tlsFixture()
        val server = GreenMail(ServerSetup(0, "127.0.0.1", "imaps"))
        server.start()
        val op = Operation()
        try {
            val a = account.copy(imap = Server("localhost", server.imaps.port))
            val user = server.setUser(a.email, a.email, "fixture")
            val session = Session.getInstance(Properties())
            fun deliver(n: Int) {
                user.deliver(MimeMessage(session).apply {
                    setFrom("fixture@example.test")
                    setRecipients(Message.RecipientType.TO, a.email)
                    subject = "mail-$n"
                    setText("private text")
                    if (n == 80) {
                        setHeader("In-Reply-To", "<origin@example.test>")
                        setHeader("Auto-Submitted", "auto-replied")
                    }
                    saveChanges()
                })
            }
            val db = MailStore(context, a.id)
            val source = transport()
            suspend fun sync(commit: (SyncPage) -> Unit) {
                source.syncPages(a, "fixture", "INBOX", 50, op, db.cursor("INBOX"), cached = db::cachedEnvelope) {
                    db.mergePage("INBOX", it)
                    commit(it)
                }
            }
            deliver(0)
            sync {}
            val initial = db.cursor("INBOX")
            assertTrue(db.pendingArrivals().isEmpty())
            for (i in 1..80) deliver(i)
            try {
                sync { page ->
                    assertTrue(page.latest)
                    assertFalse(page.advance)
                    assertEquals(50, page.items.size)
                    assertTrue(db.messages("INBOX").any { it.subject == "mail-80" })
                    throw IOException("synthetic disconnect before gap catch-up")
                }
                fail("fixture must interrupt sync")
            } catch (_: IOException) {}
            assertEquals(initial, db.cursor("INBOX"))
            assertTrue(db.pendingArrivals().isEmpty())
            sync {}
            assertEquals(81, db.messages("INBOX").size)
            assertEquals((1..80).map { "mail-$it" }.toSet(), db.pendingArrivals().map { it.subject }.toSet())
            assertTrue(db.messages("INBOX").all { it.body == null && it.unread })
            assertTrue(db.messages("INBOX").single { it.subject == "mail-80" }.automatic)
            db.acknowledgeArrivals()
            sync {}
            assertTrue(db.pendingArrivals().isEmpty())
            val replies = source.replies(a, "fixture", "<origin@example.test>", op)
            assertEquals(1, replies.total)
            assertTrue(replies.messages.single().automatic)
            assertEquals(listOf("<origin@example.test>"), replies.messages.single().references)
            db.close()
        } finally {
            op.release()
            server.stop()
        }
    }

    @Test
    fun interruptedSparseRangesResumeAndValidityChangesDiscardStaleState() {
        val first = MailStore(context, account.id)
        val data = mail(5).copy(starred = true, body = "protected", html = "<b>protected</b>",
            attachments = listOf(Attachment("1", "quote.txt", "text/plain", 1, "local")))
        first.put(data)
        first.mergePage("INBOX", SyncPage(11, listOf(mail(5)), latest = true))
        first.mergePage("INBOX", SyncPage(11, listOf(mail(501)), latest = true, advance = false, fromUid = 501))
        first.mergePage("INBOX", SyncPage(11, listOf(mail(7), mail(404))))
        first.close()
        MailStore(context, account.id).use { db ->
            assertEquals(11L to 404L, db.cursor("INBOX"))
            assertEquals(data, db.message(data.key))
            db.mergePage("INBOX", SyncPage(11, listOf(mail(501)), latest = true, fromUid = 501))
            assertEquals(setOf(7L,404L,501L), db.pendingArrivals().map { it.uid }.toSet())
            db.mergePage("INBOX", SyncPage(12, listOf(mail(5, 12)), latest = true))
            assertTrue(db.pendingArrivals().isEmpty())
            assertEquals(mail(5, 12), db.messages("INBOX").single())
            assertThrows(IllegalStateException::class.java) { db.put(data) }
            assertThrows(IllegalStateException::class.java) {
                db.mergePage("INBOX", SyncPage(11, listOf(mail(502))))
            }
            assertEquals(12L to 5L, db.cursor("INBOX"))
        }
    }

    @Test
    fun slowAccountDoesNotBlockOrCancelOtherMailboxes() = runBlocking {
        val list = List(3) { account.copy(id = UUID.randomUUID().toString()) }
        val ready = CompletableDeferred<Unit>()
        val active = AtomicInteger()
        val max = AtomicInteger()
        val failed = withTimeout(5000) {
            syncAccounts(list) { a, token ->
                val now = active.incrementAndGet()
                max.updateAndGet { maxOf(it, now) }
                try {
                    if (a == list.first()) {
                        ready.await()
                        throw IOException("synthetic")
                    }
                    if (a == list.last()) ready.complete(Unit)
                    token.check()
                } finally { active.decrementAndGet() }
            }
        }
        assertEquals(listOf(list.first().id), failed)
        assertTrue(max.get() <= 2)
    }

    @Test
    fun replyAllGroupsAddressesAndNeverPromotesCarbonCopies() {
        val groups = replyGroups(mail(1).copy(recipients = "own@example.test, to@example.test",
            cc = "other@example.test, TO@example.test, local@example.test"),
            account.email, true, listOf("own@example.test"))
        assertEquals("a@example.test, to@example.test", groups.to)
        assertEquals("other@example.test", groups.cc)
        assertTrue(replyGroups(mail(1), account.email, false).cc.isEmpty())
        assertTrue(privateNotification(mail(1).copy(subject = "验证码 217233")))
        assertTrue(privateNotification(mail(1).copy(sender = "Login passcode 892301")))
    }

    @Test
    fun staleAutosaveAndChangedAttachmentsCannotOverrideConfirmation() = runBlocking {
        accounts.put(account, "fixture")
        val repo = MailRepository(context, accounts)
        val db = repo.store(account)
        val d = Draft(to = "person@example.test", body = "confirmed", version = 2,
            attachments = listOf(Attachment("1", "a", "text/plain", 4, "fixture", sha256 = "abc")))
        db.save(d)
        assertThrows(IllegalStateException::class.java) { db.save(d.copy(version = 1)) }
        assertThrows(IllegalStateException::class.java) { db.save(d.copy(body = "stale edit")) }
        assertThrows(IllegalStateException::class.java) { db.beginSend(d.copy(body = "changed")) }
        repo.file(account, "fixture").writeText("test")
        try {
            repo.send(account, d, Operation()) {}
            fail("modified attachment")
        } catch (_: IllegalArgumentException) {}
        assertEquals(SendState.FAILED, db.draft(d.id)?.state)
        val op = Operation().apply { cancel() }
        try {
            repo.send(account, d, op) {}
            fail("must not submit after undo")
        } catch (_: CancellationException) {}
        assertEquals(SendState.FAILED, db.draft(d.id)?.state)
        val interrupted = Draft(to = "owner@example.test", cc = "copy@example.test",
            body = "pending", followTaskId = "test", followPerson = "owner@example.test")
        db.beginSend(interrupted)
        db.transition(interrupted.id, setOf(SendState.CONNECTING), SendState.TRANSMITTING)
        db.recoverInterrupted()
        val recovered = requireNotNull(db.draft(interrupted.id))
        assertEquals(SendState.UNCERTAIN, recovered.state)
        assertEquals(listOf(interrupted.to, interrupted.cc), recovered.unknown)
        assertEquals(interrupted.followTaskId, recovered.followTaskId)
        assertEquals(interrupted.followPerson, recovered.followPerson)
    }

    @Test
    fun rejectedRecipientDoesNotSilentlyDeliverTheOthers() = runBlocking {
        TransportTest.tlsFixture()
        FaultSmtpServer(rejectAddress = "bad@example.test").use { smtp ->
            val a = account.copy(smtp = Server("localhost", smtp.port))
            accounts.put(a, "fixture")
            val repo = MailRepository(context, accounts, transport())
            val d = Draft(to = "good@example.test", cc = "bad@example.test", body = "test")
            try {
                repo.send(a, d, Operation()) {}
                fail("partial addressing must not submit")
            } catch (_: javax.mail.SendFailedException) {}
            val saved = requireNotNull(repo.store(a).draft(d.id))
            assertEquals(SendState.FAILED, saved.state)
            assertEquals(listOf("bad@example.test"), saved.rejected)
            assertTrue(saved.accepted.isEmpty() && saved.unknown.isEmpty())
            assertEquals(0, smtp.deliveries.get())
            val partial = DeliveryReceipt.from(d, true, javax.mail.SendFailedException(
                "partial", null, arrayOf(InternetAddress(d.to)), null, arrayOf(InternetAddress(d.cc))))
            assertEquals(SendState.UNCERTAIN, partial.state)
            assertEquals(listOf(d.to), partial.accepted)
            assertEquals(listOf(d.cc), partial.rejected)
        }
    }

    @Test
    fun cachedLookupKeepsAccountScopeAndSearchDoesNotChangeReadState() = runBlocking {
        val other = account.copy(id = UUID.randomUUID().toString(), email = "other@example.test")
        val repo = MailRepository(context, accounts)
        for (a in listOf(account, other)) {
            repo.store(a).put(mail(1).copy(body = a.email, html = "<p>html</p>"))
        }
        val results = repo.cached(listOf(account, other))
        assertEquals(2, results.map { it.key }.distinct().size)
        assertTrue(results.all { it.mail.unread && it.mail.html == null && it.mail.body == it.account.email })
        assertNotNull(repo.store(account).message(mail(1).key)?.html)
    }

    @Test
    fun sentCopyCanBeRepairedWithoutReopeningSmtpOrDuplicatingAnExistingMessage() = runBlocking {
        TransportTest.tlsFixture()
        val server = GreenMail(ServerSetup(0, "127.0.0.1", "imaps"))
        server.start()
        val op = Operation()
        try {
            server.setUser(account.email, account.email, "fixture")
            FaultSmtpServer().use { smtp ->
                val a = account.copy(imap = Server("localhost", server.imaps.port),
                    smtp = Server("localhost", smtp.port))
                accounts.put(a, "fixture")
                val repo = MailRepository(context, accounts, transport())
                val draft = Draft(to = "a@example.test", body = "synthetic only")
                assertEquals(SendState.SENT, repo.send(a, draft, op) {})
                try {
                    repo.saveSentCopy(a, draft.id, op)
                    fail("missing sent folder")
                } catch (_: IllegalStateException) {}
                assertEquals(SendState.SENT, repo.store(a).draft(draft.id)?.state)
                val session = Session.getInstance(Properties().apply {
                    put("mail.imaps.ssl.socketFactory", TransportTest.trusted)
                    setProperty("mail.imaps.ssl.checkserveridentity", "true")
                })
                session.getStore("imaps").use { store ->
                    store.connect("localhost", server.imaps.port, a.email, "fixture")
                    check(store.getFolder("Sent").create(Folder.HOLDS_MESSAGES))
                }
                val archived = repo.saveSentCopy(a, draft.id, op)
                assertTrue(archived.sentCopyStored)
                // Simulate process death after the APPEND response and before local confirmation.
                repo.store(a).transition(draft.id, setOf(SendState.SENT), SendState.SENT) {
                    it.copy(sentCopyStored = false, sentCopyPending = true)
                }
                assertTrue(repo.saveSentCopy(a, draft.id, op).sentCopyStored)
                assertEquals(1, smtp.deliveries.get())
                assertEquals(1, smtp.connections.get())
                assertEquals(draft.messageId, transport().sync(a, "fixture", "Sent", 50, op)
                    .second.single().messageId)
            }
        } finally {
            op.release()
            server.stop()
        }
    }

    @Test
    fun removingOneAccountClearsOnlyItsPrivateState() = runBlocking {
        androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(context)
        val other = account.copy(id = UUID.randomUUID().toString(), email = "b@example.test")
        val repo = MailRepository(context, accounts)
        for (a in listOf(account, other)) {
            accounts.put(a, "fixture")
            repo.store(a).put(mail(1))
            repo.store(a).save(Draft(body = a.email))
            repo.file(a, "private").writeText("synthetic")
            assertTrue(ReadingPreferences(context).saveSignature(a.id, "fixture"))
        }
        repo.remove(account)
        assertEquals(listOf(other), accounts.all())
        assertTrue(ReadingPreferences(context).signature(account.id).isEmpty())
        assertFalse(context.getDatabasePath("mail-" + account.id + ".db").exists())
        assertFalse(java.io.File(context.filesDir, "accounts/" + account.id).exists())
        assertThrows(IllegalStateException::class.java) { repo.store(account) }
        assertTrue(repo.file(other, "private").exists())
        assertEquals(other.email, repo.store(other).drafts().single().body)
        assertEquals("fixture", ReadingPreferences(context).signature(other.id))
    }

    @Test
    fun tenThousandMessageCacheOnlyWritesActualChangesAndKeepsOutOfWindowReadState() {
        MailStore(context, account.id).use { db ->
            val sqlite = db.writableDatabase
            sqlite.beginTransaction()
            try {
                sqlite.compileStatement("INSERT INTO messages VALUES(?, 'INBOX', ?, ?)").use { insert ->
                    for (n in 1L..10000L) {
                        val item = mail(n)
                        insert.bindString(1, item.key)
                        insert.bindLong(2, n)
                        insert.bindString(3, mailJson(item).toString())
                        insert.executeInsert()
                    }
                }
                sqlite.setTransactionSuccessful()
            } finally { sqlite.endTransaction() }
            db.recordArrivals(11, listOf(mail(10000)))
            val selected = mail(7).copy(unread = false, body = "opened outside the new-mail window")
            db.put(selected)
            db.setStarred("INBOX", selected.key, true)
            sqlite.execSQL("CREATE TABLE writes (key TEXT)")
            sqlite.execSQL("CREATE TRIGGER inserted AFTER INSERT ON messages BEGIN INSERT INTO writes VALUES(NEW.key); END")
            sqlite.execSQL("CREATE TRIGGER deleted AFTER DELETE ON messages BEGIN INSERT INTO writes VALUES(OLD.key); END")
            val items = (9952L..10001L).map { mail(it) }
            repeat(2) {
                db.mergePage("INBOX", SyncPage(11, items, latest = true, fromUid = 9952))
            }
            assertEquals(10001, db.messageCount("INBOX"))
            assertEquals(selected.copy(starred = true), db.message(selected.key))
            assertEquals(1, sqlite.rawQuery("SELECT key FROM writes", null).use { it.count })
            assertEquals(listOf(10001L), db.pendingArrivals().map { it.uid })
            // The server subsequently moved a message out of the proven page.
            db.mergePage("INBOX", SyncPage(11, items.filterNot { it.uid == 9960L }, latest = true, fromUid = 9952))
            assertNull(db.message(mail(9960).key))
            assertEquals(selected.copy(starred = true), db.message(selected.key))
        }
    }

    @Test
    fun oldVersionFourPayloadsKeepBaselineDraftAndPreviouslyDownloadedAttachment() {
        MailStore(context, account.id).use { db ->
            val old = Draft(body = "saved before upgrade",
                attachments = listOf(Attachment("0", "test.txt", "text/plain", 1, "private")))
            val payload = draftJson(old)
            listOf("accepted", "rejected", "unknown", "version", "sentCopyStored", "sentCopyPending", "followTaskId", "followPerson")
                .forEach { payload.remove(it) }
            payload.getJSONArray("files").getJSONObject(0).remove("sha256")
            db.writableDatabase.execSQL("INSERT INTO drafts VALUES(?,?,?,?)",
                arrayOf<Any>(old.id, old.updated, old.state.name, payload.toString()))
            db.recordArrivals(11, listOf(mail(5)))
            db.recordArrivals(11, listOf(mail(6)))
            db.close()
            MailStore(context, account.id).use { reopened ->
                assertEquals(old, reopened.draft(old.id))
                reopened.mergePage("INBOX", SyncPage(11, listOf(mail(5), mail(6), mail(7)), latest = true))
                assertEquals(setOf(6L, 7L), reopened.pendingArrivals().map { it.uid }.toSet())
            }
        }
    }

    @Test
    fun previewEnabledStillConcealsSecurityCodesInPrivateAndLockscreenCards() {
        val manager = context.getSystemService(android.app.NotificationManager::class.java)
        org.robolectric.Shadows.shadowOf(manager).setNotificationsEnabled(true)
        MailNotifications.channels(context)
        AppPreferences(context).previews = true
        assertTrue(MailNotifications.show(context, account,
            listOf(mail(1).copy(subject = "Your verification code is 826471", sender = "sensitive"))))
        val card = manager.activeNotifications.single().notification
        for (notice in listOf(card, card.publicVersion)) {
            assertFalse(notice.extras.toString().contains("826471"))
            assertFalse(notice.extras.toString().contains("sensitive"))
        }
    }
}
