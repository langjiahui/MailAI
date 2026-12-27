package com.mailai.mobile.ui

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Use the actual app window in split screen, freeform windows and on foldables. */
@Composable
internal fun mailContentWidth(): Dp {
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    val safe = WindowInsets.safeDrawing
    val contentWidth = LocalWindowInfo.current.containerSize.width -
        safe.getLeft(density, direction) - safe.getRight(density, direction)
    return with(density) { contentWidth.toDp() }
}

@Composable
internal fun compactMailWindow(): Boolean =
    LocalDensity.current.fontScale > 1.3f || mailContentWidth() < 360.dp

/** Use only when the current width cannot fit side-by-side labels at the selected text size. */
@Composable
internal fun narrowMailLabels(): Boolean = mailContentWidth() / LocalDensity.current.fontScale < 280.dp

/** Include the IME here. Keyboards and insets are handled separately by each surface. */
@Composable
internal fun mailWindowHeight(): Dp =
    with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
