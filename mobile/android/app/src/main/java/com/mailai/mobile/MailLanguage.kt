package com.mailai.mobile

import android.content.res.Resources
import androidx.annotation.StringRes
import java.util.Locale

/** The application resources track system language changes. Never retain an Activity here. */
internal object MailLanguage {
    @Volatile var resources: Resources? = null

    val english: Boolean
        get() = resources?.getBoolean(R.bool.mail_english) ?: (Locale.getDefault().language == "en")
}

/** Used by the transport and presentation models that also run without the Android runtime. */
internal fun mailText(zh: String, en: String): String = if (MailLanguage.english) en else zh

/** Resolve at the point of use, including non-composable callbacks and notifications. */
internal fun appText(@StringRes id: Int, vararg args: Any?): String {
    val resources = checkNotNull(MailLanguage.resources)
    return if (args.isEmpty()) resources.getString(id) else resources.getString(id, *args)
}
