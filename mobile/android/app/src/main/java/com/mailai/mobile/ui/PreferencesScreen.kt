package com.mailai.mobile.ui

import android.content.SharedPreferences
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mailai.mobile.BuildConfig
import com.mailai.mobile.MailApplication
import com.mailai.mobile.R
import com.mailai.mobile.background.*
import com.mailai.mobile.data.ReadingPreferences
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun PreferencesScreen(vm: MailViewModel) {
    val context = LocalContext.current
    val prefs = remember { AppPreferences(context) }
    val reading = remember { ReadingPreferences(context) }
    var originalColors by remember { mutableStateOf(reading.originalColors) }
    var option by rememberSaveable { mutableStateOf("") }
    var showNotifications by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(vm.backgroundRequested) {
        if (vm.backgroundRequested) {
            showNotifications = true
            vm.consumeBackgroundRequest()
        }
    }
    var showUpdates by rememberSaveable { mutableStateOf(vm.updatesRequested) }
    LaunchedEffect(vm.updatesRequested) {
        if (vm.updatesRequested) {
            showUpdates = true
            vm.consumeUpdateRequest()
        }
    }
    var signature by
        rememberSaveable(vm.account?.id) {
            mutableStateOf(reading.signature(vm.account?.id.orEmpty()))
        }
    var cacheRevision by remember { mutableIntStateOf(0) }
    var clearing by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    val cacheSize by
        produceState(0L, cacheRevision) {
            value =
                withContext(Dispatchers.IO) {
                    File(context.cacheDir, "mail-images").walkTopDown().sumOf {
                        if (it.isFile) it.length() else 0
                    }
                }
        }
    val updates = (context.applicationContext as MailApplication).updates
    val state by updates.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var revision by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> revision++ }
        prefs.data.registerOnSharedPreferenceChangeListener(listener)
        reading.data.registerOnSharedPreferenceChangeListener(listener)
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                revision++
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            prefs.data.unregisterOnSharedPreferenceChangeListener(listener)
            reading.data.unregisterOnSharedPreferenceChangeListener(listener)
            owner.lifecycle.removeObserver(observer)
        }
    }
    val notificationEnabled = remember(revision) { MailNotifications.allowed(context) }
    val background = remember(revision) { prefs.background }
    val interval = remember(revision) { prefs.interval }
    val previews = remember(revision) { prefs.previews }
    Column(Modifier.fillMaxSize()) {
        PageHeader(context.getString(R.string.settings_title), { vm.go(if (vm.accounts.isEmpty()) "add" else "boxes") })
        Column(
            Modifier.weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .testTag("preferences-list")
        ) {
            vm.account?.let { account ->
                MailCard {
                    Row(
                        Modifier.fillMaxWidth().padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        ContactAvatar(account.name.ifBlank { account.email }, 44.dp)
                        Column(Modifier.weight(1f)) {
                            Text(account.email, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                            Text(
                                account.name.ifBlank { context.getString(R.string.settings_current) },
                                Modifier.padding(top = 4.dp),
                                fontSize = 12.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        IconButton(onClick = { vm.editAccount(account) }, enabled = !vm.busy) {
                            MailIcon(MailGlyph.Chevron, context.getString(R.string.settings_login), Modifier.size(18.dp))
                        }
                    }
                }
            }
            SectionCaption(context.getString(R.string.settings_ai))
            MailCard { MenuRow(context.getString(R.string.settings_ai_settings), context.getString(R.string.settings_ai_detail)) { vm.openAssistantSettings() } }
            SectionCaption(context.getString(R.string.settings_mail))
            MailCard {
                Box(Modifier.padding(horizontal = 16.dp)) {
                    SettingToggle(
                        context.getString(R.string.settings_notify),
                        if (notificationEnabled) context.getString(R.string.settings_notify_on) else context.getString(R.string.settings_notify_off),
                        background,
                        MailGlyph.Bell,
                    ) {
                        prefs.background = it
                        BackgroundSchedule.configure(context)
                        if (it) {
                            BackgroundSchedule.catchUp(context)
                            if (!notificationEnabled) showNotifications = true
                        }
                    }
                }
                SettingsDivider()
                MenuRow(
                    context.getString(R.string.settings_frequency),
                    context.getString(R.string.settings_frequency_detail),
                    if (interval == 60) context.getString(R.string.settings_hour) else context.getString(R.string.settings_minutes, interval),
                    icon = MailGlyph.Refresh,
                ) {
                    option = "interval"
                }
                SettingsDivider()
                MenuRow(
                    context.getString(R.string.settings_signature),
                    context.getString(R.string.settings_signature_detail),
                    if (reading.signature(vm.account?.id.orEmpty()).isBlank()) context.getString(R.string.settings_empty) else context.getString(R.string.settings_configured),
                    enabled = vm.account != null,
                    icon = MailGlyph.Pen,
                ) {
                    signature = reading.signature(vm.account?.id.orEmpty())
                    saveFailed = false
                    option = "signature"
                }
                SettingsDivider()
                MenuRow(context.getString(R.string.settings_body_size), context.getString(R.string.settings_body_size_detail), "${reading.bodySize}", icon = MailGlyph.Font) {
                    option = "font"
                }
                SettingsDivider()
                Box(Modifier.padding(horizontal = 16.dp)) {
                    SettingToggle(context.getString(R.string.settings_colors), context.getString(R.string.settings_colors_detail), originalColors) {
                        originalColors = it
                        reading.originalColors = it
                    }
                }
                SettingsDivider()
                MenuRow(context.getString(R.string.settings_background), context.getString(R.string.settings_background_detail), icon = MailGlyph.Bell) {
                    showNotifications = true
                }
            }
            SectionCaption(context.getString(R.string.settings_general))
            MailCard {
                MenuRow(
                    context.getString(R.string.settings_appearance),
                    count =
                        when (reading.theme) {
                            "dark" -> context.getString(R.string.settings_dark)
                            "light" -> context.getString(R.string.settings_light)
                            else -> context.getString(R.string.settings_auto)
                        },
                    icon = MailGlyph.Moon,
                ) {
                    option = "theme"
                }
                SettingsDivider()
                MenuRow(context.getString(R.string.settings_privacy), context.getString(R.string.settings_privacy_detail), icon = MailGlyph.Shield) { option = "privacy" }
                SettingsDivider()
                MenuRow(
                    context.getString(R.string.settings_cache),
                    context.getString(R.string.settings_cache_detail),
                    fileSize(cacheSize),
                    icon = MailGlyph.Trash,
                    enabled = !clearing && !saving,
                ) {
                    option = "cache"
                }
            }
            SectionCaption(context.getString(R.string.settings_about))
            MailCard {
                PocketBrand()
                MenuRow(context.getString(R.string.settings_version), context.getString(R.string.settings_version_detail), BuildConfig.VERSION_NAME, icon = MailGlyph.Info) {
                    showUpdates = !showUpdates
                }
                SettingsDivider()
                MenuRow(
                    context.getString(R.string.settings_updates),
                    if (state.failed) state.message
                    else if (state.ready) context.getString(R.string.settings_update_ready) else context.getString(R.string.settings_update_detail),
                    icon = MailGlyph.Download,
                ) {
                    showUpdates = !showUpdates
                }
            }
            Spacer(Modifier.height(12.dp))
            MailCard { PocketJourney() }
            Text(
                context.getString(R.string.settings_footer),
                Modifier.padding(vertical = 22.dp).align(Alignment.CenterHorizontally),
                fontSize = 11.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    if (showUpdates) AppUpdateSheet(updates, prefs, onDismiss = { showUpdates = false })
    if (showNotifications) {
        BackgroundSettingsSheet(vm.accounts, onDismiss = { showNotifications = false })
    }

    if (option.isNotBlank())
        AlertDialog(
            onDismissRequest = { if (!clearing && !saving) option = "" },
            title = {
                Text(
                    when (option) {
                        "interval" -> context.getString(R.string.settings_frequency)
                        "font" -> context.getString(R.string.settings_body_size)
                        "theme" -> context.getString(R.string.settings_appearance)
                        "signature" -> context.getString(R.string.settings_signature)
                        "cache" -> context.getString(R.string.settings_clear_question)
                        else -> context.getString(R.string.settings_privacy)
                    },
                    fontSize = 18.sp,
                )
            },
            text = {
                Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                    when (option) {
                        "interval" ->
                            listOf(15, 30, 60).forEach { value ->
                                PreferenceChoice(
                                    if (value == 60) context.getString(R.string.settings_hour) else context.getString(R.string.settings_minutes, value),
                                    interval == value,
                                ) {
                                    prefs.interval = value
                                    BackgroundSchedule.configure(context)
                                    option = ""
                                }
                            }
                        "font" ->
                            listOf(14, 16, 18, 20).forEach { value ->
                                PreferenceChoice(context.getString(R.string.settings_size_value, value), reading.bodySize == value) {
                                    reading.bodySize = value
                                    option = ""
                                }
                            }
                        "theme" ->
                            listOf("system" to context.getString(R.string.settings_auto), "light" to context.getString(R.string.settings_light), "dark" to context.getString(R.string.settings_dark)).forEach {
                                (value, label) ->
                                PreferenceChoice(label, reading.theme == value) {
                                    reading.theme = value
                                    option = ""
                                }
                            }
                        "signature" ->
                            TextField(
                                signature,
                                { signature = it.take(2000); saveFailed = false },
                                enabled = !saving,
                                isError = saveFailed,
                                supportingText = if (saveFailed) ({ Text(context.getString(R.string.settings_signature_failed)) }) else null,
                                placeholder = { Text(context.getString(R.string.settings_signature_hint)) },
                                minLines = 3,
                                maxLines = 6,
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier.fillMaxWidth().testTag("signature-editor"),
                            )
                        "cache" ->
                            Text(
                                context.getString(R.string.settings_cache_confirm, fileSize(cacheSize)),
                                fontSize = 14.sp,
                            )
                        else ->
                            Text(
                                context.getString(R.string.settings_privacy_info),
                                fontSize = 14.sp,
                            )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        when (option) {
                            "signature" -> {
                                val owner = vm.account
                                val next = signature.trim()
                                saving = true
                                scope.launch {
                                    val success = withContext(Dispatchers.IO) {
                                        owner != null && runCatching { reading.saveSignature(owner.id, next) }.getOrDefault(false)
                                    }
                                    saving = false
                                    if (vm.account == owner && option == "signature") {
                                        saveFailed = !success
                                        if (success) {
                                            option = ""
                                            vm.showMessage(context.getString(R.string.settings_signature_saved))
                                        }
                                    }
                                }
                            }
                            "cache" -> {
                                clearing = true
                                scope.launch {
                                    val success =
                                        withContext(Dispatchers.IO) {
                                            File(context.cacheDir, "mail-images")
                                                .listFiles()
                                                .orEmpty()
                                                .map { it.deleteRecursively() }.all { it }
                                        }
                                    clearing = false
                                    cacheRevision++
                                    option = ""
                                    vm.showMessage(
                                        if (success) context.getString(R.string.settings_cache_cleared) else context.getString(R.string.settings_cache_error),
                                        !success,
                                    )
                                }
                            }
                            else -> option = ""
                        }
                    },
                    enabled = !clearing && !saving,
                ) {
                    Text(
                        if (saving) context.getString(R.string.settings_saving)
                        else if (clearing) context.getString(R.string.settings_clearing)
                        else if (option == "signature") context.getString(R.string.settings_save)
                        else if (option == "cache") context.getString(R.string.settings_clear) else context.getString(R.string.settings_done)
                    )
                }
            },
            dismissButton = {
                if (option in listOf("signature", "cache"))
                    TextButton(onClick = { option = "" }, enabled = !clearing && !saving) { Text(context.getString(R.string.settings_cancel)) }
            },
        )
}

@Composable
private fun SettingToggle(
    title: String,
    detail: String,
    value: Boolean,
    icon: MailGlyph? = null,
    change: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .toggleable(value, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            MailIcon(icon)
            Spacer(Modifier.width(14.dp))
        }
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, fontSize = 15.sp)
            Text(detail, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = value, onCheckedChange = null)
    }
}

@Composable
private fun SettingsDivider() =
    HorizontalDivider(
        Modifier.padding(start = 54.dp, end = 16.dp),
        color = MaterialTheme.colorScheme.outlineVariant,
    )

@Composable
private fun PreferenceChoice(title: String, selected: Boolean, click: () -> Unit) {
    androidx.compose.material3.Surface(color = androidx.compose.ui.graphics.Color.Transparent) {
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 52.dp)
                .selectable(selected, role = Role.RadioButton, onClick = click),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, Modifier.weight(1f), fontSize = 15.sp)
            RadioButton(selected, onClick = null)
        }
    }
}
