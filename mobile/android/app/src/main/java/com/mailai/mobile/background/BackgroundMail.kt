package com.mailai.mobile.background

import androidx.core.content.edit
import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.*
import com.mailai.mobile.MailApplication
import com.mailai.mobile.MainActivity
import com.mailai.mobile.R
import com.mailai.mobile.data.Account
import com.mailai.mobile.data.MailItem
import com.mailai.mobile.mail.Operation
import com.mailai.mobile.update.UpdateCheckWorker
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

class AppPreferences(context: Context) {
    val data = context.getSharedPreferences("mailai.preferences", Context.MODE_PRIVATE)
    var background: Boolean
        get() = data.getBoolean("background", true)
        set(value) {
            data.edit { putBoolean("background", value) }
        }

    var interval: Int
        get() = data.getInt("interval", 15).let { if (it in listOf(15, 30, 60)) it else 15 }
        set(value) {
            require(value in listOf(15, 30, 60))
            data.edit { putInt("interval", value) }
        }

    var previews: Boolean
        get() = data.getBoolean("previews", false)
        set(value) {
            data.edit { putBoolean("previews", value) }
        }

    var autoCheck: Boolean
        get() = data.getBoolean("autoCheck", true)
        set(value) {
            data.edit { putBoolean("autoCheck", value) }
        }

    var autoDownload: Boolean
        get() = data.getBoolean("autoDownload", true)
        set(value) {
            data.edit { putBoolean("autoDownload", value) }
        }

    var notificationPrompted: Boolean
        get() = data.getBoolean("notificationPrompted", false)
        set(value) {
            data.edit { putBoolean("notificationPrompted", value) }
        }

    fun needsSync(id: String, now: Long = System.currentTimeMillis()): Boolean {
        val time = data.getLong("sync.$id.time", 0)
        val wait =
            if (data.getBoolean("sync.$id.ok", false)) TimeUnit.MINUTES.toMillis(interval.toLong())
            else TimeUnit.MINUTES.toMillis(1)
        return time == 0L || now < time || now - time >= wait
    }

    fun syncResult(id: String, ok: Boolean) {
        data.edit {
            putLong("sync.$id.time", System.currentTimeMillis())
            putBoolean("sync.$id.ok", ok)
        }
    }
}

object BackgroundSchedule {
    // Mail servers may be reachable even when the OS connectivity probe is blocked.
    // Keep a real network constraint and let the TLS mail connection determine reachability.
    fun mailConstraints(): Constraints =
        Constraints.Builder()
            .setRequiredNetworkRequest(
                com.mailai.mobile.mail.MailNetworks.request(),
                NetworkType.CONNECTED,
            )
            .build()

    /** A durable, network-constrained catch-up after returning from sleep or system settings. */
    fun catchUp(context: Context, force: Boolean = false) {
        if (!AppPreferences(context).background) return
        val request =
            OneTimeWorkRequestBuilder<MailSyncWorker>()
                .setInputData(workDataOf("catchUp" to true, "force" to force))
                .setConstraints(mailConstraints())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
        WorkManager.getInstance(context)
            .enqueueUniqueWork("mail-catch-up", ExistingWorkPolicy.KEEP, request)
    }

    fun configure(context: Context) {
        val prefs = AppPreferences(context)
        val manager = WorkManager.getInstance(context)
        if (prefs.background) {
            val work =
                PeriodicWorkRequestBuilder<MailSyncWorker>(
                        prefs.interval.toLong(),
                        TimeUnit.MINUTES,
                    )
                    .setConstraints(mailConstraints())
                    .setInitialDelay(15, TimeUnit.MINUTES)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                    .build()
            manager.enqueueUniquePeriodicWork("mail-sync", ExistingPeriodicWorkPolicy.UPDATE, work)
        } else {
            manager.cancelUniqueWork("mail-sync")
            manager.cancelUniqueWork("mail-catch-up")
        }
        if (prefs.autoCheck) {
            val work =
                PeriodicWorkRequestBuilder<UpdateCheckWorker>(24, TimeUnit.HOURS)
                    .setConstraints(
                        Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                    )
                    .setInitialDelay(10, TimeUnit.MINUTES)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                    .build()
            manager.enqueueUniquePeriodicWork(
                "update-check",
                ExistingPeriodicWorkPolicy.UPDATE,
                work,
            )
        } else manager.cancelUniqueWork("update-check")
        if (!prefs.autoDownload) manager.cancelUniqueWork("update-auto-download")
    }
}

/** Keep verification codes off notification surfaces even when previews are enabled. */
internal fun privateNotification(mail: MailItem): Boolean {
    val headers = mail.sender + "\n" + mail.subject
    return com.mailai.mobile.care.MailCare.isCode(headers) ||
        Regex("安全码|一次性|密码|verification|passcode|security code", RegexOption.IGNORE_CASE)
            .containsMatchIn(headers)
}

object MailNotifications {
    const val CHANNEL = "mail-arrivals"
    const val UPDATES = "app-updates"

    fun channels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.settings_channel), NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = context.getString(R.string.settings_channel_detail)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
            }
        )
        manager.createNotificationChannel(
            NotificationChannel(UPDATES, context.getString(R.string.settings_updates), NotificationManager.IMPORTANCE_LOW)
        )
    }

    fun allowed(context: Context, channel: String = CHANNEL): Boolean {
        if (
            Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) != PackageManager.PERMISSION_GRANTED
        )
            return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            context
                .getSystemService(NotificationManager::class.java)
                .getNotificationChannel(channel)
                ?.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun mailIntent(context: Context, account: Account, key: String): Intent =
        Intent(context, MainActivity::class.java).apply {
            action = "com.mailai.OPEN_MAIL"
            data =
                android.net.Uri.Builder()
                    .scheme("mailai")
                    .authority("mail")
                    .appendPath(account.id)
                    .appendPath(key)
                    .build()
            putExtra("accountId", account.id)
            putExtra("messageKey", key)
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }

    /** Only acknowledge the durable queue after Android accepts the notification. */
    fun show(context: Context, account: Account, mails: List<MailItem>): Boolean {
        if (mails.isEmpty()) return true
        if (!allowed(context)) return false
        val latest = mails.maxBy { it.uid }
        val intent = mailIntent(context, account, latest.key)
        val pending =
            PendingIntent.getActivity(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val preview = AppPreferences(context).previews && !privateNotification(latest)
        val existing =
            context
                .getSystemService(NotificationManager::class.java)
                .activeNotifications
                .firstOrNull { it.tag == "mail.${account.id}" && it.id == 1 }
        val newBatch =
            existing != null &&
                existing.notification.extras.getString("mailai.messageKey") != latest.key
        val notification =
            NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(if (preview) latest.sender else context.getString(R.string.settings_private_title))
                .setContentText(if (preview) latest.subject else context.getString(R.string.settings_latest))
                .setSubText(if (mails.size > 1) context.resources.getQuantityString(R.plurals.settings_new_count, mails.size, mails.size) else "")
                .setContentIntent(pending)
                .setAutoCancel(true)
                // Retry the same batch silently, but a genuinely newer mail may alert again.
                .setOnlyAlertOnce(!newBatch)
                .addExtras(android.os.Bundle().apply { putString("mailai.messageKey", latest.key) })
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setCategory(NotificationCompat.CATEGORY_EMAIL)
                .setPublicVersion(
                    NotificationCompat.Builder(context, CHANNEL)
                        .setSmallIcon(R.drawable.ic_notification)
                        .setContentTitle(context.getString(R.string.settings_private_title))
                        .setContentText(context.getString(R.string.settings_unlock))
                        .build()
                )
                .build()
        return try {
            NotificationManagerCompat.from(context).notify("mail.${account.id}", 1, notification)
            true
        } catch (_: SecurityException) {
            false // Permission may be revoked between check and post; keep the queue.
        }
    }

    /** Same channel as real mail, with a separate ID and no message queue side effects. */
    fun test(context: Context): Boolean {
        if (!allowed(context)) return false
        val intent =
            Intent(context, MainActivity::class.java).apply {
                action = "com.mailai.OPEN_BACKGROUND"
                addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
        val pending =
            PendingIntent.getActivity(
                context,
                3,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        return try {
            NotificationManagerCompat.from(context)
                .notify(
                    "mail-test",
                    3,
                    NotificationCompat.Builder(context, CHANNEL)
                        .setSmallIcon(R.drawable.ic_notification)
                        .setContentTitle(context.getString(R.string.settings_test_title))
                        .setContentText(context.getString(R.string.settings_test_body))
                        .setContentIntent(pending)
                        .setAutoCancel(true)
                        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                        .setCategory(NotificationCompat.CATEGORY_EMAIL)
                        .build(),
                )
            true
        } catch (_: SecurityException) {
            false
        }
    }

    fun update(context: Context, ready: Boolean) {
        if (!allowed(context, UPDATES)) return
        val intent =
            Intent(context, MainActivity::class.java).apply {
                action = "com.mailai.OPEN_UPDATES"
                addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
        val pending =
            PendingIntent.getActivity(
                context,
                2,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        val n =
            NotificationCompat.Builder(context, UPDATES)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(if (ready) context.getString(R.string.settings_install_ready) else context.getString(R.string.settings_new_version))
                .setContentText(if (ready) context.getString(R.string.settings_install) else context.getString(R.string.settings_changes))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
        try {
            NotificationManagerCompat.from(context).notify("updates", 2, n)
        } catch (_: SecurityException) {}
    }
}

class MailSyncWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        val prefs = AppPreferences(applicationContext)
        val repo = (applicationContext as MailApplication).repository
        val failures = syncAccounts(repo.accounts.all()) { account, operation ->
            if (prefs.background && !isStopped) {
                repo.deliverPending(account)
                repo.syncBackground(account, operation, inputData.getBoolean("force", false))
            }
        }
        if (failures.isNotEmpty() && runAttemptCount < 3) Result.retry() else Result.success()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        if (runAttemptCount < 3) Result.retry() else Result.failure()
    }
}

/** A stalled server must not hold up every mailbox or share a cancellation token with another. */
internal suspend fun syncAccounts(
    accounts: List<Account>, sync: suspend (Account, Operation) -> Unit,
): List<String> = coroutineScope {
    val permits = Semaphore(2)
    accounts.map { account ->
        async(Dispatchers.IO) {
            permits.withPermit {
                val operation = Operation()
                try {
                    cancellableIo(operation::cancel) { sync(account, operation) }
                    null
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    account.id
                } finally {
                    operation.release()
                }
            }
        }
    }.awaitAll().filterNotNull()
}

/** Closing sockets on cancellation makes WorkManager stop promptly, including blocked reads. */
internal suspend fun <T> cancellableIo(cancel: () -> Unit, block: suspend () -> T): T =
    coroutineScope {
        val monitor =
            launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    cancel()
                }
            }
        try {
            withContext(Dispatchers.IO) { block() }
        } finally {
            monitor.cancel()
        }
    }
