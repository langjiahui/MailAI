package com.mailai.mobile.ui

import com.mailai.mobile.appText
import android.animation.ValueAnimator
import android.os.PowerManager
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mailai.mobile.R
import com.mailai.mobile.care.CareMode
import com.mailai.mobile.assistant.*
import kotlinx.coroutines.launch

@Composable
internal fun XiaoyouButton(vm: MailViewModel) {
    IconButton(
        onClick = { vm.openAssistant() },
        enabled = !vm.busy,
        modifier = Modifier.size(48.dp).testTag("xiaoyou-open"),
    ) {
        Image(painterResource(R.drawable.ic_xiaoyou), appText(R.string.mail_xiaoyou), Modifier.size(30.dp))
    }
}

@Composable
private fun XiaoyouFace(a: AssistantController) {
    val context = LocalContext.current
    val motion =
        ValueAnimator.areAnimatorsEnabled() &&
            !context.getSystemService(PowerManager::class.java).isPowerSaveMode
    // A finite tilt on a real task transition, never a repeating breathing or thinking loop.
    val angle by
        animateFloatAsState(
            if (motion && a.generating) -4f else 0f,
            tween(if (motion) 160 else 0),
            label = appText(R.string.mail_xiaoyou_status),
        )
    val art =
        when {
            a.failed -> R.drawable.ic_xiaoyou
            a.generating -> R.drawable.ic_xiaoyou_thinking
            a.complete -> R.drawable.ic_xiaoyou_happy
            else -> R.drawable.ic_xiaoyou
        }
    Image(painterResource(art), null, Modifier.size(38.dp).graphicsLayer { rotationZ = angle })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantSheet(vm: MailViewModel) {
    val a = vm.assistant
    if (!a.visible) return
    val source = a.source ?: return
    val focus = LocalFocusManager.current
    val sheet = rememberModalBottomSheetState()
    val panelScope = rememberCoroutineScope()
    var closing by remember { mutableStateOf(false) }
    fun leave(action: () -> Unit) {
        if (closing) return
        closing = true
        a.stop()
        panelScope.launch {
            try {
                sheet.hide()
                if (!sheet.isVisible) action()
            } finally {
                closing = false
            }
        }
    }
    var addInstruction by rememberSaveable(source.sourceId) { mutableStateOf(false) }
    val choose = !a.generating && a.text.isBlank()
    fun start(task: AssistantTask) {
        focus.clearFocus()
        a.start(task)
    }
    MailBottomSheet(
        title = appText(R.string.mail_xiaoyou),
        onDismiss = { a.close() },
        sheetState = sheet,
        closeLabel = appText(R.string.mail_close),
        closeEnabled = !a.loading && !a.applying && !closing,
        onClose = { leave { a.close() } },
        leading = { XiaoyouFace(a) },
    ) {
        Column(Modifier.fillMaxWidth().testTag("xiaoyou-sheet")) {
            Column(
                Modifier.weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp)
                    .padding(top = 6.dp, bottom = 18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                run {
                    if (source.sourceId.isNotBlank()) {
                        Text(
                            source.title.ifBlank { appText(R.string.mail_untitled) },
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            "${if (source.draft != null) { if (source.start != 0 || source.end != source.text.length) appText(R.string.mail_selected_text) else appText(R.string.mail_current_draft) } else appText(R.string.mail_this_message)} · ${source.accountLabel}",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (source.draft == null && !a.busy && vm.account != null && choose)
                        CareActions(vm, source.sourceId.isNotBlank())
                    if (a.loading)
                        Text(appText(R.string.mail_loading_xiaoyou_settings_from_this_device), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else if (!a.configured) {
                        Text(appText(R.string.mail_make_sense_of_a_message_and), fontSize = 17.sp, fontWeight = FontWeight.Medium)
                        Text(
                            appText(R.string.mail_connect_a_model_service_to_start),
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Button(
                            onClick = { leave { vm.openAssistantSettings() } },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                        ) {
                            Text(appText(R.string.mail_go_to_settings))
                        }
                    } else if (source.sourceId.isNotBlank() && choose) {
                        if (source.draft != null) {
                            AssistantAction(
                                appText(R.string.mail_polish_text),
                                appText(R.string.mail_smooth_the_wording_while_keeping_your),
                                source.selectedText.isNotBlank() && !a.busy,
                            ) {
                                start(AssistantTask.POLISH)
                            }
                        } else {
                            AssistantAction(
                                appText(R.string.mail_summarize),
                                appText(R.string.mail_summarize_the_key_points_and_next),
                                source.text.isNotBlank() && !a.busy,
                            ) {
                                start(AssistantTask.SUMMARY)
                            }
                            AssistantAction(
                                appText(R.string.mail_draft_reply),
                                appText(R.string.mail_preview_a_draft_before_deciding_what),
                                source.text.isNotBlank() && !a.busy,
                            ) {
                                start(AssistantTask.REPLY)
                            }
                        }
                        if (source.text.isBlank()) Text(appText(R.string.mail_please_wait_for_the_full_message), fontSize = 14.sp)
                        else if (!addInstruction && a.instruction.isBlank())
                            TextButton(onClick = { addInstruction = true }) { Text(appText(R.string.mail_additional_instructions)) }
                        else
                            TextField(
                                value = a.instruction,
                                onValueChange = a::changeInstruction,
                                placeholder = { Text(appText(R.string.mail_for_example_keep_it_brief_and)) },
                                minLines = 1,
                                maxLines = 3,
                                modifier = Modifier.fillMaxWidth().testTag("xiaoyou-instruction"),
                                enabled = !a.busy,
                                shape = RoundedCornerShape(16.dp),
                                colors = assistantFieldColors(),
                            )
                        Text(
                            appText(R.string.mail_uses_only_this_text_excludes_attachments),
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else if (source.sourceId.isBlank()) {
                        Text(appText(R.string.mail_start_with_a_message), fontSize = 17.sp, fontWeight = FontWeight.Medium)
                        Text(
                            appText(R.string.mail_open_a_message_to_summarize_or),
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        TextButton(
                            onClick = {
                                a.close()
                                vm.go("search")
                            }
                        ) {
                            Text(appText(R.string.mail_find_mail))
                        }
                    }
                    if (a.text.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(
                            when (a.task) {
                                AssistantTask.SUMMARY -> appText(R.string.mail_key_points)
                                AssistantTask.REPLY -> appText(R.string.mail_reply_preview)
                                else -> appText(R.string.mail_edit_preview)
                            },
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        SelectionContainer {
                            Text(
                                a.text,
                                fontSize = 16.sp,
                                lineHeight = 27.sp,
                                modifier = Modifier.testTag("xiaoyou-result"),
                            )
                        }
                    }
                    if (a.complete && !a.busy && source.draft == null && a.task == AssistantTask.SUMMARY)
                        CareActions(vm, true)
                    if (a.message.isNotBlank())
                        Text(
                            a.message,
                            color =
                                if (a.failed) MaterialTheme.colorScheme.error
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 13.sp,
                            modifier = Modifier.testTag("xiaoyou-status"),
                        )
                    if (a.applying) Text(appText(R.string.mail_saving_draft))
                }
            }
            Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 12.dp)) {
                if (a.generating)
                    OutlinedButton(
                        onClick = a::stop,
                        enabled = !a.stopping,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        shape = RoundedCornerShape(16.dp),
                    ) {
                        Text(if (a.stopping) appText(R.string.mail_stopping) else appText(R.string.mail_stop))
                    }
                if (!a.complete && !a.busy && a.task != null)
                    TextButton(
                        onClick = { a.start(requireNotNull(a.task), true) },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(if (a.failed) appText(R.string.mail_retry) else appText(R.string.mail_regenerate))
                    }
                if (a.complete && !a.busy) {
                    Button(
                        onClick = {
                            if (a.task == AssistantTask.SUMMARY) start(AssistantTask.REPLY)
                            else vm.adoptAssistant()
                        },
                        enabled = !vm.busy && !a.failed,
                        shape = RoundedCornerShape(16.dp),
                        modifier = Modifier.fillMaxWidth().testTag("xiaoyou-adopt"),
                    ) {
                        Text(
                            when (a.task) {
                                AssistantTask.SUMMARY -> appText(R.string.mail_draft_reply)
                                AssistantTask.REPLY -> appText(R.string.mail_use_reply)
                                else -> appText(R.string.mail_use_edit)
                            }
                        )
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                        TextButton(onClick = { a.start(requireNotNull(a.task), true) }) {
                            Text(appText(R.string.mail_regenerate))
                        }
                        TextButton(
                            onClick = {
                                a.editRequest()
                                addInstruction = true
                            }
                        ) {
                            Text(appText(R.string.mail_edit_instructions))
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AssistantSettingsScreen(vm: MailViewModel) {
    val a = vm.assistant
    Column(Modifier.fillMaxSize()) {
        PageHeader(appText(R.string.mail_xiaoyou_models), vm::closeAssistantSettings)
        Column(
            Modifier.weight(1f)
                .verticalScroll(rememberScrollState())
                .imePadding()
                .padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            AssistantSettingsForm(a)
            Spacer(Modifier.height(20.dp))
        }
    }
}

@Composable
private fun AssistantAction(title: String, detail: String, enabled: Boolean, click: () -> Unit) {
    Surface(
        onClick = click,
        enabled = enabled,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 15.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    detail,
                    Modifier.padding(top = 4.dp),
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            MailIcon(
                MailGlyph.Chevron,
                modifier = Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun assistantFieldColors() =
    TextFieldDefaults.colors(
        focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
        unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
        disabledIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
    )

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AssistantChoice(
    label: String,
    value: String,
    options: List<Pair<String, String>>,
    tag: String,
    enabled: Boolean,
    choose: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded, { if (enabled) expanded = !expanded }) {
        TextField(
            value,
            {},
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded) },
            modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable, enabled).testTag(tag),
            enabled = enabled,
            shape = RoundedCornerShape(14.dp),
            colors = assistantFieldColors(),
        )
        ExposedDropdownMenu(
            expanded && enabled,
            { expanded = false },
            modifier = Modifier.heightIn(max = 300.dp),
        ) {
            options.forEach { (id, title) ->
                DropdownMenuItem(
                    text = { Text(title) },
                    onClick = {
                        expanded = false
                        choose(id)
                    },
                    modifier = Modifier.testTag("$tag-$id"),
                )
            }
        }
    }
}

@Composable
private fun AssistantSettingsForm(a: AssistantController) {
    val initialProvider =
        AssistantProviders.get(
            a.provider.ifBlank {
                AssistantProviders.detect(a.endpoint)?.id
                    ?: if (a.endpoint.isBlank()) "deepseek" else "other"
            }
        )
    var providerId by
        remember(a.endpoint, a.model, a.provider) { mutableStateOf(initialProvider.id) }
    val provider = AssistantProviders.get(providerId)
    var endpoint by
        remember(a.endpoint) { mutableStateOf(a.endpoint.ifBlank { initialProvider.endpoint }) }
    var model by
        remember(a.model, a.endpoint) {
            mutableStateOf(a.model.ifBlank { initialProvider.models.firstOrNull()?.id.orEmpty() })
        }
    // Secrets deliberately never use rememberSaveable / saved instance state.
    var key by remember { mutableStateOf("") }
    var privateNetwork by remember(a.privateNetwork) { mutableStateOf(a.privateNetwork) }
    var consent by remember(providerId, endpoint) { mutableStateOf(false) }
    var advanced by
        remember(providerId, a.endpoint) {
            mutableStateOf(
                providerId == initialProvider.id &&
                    a.endpoint.isNotBlank() &&
                    a.endpoint != provider.endpoint
            )
        }
    var manualModel by
        remember(providerId, a.model) { mutableStateOf(provider.models.none { it.id == model }) }
    var removing by remember { mutableStateOf(false) }
    var testedForm by remember { mutableStateOf("") }
    val form = fingerprint("$providerId\n$endpoint\n$model\n$key\n$privateNetwork")
    val testStatus = remember { BringIntoViewRequester() }
    LaunchedEffect(a.verificationMessage, testedForm == form) {
        if (testedForm == form && a.verificationMessage.isNotBlank()) {
            withFrameNanos {}
            testStatus.bringIntoView()
        }
    }
    LaunchedEffect(a.loading) { if (!a.loading && !a.failed) key = "" }
    Text(appText(R.string.mail_connect_a_model), fontSize = 17.sp, fontWeight = FontWeight.Medium)
    Text(
        appText(R.string.mail_choose_a_provider_and_enter_your),
        fontSize = 13.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    AssistantChoice(
        appText(R.string.mail_provider),
        provider.name,
        AssistantProviders.all.map { it.id to it.name },
        "xiaoyou-provider",
        !a.busy,
    ) { id ->
        if (id != providerId) {
            a.settingsEdited()
            providerId = id
            val next = AssistantProviders.get(id)
            endpoint = next.endpoint
            model = next.models.firstOrNull()?.id.orEmpty()
            privateNetwork = false
            key = ""
            testedForm = ""
        }
    }
    if (provider.models.isNotEmpty()) {
        AssistantChoice(
            appText(R.string.mail_model),
            if (manualModel) appText(R.string.mail_enter_model_manually)
            else provider.models.firstOrNull { it.id == model }?.name.orEmpty(),
            provider.models.map { it.id to it.name } + ("manual" to appText(R.string.mail_enter_model_manually)),
            "xiaoyou-model-choice",
            !a.busy,
        ) { id ->
            a.settingsEdited()
            manualModel = id == "manual"
            if (!manualModel) model = id
        }
    }
    if (provider.models.isEmpty() || manualModel)
        TextField(
            model,
            {
                a.settingsEdited()
                model = it.take(128)
            },
            label = { Text(appText(R.string.mail_model_name)) },
            placeholder = { Text(appText(R.string.mail_for_example_qwen2_5_72b_or)) },
            modifier = Modifier.fillMaxWidth().testTag("xiaoyou-model"),
            singleLine = true,
            enabled = !a.busy,
            shape = RoundedCornerShape(14.dp),
            colors = assistantFieldColors(),
        )
    TextField(
        key,
        {
            a.settingsEdited()
            key = it.take(8192)
        },
        label = {
            Text(
                if (a.configured && endpoint.trimEnd('/') == a.endpoint.trimEnd('/'))
                    appText(R.string.mail_api_key_leave_blank_to_keep)
                else "API Key"
            )
        },
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        singleLine = true,
        modifier = Modifier.fillMaxWidth().testTag("xiaoyou-key"),
        enabled = !a.busy,
        shape = RoundedCornerShape(14.dp),
        colors = assistantFieldColors(),
    )
    if (providerId == "kimi_code")
        Text(
            appText(R.string.mail_use_a_kimi_code_subscription_key),
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    if (provider.preset)
        TextButton(onClick = { advanced = !advanced }, enabled = !a.busy) {
            Text(if (advanced) appText(R.string.mail_hide_advanced_settings) else appText(R.string.mail_advanced_settings))
        }
    if (!provider.preset || advanced) {
        TextField(
            endpoint,
            {
                a.settingsEdited()
                endpoint = it.take(2048)
            },
            label = { Text(appText(R.string.mail_api_endpoint)) },
            placeholder = { Text("https://api.example.com/v1") },
            supportingText = { Text(appText(R.string.mail_enter_the_base_url_or_full)) },
            modifier = Modifier.fillMaxWidth().testTag("xiaoyou-endpoint"),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            enabled = !a.busy,
            shape = RoundedCornerShape(14.dp),
            colors = assistantFieldColors(),
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(
                privateNetwork,
                {
                    a.settingsEdited()
                    privateNetwork = it
                },
                enabled = !a.busy,
                modifier = Modifier.testTag("xiaoyou-private-network"),
            )
            Text(appText(R.string.mail_this_is_my_enterprise_intranet_model), fontSize = 14.sp, modifier = Modifier.weight(1f))
        }
        if (privateNetwork)
            Text(
                appText(R.string.mail_use_your_company_wi_fi_or),
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(
            consent,
            {
                a.settingsEdited()
                consent = it
            },
            enabled = !a.busy,
            modifier = Modifier.testTag("xiaoyou-consent"),
        )
        Text(appText(R.string.mail_allow_sending_the_text_required_for), fontSize = 14.sp, modifier = Modifier.weight(1f))
    }
    if (a.message.isNotBlank())
        Text(
            a.message,
            fontSize = 13.sp,
            color =
                if (a.failed) MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    if (testedForm == form && a.verificationMessage.isNotBlank())
        Text(
            a.verificationMessage,
            fontSize = 13.sp,
            color =
                if (a.verificationFailed) MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.primary,
            modifier = Modifier.bringIntoViewRequester(testStatus).testTag("xiaoyou-test-status"),
        )
    OutlinedButton(
        onClick = {
            testedForm = form
            a.testSettings(endpoint, model, key, privateNetwork, consent, providerId)
        },
        enabled = !a.busy,
        modifier = Modifier.fillMaxWidth().testTag("xiaoyou-test-settings"),
        shape = RoundedCornerShape(16.dp),
    ) {
        Text(if (a.testing) appText(R.string.mail_testing) else appText(R.string.mail_test_connection))
    }
    if (a.testing)
        TextButton(
            onClick = a::stop,
            modifier = Modifier.fillMaxWidth().testTag("xiaoyou-cancel-test"),
        ) {
            Text(appText(R.string.mail_cancel_test))
        }
    Text(
        appText(R.string.mail_the_test_sends_one_short_prompt),
        fontSize = 12.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Button(
        onClick = { a.saveSettings(endpoint, model, key, privateNetwork, consent, providerId) },
        enabled = !a.busy,
        modifier = Modifier.fillMaxWidth().testTag("xiaoyou-save-settings"),
        shape = RoundedCornerShape(16.dp),
    ) {
        Text(if (a.loading) appText(R.string.mail_saving) else appText(R.string.mail_save_settings))
    }
    if (a.configured)
        TextButton(
            onClick = { removing = true },
            enabled = !a.busy,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(appText(R.string.mail_remove_settings_and_suggestions), color = MaterialTheme.colorScheme.error)
        }
    if (removing)
        AlertDialog(
            onDismissRequest = { removing = false },
            title = { Text(appText(R.string.mail_remove_xiaoyou_data_from_this_device)) },
            text = { Text(appText(R.string.mail_this_removes_model_settings_and_suggestions)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        removing = false
                        a.clearSettings()
                    }
                ) {
                    Text(appText(R.string.mail_remove))
                }
            },
            dismissButton = { TextButton(onClick = { removing = false }) { Text(appText(R.string.mail_cancel)) } },
        )
}
