package com.mailai.mobile.care

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.util.AtomicFile
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.*
import com.mailai.mobile.MainActivity
import com.mailai.mobile.R
import com.mailai.mobile.assistant.fingerprint
import com.mailai.mobile.data.DeviceCipher
import com.mailai.mobile.data.SecretCipher
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

internal enum class CareKind { REMINDER, IGNORED, COLLECTION, NOTE }

internal data class CareTask(
    val source: String,
    val folder: String,
    val title: String,
    val dueAt: Long = 0,
    val kind: CareKind = CareKind.REMINDER,
    val id: String = UUID.randomUUID().toString(),
    val done: Boolean = false,
    val since: Long = System.currentTimeMillis(),
    val topic: String = "",
    val people: List<String> = emptyList(),
    val materials: List<String> = emptyList(),
    val messageId: String = "",
    val deadline: Long = 0,
) {
    fun json() = JSONObject()
        .put("source", source).put("folder", folder).put("title", title)
        .put("due", dueAt).put("kind", kind.name).put("id", id).put("done", done)
        .put("since", since).put("topic", topic).put("people", JSONArray(people))
        .put("materials", JSONArray(materials)).put("messageId", messageId).put("deadline", deadline)

    companion object {
        fun from(j: JSONObject): CareTask {
            fun list(name: String) = j.getJSONArray(name).let { a -> List(a.length()) { a.getString(it) } }
            return CareTask(
                j.getString("source"), j.getString("folder"), j.getString("title"),
                j.getLong("due"), CareKind.valueOf(j.getString("kind")), j.getString("id"),
                j.getBoolean("done"), j.getLong("since"), j.getString("topic"),
                list("people"), list("materials"), j.getString("messageId"), j.optLong("deadline"),
            )
        }
    }
}

/** No mail text in work requests or notifications. Tasks are private to this device and account. */
internal class CareStore(
    context: Context,
    private val account: String,
    private val cipher: SecretCipher = DeviceCipher(),
) {
    private val app = context.applicationContext
    private val tag = "care-" + fingerprint(account)
    private val file = AtomicFile(File(app.noBackupFilesDir, "$tag.json"))

    fun read(): List<CareTask> = synchronized(lock) {
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return emptyList()
        val rows = JSONArray(cipher.decrypt(file.openRead().bufferedReader().use { it.readText() }))
        List(rows.length()) { CareTask.from(rows.getJSONObject(it)) }
    }

    /** Compare the displayed revision before committing an edit or scheduling its reminder. */
    fun change(before: CareTask?, after: CareTask?, schedule: Boolean = true): List<CareTask> = synchronized(lock) {
        val rows = read()
        val id = (before ?: requireNotNull(after)).id
        require(after == null || id == after.id)
        require(rows.find { it.id == id } == before)
        require(after == null || after.title.isNotBlank() && after.title.length <= 32000)
        val prior = rows.filter { it.id != id }
        if (after != null && after.kind != CareKind.NOTE) {
            require(prior.none { it.source == after.source && it.kind == after.kind && !it.done })
        }
        val next = if (after != null) listOf(after) + prior else prior
        val bytes = cipher.encrypt(JSONArray(next.map { it.json() }).toString()).toByteArray()
        val out = file.startWrite()
        try {
            out.write(bytes)
            file.finishWrite(out)
        } catch (failure: Throwable) {
            file.failWrite(out)
            throw failure
        }
        if (schedule && ((before?.dueAt ?: 0) > 0 || (after?.dueAt ?: 0) > 0)) {
            val manager = WorkManager.getInstance(app)
            app.getSystemService(NotificationManager::class.java).cancel(tag, id.hashCode())
            if (after == null || after.done || after.dueAt <= 0) manager.cancelUniqueWork("$tag-$id")
            else {
                val request = OneTimeWorkRequestBuilder<CareReminderWorker>()
                    .setInputData(workDataOf("owner" to account, "id" to id, "due" to after.dueAt))
                    .addTag(tag)
                    .setInitialDelay((after.dueAt - System.currentTimeMillis()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
                    .build()
                manager.enqueueUniqueWork("$tag-$id", ExistingWorkPolicy.REPLACE, request).result.get()
            }
        }
        next
    }

    fun post(id: String, due: Long): Boolean = synchronized(lock) {
        val task = read().find { it.id == id && !it.done && it.dueAt > 0 && it.dueAt == due } ?: return true
        if (due > System.currentTimeMillis()) return false
        val channel = app.getSystemService(NotificationManager::class.java)
        channel.createNotificationChannel(reminderChannel(app))
        if (!allowed(app)) return true
        val intent = Intent(app, MainActivity::class.java).apply {
            action = "com.mailai.OPEN_MAIL"
            data = Uri.Builder().scheme("mailai").authority("reminder").appendPath(account).appendPath(id).build()
            putExtra("accountId", account)
            putExtra("messageKey", task.source)
            putExtra("messageFolder", task.folder)
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val pending = PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        channel.notify(
            tag, id.hashCode(),
            NotificationCompat.Builder(app, CHANNEL).setSmallIcon(R.drawable.ic_notification)
                .setContentIntent(pending).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setContentTitle(app.getString(R.string.care_reminders))
                .setContentText(app.getString(R.string.care_notification)).build(),
        )
        true
    }

    companion object {
        private const val CHANNEL = "mailai.reminder"
        private val lock = Any()

        private fun reminderChannel(context: Context) = NotificationChannel(
            CHANNEL, context.getString(R.string.care_reminders), NotificationManager.IMPORTANCE_DEFAULT,
        )

        fun refreshExistingChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(CHANNEL) != null) {
                manager.createNotificationChannel(reminderChannel(context))
            }
        }

        fun allowed(context: Context): Boolean =
            (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
                NotificationManagerCompat.from(context).areNotificationsEnabled() &&
                context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

        fun removeAccount(context: Context, accountId: String) = synchronized(lock) {
            val store = CareStore(context, accountId)
            store.file.delete()
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.activeNotifications.filter { it.tag == store.tag }.forEach { manager.cancel(it.tag, it.id) }
            WorkManager.getInstance(context).cancelAllWorkByTag(store.tag)
            Unit
        }
    }
}

class CareReminderWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val account = inputData.getString("owner") ?: return Result.failure()
        val id = inputData.getString("id") ?: return Result.failure()
        return try {
            if (CareStore(applicationContext, account).post(id, inputData.getLong("due", 0))) Result.success()
            else Result.retry()
        } catch (_: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }
}
