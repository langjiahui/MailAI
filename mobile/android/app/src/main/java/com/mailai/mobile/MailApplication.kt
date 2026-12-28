package com.mailai.mobile

import android.app.Application
import android.content.res.Configuration
import com.mailai.mobile.background.MailNotifications
import com.mailai.mobile.care.CareStore
import com.mailai.mobile.data.MailRepository
import com.mailai.mobile.update.AppUpdates

class MailApplication : Application() {
    internal val pocket by lazy { PocketPost(this) }
    val repository by lazy { MailRepository(this) }
    val updates by lazy { AppUpdates(this) }
    private var channelLanguages: String? = null

    override fun onCreate() {
        super.onCreate()
        refreshLanguage()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        refreshLanguage()
    }

    private fun refreshLanguage() {
        MailLanguage.resources = resources
        // Android keeps channel labels across activity recreation and app upgrades.
        val languages = resources.configuration.locales.toLanguageTags()
        if (channelLanguages == languages) return
        MailNotifications.channels(this)
        CareStore.refreshExistingChannel(this)
        channelLanguages = languages
    }
}
