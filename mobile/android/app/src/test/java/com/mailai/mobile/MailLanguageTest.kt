package com.mailai.mobile

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import androidx.test.core.app.ApplicationProvider
import com.mailai.mobile.assistant.*
import com.mailai.mobile.care.SourceQuestion
import com.mailai.mobile.data.*
import com.mailai.mobile.mail.*
import java.util.Locale
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = Application::class)
class MailLanguageTest {
    private val source = MailItem(
        "INBOX:1:1", "INBOX", 1, 1, "Lee <lee@example.test>", "", "team@example.test",
        "采购 · 100% complete", 1, false, "原始正文 %1\$s",
    )

    private fun <T> inLocale(locale: Locale, run: () -> T): T {
        val app = ApplicationProvider.getApplicationContext<Context>()
        val before = MailLanguage.resources
        try {
            MailLanguage.resources = app.createConfigurationContext(
                Configuration(app.resources.configuration).apply { setLocale(locale) }
            ).resources
            return run()
        } finally {
            MailLanguage.resources = before
        }
    }

    @Test fun orderedSystemLanguagesPickOneLanguageAcrossLabelsAndErrors() {
        val app = ApplicationProvider.getApplicationContext<Context>()
        for ((tags, label) in listOf("zh-CN,en-US" to "收件箱", "en-GB,zh-CN" to "Inbox")) {
            val config = Configuration(app.resources.configuration)
            config.setLocales(LocaleList.forLanguageTags(tags))
            val res = app.createConfigurationContext(config).resources
            assertEquals(tags, label, res.getString(R.string.mail_inbox))
            assertEquals(tags, tags.startsWith("en"), res.getBoolean(R.bool.mail_english))
        }
    }

    @Test fun changingLanguageUpdatesLabelsAndKeepsMessageDataIntact() {
        inLocale(Locale.CHINA) {
            assertEquals("收件箱", appText(R.string.mail_inbox))
            assertEquals("未读", MailFilter.UNREAD.title)
            assertEquals("提炼要点", AssistantTask.SUMMARY.label)
            assertEquals("163 邮箱", AccountSetup.profile("test@163.com")!!.label)
        }
        inLocale(Locale.UK) {
            assertEquals("Inbox", appText(R.string.mail_inbox))
            assertEquals("Unread", MailFilter.UNREAD.title)
            assertEquals("Summarize", AssistantTask.SUMMARY.label)
            assertEquals("163 Mail", AccountSetup.profile("test@163.com")!!.label)
            assertEquals("Self-hosted model", AssistantProviders.get("custom").name)
            assertEquals("To: 采购 · 100% complete", appText(R.string.mail_to_address, source.subject))
            assertEquals("Attachments: 6", appText(R.string.mail_attachment_count, 6))
            val text = MailOutput.document(
                source.copy(attachments = listOf(Attachment("1", "报价.pdf", "application/pdf", 230)))
            ).text
            assertTrue(text.startsWith("Subject: " + source.subject))
            assertTrue(text.contains(source.body!!))
            assertTrue(text.contains("Attachments:\n报价.pdf (230 B)"))
            val quoted = quotedForward(source)
            assertTrue(quoted.contains("Forwarded message"))
            assertTrue(quoted.contains(source.subject))
            assertTrue(quoted.endsWith(source.body!!))
        }
    }

    @Test fun englishPromptsAndFailuresPreserveTheSourceAndSeparateCachedResults() {
        val config = AssistantConfig("https://model.example.test/v1/chat/completions", "test-model", "synthetic-key")
        val a = Account(email = "test@example.test", imap = Server(), smtp = Server())
        val original = AssistantContext(a.id, a.email, source.key, source.subject, source.body!!)
        val cache = inLocale(Locale.CHINA) { original.cacheKey(config, AssistantTask.SUMMARY, "") }
        inLocale(Locale.US) {
            assertNotEquals(cache, original.cacheKey(config, AssistantTask.SUMMARY, ""))
            assertTrue(AssistantServiceErrors.message(config, 401, "").contains("API key"))
            val messages = AssistantPrompts.messages(original, AssistantTask.REPLY, "")
            assertTrue(messages.getJSONObject(0).getString("content").contains("Use English"))
            assertTrue(messages.getJSONObject(1).getString("content").contains(source.subject))
            val evidence = SourceQuestion.messages(a.id, listOf(AccountMail(a, source)), "Check", "", null, true, source.key)
            assertTrue(evidence.getJSONObject(0).getString("content").contains("Use English"))
            assertTrue(evidence.getJSONObject(1).getString("content").contains(source.body!!))
        }
    }
}
