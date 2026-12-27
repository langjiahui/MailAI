package com.mailai.mobile

import android.content.Context
import android.content.res.Configuration
import androidx.test.core.app.ApplicationProvider
import com.mailai.mobile.ui.updateHeading
import com.mailai.mobile.update.UpdateNotice
import com.mailai.mobile.update.UpdateState
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = android.app.Application::class)
class MailQuantityTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private fun resources(locale: Locale) = context.createConfigurationContext(
        Configuration(context.resources.configuration).apply { setLocale(locale) }
    ).resources

    @Test
    fun englishQuantityUsesTheRelevantCountAndChineseLabelsAreUnchanged() {
        val en = resources(Locale.US)
        val zh = resources(Locale.SIMPLIFIED_CHINESE)
        assertEquals("Last 1 day", en.getQuantityString(R.plurals.care_days, 1, 1))
        assertEquals("Last 7 days", en.getQuantityString(R.plurals.care_days, 7, 7))
        assertEquals("近 7 天", zh.getQuantityString(R.plurals.care_days, 7, 7))
        assertEquals("1 cached message · Unsynced mail is excluded",
            en.getQuantityString(R.plurals.care_scope, 1, 1))
        assertEquals("0 cached messages · Unsynced mail is excluded",
            en.getQuantityString(R.plurals.care_scope, 0, 0))
        assertEquals("2 to check · 1 reminder · 3 awaiting replies",
            en.getQuantityString(R.plurals.care_summary, 1, 2, 1, 3))
        assertEquals("1 to check · 2 reminders · 0 awaiting replies",
            en.getQuantityString(R.plurals.care_summary, 2, 1, 2, 0))
        assertEquals("待核对 2 · 本机提醒 1 · 等对方 3",
            zh.getQuantityString(R.plurals.care_summary, 1, 2, 1, 3))
        assertEquals("1 more match · Tap to read", en.getQuantityString(R.plurals.care_matches, 1, 1))
        assertEquals("First 2 characters of the body", en.getQuantityString(R.plurals.care_chars, 2, 2))
    }

    @Test
    fun retainedUpdateNoticeTracksLanguageChanges() {
        val original = MailLanguage.resources
        val state = UpdateState(checkedAt = 1, notice = UpdateNotice.UP_TO_DATE)
        try {
            MailLanguage.resources = resources(Locale.SIMPLIFIED_CHINESE)
            assertEquals("已是最新版本", state.message)
            assertEquals(state.message, updateHeading(state))
            MailLanguage.resources = resources(Locale.US)
            assertEquals("Up to date", state.message)
            assertEquals(state.message, updateHeading(state))
            UpdateNotice.entries.forEach { status ->
                assertFalse(status.text, status.text.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN })
            }
            MailLanguage.resources = resources(Locale.SIMPLIFIED_CHINESE)
            assertEquals("已是最新版本", state.message)
        } finally {
            MailLanguage.resources = original
        }
    }
}
