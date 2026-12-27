package com.mailai.mobile.data
import com.mailai.mobile.mailText
import com.mailai.mobile.MailLanguage

/** Public provider profiles and clearly labelled, editable enterprise address suggestions. */
data class MailProfile(
    val label: String,
    val domains: Set<String>,
    val imap: String,
    val smtp: String,
)

object AccountSetup {
    private val profiles get() =
        listOf(
            MailProfile(
                mailText("QQ / Foxmail 邮箱", "QQ / Foxmail"),
                setOf("qq.com", "foxmail.com"),
                "imap.qq.com",
                "smtp.qq.com",
            ),
            MailProfile(mailText("163 邮箱", "163 Mail"), setOf("163.com"), "imap.163.com", "smtp.163.com"),
            MailProfile(mailText("126 邮箱", "126 Mail"), setOf("126.com"), "imap.126.com", "smtp.126.com"),
        )

    fun domain(email: String) =
        email.trim().substringAfterLast('@', "").lowercase(java.util.Locale.ROOT)

    fun profile(email: String) = profiles.firstOrNull { domain(email) in it.domains }

    /** Suggestions are visible to the user and are never submitted without tapping Connect. */
    fun suggested(email: String): MailProfile? {
        profile(email)?.let {
            return it
        }
        val domain = domain(email)
        if (
            !domain.matches(
                Regex("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+")
            ) || domain.length > 190 || domain.split('.').any { it.length > 63 }
        )
            return null
        return MailProfile(mailText("服务器地址待确认", "Confirm server addresses"), setOf(domain), "imap.$domain", "smtp.$domain")
    }

    fun requireMatchingProvider(account: Account) {
        val domain = domain(account.email)
        for (profile in profiles) {
            if (
                (account.imap.host.trim().equals(profile.imap, true) ||
                    account.smtp.host.trim().equals(profile.smtp, true)) &&
                    domain !in profile.domains
            ) {
                throw IllegalArgumentException(if (MailLanguage.english)
                    "This address does not match the ${profile.label} servers. Enter the incoming and outgoing servers for this account."
                else "邮箱地址与${profile.label}服务器不匹配，请填写这个邮箱实际使用的收发服务器")
            }
        }
    }
}
