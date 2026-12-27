package com.mailai.mobile.ui

import com.mailai.mobile.R
import com.mailai.mobile.appText
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** Overlay feedback never participates in page measurement or changes its scroll position. */
@Composable
internal fun OperationBubble(vm: MailViewModel, modifier: Modifier = Modifier) {
    var visible by remember { mutableStateOf(false) }
    var offline by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf(false) }
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(vm.status, vm.busy, vm.error) {
        visible = vm.status.isNotBlank()
        if (!vm.busy && visible) {
            delay(
                accessibility?.calculateRecommendedTimeoutMillis(
                    4000,
                    containsText = true,
                    containsControls = vm.canRetry,
                ) ?: 4000
            )
            visible = false
            if (!vm.error && !vm.operationCanceled) vm.dismissStatus()
        }
    }
    LaunchedEffect(vm.online, vm.ready) {
        offline = vm.ready && !vm.online
        if (offline) {
            delay(4000)
            offline = false
        }
    }
    val inlineSearch =
        vm.page == "search" &&
            vm.matchingServerSearch() &&
            (vm.serverSearchLoading ||
                vm.status == vm.serverSearchFailure ||
                vm.status == appText(R.string.mail_server_search_complete) ||
                (vm.operationCanceled && vm.serverSearchFailure == appText(R.string.mail_server_search_canceled)))
    AnimatedVisibility(
        visible = (visible || offline) && !inlineSearch,
        modifier = modifier.widthIn(max = 560.dp),
        enter = fadeIn(tween(140)) + slideInVertically(tween(180)) { it / 4 },
        exit = fadeOut(tween(140)),
    ) {
        Box(
            Modifier.shadow(6.dp, RoundedCornerShape(20.dp))
                .clip(RoundedCornerShape(20.dp))
                .background(MaterialTheme.colorScheme.inverseSurface)
        ) {
            Row(
                Modifier.padding(start = 16.dp, end = 8.dp)
                    .heightIn(min = 48.dp)
                    .testTag("operation-bubble"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    Modifier.weight(1f, fill = false)
                        .then(
                            if (visible && (vm.error || vm.busy))
                                Modifier.clickable { details = true }
                            else Modifier
                        )
                        .padding(vertical = 12.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite }
                ) {
                    Text(
                        if (visible) vm.status else appText(R.string.mail_offline_cached_mail_and_drafts_are),
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.inverseOnSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (visible && vm.operationHint.isNotBlank())
                        Text(
                            vm.operationHint,
                            fontSize = 12.sp,
                            maxLines = 2,
                            color = MaterialTheme.colorScheme.inverseOnSurface,
                        )
                }
                if (visible && vm.busy && vm.cancellable)
                    TextButton(onClick = vm::cancel) {
                        Text(if (vm.sendCountdown > 0) androidx.compose.ui.res.stringResource(com.mailai.mobile.R.string.care_revoke) else appText(R.string.mail_cancel), color = MaterialTheme.colorScheme.inversePrimary)
                    }
                else if (
                    visible && !vm.busy && vm.canRetry && (vm.error || vm.operationCanceled)
                )
                    TextButton(onClick = vm::retry) {
                        Text(appText(R.string.mail_retry), color = MaterialTheme.colorScheme.inversePrimary)
                    }
            }
        }
    }
    if (details)
        AlertDialog(
            onDismissRequest = { details = false },
            title = { Text(if (vm.error) appText(R.string.mail_could_not_finish) else appText(R.string.mail_status)) },
            text = { Text(vm.status.ifBlank { appText(R.string.mail_offline_cached_mail_and_drafts_are_label) }) },
            confirmButton = { TextButton(onClick = { details = false }) { Text(appText(R.string.mail_ok)) } },
        )
}
