package com.mailai.mobile

import androidx.test.platform.app.InstrumentationRegistry
import com.mailai.mobile.background.AppPreferences
import org.junit.rules.ExternalResource

/**
 * Seeded inbox tests exercise a returning user. A clean emulator otherwise shows the system
 * notification prompt over the first Activity, detaching the Compose hierarchy mid-gesture.
 * Do not grant a permission or change background sync. Notification tests own their own state.
 */
class ReturningMailboxRule : ExternalResource() {
    private val preferences by lazy {
        AppPreferences(InstrumentationRegistry.getInstrumentation().targetContext)
    }
    private var previous: Boolean? = null

    override fun before() {
        previous = preferences.notificationPrompted.takeIf { preferences.data.contains("notificationPrompted") }
        preferences.notificationPrompted = true
    }

    override fun after() {
        val value = previous
        if (value == null) preferences.data.edit().remove("notificationPrompted").apply()
        else preferences.notificationPrompted = value
    }
}
