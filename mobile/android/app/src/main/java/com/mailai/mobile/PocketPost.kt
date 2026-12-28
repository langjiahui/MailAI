package com.mailai.mobile

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import java.time.LocalDate

internal enum class PocketStage(val day: Int, val title: Int) {
    Arrival(1, R.string.pocket_arrival),
    Scarf(7, R.string.pocket_scarf),
    Cap(30, R.string.pocket_cap),
    Feather(90, R.string.pocket_feather),
}

/** One device-wide counter, independent of account, cache and background mail. */
internal class PocketPost(context: Context) {
    private val prefs = context.getSharedPreferences("pocket-post", Context.MODE_PRIVATE)
    var days by mutableIntStateOf(prefs.getInt("days", 0))
        private set
    val stage get() = PocketStage.entries.lastOrNull { days >= it.day } ?: PocketStage.Arrival

    fun visit(date: LocalDate = LocalDate.now()) {
        val key = date.toEpochDay()
        if (key <= prefs.getLong("lastDay", Long.MIN_VALUE)) return
        days++
        prefs.edit {
            putLong("lastDay", key)
            putInt("days", days)
        }
    }

    fun claimUpgrade(): Boolean {
        if (stage == PocketStage.Arrival || days != stage.day || prefs.getInt("celebrated", 0) == days) return false
        prefs.edit { putInt("celebrated", days) }
        return true
    }
}
