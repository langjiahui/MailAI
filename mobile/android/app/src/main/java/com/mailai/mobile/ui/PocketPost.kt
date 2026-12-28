package com.mailai.mobile.ui

import android.animation.ValueAnimator
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.mailai.mobile.MailApplication
import com.mailai.mobile.PocketStage
import com.mailai.mobile.R
import kotlinx.coroutines.delay

@Composable
private fun pocket() = (LocalContext.current.applicationContext as MailApplication).pocket

@Composable
internal fun PocketVisits() {
    val context = LocalContext.current
    val post = pocket()
    LifecycleResumeEffect(context) {
        post.visit()
        val observer = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = post.visit()
        }
        val filter = IntentFilter(Intent.ACTION_DATE_CHANGED).apply {
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
            addAction(Intent.ACTION_TIME_CHANGED)
        }
        ContextCompat.registerReceiver(context, observer, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        onPauseOrDispose { context.unregisterReceiver(observer) }
    }
}

@Composable
private fun motionAllowed(): Boolean {
    val power = LocalContext.current.getSystemService(PowerManager::class.java)
    return ValueAnimator.areAnimatorsEnabled() && !power.isPowerSaveMode
}

@Composable
internal fun PocketBird(
    size: Dp,
    description: String? = null,
    preview: PocketStage? = null,
    assistant: Boolean = false,
    working: Boolean = false,
    happy: Boolean = false,
) {
    val post = pocket()
    val stage = preview ?: post.stage
    val arrival = remember { Animatable(1f) }
    var smile by remember { mutableStateOf(false) }
    val motion = assistant && motionAllowed()
    if (assistant) {
        val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
        LaunchedEffect(stage, lifecycle, motion) {
            if (lifecycle == Lifecycle.State.RESUMED && post.claimUpgrade() && motion) {
                try {
                    arrival.snapTo(0f)
                    delay(100)
                    arrival.animateTo(1f, spring(dampingRatio = .7f, stiffness = 280f))
                    smile = true
                    delay(260)
                } finally {
                    smile = false
                }
            } else {
                arrival.snapTo(1f)
            }
        }
    }
    val angle by animateFloatAsState(
        if (working && motion) -5f else 0f, tween(if (motion) 220 else 0),
        label = stringResource(R.string.mail_xiaoyou_status),
    )
    Box(Modifier.size(size).graphicsLayer { rotationZ = angle }) {
        @Composable fun layer(resource: Int, accessory: PocketStage? = null) {
            val modifier = if (accessory == stage && motion) Modifier.graphicsLayer {
                alpha = arrival.value.coerceIn(0f, 1f)
                translationY = (arrival.value - 1f) * this.size.height * .16f
            } else Modifier
            Image(painterResource(resource), if (resource == R.drawable.pocket_body) description else null,
                modifier.fillMaxSize())
        }
        layer(R.drawable.pocket_body)
        layer(if (smile || happy) R.drawable.pocket_smile else R.drawable.pocket_eyes)
        if (stage >= PocketStage.Scarf) layer(R.drawable.pocket_scarf, PocketStage.Scarf)
        layer(R.drawable.pocket_letter)
        if (stage >= PocketStage.Cap) layer(R.drawable.pocket_cap, PocketStage.Cap)
        if (stage >= PocketStage.Feather) layer(R.drawable.pocket_feather, PocketStage.Feather)
    }
}

@Composable
internal fun PocketBrand() {
    val dark = MaterialTheme.colorScheme.surface.luminance() < .5f
    Column(Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Image(painterResource(if (dark) R.drawable.pocket_logo_dark else R.drawable.pocket_logo), null, Modifier.size(72.dp))
        Text("MailAI", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        Text(stringResource(R.string.pocket_tagline), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun PocketJourney() {
    val post = pocket()
    if (post.days == 0) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    val state = stringResource(if (expanded) R.string.pocket_expanded else R.string.pocket_collapsed)
    val resize = if (motionAllowed()) Modifier.animateContentSize(tween(230)) else Modifier
    Column(resize.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().testTag("pocket-journey")
                .semantics { stateDescription = state }
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            PocketBird(72.dp)
            Column(Modifier.weight(1f)) {
                Text(if (post.days == 1) stringResource(R.string.pocket_first)
                    else pluralStringResource(R.plurals.pocket_days, post.days, post.days), fontWeight = FontWeight.SemiBold)
                Text(stringResource(post.stage.title), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            MailIcon(MailGlyph.Chevron, null, Modifier.size(18.dp).graphicsLayer { rotationZ = if (expanded) -90f else 90f })
        }
        if (expanded) {
            PocketStage.entries.forEach { step ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    PocketBird(54.dp, preview = step)
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(step.title), fontWeight = FontWeight.Medium)
                        Text(stringResource(R.string.pocket_day, step.day), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (post.days >= step.day) MailIcon(MailGlyph.Check, stringResource(R.string.pocket_unlocked))
                }
            }
            Text(stringResource(R.string.pocket_hint), Modifier.padding(16.dp),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
