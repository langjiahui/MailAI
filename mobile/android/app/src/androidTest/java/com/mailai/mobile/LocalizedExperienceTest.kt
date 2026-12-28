package com.mailai.mobile

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.mailai.mobile.background.AppPreferences
import com.mailai.mobile.data.*
import com.mailai.mobile.ui.MailViewModel
import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Run on both English and Chinese devices. Only app-owned text is checked, using an ASCII fixture. */
@RunWith(AndroidJUnit4::class)
class LocalizedExperienceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val english get() = context.resources.configuration.locales[0].language == "en"
    private val account = Account(
        id = "eccab605-e9a7-4643-9069-d04df903663a", email = "local@example.test",
        imap = Server("127.0.0.1"), smtp = Server("127.0.0.1", 465),
    )
    private val original = MailItem(
        "INBOX:18:1", "INBOX", 18, 1, "Ari <ari@example.test>", "ari@example.test",
        account.email, "Delivery schedule", System.currentTimeMillis(), false,
        "Please confirm delivery on Friday.", messageId = "<delivery@example.test>",
    )

    private fun inspect(screen: String, anchor: SemanticsMatcher) {
        compose.waitUntil(15_000) { compose.onAllNodes(anchor).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val nodes = compose.onAllNodes(SemanticsMatcher("all nodes") { true }, useUnmergedTree = true)
            .fetchSemanticsNodes()
        val labels = nodes.flatMap { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
        }
        assertTrue("No app labels on $screen", labels.isNotEmpty())
        if (english) {
            val leftovers = labels.filter { label ->
                label.codePoints().anyMatch { Character.UnicodeScript.of(it) == Character.UnicodeScript.HAN }
            }
            assertTrue("$screen still contains Chinese: $leftovers", leftovers.isEmpty())
        }
        val dir = File(context.getExternalFilesDir(null), "language-checks").apply { mkdirs() }
        // Compose can report the destination tree before Android has committed its frame.
        val device = UiDevice.getInstance(instrumentation)
        device.waitForIdle(600)
        assertTrue(device.takeScreenshot(File(dir, "$screen.png")))
    }

    @Test fun mailboxReaderComposerAndSettingsFollowTheDeviceLanguage() {
        val prefs = AppPreferences(context)
        val prompted = prefs.notificationPrompted
        try {
            prefs.notificationPrompted = true
            AccountStore(context).put(account, "synthetic-test-secret")
            MailStore(context, account.id).use { it.put(original) }
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                lateinit var vm: MailViewModel
                scenario.onActivity { vm = ViewModelProvider(it)[MailViewModel::class.java] }
                compose.waitUntil(20_000) { vm.ready && !vm.busy }
                if (vm.account != account) scenario.onActivity { vm.choose(account) }
                compose.waitUntil(20_000) { vm.account == account && !vm.busy }
                scenario.onActivity { vm.dismissStatus(); vm.go("inbox") }
                inspect("inbox", hasTestTag("mail-search"))
                compose.onNodeWithTag("xiaoyou-open")
                    .assertContentDescriptionEquals(if (english) "Xiaoyou" else "小邮")
                scenario.onActivity { vm.go("settings") }
                inspect("settings", hasTestTag("preferences-list"))
                val journey = compose.onNodeWithTag("pocket-journey")
                journey.performScrollTo().assertIsDisplayed()
                inspect("about", hasTestTag("pocket-journey"))
                journey.performClick()
                // At day 90 the collapsed header and the last row share a stage name.
                val finalStage = hasText(if (english) "Golden Feather" else "金羽邮差") and
                    !hasTestTag("pocket-journey")
                compose.onNode(finalStage).performScrollTo().assertIsDisplayed()
                inspect("journey", finalStage)
                journey.performScrollTo().performClick()
                compose.onNode(finalStage).assertDoesNotExist()
                scenario.onActivity { vm.openAssistantSettings() }
                inspect("models", hasTestTag("xiaoyou-key"))
                scenario.onActivity { vm.go("boxes") }
                val addLabel = if (english) "Add account" else "添加邮箱"
                val addAccount = hasText(addLabel) or hasContentDescription(addLabel)
                inspect("folders", addAccount)
                compose.onNode(addAccount).assertIsDisplayed()
                scenario.onActivity { vm.go("contacts") }
                inspect("contacts", hasTestTag("contacts-list"))
                scenario.onActivity { vm.read(original) }
                inspect("reader", hasText(if (english) "Reply all" else "回复全部"))
                scenario.onActivity { vm.compose(reply = true) }
                inspect("composer", hasTestTag("compose-send"))
                compose.onNodeWithTag("compose-send").assertTextEquals(if (english) "Send" else "发送")
                assertTrue(vm.draft?.to.orEmpty().contains(original.replyTo))
            }
        } finally {
            prefs.notificationPrompted = prompted
            AccountStore(context).remove(account.id)
        }
    }
}
