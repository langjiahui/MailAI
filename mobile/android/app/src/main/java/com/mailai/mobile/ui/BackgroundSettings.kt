package com.mailai.mobile.ui

import android.Manifest
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.mailai.mobile.R
import com.mailai.mobile.background.*
import com.mailai.mobile.data.Account
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Ask once, after an inbox is usable. Denial never prevents mail use or triggers repeated prompts.
 */
@Composable
internal fun NotificationPermissionEffect(vm: MailViewModel) {
    val context = LocalContext.current
    val prefs = remember { AppPreferences(context) }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            if (it) BackgroundSchedule.catchUp(context)
        }
    LaunchedEffect(vm.ready, vm.accounts.isNotEmpty(), vm.page, vm.busy) {
        if (
            Build.VERSION.SDK_INT >= 33 &&
                vm.ready &&
                vm.accounts.isNotEmpty() &&
                vm.page == "inbox" &&
                !vm.busy &&
                prefs.background &&
                !prefs.notificationPrompted
        ) {
            prefs.notificationPrompted = true
            if (
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) != PackageManager.PERMISSION_GRANTED
            )
                launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun BackgroundSettingsSheet(accounts: List<Account>, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { AppPreferences(context) }
    val health = remember { BackgroundHealth(context) }
    var revision by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> revision++ }
        val data =
            context.getSharedPreferences(
                "mailai.background-health",
                android.content.Context.MODE_PRIVATE,
            )
        prefs.data.registerOnSharedPreferenceChangeListener(listener)
        data.registerOnSharedPreferenceChangeListener(listener)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) revision++
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            prefs.data.unregisterOnSharedPreferenceChangeListener(listener)
            data.unregisterOnSharedPreferenceChangeListener(listener)
            owner.lifecycle.removeObserver(observer)
        }
    }
    val allowed = remember(revision) { MailNotifications.allowed(context) }
    val access = remember(revision) { BackgroundAccess.state(context) }
    val work =
        remember { WorkManager.getInstance(context).getWorkInfosForUniqueWorkFlow("mail-catch-up") }
            .collectAsStateWithLifecycle(initialValue = emptyList())
            .value
    val pending = work.any { !it.state.isFinished }
    val running = work.any { it.state == WorkInfo.State.RUNNING }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            revision++
            if (it) BackgroundSchedule.catchUp(context)
        }
    fun feedback(message: String) {
        android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_LONG).show()
    }
    fun open(destination: String) {
        if (!BackgroundAccess.open(context, destination)) feedback(context.getString(R.string.settings_unavailable))
    }
    MailBottomSheet(title = context.getString(R.string.settings_checks), onDismiss = onDismiss) {
        Column(Modifier.fillMaxWidth().testTag("background-settings")) {
            Column(
                Modifier.weight(1f, fill = false)
                    .clipToBounds()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(context.getString(R.string.settings_quiet), style = MaterialTheme.typography.titleMedium)
                Text(
                    context.getString(R.string.settings_quiet_detail),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(context.getString(R.string.settings_checks), Modifier.weight(1f))
                    Switch(
                        checked = prefs.background,
                        onCheckedChange = {
                            prefs.background = it
                            BackgroundSchedule.configure(context)
                            if (it) BackgroundSchedule.catchUp(context)
                        },
                    )
                }
                if (prefs.background) {
                    Text(context.getString(R.string.settings_interval), style = MaterialTheme.typography.labelLarge)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(15, 30, 60).forEach { value ->
                            FilterChip(
                                prefs.interval == value,
                                onClick = {
                                    prefs.interval = value
                                    BackgroundSchedule.configure(context)
                                },
                                label = { Text(if (value == 60) context.getString(R.string.settings_hour) else context.getString(R.string.settings_minutes, value)) },
                            )
                        }
                    }
                }
                HorizontalDivider()
                Text(if (allowed) context.getString(R.string.settings_allowed) else context.getString(R.string.settings_blocked), fontWeight = FontWeight.Medium)
                if (!allowed) {
                    Text(context.getString(R.string.settings_blocked_detail), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(
                        onClick = {
                            if (
                                Build.VERSION.SDK_INT >= 33 &&
                                    ContextCompat.checkSelfPermission(
                                        context,
                                        Manifest.permission.POST_NOTIFICATIONS,
                                    ) != PackageManager.PERMISSION_GRANTED
                            ) {
                                prefs.notificationPrompted = true
                                permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else open("notifications")
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(context.getString(R.string.settings_allow))
                    }
                }
                OutlinedButton(
                    onClick = {
                        feedback(
                            if (MailNotifications.test(context)) context.getString(R.string.settings_test_queued)
                            else context.getString(R.string.settings_allow_first)
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(context.getString(R.string.settings_test))
                }
                Text(
                    context.getString(R.string.settings_test_detail),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = { open("notifications") }) { Text(context.getString(R.string.settings_sounds)) }
                HorizontalDivider()
                Text(
                    if (BackgroundAccess.xiaomi) context.getString(R.string.settings_xiaomi) else context.getString(R.string.settings_limits),
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    when {
                        access.restricted -> context.getString(R.string.settings_restricted)
                        access.saving -> context.getString(R.string.settings_saving_power)
                        access.optimized -> context.getString(R.string.settings_optimized)
                        else -> context.getString(R.string.settings_unrestricted)
                    },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (BackgroundAccess.xiaomi) {
                    Text(
                        context.getString(R.string.settings_xiaomi_detail),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(
                        onClick = { open("autostart") },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(context.getString(R.string.settings_autostart))
                    }
                    Text(
                        context.getString(R.string.settings_autostart_detail),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = { open("battery") }) { Text(context.getString(R.string.settings_battery)) }
                Text(
                    context.getString(R.string.settings_limits_detail),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                HorizontalDivider()
                Text(context.getString(R.string.settings_recent), fontWeight = FontWeight.Medium)
                // Reading revision also invalidates records when a worker finishes off-screen.
                key(revision) {
                    accounts.forEach { account ->
                        val record = health.check(account.id)
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(account.email, style = MaterialTheme.typography.bodyMedium)
                            Text(
                                when {
                                    record.started == 0L -> context.getString(R.string.settings_never)
                                    record.interrupted ->
                                        "${backgroundStamp(record.started)} · ${if (running) context.getString(R.string.settings_checking) else context.getString(R.string.settings_interrupted)}"
                                    record.failure.isNotBlank() ->
                                        "${backgroundStamp(record.finished)} · ${BackgroundHealth.explanation(record.failure)}"
                                    else -> context.getString(R.string.settings_successful, backgroundStamp(record.finished))
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
                if (pending) {
                    Text(
                        if (running) context.getString(R.string.settings_checking_now) else context.getString(R.string.settings_waiting),
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    TextButton(
                        onClick = {
                            WorkManager.getInstance(context).cancelUniqueWork("mail-catch-up")
                        }
                    ) {
                        Text(context.getString(R.string.settings_cancel_check))
                    }
                } else {
                    Button(
                        onClick = { BackgroundSchedule.catchUp(context, force = true) },
                        enabled = prefs.background && accounts.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(context.getString(R.string.settings_check_now))
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(context.getString(R.string.settings_preview))
                        Text(
                            context.getString(R.string.settings_preview_detail),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(
                        prefs.previews,
                        onCheckedChange = { value ->
                            prefs.previews = value
                            if (!value)
                                accounts.forEach {
                                    androidx.core.app.NotificationManagerCompat.from(context)
                                        .cancel("mail.${it.id}", 1)
                                }
                        },
                    )
                }
                Text(
                    context.getString(R.string.settings_schedule),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

private fun backgroundStamp(time: Long) =
    SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(time))
