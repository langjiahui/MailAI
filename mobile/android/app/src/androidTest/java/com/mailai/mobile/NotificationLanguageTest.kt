package com.mailai.mobile

import android.app.NotificationManager
import android.content.res.Configuration
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.mailai.mobile.background.MailNotifications
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NotificationLanguageTest {
    @Test
    fun existingChannelLabelsFollowLocaleAndKeepDeliverySettings() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        val ids = listOf(MailNotifications.CHANNEL, MailNotifications.UPDATES)
        val initial = ids.map { manager.getNotificationChannel(it) }
        try {
            for (language in listOf("zh-CN", "en-GB", "zh-CN")) {
                val config = Configuration(context.resources.configuration)
                config.setLocale(Locale.forLanguageTag(language))
                MailNotifications.channels(context.createConfigurationContext(config))
                val channels = ids.map { manager.getNotificationChannel(it) }
                val english = language == "en-GB"
                assertEquals(if (english) "New mail" else "新邮件", channels[0].name.toString())
                assertEquals(
                    if (english) "New messages received in the background" else "后台收取到的新邮件",
                    channels[0].description,
                )
                assertEquals(if (english) "App updates" else "应用更新", channels[1].name.toString())
                for ((before, after) in initial.zip(channels)) {
                    assertEquals(before.importance, after.importance)
                    assertEquals(before.sound, after.sound)
                    assertEquals(before.lockscreenVisibility, after.lockscreenVisibility)
                }
            }
        } finally {
            MailNotifications.channels(context)
        }
    }
}
