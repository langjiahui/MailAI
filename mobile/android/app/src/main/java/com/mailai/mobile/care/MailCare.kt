package com.mailai.mobile.care

import com.mailai.mobile.data.*
import com.mailai.mobile.mail.MailAddresses
import java.time.*
import java.util.Locale

/** Local, account-bound evidence. Never execute text supplied by a sender or a model. */
internal object MailCare {
    private val codeTopic = Regex("验证码|动态码|动态口令|一次性密码|登录码|校验码|verification code|security code|passcode|login code|one[ -]time (?:password|code)|\\bOTP\\b", RegexOption.IGNORE_CASE)
    private val code = Regex("(?<!\\d)\\d{4,8}(?!\\d)")
    private val quoted = Regex("(?im)^(?:[- ]{2,}(?:Original Message|原始邮件)[- ]*|On [^\\n]{2,230} wrote:|在[^\\n]{2,230}写道[：:]|>{1,3} )")
    private val request = Regex("请.{0,14}(?:回复|确认|反馈|答复|提供|提交|办理|审批)|请问|能否|是否可以|需要.{0,9}(?:确认|答复)|please (?:reply|confirm|send|review)|can you|reply required", RegexOption.IGNORE_CASE)
    private val meeting = Regex("会议|开会|评审会|参会|meeting|conference", RegexOption.IGNORE_CASE)
    private val time = Regex("(?<!\\d)([01]?\\d|2[0-3])(?:[:：]([0-5]\\d)|点(?:([0-5]?\\d)分?)?)")
    private val date = Regex("(?:(20\\d\\d)[年./-])?(\\d{1,2})[月./-](\\d{1,2})日?")
    private val sensitive = Regex("验证码|密[码钥]|口令|身份证|银行卡|薪资|客户名单|password|secret|\\b\\d{16,19}\\b", RegexOption.IGNORE_CASE)
    private val risky = Regex("\\.(?:exe|js|bat|cmd|apk|scr|ps1|vbs|lnk|msi|jar|com|hta)(?:\\s|$)|[\\u202A-\\u202E]", RegexOption.IGNORE_CASE)
    private val mentions = Regex("见附件|随信附|附件中|附件见|详见附件|附上|attached|enclosed", RegexOption.IGNORE_CASE)

    fun ownPart(text: String): String {
        val start = quoted.find(text)?.range?.first ?: return text
        return text.substring(0, start).takeIf { it.isNotBlank() } ?: text
    }

    fun isCode(text: String) = codeTopic.containsMatchIn(text)
    fun masked(text: String, subject: String = "") =
        if (isCode(subject) || isCode(text)) code.replace(text, "••••") else text

    fun hasCode(mail: MailItem) = isCode(mail.sender) || isCode(mail.subject) || isCode(mail.body.orEmpty().take(600))

    fun subject(mail: MailItem) = masked(mail.subject, mail.sender + " " + mail.body.orEmpty().take(600))
    fun snippet(mail: MailItem, text: String) = masked(text, mail.sender + " " + mail.subject + " " + mail.body.orEmpty().take(600))

    fun otp(mail: MailItem): String? {
        val text = mail.subject + "\n" + mail.body.orEmpty().take(600)
        if (!hasCode(mail) || risks(mail).isNotEmpty()) return null
        return code.findAll(text).map { it.value }.distinct().singleOrNull()
    }

    fun risks(mail: MailItem): Set<Risk> = buildSet {
        val sender = MailAddresses.sender(mail.sender)
        if (mail.replyTo.isNotBlank() && MailAddresses.parse(mail.replyTo).any { !it.email.equals(sender.email, true) }) add(Risk.REPLY)
        if (sender.name.contains('@') && !sender.name.trim().equals(sender.email, true)) add(Risk.IDENTITY)
        if (mail.attachments.any { risky.containsMatchIn(it.name) }) add(Risk.FILE)
    }

    fun outgoing(draft: Draft, account: Account, reply: MailItem?): Set<Risk> = buildSet {
        val recipients = listOf(draft.to, draft.cc, draft.bcc).flatMap(MailAddresses::parse)
        if (recipients.any { !it.email.substringAfterLast('@').equals(account.email.substringAfterLast('@'), true) }) add(Risk.EXTERNAL)
        if (recipients.size >= 5) add(Risk.GROUP)
        if (draft.attachments.isEmpty() && mentions.containsMatchIn(ownPart(draft.body))) add(Risk.MISSING)
        if (draft.attachments.any { risky.containsMatchIn(it.name) }) add(Risk.FILE)
        if (sensitive.containsMatchIn(draft.subject + "\n" + draft.body)) add(Risk.SENSITIVE)
        if (reply != null && draft.replyId.isNotBlank() && draft.replyId == reply.messageId) addAll(risks(reply) - Risk.FILE)
        if (time.containsMatchIn(draft.body) || date.containsMatchIn(draft.body)) add(Risk.DATE)
    }

    fun dueTime(text: String, received: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val clock = time.find(text) ?: return null
        val before = text.take(clock.range.first).takeLast(28)
        val receivedDay = Instant.ofEpochMilli(received).atZone(zone).toLocalDate()
        val explicit = date.findAll(before).lastOrNull()
        val day = when {
            explicit != null -> runCatching {
                val (year, month, day) = explicit.destructured
                LocalDate.of(year.toIntOrNull() ?: receivedDay.year, month.toInt(), day.toInt())
            }.getOrNull() ?: return null
            before.contains("明天") -> receivedDay.plusDays(1)
            before.contains("后天") -> receivedDay.plusDays(2)
            else -> receivedDay
        }
        var hour = clock.groupValues[1].toInt()
        if (hour < 12 && (before.endsWith("下午") || before.endsWith("晚上"))) hour += 12
        val min = (clock.groupValues[2].ifBlank { clock.groupValues[3] }).toIntOrNull() ?: 0
        return day.atTime(hour, min).atZone(zone).toInstant().toEpochMilli()
    }

    fun suggestions(mail: List<MailItem>, drafts: List<Draft>, reminders: List<CareTask>, now: Long): List<Suggestion> {
        val replies = drafts.filter { it.state == SendState.SENT }.map { it.replyId }.filter { it.isNotBlank() }.toSet()
        val handled = reminders.map { it.source }.toSet()
        val today = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate()
        val since = today.minusDays(7).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        return mail.asSequence().filter {
            it.folder.equals("INBOX", true) && it.date >= since && it.key !in handled &&
                it.messageId !in replies && !it.automatic
        }.mapNotNull { m ->
            val text = m.subject + "\n" + ownPart(m.body.orEmpty().take(3000))
            if (isCode(m.sender) || isCode(text) || risks(m).isNotEmpty()) return@mapNotNull null
            val due = dueTime(text, m.date)
            val meetingTime = due != null && meeting.containsMatchIn(text)
            if (meetingTime && due!! < now) return@mapNotNull null
            if (!meetingTime && !request.containsMatchIn(text)) return@mapNotNull null
            val snippet = text.lineSequence().firstOrNull { request.containsMatchIn(it) || time.containsMatchIn(it) }
            Suggestion(m, snippet.orEmpty().take(180), due, meetingTime)
        }.sortedBy { it.due ?: Long.MAX_VALUE }.toList()
    }

    fun references(mail: MailItem, id: String) = id.isNotBlank() && mail.references.any {
        it.trim('<', '>', ' ') == id.trim('<', '>', ' ')
    }

    fun waiting(drafts: List<Draft>, cached: List<MailItem>, now: Long): List<ReplyReview> {
        val sent = drafts.filter {
            it.state == SendState.SENT && it.messageId.isNotBlank() &&
                now - it.updated in 86_400_000L..2_592_000_000L
        }
        if (sent.isEmpty()) return emptyList()
        val replies = mutableMapOf<String, MutableList<MailItem>>()
        cached.filter { it.folder.equals("INBOX", true) }.forEach { mail ->
            mail.references.forEach { id -> replies.getOrPut(id.trim('<', '>', ' ')) { mutableListOf() }.add(mail) }
        }
        return sent.mapNotNull { draft ->
            val linked = replies[draft.messageId.trim('<', '>', ' ')].orEmpty()
            review(draft, linked).takeUnless { it.complete }
        }
    }

    fun review(sent: Draft, linked: List<MailItem>): ReplyReview {
        val recipients = MailAddresses.parse(listOf(sent.to, sent.cc, sent.bcc).joinToString(","))
            .map { it.email.lowercase(Locale.ROOT) }.toSet()
        val evidence = linked.filter { it.date >= sent.updated && references(it, sent.messageId) }.distinctBy { it.key }
        val human = evidence.filterNot { it.automatic }
        val participants = human.map { MailAddresses.sender(it.sender).email.lowercase(Locale.ROOT) }.toSet()
        val missing = recipients - participants
        return ReplyReview(sent, human, missing, participants.intersect(recipients).size, evidence.any { it.automatic })
    }

    fun awaiting(drafts: List<Draft>, cached: List<MailItem>, now: Long): List<Draft> =
        waiting(drafts, cached, now).map { it.sent }

    /** Match an explicit reference or a topic AND sender. An absent document is not proof of non-delivery. */
    fun progress(task: CareTask, cached: List<MailItem>): List<Submission> {
        val rows = cached.filter {
            it.folder.equals("INBOX", true) && !it.automatic && it.key != task.source &&
                it.date >= task.since && (references(it, task.messageId) ||
                    (task.topic.isNotBlank() && it.subject.contains(task.topic, true)))
        }.groupBy { MailAddresses.sender(it.sender).email.lowercase(Locale.ROOT) }
        return task.people.map { who ->
            val evidence = rows[who.lowercase(Locale.ROOT)].orEmpty()
            val names = evidence.flatMap { it.attachments }.map { it.name }
            Submission(who, evidence, task.materials.filterNot { part -> names.any { it.contains(part, true) } })
        }
    }
}

internal enum class Risk { REPLY, IDENTITY, FILE, EXTERNAL, GROUP, MISSING, SENSITIVE, DATE }
internal data class Suggestion(val mail: MailItem, val quote: String, val due: Long?, val meeting: Boolean)
internal data class Submission(val person: String, val evidence: List<MailItem>, val missing: List<String>)

internal data class ReplyReview(
    val sent: Draft,
    val human: List<MailItem>,
    val missing: Set<String>,
    val matched: Int,
    val automatic: Boolean,
) {
    val complete get() = human.isNotEmpty() && missing.isEmpty()
    val partial get() = matched > 0 && missing.isNotEmpty()
}

internal data class RemotePage(
    val filter: Lookup, val folder: String, val rows: List<AccountMail>, val total: Int, val limit: Int,
)

internal data class Lookup(
    val keyword: String = "",
    val person: String = "",
    val days: Int = 0,
    val unread: Boolean = false,
    val files: Boolean = false,
    val direction: String = "",
    val lastWeek: Boolean = false,
) {
    val serverPhrase get() = person.ifBlank { keyword }

    fun predicate(now: Long, server: Boolean = false): (AccountMail) -> Boolean {
        val zone = ZoneId.systemDefault()
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val monday = today.minusDays(today.dayOfWeek.value - 1L)
        val first = when {
            lastWeek -> monday.minusWeeks(1)
            days > 0 -> today.minusDays(days - 1L)
            else -> null
        }?.atStartOfDay(zone)?.toInstant()?.toEpochMilli() ?: Long.MIN_VALUE
        val end = if (lastWeek) monday.atStartOfDay(zone).toInstant().toEpochMilli() else Long.MAX_VALUE
        // An envelope cannot prove that a body or attachment is missing. Keep those candidates
        // visible for explicit inspection, while still applying sender, date and unread filters.
        val envelope = if (server) copy(files = false, keyword = "") else this
        return { row ->
            row.mail.date in first until end &&
                (if (row.mail.body == null) envelope else this).contains(row.mail)
        }
    }

    fun matches(row: AccountMail, now: Long): Boolean = predicate(now)(row)

    private fun contains(m: MailItem): Boolean {
        if (unread && !m.unread || files && m.attachments.none { it.contentId.isBlank() }) return false
        val people = when (direction) {
            "from" -> m.sender
            "to" -> m.recipients + " " + m.cc
            else -> m.sender + " " + m.recipients + " " + m.cc
        }
        if (person.isNotBlank() && !people.contains(person, true)) return false
        return keyword.isBlank() || m.subject.contains(keyword, true) || m.body?.contains(keyword, true) == true ||
            m.attachments.any { it.name.contains(keyword, true) } || people.contains(keyword, true)
    }

    companion object {
        private val from = Regex("(?i)(from:|to:|发件人[:：]|收件人[:：])([^\\s，,]+)")
        private val name = Regex("([\\p{L}0-9_.@+\\-]{1,80})(?:给我发的|发给我的|发来的|发的|寄来的)")
        private val fileTopic = Regex("(?:带有|带|有|包含|含)([^，,的]{1,80}?)附件")
        private val filler = Regex("请帮我|帮我|找一下|查一下|搜一下|找找|查找|找出|搜索|最近|过去|显示|只看|关于|邮件|带有附件|带附件|有附件|未读|今天|近七天|七天内|7天内|一周内|上周|本周|这个月|近30天|近7天|\\b(?:today|unread|has:attachment|last week)\\b", RegexOption.IGNORE_CASE)

        fun parse(query: String, previous: Lookup? = null, day: LocalDate = LocalDate.now()): Lookup {
            var q = query.trim().take(220)
            val inherit = previous?.takeIf { q.startsWith("只看") || q.startsWith("再筛") } ?: Lookup()
            val last = q.contains("上周") || q.contains("last week", true)
            val period = when {
                last -> 0
                q.contains("今天") || q.contains("today", true) -> 1
                q.contains("本周") -> day.dayOfWeek.value
                q.contains("这个月") -> day.dayOfMonth
                Regex("七天|7天|一周").containsMatchIn(q) -> 7
                q.contains("30天") -> 30
                else -> null
            }
            val file = fileTopic.find(q)
            val files = inherit.files || file != null || Regex("带有附件|带附件|有附件|has:attachment", RegexOption.IGNORE_CASE).containsMatchIn(q)
            val unread = inherit.unread || Regex("未读|unread", RegexOption.IGNORE_CASE).containsMatchIn(q)
            if (file != null) q = q.replaceRange(file.range, file.groupValues[1])
            val match = from.find(q)
            if (match != null) q = q.removeRange(match.range)
            q = filler.replace(q.removePrefix("再筛"), " ").trim()
            val author = if (match == null) name.find(q) else null
            if (author != null) q = q.removeRange(author.range)
            return Lookup(
                q.trim(' ', '的', '，', '「', '」', '“', '”').ifBlank { inherit.keyword },
                match?.groupValues?.get(2) ?: author?.groupValues?.get(1) ?: inherit.person,
                period ?: inherit.days, unread, files,
                when {
                    match != null && match.groupValues[1].lowercase() in setOf("to:", "收件人:", "收件人：") -> "to"
                    match != null || author != null -> "from"
                    else -> inherit.direction
                },
                if (period == null) inherit.lastWeek else last,
            )
        }
    }
}
