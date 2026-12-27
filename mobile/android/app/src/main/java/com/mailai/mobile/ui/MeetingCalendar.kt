package com.mailai.mobile.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.CalendarContract
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import com.mailai.mobile.MailLanguage
import androidx.compose.ui.platform.LocalContext
import com.mailai.mobile.data.MailItem
import java.util.TimeZone

/** Only hand off a title and a start time. The calendar app owns the user's save decision. */
@Composable
internal fun AddToCalendar(mail: MailItem, at: Long) {
    val context = LocalContext.current
    val chinese = !MailLanguage.english
    var unavailable by remember(mail.key, at) { mutableStateOf(false) }
    TextButton(onClick = {
        val intent = Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, at)
            .putExtra(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
            .putExtra(CalendarContract.Events.TITLE, mail.subject.take(256))
        try {
            context.startActivity(Intent.createChooser(intent, if (chinese) "在日历中核对" else "Review in calendar"))
        } catch (_: ActivityNotFoundException) {
            unavailable = true
        } catch (_: SecurityException) {
            unavailable = true
        }
    }) {
        Text(if (chinese) "在日历中核对" else "Review in calendar")
    }
    if (unavailable) Text(if (chinese) "无法打开日历，请手动确认时间。" else "Calendar unavailable. Please check the time manually.")
}
