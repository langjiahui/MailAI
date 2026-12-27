package com.mailai.mobile

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.mailai.mobile.assistant.AssistantConfig
import com.mailai.mobile.assistant.AssistantTransport
import com.mailai.mobile.care.*
import com.mailai.mobile.data.*
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.ConscryptMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = android.app.Application::class)
@ConscryptMode(ConscryptMode.Mode.OFF)
class CareTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val a = Account(email = "xiaoyou@example.test", imap = Server(), smtp = Server())
    private val b = Account(email = "work@example.test", imap = Server(), smtp = Server())
    private val day = LocalDate.of(2026, 12, 27)
    private val zone = ZoneId.systemDefault()
    private val now = day.atTime(8, 0).atZone(zone).toInstant().toEpochMilli()
    private val mail = MailItem(
        "INBOX:2:1", "INBOX", 2, 1, "林晓雨 <lin@example.test>", "lin@example.test",
        a.email, "采购调整", now, true, "请确认是否可以改期，今天 16:00 前答复。",
        messageId = "<source@example.test>",
    )
    private val file = Attachment("1", "销售合同.pdf", "application/pdf")
    private val cipher = object : SecretCipher {
        override fun encrypt(text: String) = Base64.getEncoder().encodeToString(text.toByteArray())
        override fun decrypt(text: String) = String(Base64.getDecoder().decode(text))
    }

    @Test
    fun datesAreRelativeToTheMessageAndAmbiguousDatesAreNotSaved() {
        assertEquals(now + 8 * 3600000L, MailCare.dueTime(mail.body!!, now))
        assertEquals(now + 31 * 3600000L, MailCare.dueTime("明天下午3点", now))
        assertNull(MailCare.dueTime("2月30日 16:30", now))
        assertNull(MailCare.dueTime("明天确认", now))
        assertEquals("正文\n", MailCare.ownPart("正文\nOn Friday, Sam wrote:\n> 请回复"))
        val meeting = mail.copy(subject = "会议安排", body = "明天下午3点开会")
        assertTrue(MailCare.suggestions(listOf(meeting), emptyList(), emptyList(), now).single().meeting)
        assertEquals(emptyList<Suggestion>(), MailCare.suggestions(listOf(meeting), emptyList(), emptyList(), now + 40 * 3600000L))
    }

    @Test
    fun localSuggestionsIgnoreAutomaticRiskyAndHandledMessages() {
        val original = listOf(mail)
        assertEquals(1, MailCare.suggestions(original, emptyList(), emptyList(), now).size)
        val messages = listOf(mail.copy(automatic = true), mail.copy(folder = "Sent"),
            mail.copy(subject = "验证码 386412"), mail.copy(replyTo = "other@example.test"))
        assertTrue(MailCare.suggestions(messages, emptyList(), emptyList(), now).isEmpty())
        val sent = Draft(replyId = mail.messageId, state = SendState.SENT)
        assertTrue(MailCare.suggestions(original, listOf(sent), emptyList(), now).isEmpty())
        assertTrue(MailCare.suggestions(original, emptyList(), listOf(CareTask(mail.key, "INBOX", "提醒")), now).isEmpty())
    }

    @Test
    fun searchUnderstandsCalendarWeekNameAndFileAndRefinesExistingFilters() {
        val q = Lookup.parse("上周林晓雨发来的带合同附件的邮件", day = day)
        assertEquals(Lookup("合同", "林晓雨", files = true, direction = "from", lastWeek = true), q)
        val monday = day.minusDays(6).atStartOfDay(zone).toInstant().toEpochMilli()
        val earlier = mail.copy(date = monday - 1L, attachments = listOf(file))
        assertTrue(q.matches(AccountMail(a, earlier), now))
        assertFalse(q.matches(AccountMail(a, earlier.copy(date = monday)), now))
        assertFalse(q.matches(AccountMail(a, earlier.copy(date = monday - 7 * 86400000L - 1)), now))
        assertFalse(q.matches(AccountMail(a, earlier.copy(sender = "other@example.test")), now))
        assertFalse(q.matches(AccountMail(a, earlier.copy(attachments = emptyList())), now))
        assertEquals(q.copy(unread = true), Lookup.parse("只看未读", q, day))
        assertEquals(Lookup("合同", "张三", days = 7, direction = "from"), Lookup.parse("本周张三发的合同", day = day))
        assertEquals(Lookup("budget", "alice", unread = true, direction = "to"), Lookup.parse("unread to:alice budget"))
    }

    @Test
    fun scopedQuestionsScrubCodesAndRejectOtherAccountsAndUnselectedAttachments() {
        val code = mail.copy(subject = "验证码 184113", body = "请使用 582716")
        val text = SourceQuestion.messages(a.id, listOf(AccountMail(a, code)), "OK?", "", null, false, null)
        assertFalse(text.toString().contains("582716"))
        assertFalse(text.toString().contains("184113"))
        val other = AccountMail(b, mail)
        val rows = listOf(AccountMail(a, mail), other)
        assertNotEquals(rows.first().key, rows.last().key)
        assertThrows(IllegalArgumentException::class.java) { SourceQuestion.messages(a.id, rows, "?", "", null, false, null) }
        assertThrows(IllegalArgumentException::class.java) {
            SourceQuestion.messages(a.id, rows.take(1), "?", "摘录", null, false, "removed")
        }
        val answer = Answer("谁确认了？", "林晓雨", false)
        val raw = SourceQuestion.messages(a.id, rows.take(1), "何时？", "合同", answer, true, mail.key)
        val prompt = JSONObject(raw.getJSONObject(1).getString("content"))
        assertEquals("合同", prompt.getJSONObject("selected_excerpt").getString("text"))
        assertEquals("林晓雨", prompt.getJSONObject("previous").getString("answer"))
    }

    @Test
    fun followUpUsesTheSelectedSourcesAndStaleResultsCannotBecomeDrafts() = runBlocking {
        val repo = MailRepository(context, AccountStore(context, cipher))
        val db = repo.store(a)
        val earlier = mail.copy(key = "INBOX:2:2", uid = 2, body = "已确认 17 日交货。", messageId = "<older@example.test>")
        db.put(mail)
        db.put(earlier)
        val payloads = mutableListOf<JSONObject>()
        val service = AssistantConfig("https://model.example.test/v1/chat/completions", "fixture-model", "synthetic-key")
        val desk = CareDesk(
            ApplicationProvider.getApplicationContext(), repo, this,
            AssistantTransport { _, data, op, _ ->
                op.check()
                payloads.add(JSONObject(data.getJSONObject(1).getString("content")))
                "已确认的是 17 日 [2]。"
            }, { service },
        )
        suspend fun done() = withTimeout(5000) { while (desk.working || desk.loading) delay(5) }
        desk.open(CareMode.LOOKUP, a, listOf(a, b), mail, emptyList())
        done()
        assertEquals(2, desk.rows.size)
        desk.toggle(AccountMail(b, earlier))
        assertEquals(1, desk.selected.size)
        desk.toggle(AccountMail(a, earlier))
        assertTrue(payloads.isEmpty())
        desk.question = "交期是几号？"
        desk.ask(false)
        done()
        assertEquals(2, payloads.single().getJSONArray("evidence").length())
        assertFalse(payloads.single().has("previous"))
        desk.ask(true)
        done()
        assertTrue(payloads.last().has("previous"))
        val answer = requireNotNull(desk.answer)
        var adopted = false
        desk.reviewAnswer(answer) { adopted = true }
        done()
        assertTrue(adopted)
        db.clearMessageCache()
        adopted = false
        desk.reviewAnswer(answer) { adopted = true }
        done()
        assertFalse(adopted)
        desk.question = "再确认"
        desk.ask(false)
        done()
        assertEquals(2, payloads.size)
        assertTrue(desk.feedback.isNotBlank())
        desk.close()
        assertNull(desk.answer)
        assertTrue(desk.selected.isEmpty())
        assertTrue(db.drafts().isEmpty())
        db.close()
    }

    @Test
    fun taskRevisionAndAccountIsolationSurviveReopenAndRestore() {
        val task = CareTask(mail.key, mail.folder, "15:30 前核对", now, messageId = mail.messageId)
        val store = CareStore(context, a.id, cipher)
        assertTrue(store.read().isEmpty())
        assertEquals(listOf(task), store.change(null, task, false))
        assertTrue(CareStore(context, b.id, cipher).read().isEmpty())
        assertThrows(IllegalArgumentException::class.java) { store.change(null, task.copy(id = "duplicate"), false) }
        val done = task.copy(done = true)
        assertEquals(listOf(done), store.change(task, done, false))
        assertThrows(IllegalArgumentException::class.java) { store.change(task, task.copy(title = "过期"), false) }
        assertEquals(listOf(done), CareStore(context, a.id, cipher).read())
        assertTrue(store.change(done, null, false).isEmpty())
    }

    @Test
    fun collectionRequiresSenderAndSubjectOrReplyAndMatchingFilenames() {
        val task = CareTask(mail.key, mail.folder, "收集", kind = CareKind.COLLECTION, topic = "合同",
            people = listOf("lin@example.test", "xia@example.test"), materials = listOf("合同", "清单"),
            since = now, messageId = mail.messageId)
        val reply = mail.copy(key = "reply", references = listOf(mail.messageId), attachments = listOf(file))
        val missing = reply.copy(key = "unrelated", references = emptyList(), attachments = listOf(file.copy(name = "清单.pdf")))
        val progress = MailCare.progress(task, listOf(reply, missing, missing.copy(subject = "合同", automatic = true)))
        assertEquals(listOf(reply), progress.first().evidence)
        assertEquals(listOf("清单"), progress.first().missing)
        assertEquals(task.materials, progress.last().missing)
        assertFalse(MailCare.progress(task, listOf(reply.copy(date = now - 1))).first().evidence.isNotEmpty())
    }

    @Test
    fun waitingRequiresSentAndNoHumanLinkedResponse() {
        val sent = Draft(updated = now - 2 * 86400000L, state = SendState.SENT)
        val ref = mail.copy(references = listOf(sent.messageId))
        assertTrue(MailCare.awaiting(listOf(sent), listOf(ref), now).isEmpty())
        assertEquals(listOf(sent), MailCare.awaiting(listOf(sent), listOf(ref.copy(automatic = true)), now))
        assertTrue(MailCare.awaiting(listOf(sent.copy(state = SendState.UNCERTAIN), sent.copy(updated = now)), emptyList(), now).isEmpty())
    }

    @Test
    fun groupReplyKeepsOutstandingParticipantsAndAutomaticResponsesDistinct() {
        val sent = Draft(to = "lin@example.test", cc = "chen@example.test",
            updated = now - 2 * 86400000L, state = SendState.SENT)
        val first = mail.copy(references = listOf(sent.messageId))
        val second = first.copy(sender = "chen@example.test", key = "other", automatic = true)
        val review = MailCare.waiting(listOf(sent), listOf(first, second), now).single()
        assertTrue(review.partial)
        assertTrue(review.automatic)
        assertEquals(setOf("chen@example.test"), review.missing)
        assertTrue(MailCare.waiting(listOf(sent), listOf(first, second.copy(automatic = false)), now).isEmpty())
        assertFalse(MailCare.review(sent, listOf(first.copy(date = sent.updated - 1000))).partial)
        val fileQuery = Lookup(person = "林晓雨", keyword = "合同", files = true)
        val envelope = AccountMail(a, mail.copy(body = null))
        assertFalse(fileQuery.matches(envelope, now))
        assertTrue(fileQuery.predicate(now, server = true)(envelope))
    }

    @Test
    fun addressAttachmentAndTimeRisksAreExplicit() {
        val invalid = mail.copy(replyTo = "elsewhere@example.org", attachments = listOf(file.copy(name = "doc.pdf.exe")))
        assertEquals(setOf(Risk.REPLY, Risk.FILE), MailCare.risks(invalid))
        assertNull(MailCare.otp(invalid.copy(subject = "验证码 786200")))
        assertEquals("786200", MailCare.otp(mail.copy(subject = "验证码 786200")))
        val senderCode = mail.copy(sender = "Login passcode <system@example.test>", body = "184223")
        assertEquals("••••", MailCare.snippet(senderCode, senderCode.body!!))
        val d = Draft(to = "person@example.org", body = "见附件，密码 123456，16:30 回复。")
        assertEquals(setOf(Risk.EXTERNAL, Risk.MISSING, Risk.SENSITIVE, Risk.DATE), MailCare.outgoing(d, a, mail))
    }
}
