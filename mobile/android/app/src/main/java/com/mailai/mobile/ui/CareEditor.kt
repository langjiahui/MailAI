package com.mailai.mobile.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.text.format.DateFormat
import android.util.Patterns
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.mailai.mobile.R
import com.mailai.mobile.care.*
import com.mailai.mobile.data.MailItem
import java.util.Calendar

@Composable
private fun CareDate(label: Int, at: Long, change: (Long) -> Unit) {
    val context = LocalContext.current
    var calendar by remember { mutableStateOf(false) }
    var clock by remember { mutableStateOf<Calendar?>(null) }
    OutlinedButton(onClick = { calendar = true }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(label) + " · " + careTime(at))
    }
    if (calendar) DisposableEffect(context) {
        val day = Calendar.getInstance().apply { timeInMillis = at }
        val dialog = DatePickerDialog(context, { _, y, m, d ->
            day.set(y, m, d)
            clock = day
        }, day[Calendar.YEAR], day[Calendar.MONTH], day[Calendar.DAY_OF_MONTH])
        dialog.setOnDismissListener { calendar = false }
        dialog.show()
        onDispose { dialog.dismiss() }
    }
    clock?.let { day ->
        DisposableEffect(day, context) {
            val dialog = TimePickerDialog(context, { _, h, m ->
                day.set(Calendar.HOUR_OF_DAY, h)
                day.set(Calendar.MINUTE, m)
                day.set(Calendar.SECOND, 0)
                day.set(Calendar.MILLISECOND, 0)
                change(day.timeInMillis)
            }, day[Calendar.HOUR_OF_DAY], day[Calendar.MINUTE], DateFormat.is24HourFormat(context))
            dialog.setOnDismissListener { clock = null }
            dialog.show()
            onDispose { dialog.dismiss() }
        }
    }
}

private fun String.parts() = split(',', '，', ';', '；', '、', '\n').map { it.trim() }.filter { it.isNotEmpty() }
    .distinctBy { it.lowercase() }

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CareEditor(
    desk: CareDesk,
    mail: MailItem?,
    task: CareTask?,
    kind: CareKind,
    close: () -> Unit,
    finished: () -> Unit,
) {
    val a = desk.owner ?: return
    val collecting = kind == CareKind.COLLECTION
    val now = remember { System.currentTimeMillis() }
    val suggested = remember(mail, task) {
        task?.dueAt ?: mail?.let { MailCare.dueTime(it.subject + "\n" + MailCare.ownPart(it.body.orEmpty().take(3000)), it.date) }
    }
    val initial = remember { mail?.let { MailCare.subject(it).take(150) }.orEmpty() }
    var title by remember { mutableStateOf(task?.title ?: initial) }
    var topic by remember { mutableStateOf(task?.topic ?: initial) }
    var people by remember { mutableStateOf(task?.people?.joinToString().orEmpty()) }
    var materials by remember { mutableStateOf(task?.materials?.joinToString().orEmpty()) }
    var due by remember { mutableLongStateOf(suggested?.takeIf { it > now } ?: (now + 3_600_000L)) }
    var chosen by remember { mutableStateOf(suggested != null && suggested > now) }
    var deadline by remember { mutableLongStateOf(task?.deadline ?: maxOf(due, now + 86_400_000L)) }
    var invalid by remember { mutableIntStateOf(0) }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 22.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CareDetail(stringResource(R.string.care_on_device, a.email))
        if (mail != null) CareDetail(stringResource(R.string.care_from, mail.sender) + " · " + careTime(mail.date), 2)
        OutlinedTextField(title, { title = it.take(150) }, singleLine = true,
            label = { Text(stringResource(R.string.care_title)) }, modifier = Modifier.fillMaxWidth().testTag("care-title"))
        if (collecting) {
            CareDetail(stringResource(R.string.care_collect_help))
            OutlinedTextField(topic, { topic = it.take(150) }, singleLine = true, label = { Text(stringResource(R.string.care_track)) },
                modifier = Modifier.fillMaxWidth().testTag("care-topic"))
            OutlinedTextField(people, { people = it.take(6000) }, label = { Text(stringResource(R.string.care_people)) },
                modifier = Modifier.fillMaxWidth().testTag("care-people"), maxLines = 5)
            OutlinedTextField(materials, { materials = it.take(600) }, label = { Text(stringResource(R.string.care_material)) },
                modifier = Modifier.fillMaxWidth().testTag("care-materials"), maxLines = 5)
            CareDate(R.string.care_deadline, deadline) { deadline = it }
        }
        if (!chosen) {
            CareDetail(stringResource(R.string.care_choose_time))
            CareLink(R.string.care_later, tag = "care-hour") {
                due = System.currentTimeMillis() + 3_600_000L
                chosen = true
                invalid = 0
            }
        }
        CareDate(R.string.care_trigger, due) { due = it; chosen = true; invalid = 0 }
        CareDetail(stringResource(if (CareStore.allowed(LocalContext.current)) R.string.care_local else R.string.care_no_notify))
        if (invalid != 0) Text(stringResource(invalid), color = MaterialTheme.colorScheme.error)
        if (task != null && desk.feedback.isNotBlank()) CareDetail(desk.feedback)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
                onClick = {
                    val addresses = people.parts()
                    val files = materials.parts()
                    invalid = when {
                        title.isBlank() -> R.string.care_title_empty
                        !chosen -> R.string.care_choose_time
                        due <= System.currentTimeMillis() -> R.string.care_now
                        collecting && (topic.isBlank() || deadline <= 0 || files.size !in 1..30 || addresses.size !in 1..100 ||
                            addresses.any { !Patterns.EMAIL_ADDRESS.matcher(it).matches() || it.equals(a.email, true) }) -> R.string.care_invalid
                        else -> 0
                    }
                    if (invalid == 0) {
                        val base = task ?: requireNotNull(mail).let {
                            CareTask(it.key, it.folder, title, kind = kind, since = it.date, messageId = it.messageId)
                        }
                        val edited = base.copy(title = title.trim(), dueAt = due, done = false)
                        val target = if (collecting) edited.copy(
                            topic = topic.trim(), deadline = deadline, people = addresses, materials = files,
                        ) else edited
                        desk.change(task, target, finished)
                    }
                },
                enabled = !desk.working,
                modifier = Modifier.heightIn(min = 48.dp).testTag("care-save"),
            ) { Text(stringResource(R.string.care_save)) }
            CareLink(R.string.care_cancel, enabled = !desk.working, action = close)
        }
    }
}
