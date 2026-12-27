package com.mailai.mobile.data

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import com.mailai.mobile.mailText

/** Local presentation preferences never change the message on the server. */
class ReadingPreferences(context: Context) {
    val data = context.getSharedPreferences("mailai.reading", Context.MODE_PRIVATE)
    var theme: String
        get() = data.getString("theme", "system").orEmpty()
        set(value) {
            require(value in listOf("system", "light", "dark"))
            data.edit { putString("theme", value) }
        }

    var originalColors: Boolean
        get() = data.getBoolean("originalColors", false)
        set(value) {
            data.edit { putBoolean("originalColors", value) }
        }

    var bodySize: Int
        get() = data.getInt("bodySize", 16).coerceIn(14, 20)
        set(value) {
            require(value in listOf(14, 16, 18, 20))
            data.edit { putInt("bodySize", value) }
        }

    fun signature(accountId: String) = data.getString("signature.$accountId", "").orEmpty()

    fun signature(accountId: String, value: String) {
        data.edit { putString("signature.$accountId", value) }
    }

    /** Run on Dispatchers.IO. A success receipt must survive immediate process termination. */
    fun saveSignature(accountId: String, value: String): Boolean =
        commitChecked { putString("signature.$accountId", value) }

    // KTX edit(commit = true) returns Unit, but these two callers must detect a failed write.
    private inline fun commitChecked(change: SharedPreferences.Editor.() -> Unit): Boolean =
        with(data.edit()) {
            change()
            commit()
        }

    fun stars(accountId: String): Set<String> =
        data.getStringSet("stars.$accountId", emptySet()).orEmpty().toSet()

    fun star(accountId: String, key: String, value: Boolean) =
        synchronized(starLock) {
            val next =
                stars(accountId).toMutableSet().apply { if (value) add(key) else remove(key) }
            check(commitChecked { putStringSet("stars.$accountId", next) }) { mailText("无法保存星标，请稍后重试", "Could not save star. Try again later.") }
        }

    companion object {
        private val starLock = Any()
    }
}
