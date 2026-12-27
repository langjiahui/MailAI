package com.mailai.mobile

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.mailai.mobile.assistant.AssistantConfig
import com.mailai.mobile.assistant.AssistantSettings
import com.mailai.mobile.background.AppPreferences
import com.mailai.mobile.care.*
import com.mailai.mobile.data.*
import com.mailai.mobile.ui.MailViewModel
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Entirely synthetic. No submission to SMTP, calendar, sharing service, or model endpoint. */
@RunWith(AndroidJUnit4::class)
class CareExperienceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val a = Account(
        id = "ce3c2341-ef1e-4833-bf58-7eddb5f9cb33", email = "work@example.test",
        imap = Server("127.0.0.1"), smtp = Server("127.0.0.1", 465),
    )
    private val notificationPrompted by lazy { AppPreferences(context).notificationPrompted }
    private val now = System.currentTimeMillis()
    private val day = LocalDate.now()
    private val prior = day.minusDays(day.dayOfWeek.value + 1L).atTime(11, 30)
        .atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    private val request = MailItem(
        "INBOX:21:1", "INBOX", 21, 1, "林晓雨 <lin@example.test>", "lin@example.test", a.email,
        "采购合同 · 交货时间调整", now, false,
        "供应商想把交货日期从 17 日调整到 18 日。请和仓库确认后，在今天 16:00 前答复。",
        messageId = "<delivery@example.test>",
    )
    private val earlier = request.copy(
        key = "INBOX:21:2", uid = 2, date = prior, subject = "采购合同已确认",
        body = "合同双方已确认 17 日交货，货物直送上海仓库。", messageId = "<contract@example.test>",
        attachments = listOf(Attachment("1", "采购合同.pdf", "application/pdf", 185000)),
    )
    private val review = request.copy(
        key = "INBOX:21:3", uid = 3, date = now - 420000, subject = "仓库调度评审会",
        sender = "陈予 <chen@example.test>", replyTo = "chen@example.test", unread = true,
        body = "明天 14:00 开会，议题是本周出货和库存。", messageId = "<meeting@example.test>",
    )
    private val summary = request.copy(
        key = "INBOX:21:4", uid = 4, date = now - 2400000, subject = "财务周报 · 成本明细",
        sender = "周航 <zhou@example.test>", replyTo = "zhou@example.test", unread = true,
        body = "本周成本明细已经过复核，供项目组参考。", messageId = "<report@example.test>",
    )

    private fun launch(configured: Boolean = false): Pair<ActivityScenario<MainActivity>, MailViewModel> {
        ReadingPreferences(context).data.edit().clear().commit()
        if (configured) AssistantSettings(context).save(
            AssistantConfig("https://model.example.test/v1/chat/completions", "fixture-model", "simulated-key")
        ) else AssistantSettings(context).clear()
        // Exercise the denied-permission path without allowing the first-run system dialog to cover Compose.
        if (!notificationPrompted) AppPreferences(context).notificationPrompted = true
        AccountStore(context).put(a, "synthetic-mail-secret")
        CareStore.removeAccount(context, a.id)
        MailStore(context, a.id).use {
            it.writableDatabase.delete("messages", null, null)
            it.writableDatabase.delete("drafts", null, null)
            listOf(request, earlier, review, summary).forEach(it::put)
        }
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        lateinit var vm: MailViewModel
        scenario.onActivity { vm = ViewModelProvider(it)[MailViewModel::class.java] }
        compose.waitUntil(20000) { vm.ready && !vm.busy }
        if (vm.account != a) scenario.onActivity { vm.choose(a) }
        compose.waitUntil(20000) { vm.account == a && !vm.busy && vm.care.day.count > 0 }
        scenario.onActivity { vm.dismissStatus() }
        return scenario to vm
    }

    @After fun removeFixtures() {
        CareStore.removeAccount(context, a.id)
        AccountStore(context).remove(a.id)
        AppPreferences(context).notificationPrompted = notificationPrompted
        AssistantSettings(context).clear()
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        device.waitForIdle(600)
        val dir = File(context.getExternalFilesDir(null), "care-checks").apply { mkdirs() }
        assertTrue(device.takeScreenshot(File(dir, "$name.png")))
    }

    private fun click(tag: String) {
        if (tag in setOf("care-source", "care-suggest", "care-done")) {
            compose.onNodeWithTag("care-board").performScrollToNode(hasTestTag(tag))
        }
        compose.waitUntil(15000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag(tag)[0].performScrollTo().performClick()
    }

    private fun confirmTime() {
        compose.waitForIdle()
        if (compose.onAllNodesWithTag("care-hour").fetchSemanticsNodes().isNotEmpty()) click("care-hour")
    }

    private fun waitPanel(vm: MailViewModel, mode: CareMode) {
        compose.waitUntil(15000) { vm.care.mode == mode && !vm.care.loading }
        compose.waitForIdle()
    }

    @Test fun offlineBoardShowsSourcesAndOnlyMutatesAfterConfirmation() {
        val (scenario, vm) = launch()
        scenario.use {
            capture("01-inbox")
            click("care-today")
            waitPanel(vm, CareMode.BOARD)
            capture("02-today")
            click("care-source")
            compose.onNodeWithTag("care-original-body").assertTextEquals(request.body!!)
            compose.onNodeWithText(context.getString(R.string.care_back)).performClick()
            click("care-suggest")
            assertTrue(CareStore(context, a.id).read().isEmpty())
            compose.onNodeWithTag("care-title").performTextReplacement("与仓库确认交货日期")
            compose.waitForIdle()
            confirmTime()
            click("care-save")
            compose.waitUntil(15000) { !vm.care.working && vm.care.day.active.size == 1 }
            assertEquals(request.key, CareStore(context, a.id).read().single().source)
            capture("03-reminder")
            click("care-done")
            compose.waitUntil(15000) { !vm.care.working && vm.care.day.active.isEmpty() }
            assertTrue(CareStore(context, a.id).read().single().done)
            assertTrue(MailStore(context, a.id).use { it.drafts().isEmpty() })
        }
    }

    @Test fun crossMailSelectionCanBeReviewedWithoutApprovingTransmission() {
        val (scenario, vm) = launch(true)
        scenario.use {
            scenario.onActivity { vm.read(request) }
            compose.onNodeWithTag("xiaoyou-open").performClick()
            click("care-verify")
            waitPanel(vm, CareMode.LOOKUP)
            val query = compose.onNodeWithTag("care-query")
            query.performScrollTo().performTextInput("上周林晓雨发来的带合同附件的邮件")
            query.performImeAction()
            val earlierKey = "pick-" + AccountMail(a, earlier).key
            click(earlierKey)
            compose.waitUntil(10000) { vm.care.selected.size == 2 }
            compose.onNodeWithTag("care-question").performScrollTo().performTextInput("交期最后定在哪天？")
            click("care-ask")
            compose.onNodeWithTag("care-approve").assertExists()
            capture("04-consent")
            compose.onNodeWithTag("care-decline").performClick()
            assertFalse(vm.care.working)
            assertNull(vm.care.answer)
            assertEquals(2, vm.care.selected.size)
            assertEquals("交期最后定在哪天？", vm.care.question)
            capture("05-sources")
            click(earlierKey)
            assertEquals(1, vm.care.selected.size)
            assertEquals(0, MailStore(context, a.id).use { it.drafts().size })
        }
    }

    @Test fun collectionPersistsForOneAccountAndCanBeViewedOffline() {
        val (scenario, vm) = launch()
        scenario.use {
            scenario.onActivity { vm.read(request) }
            compose.onNodeWithTag("xiaoyou-open").performClick()
            click("care-track")
            waitPanel(vm, CareMode.COLLECTION)
            compose.onNodeWithTag("care-people").performScrollTo().performTextInput("lin@example.test,chen@example.test")
            compose.onNodeWithTag("care-materials").performScrollTo().performTextInput("签收单,质检报告")
            compose.onNodeWithTag("care-title").performScrollTo().performTextReplacement("交付材料收集")
            compose.onNodeWithTag("care-topic").performScrollTo().performTextReplacement("交付")
            capture("06-collection")
            confirmTime()
            click("care-save")
            compose.waitUntil(15000) { !vm.care.working && vm.care.mode == null }
            val saved = CareStore(context, a.id).read().single()
            assertEquals(CareKind.COLLECTION, saved.kind)
            assertEquals(2, saved.people.size)
            assertEquals(2, saved.materials.size)
            scenario.onActivity { vm.go("inbox"); vm.openCare(CareMode.BOARD) }
            waitPanel(vm, CareMode.BOARD)
            compose.onNodeWithTag("care-board").performScrollToNode(hasText("交付材料收集"))
            compose.onNodeWithText("交付材料收集").assertExists()
            capture("07-progress")
            assertNull(vm.draft)
        }
    }
}
