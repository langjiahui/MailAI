package com.mailai.mobile.mail

import com.mailai.mobile.mailText
import com.mailai.mobile.MailLanguage
import com.mailai.mobile.data.*
import java.util.Locale

internal enum class MailFilter(private val zh: String, private val en: String) {
    ALL("全部", "All"),
    UNREAD("未读", "Unread"),
    STARRED("星标邮件", "Starred"),
    ATTACHMENTS("附件邮件", "With attachments");

    val title: String get() = mailText(zh, en)
}

internal enum class SearchScope(private val zh: String, private val en: String) {
    ALL("全部", "All"),
    SENDER("发件人", "From"),
    SUBJECT("主题", "Subject"),
    ATTACHMENTS("附件", "Attachments");

    val title: String get() = mailText(zh, en)
}

internal fun MailItem.visibleAttachments() =
    attachments.filter {
        it.contentId.isBlank() || !it.type.startsWith("image/", true) || it.local.isBlank()
    }

internal fun MailItem.matches(query: String, scope: SearchScope): Boolean {
    val q = query.trim()
    if (q.isEmpty()) return false
    return when (scope) {
        SearchScope.SENDER -> MailAddresses.display(sender).contains(q, true)
        SearchScope.SUBJECT -> subject.contains(q, true)
        SearchScope.ATTACHMENTS -> visibleAttachments().any { it.name.contains(q, true) }
        SearchScope.ALL ->
            matches(q, SearchScope.SENDER) ||
                matches(q, SearchScope.SUBJECT) ||
                matches(q, SearchScope.ATTACHMENTS) ||
                recipients.contains(q, true) ||
                cc.contains(q, true) ||
                body.orEmpty().contains(q, true)
    }
}

internal data class ReplyGroups(val to: String, val cc: String)

internal fun replyGroups(
    mail: MailItem,
    ownAddress: String,
    all: Boolean,
    aliases: Collection<String> = emptyList(),
): ReplyGroups {
    val seen = (aliases + ownAddress).mapTo(mutableSetOf()) { it.trim().lowercase(Locale.ROOT) }
    val primary = MailAddresses.parse(mail.replyTo).ifEmpty { MailAddresses.parse(mail.sender) }
    val to = (if (all) primary + MailAddresses.parse(mail.recipients) else primary)
        .filter { seen.add(it.email.lowercase(Locale.ROOT)) }
    val cc = if (all) MailAddresses.parse(mail.cc)
        .filter { seen.add(it.email.lowercase(Locale.ROOT)) } else emptyList()
    require(to.size + cc.size <= 50) { mailText("收件人超过 50 位，请手动选择本次回复对象", "More than 50 recipients. Select who to include in this reply.") }
    return ReplyGroups(to.joinToString { it.address() }, cc.joinToString { it.address() })
}

internal fun replyRecipients(mail: MailItem, ownAddress: String, all: Boolean): String =
    replyGroups(mail, ownAddress, all).let { groups ->
        listOf(groups.to, groups.cc).filter { it.isNotBlank() }.joinToString()
    }

internal fun quotedForward(mail: MailItem): String = buildString {
    append(mailText("\n\n---------- 转发的邮件 ----------\n", "\n\n---------- Forwarded message ----------\n"))
    append(if (MailLanguage.english) "From: ${MailAddresses.display(mail.sender)}\n" else "发件人：${MailAddresses.display(mail.sender)}\n")
    append(if (MailLanguage.english) "Subject: ${mail.subject}\n" else "主题：${mail.subject}\n")
    append(if (MailLanguage.english) "To: ${MailAddresses.display(mail.recipients)}\n\n" else "收件人：${MailAddresses.display(mail.recipients)}\n\n")
    append(mail.body.orEmpty())
}
