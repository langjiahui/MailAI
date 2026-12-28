import XCTest
import Foundation

// Only use this on fixture screens without message bodies. A localized app must
// keep user-supplied addresses, display names, subjects and drafts verbatim.
private func assertEnglishControls(_ app: XCUIApplication, accountName: String? = nil, file: StaticString = #filePath, line: UInt = #line) throws {
    var untranslated = Set<String>()
    func inspect(_ element: XCUIElementSnapshot) {
        if element.elementType == .keyboard { return }
        if [.button, .staticText, .switch, .textField, .secureTextField, .navigationBar, .image].contains(element.elementType) {
            for text in [element.label, element.value as? String, element.placeholderValue].compactMap({ $0 }) {
                var control = text
                if let accountName {
                    // The avatar also shows the first character of the user's display name.
                    if element.elementType == .staticText && text == String(accountName.prefix(1)) { continue }
                    control = text.replacingOccurrences(of: accountName, with: "")
                }
                if control.range(of: #"\p{Han}"#, options: .regularExpression) != nil {
                    untranslated.insert(control)
                }
            }
        }
        element.children.forEach(inspect)
    }
    inspect(try app.snapshot())
    XCTAssertEqual(untranslated, [], file: file, line: line)
}

final class LaunchTests: XCTestCase {
    func testEnglishAccountFieldsAndAdvancedSettings() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let add = app.buttons["add-account"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        try assertEnglishControls(app)
        add.tap()
        let email = app.textFields["email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.value as? String, "Email Address")
        XCTAssertFalse(app.buttons["validate-account"].isEnabled)
        try assertEnglishControls(app)
        email.tap()
        email.typeText("demo@corp.example")
        XCTAssertTrue(app.staticTexts["provider-status"].waitForExistence(timeout: 5))
        attach("english-account")
        app.swipeUp()
        app.buttons["Advanced Settings (Optional)"].tap()
        XCTAssertTrue(app.textFields["imap-host"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["imap-host"].value as? String, "imap.corp.example")
        try assertEnglishControls(app)
    }

    private func declineSystemPasswordSave(_ app: XCUIApplication) {
        // iOS may offer Passwords storage when a filled login form disappears,
        // including cancellation. Never save the synthetic test credential.
        let saveSheet = app.sheets.matching(NSPredicate(format: "label IN %@", ["Save Password?", "存储密码？", "保存密码？"])).firstMatch
        if saveSheet.waitForExistence(timeout: 3) {
            attach("system-password-save-offer")
            let notNow = saveSheet.buttons.matching(NSPredicate(format: "label IN %@", ["Not Now", "以后", "暂不", "现在不要"])).firstMatch
            XCTAssertTrue(notNow.waitForExistence(timeout: 3))
            notNow.tap()
            expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: saveSheet)
            waitForExpectations(timeout: 5)
        }
    }
    private func openAccountForm(_ app: XCUIApplication) {
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)"]
        app.launch()
        XCTAssertTrue(app.buttons["add-account"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.alerts["操作提示"].exists, "Startup must not hide a Keychain failure")
        let add = app.buttons["add-account"]
        XCTAssertTrue(add.isHittable, "First-run add button must be tappable")
        add.tap()
        XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 10))
    }
    func testOnboardingAndAccountForm() {
        let app = XCUIApplication(); openAccountForm(app)
        XCTAssertTrue(app.secureTextFields["password"].exists)
        XCTAssertFalse(app.textFields["imap-host"].exists)
        XCTAssertFalse(app.textFields["smtp-host"].exists)
        XCTAssertFalse(app.textFields["login-username"].exists)
        XCTAssertFalse(app.buttons["validate-account"].isEnabled)
        attach("account-simple-empty")
        app.textFields["email"].tap(); app.textFields["email"].typeText("demo@qq.com")
        XCTAssertTrue(app.staticTexts["provider-status"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["provider-status"].label.contains("QQ"))
        app.secureTextFields["password"].tap()
        app.secureTextFields["password"].typeText("synthetic-never-submitted")
        XCTAssertTrue(app.buttons["validate-account"].isEnabled)
        XCTAssertFalse(app.staticTexts["正在验证并添加…"].exists)
        attach("account-simple-qq")
        app.buttons["取消"].firstMatch.tap()
        let formDismissed = NSPredicate(format: "exists == false")
        expectation(for: formDismissed, evaluatedWith: app.textFields["email"])
        waitForExpectations(timeout: 10)
        declineSystemPasswordSave(app)
        let add = app.buttons["add-account"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        attach("account-welcome-after-cancel")
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: add)
        waitForExpectations(timeout: 10)
        add.tap()
        XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.textFields["email"].value as? String, "邮箱地址")
        XCTAssertFalse(app.buttons["validate-account"].isEnabled)
        // Repeat with an active keyboard; no input or stale sheet may survive cancellation.
        for _ in 0..<2 {
            app.textFields["email"].tap()
            app.textFields["email"].typeText("repeat@example.com")
            app.buttons["取消"].firstMatch.tap()
            expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.textFields["email"])
            waitForExpectations(timeout: 10)
            declineSystemPasswordSave(app)
            expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: add)
            waitForExpectations(timeout: 10)
            add.tap()
            XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 10))
            XCTAssertEqual(app.textFields["email"].value as? String, "邮箱地址")
        }
    }
    func testUnknownDomainPrefillsDefaultsInsideOptionalSettings() {
        let app = XCUIApplication(); openAccountForm(app)
        app.textFields["email"].tap(); app.textFields["email"].typeText("demo@corp.example")
        XCTAssertTrue(app.staticTexts["provider-status"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["provider-status"].label.contains("默认"))
        XCTAssertFalse(app.textFields["imap-host"].exists)
        app.swipeUp()
        app.buttons["高级设置（可选）"].tap()
        let host = app.textFields["imap-host"]
        XCTAssertTrue(host.waitForExistence(timeout: 3))
        XCTAssertEqual(host.value as? String, "imap.corp.example")
        XCTAssertEqual(app.textFields["login-username"].value as? String, "demo@corp.example")
        app.swipeUp()
        XCTAssertEqual(app.textFields["smtp-host"].value as? String, "smtp.corp.example")
        attach("account-domain-defaults")
        // No Validate tap: no credentials leave the simulator.
    }
    private func attach(_ name: String) {
        Thread.sleep(forTimeInterval: 0.5)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
}

final class WorkspaceTests: XCTestCase {
    func testPocketJourneyInBothLanguages() throws {
        for english in [true, false] {
            let app = XCUIApplication()
            app.launchArguments = ["-AppleLanguages", english ? "(en)" : "(zh-Hans)", "--ui-fixture"]
            if english { app.launchArguments.append("--ui-dark") }
            app.launch()
            XCTAssertTrue(app.buttons["inbox-work"].waitForExistence(timeout: 10))
            openSection(english ? "Settings" : "设置", in: app)
            let about = app.buttons[english ? "About MailAI" : "关于 MailAI"]
            if !about.isHittable { app.swipeUp() }
            about.tap()
            let journey = app.buttons["pocket-journey"].firstMatch
            XCTAssertTrue(journey.waitForExistence(timeout: 5))
            attach(english ? "pocket-en" : "pocket-zh")
            journey.tap()
            app.swipeUp()
            let last = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", english ? "Golden Feather" : "金羽邮差")).firstMatch
            XCTAssertTrue(last.waitForExistence(timeout: 5))
            if english { try assertEnglishControls(app) }
            attach(english ? "journey-en" : "journey-zh")
        }
    }

    func testEnglishSettingsNotificationAndAppearanceLabels() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_GB", "--ui-fixture", "--ui-dark"]
        app.launch()
        XCTAssertTrue(app.buttons["compose-mail"].waitForExistence(timeout: 10))
        openSection("Settings", in: app)
        XCTAssertTrue(app.buttons["Xiaoyou & AI Services"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "测试邮箱")).firstMatch.exists)
        try assertEnglishControls(app, accountName: "测试邮箱")
        attach("english-settings-dark")
        app.buttons["appearance-settings"].tap()
        XCTAssertTrue(app.navigationBars["Appearance & Reading"].waitForExistence(timeout: 5))
        try assertEnglishControls(app)
        app.navigationBars.buttons.firstMatch.tap()
        let entry = app.buttons["Background Mail & Notifications"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        XCTAssertTrue(app.switches["background-mail-toggle"].waitForExistence(timeout: 5))
        try assertEnglishControls(app)
        app.swipeUp()
        try assertEnglishControls(app)
        attach("english-notifications")
    }

    func testEnglishReadingAndComposerPreserveChineseSource() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "--ui-fixture"]
        app.launch()
        let compose = app.buttons["compose-mail"]
        XCTAssertTrue(compose.waitForExistence(timeout: 10))
        XCTAssertEqual(compose.label, "Compose")
        let subject = "项目资料确认与下一步安排"
        let row = app.staticTexts[subject].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.buttons["Reply All"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["Message Details"].exists)
        XCTAssertTrue(app.staticTexts[subject].firstMatch.exists)
        attach("english-reader")
        app.buttons["Reply All"].tap()
        let send = app.buttons["send-mail"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertEqual(send.label, "Send")
        let to = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        XCTAssertTrue((to.value as? String)?.contains("sender@example.com") == true)
        XCTAssertTrue(app.buttons["Add Attachment"].exists)
        attach("english-reply")
    }

    private func launch(dark: Bool = false, large: Bool = false, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture"] + extra
        if dark { app.launchArguments.append("--ui-dark") }
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", large ? "UICTContentSizeCategoryAccessibilityXXXL" : "UICTContentSizeCategoryL"]
        app.launch(); XCTAssertTrue(app.buttons["compose-mail"].waitForExistence(timeout: 10)); return app
    }
    func testEnglishWorkHubUsesTheSameSourcesAndActions() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "--ui-fixture", "--ui-work"]
        app.launch()
        let hub = app.buttons["inbox-work"]
        XCTAssertTrue(hub.waitForExistence(timeout: 10))
        hub.tap()
        XCTAssertTrue(app.buttons["Find Mail"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["采购合同 · 交付时间调整"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["work-add"].tap()
        XCTAssertTrue(app.buttons["New Task"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Collect Files"].firstMatch.exists)
        attach("mobile-english-tasks")
    }
    func testWorkHubLocalSearchAndSourcesWithoutModel() {
        let app = launch(extra: ["--ui-work"])
        let today = app.buttons["inbox-today"]
        XCTAssertTrue(today.waitForExistence(timeout: 6))
        attach("mobile-inbox")
        today.tap()
        XCTAssertTrue(app.staticTexts["采购合同 · 交付时间调整"].firstMatch.waitForExistence(timeout: 5))
        attach("mobile-today")
        app.buttons["找邮件"].firstMatch.tap()
        let search = app.textFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap(); search.typeText("lin@example.com")
        let row = app.buttons["选择来源 采购合同 · 交付时间调整"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap(); app.buttons["选择来源 采购合同 · 交付确认"].tap()
        let review = app.buttons["work-evidence"]
        XCTAssertTrue(review.waitForExistence(timeout: 5))
        attach("mobile-evidence")
        review.tap()
        XCTAssertTrue(app.buttons["配置小邮与模型服务"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["提炼要点"].exists)
        XCTAssertFalse(app.buttons["创建回复草稿"].exists)
    }
    func testWorkSourcesRequireExplicitAdoptionAndOpenCorrectComposer() {
        let app = launch(extra: ["--ui-work", "--ui-assistant"])
        app.buttons["inbox-work"].tap()
        let search = app.buttons["找邮件"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        for subject in ["采购合同 · 交付时间调整", "采购合同 · 交付确认"] {
            let source = app.buttons["选择来源 " + subject]
            XCTAssertTrue(source.waitForExistence(timeout: 5))
            source.tap()
        }
        app.buttons["work-evidence"].tap()
        XCTAssertTrue(app.buttons["提炼要点"].waitForExistence(timeout: 5))
        let toggle = app.buttons.containing(NSPredicate(format: "label BEGINSWITH '查看发送范围'")).firstMatch
        toggle.tap()
        let disclosure = app.staticTexts["assistant-scope-text"]
        XCTAssertTrue(disclosure.waitForExistence(timeout: 5))
        XCTAssertTrue(disclosure.label.contains("改到 18 日"))
        XCTAssertTrue(disclosure.label.contains("双方已确认 17 日"))
        XCTAssertFalse(disclosure.label.contains("测试联系人"))
        attach("mobile-selected-sources")
        toggle.tap()
        XCTAssertFalse(app.buttons["send-mail"].exists)
        XCTAssertTrue(app.buttons["起草回复"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["起草回复"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["起草回复"].tap()
        let use = app.buttons["创建回复草稿"]
        XCTAssertTrue(use.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["send-mail"].exists)
        use.tap()
        XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textViews["compose-body-editor"].value as? String, "synthetic model response")
        attach("mobile-review-draft")
    }
    func testWorkHubExplicitSaveAndRestoreInDarkMode() {
        let app = launch(dark: true, extra: ["--ui-work"])
        app.buttons["inbox-work"].tap()
        XCTAssertTrue(app.buttons["work-add"].waitForExistence(timeout: 6))
        attach("mobile-dark-agenda")
        app.buttons["work-add"].tap()
        app.buttons["添加待办"].firstMatch.tap()
        let title = app.textFields["work-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["work-save"].isEnabled)
        title.tap(); title.typeText("Check delivery")
        app.buttons["work-save"].tap()
        let record = app.staticTexts["Check delivery"].firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 5))
        record.tap()
        XCTAssertTrue(app.buttons["标记完成"].waitForExistence(timeout: 5))
        app.buttons["标记完成"].tap()
        XCTAssertTrue(app.buttons["恢复待办"].waitForExistence(timeout: 5))
        app.buttons["恢复待办"].tap()
        XCTAssertTrue(app.buttons["标记完成"].waitForExistence(timeout: 5))
    }
    private func openSavedDraft(in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line) {
        // Drafts are presented by the menu's onDismiss. AX may expose the
        // cell while the new sheet is still sliding up, before it takes taps.
        let saved = app.buttons.containing(.staticText, identifier: "合成待办草稿").firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5), file: file, line: line)
        XCTAssertTrue(saved.wait(for: \.isHittable, toEqual: true, timeout: 5), file: file, line: line)
        saved.tap()
        XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5), file: file, line: line)
    }
    func testCancelBeforeSubmissionRestoresDraft() {
        let app = launch(extra: ["--ui-records", "--ui-send-slow"])
        app.buttons["更多邮件操作"].tap(); app.buttons["草稿与发送记录"].tap()
        openSavedDraft(in: app)
        app.buttons["send-mail"].tap(); app.buttons["确认发送"].tap()
        let cancel = app.buttons["cancel-submission"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 3))
        XCTAssertTrue(cancel.isHittable)
        XCTAssertFalse(app.buttons["收起键盘"].exists)
        cancel.tap()
        expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: app.buttons["send-mail"])
        waitForExpectations(timeout: 4)
        XCTAssertTrue((app.textViews["compose-body-editor"].value as? String)?.contains("用于设计验收") == true)
        assertEventuallyHittable(app.buttons["收起键盘"])
        XCTAssertFalse(cancel.exists)
    }
    private func openSection(_ title: String, in app: XCUIApplication) {
        let avatar = app.buttons["account-avatar"]
        for _ in 0..<8 {
            if avatar.exists && avatar.isHittable { break }
            let back = app.navigationBars.buttons.element(boundBy: 0)
            XCTAssertTrue(back.waitForExistence(timeout: 5)); back.tap()
        }
        XCTAssertTrue(avatar.waitForExistence(timeout: 5)); avatar.tap()
        let entry = app.buttons[title == "通讯录" ? "sidebar-contacts" : "sidebar-settings"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5)); entry.tap()
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 5))
    }
    private func assertMinimumDimension(_ value: CGFloat, _ minimum: CGFloat, file: StaticString = #filePath, line: UInt = #line) {
        // XCTest on 3x displays can report 36 pt as 35.99999999999999.
        // Normalize only subpixel noise, keeping the full point requirement.
        XCTAssertGreaterThanOrEqual((value * 1000).rounded() / 1000, minimum, file: file, line: line)
    }
    private func assertBalancedInboxHeader(_ app: XCUIApplication, toolbarSearch: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        let avatar = app.buttons["account-avatar"], search = app.buttons["inbox-search-toolbar"], compose = app.buttons["compose-mail"]
        let title = app.buttons["inbox-title"]
        if toolbarSearch { assertEventuallyHittable(search, file: file, line: line) }
        XCTAssertEqual(search.exists && search.isHittable, toolbarSearch, file: file, line: line)
        for control in [avatar, compose] + (toolbarSearch ? [search] : []) {
            XCTAssertTrue(control.isHittable, file: file, line: line)
            assertMinimumDimension(control.frame.width, 28, file: file, line: line)
            assertMinimumDimension(control.frame.height, 36, file: file, line: line)
            XCTAssertEqual(control.frame.midY, compose.frame.midY, accuracy: 1.5, file: file, line: line)
        }
        if !toolbarSearch {
            XCTAssertEqual(avatar.frame.width, compose.frame.width, accuracy: 1, file: file, line: line)
            XCTAssertEqual(avatar.frame.height, compose.frame.height, accuracy: 1, file: file, line: line)
        }
        XCTAssertEqual(title.frame.midX, app.windows.firstMatch.frame.midX, accuracy: 2, file: file, line: line)
        XCTAssertLessThanOrEqual(avatar.frame.maxX, title.frame.minX, file: file, line: line)
        XCTAssertLessThanOrEqual(title.frame.maxX, (toolbarSearch ? search : compose).frame.minX, file: file, line: line)
    }
    func testInboxControlsScrollAwayAndToolbarActionsStayReachable() {
        let app = launch(extra: ["--ui-long-inbox"])
        let header = app.buttons["inbox-search-header"], toolbarSearch = app.buttons["inbox-search-toolbar"]
        let navigation = app.navigationBars.firstMatch, compose = app.buttons["compose-mail"]
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        XCTAssertTrue(header.isHittable); XCTAssertFalse(toolbarSearch.isHittable)
        XCTAssertLessThanOrEqual(compose.frame.maxY, navigation.frame.maxY + 2)
        assertMinimumDimension(compose.frame.height, 36)
        assertBalancedInboxHeader(app)
        let restingCompose = compose.frame
        attach("reading-space-inbox-light")
        app.swipeUp(); app.swipeUp()
        XCTAssertFalse(header.exists && header.isHittable, "Search/filter header must scroll with the mail list")
        assertEventuallyHittable(toolbarSearch); XCTAssertTrue(compose.isHittable)
        assertBalancedInboxHeader(app, toolbarSearch: true)
        XCTAssertEqual(compose.frame.midX, restingCompose.midX, accuracy: 1)
        XCTAssertLessThanOrEqual(toolbarSearch.frame.maxX, compose.frame.minX + 0.5)
        attach("reading-space-inbox-scrolled")
        toolbarSearch.tap()
        XCTAssertTrue(app.textFields["mail-search-input"].waitForExistence(timeout: 5))
        app.buttons["完成"].firstMatch.tap()
        for _ in 0..<6 { if header.exists && header.isHittable { break }; app.swipeDown() }
        XCTAssertTrue(header.isHittable)
        XCTAssertTrue(toolbarSearch.waitForNonExistence(timeout: 3))
        XCTAssertEqual(compose.frame.midX, restingCompose.midX, accuracy: 1)
        app.buttons["inbox-filter"].tap(); app.buttons["未读"].firstMatch.tap()
        XCTAssertTrue(app.buttons["clear-inbox-filter"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
        XCTAssertFalse(app.staticTexts["移动端设计评审"].exists)
        XCTAssertTrue((app.buttons["更多邮件操作"].value as? String)?.contains("未读") == true)
        assertBalancedInboxHeader(app)
        attach("reading-space-unread-filter")
        app.buttons["clear-inbox-filter"].tap()
        XCTAssertTrue(app.staticTexts["移动端设计评审"].waitForExistence(timeout: 5))
        app.buttons["inbox-filter"].tap(); app.buttons["附件"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["合同修订版本"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["移动端设计评审"].exists)
        app.buttons["clear-inbox-filter"].tap()
    }
    func testUnifiedActionPanelsAndMailboxToolsInBothThemes() {
        for dark in [false, true] {
            let app = launch(dark: dark, extra: ["--ui-panel-folders", "--ui-html"])
            app.buttons["更多邮件操作"].tap()
            XCTAssertTrue(app.staticTexts["收件箱操作"].waitForExistence(timeout: 5))
            let inboxRows = ["邮箱与文件夹", "草稿与发送记录", "添加邮箱", "按会话显示", "选择邮件"]
            let inboxPanel = app.otherElements["mail-action-panel"]
            for title in inboxRows { assertMinimumDimension(inboxPanel.buttons[title].frame.height, 44) }
            let start = inboxPanel.staticTexts[inboxRows[0]].frame.minX
            for title in inboxRows { XCTAssertEqual(inboxPanel.staticTexts[title].frame.minX, start, accuracy: 1) }
            attach(dark ? "panels-inbox-dark" : "panels-inbox-light")
            app.buttons["close-mail-panel"].tap()
            XCTAssertTrue(app.buttons["compose-mail"].isHittable)
            app.buttons["更多邮件操作"].tap(); app.otherElements["mail-action-panel"].buttons["邮箱与文件夹"].tap()
            XCTAssertTrue(app.buttons["sidebar-settings"].waitForExistence(timeout: 5)); XCTAssertTrue(app.buttons["sidebar-contacts"].isHittable)
            XCTAssertFalse(app.buttons["所有收件箱"].exists, "A single mailbox needs no unified or current-account selector")
            attach(dark ? "panels-mailboxes-dark" : "panels-mailboxes-light")
            let extra = app.buttons.matching(NSPredicate(format: "label CONTAINS '更多文件夹'")).firstMatch
            for _ in 0..<4 { if extra.exists && extra.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(extra.exists); extra.tap(); app.swipeUp()
            XCTAssertTrue(app.buttons["隔离区"].waitForExistence(timeout: 5)); XCTAssertFalse(app.staticTexts["&lpR5u1M6-"].exists)
            attach(dark ? "panels-extra-folders-dark" : "panels-extra-folders-light")
            app.buttons["隔离区"].tap()
            XCTAssertTrue(NSPredicate(format: "value CONTAINS '隔离区'").evaluate(with: app.buttons["更多邮件操作"]))
            app.buttons["account-avatar"].tap(); app.buttons["收件箱"].firstMatch.tap()
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
            XCTAssertTrue(app.webViews.links["测试外部链接"].waitForExistence(timeout: 10))
            app.buttons["更多邮件操作"].tap()
            XCTAssertTrue(app.staticTexts["邮件操作"].waitForExistence(timeout: 5))
            let readerRows = ["查看纯文本", "查看原始样式", "往来邮件", "移动到…", "添加星标", "小邮助手"]
            let readerPanel = app.otherElements["mail-action-panel"]
            let readerStart = readerPanel.staticTexts[readerRows[0]].frame.minX
            for title in readerRows { assertMinimumDimension(readerPanel.buttons[title].frame.height, 44); XCTAssertEqual(readerPanel.staticTexts[title].frame.minX, readerStart, accuracy: 1) }
            attach(dark ? "panels-reader-dark" : "panels-reader-light")
            app.buttons["移动到…"].tap()
            XCTAssertTrue(app.navigationBars["移动 1 封邮件"].waitForExistence(timeout: 5)); app.buttons["取消"].tap()
            app.buttons["转发"].tap()
            XCTAssertTrue(app.staticTexts["转发邮件"].waitForExistence(timeout: 5)); attach(dark ? "panels-forward-dark" : "panels-forward-light")
            app.buttons["转发正文"].tap(); XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5))
            app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
            XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
        }
    }
    func testActionPanelLargeTextRemainsScrollableAndDismissible() {
        let app = launch(dark: true, large: true)
        app.buttons["更多邮件操作"].tap()
        XCTAssertTrue(app.buttons["close-mail-panel"].waitForExistence(timeout: 5))
        app.swipeUp()
        XCTAssertTrue(app.buttons["选择邮件"].isHittable)
        attach("panels-inbox-accessibility")
        app.buttons["close-mail-panel"].tap(); app.buttons["account-avatar"].tap()
        for _ in 0..<4 {
            if app.buttons["sidebar-settings"].exists && app.buttons["sidebar-settings"].isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(app.buttons["sidebar-settings"].waitForExistence(timeout: 5)); XCTAssertTrue(app.buttons["sidebar-settings"].isHittable)
        attach("panels-mailboxes-accessibility")
        app.buttons["sidebar-settings"].tap(); XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 5))
    }
    func testSidebarDestinationsReturnToTheSameMailboxAndFilter() {
        let app = launch()
        app.buttons["inbox-filter"].tap(); app.buttons["星标"].firstMatch.tap()
        app.buttons["account-avatar"].tap()
        XCTAssertTrue(app.buttons["sidebar-contacts"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["sidebar-settings"].isHittable)
        attach("reading-space-sidebar-tools")
        app.buttons["sidebar-contacts"].tap()
        XCTAssertTrue(app.navigationBars["通讯录"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        app.buttons["contact-team@example.com"].tap()
        XCTAssertTrue(app.buttons["编辑"].waitForExistence(timeout: 5))
        openSection("设置", in: app)
        XCTAssertTrue(app.buttons["appearance-settings"].isHittable)
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["account-avatar"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["移动端设计评审"].exists)
        XCTAssertFalse(app.staticTexts["项目资料确认与下一步安排"].exists)
        XCTAssertTrue((app.buttons["更多邮件操作"].value as? String)?.contains("星标") == true)
        app.buttons["clear-inbox-filter"].tap()
    }
    func testMailboxReadingReplyAndComposer() {
        let app = launch()
        let message = app.staticTexts["项目资料确认与下一步安排"].firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 5)); attach("blue-inbox-light")
        message.tap()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.tabBars.firstMatch.exists, "Reading must hide the top-level tabs")
        XCTAssertTrue(app.staticTexts["附件（1）"].exists || app.buttons["附件（1）"].exists)
        app.buttons["邮件详细信息"].tap(); attach("redesign-reader-address-details")
        attach("blue-reader-light")
        app.buttons["回复全部"].tap()
        let to = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        let cc = app.descendants(matching: .any).matching(identifier: "compose-cc").firstMatch
        XCTAssertTrue(to.waitForExistence(timeout: 5))
        XCTAssertTrue((to.value as? String)?.contains("sender@example.com") == true)
        XCTAssertTrue((cc.value as? String)?.contains("team@example.com") == true)
        attach("blue-compose-light")
        app.swipeUp(); XCTAssertTrue(app.buttons["添加附件"].waitForExistence(timeout: 5))
        app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
    }
    func testContactsAndSettingsInDarkMode() {
        let app = launch(dark: true)
        openSection("通讯录", in: app)
        XCTAssertTrue(app.staticTexts["项目组"].waitForExistence(timeout: 5)); attach("blue-contacts-dark")
        XCTAssertTrue(app.staticTexts["测试联系人"].exists, "Names from cached mail must appear in contacts")
        openSection("设置", in: app); attach("redesign-settings-home-dark")
        app.buttons["appearance-settings"].tap()
        let theme = app.descendants(matching: .any).matching(identifier: "theme-setting").firstMatch
        XCTAssertTrue(theme.waitForExistence(timeout: 5)); XCTAssertEqual(theme.value as? String, "宝武蓝 · 蓝白"); attach("blue-settings-dark")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["小邮与模型服务"].tap()
        XCTAssertTrue(app.secureTextFields["API Key"].waitForExistence(timeout: 5))
        attach("refinement-model-key-only-dark")
    }
    func testModelSetupOnlyNeedsKeyForASelectedCloudProvider() {
        let app = launch(extra: ["--ui-model-setup"])
        openSection("设置", in: app); app.buttons["小邮与模型服务"].tap()
        XCTAssertTrue(app.secureTextFields["API Key"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["model-endpoint"].exists)
        XCTAssertFalse(app.textFields["model-name"].exists)
        app.secureTextFields["API Key"].tap(); app.secureTextFields["API Key"].typeText("synthetic-not-networked\n")
        attach("refinement-model-key-only")
        app.buttons["model-provider"].tap(); app.buttons["Kimi（月之暗面）"].tap()
        XCTAssertEqual(app.secureTextFields["API Key"].value as? String, "API Key")
        app.buttons["高级设置（可选）"].tap()
        XCTAssertEqual(app.textFields["model-endpoint"].value as? String, "https://api.moonshot.cn/v1")
        XCTAssertEqual(app.textFields["model-name"].value as? String, "kimi-k2.6")
        attach("refinement-model-preset-advanced")
    }
    func testCompactHeaderOnlyInboxKeepsIconActionsAndReadingReachable() {
        let app = launch(extra: ["--ui-header-only"])
        let compose = app.buttons["compose-mail"], avatar = app.buttons["account-avatar"]
        XCTAssertEqual(compose.label, "写邮件")
        XCTAssertLessThanOrEqual(compose.frame.width, 50); assertMinimumDimension(compose.frame.height, 44)
        XCTAssertTrue(avatar.isHittable); XCTAssertLessThanOrEqual(avatar.frame.width, 50)
        XCTAssertTrue(app.staticTexts["版本计划确认"].isHittable, "Six header-only messages should fit without excess row whitespace")
        assertBalancedInboxHeader(app)
        attach("refinement-inbox-dense-light")
        avatar.tap(); XCTAssertTrue(app.buttons["close-mail-panel"].waitForExistence(timeout: 5)); app.buttons["close-mail-panel"].tap()
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
    }
    func testInboxPolishAppearanceAndRepeatedHeaderActions() {
        for dark in [false, true] {
            let app = launch(dark: dark, extra: ["--ui-long-inbox"])
            assertBalancedInboxHeader(app)
            XCTAssertTrue(app.staticTexts["请核对附件并确认下一步安排。仅用于界面验收。"].exists)
            attach(dark ? "inbox-polish-dark" : "inbox-polish-light")
            app.swipeUp(); app.swipeUp()
            assertBalancedInboxHeader(app, toolbarSearch: true)
            attach(dark ? "inbox-polish-scrolled-dark" : "inbox-polish-scrolled-light")
            for _ in 0..<2 {
                app.buttons["account-avatar"].press(forDuration: 0.15)
                XCTAssertTrue(app.buttons["sidebar-settings"].waitForExistence(timeout: 5))
                app.buttons["close-mail-panel"].tap()
                app.buttons["inbox-search-toolbar"].press(forDuration: 0.15)
                XCTAssertTrue(app.textFields["mail-search-input"].waitForExistence(timeout: 5))
                if !dark { attach("inbox-polish-search") }
                app.buttons["完成"].firstMatch.tap()
                app.buttons["compose-mail"].press(forDuration: 0.15)
                XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5))
                app.buttons["关闭"].firstMatch.tap()
                XCTAssertTrue(app.buttons["保存并返回"].waitForExistence(timeout: 5))
                app.buttons["保存并返回"].tap()
                XCTAssertTrue(app.buttons["account-avatar"].waitForExistence(timeout: 5))
                assertBalancedInboxHeader(app, toolbarSearch: true)
            }
            app.terminate()
        }
        let app = launch(dark: true, large: true, extra: ["--ui-header-only"])
        for control in ["account-avatar", "inbox-search-header", "compose-mail"] { XCTAssertTrue(app.buttons[control].isHittable) }
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].isHittable)
        attach("inbox-polish-large-dark")
    }
    func testRecipientSelectionRequiresDoneAndPersistsDraft() {
        let app = launch()
        app.buttons["compose-mail"].tap()
        app.buttons["选择收件人"].tap()
        let contactSearch = app.textFields["mail-search-input"]
        XCTAssertTrue(contactSearch.waitForExistence(timeout: 5))
        contactSearch.tap()
        contactSearch.typeText("test")
        let clear = app.buttons["mail-search-clear"]
        assertEventuallyHittable(clear)
        assertMinimumDimension(clear.frame.width, 44)
        XCTAssertLessThanOrEqual(contactSearch.frame.maxX, clear.frame.minX + 1)
        clear.tap()
        XCTAssertTrue(clear.waitForNonExistence(timeout: 3))
        // Typing again without tapping the field verifies focus survives the merge.
        contactSearch.typeText("team")
        XCTAssertTrue(app.buttons["取消"].firstMatch.isHittable)
        XCTAssertTrue(app.buttons["recipient-team@example.com"].waitForExistence(timeout: 5))
        app.buttons["recipient-team@example.com"].tap()
        app.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(app.buttons["send-mail"].exists)
        XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        app.buttons["选择收件人"].tap()
        XCTAssertTrue(app.buttons["recipient-team@example.com"].waitForExistence(timeout: 5))
        app.buttons["recipient-team@example.com"].tap()
        attach("redesign-recipient-picker-selected")
        app.buttons["完成（1）"].tap()
        let recipient = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        XCTAssertTrue((recipient.value as? String)?.contains("team@example.com") == true)
        app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
        // A sheet may expose the presenting view before its controls accept taps.
        XCTAssertTrue(app.buttons["关闭"].waitForNonExistence(timeout: 5))
        let inboxMenu = app.buttons["inbox-title"]
        assertEventuallyHittable(inboxMenu)
        inboxMenu.tap()
        let drafts = app.buttons["草稿与发送记录"]
        assertEventuallyHittable(drafts)
        drafts.tap()
        XCTAssertTrue(app.navigationBars["草稿与发送记录"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["team@example.com"].waitForExistence(timeout: 5))
        attach("redesign-draft-recipients")
    }
    func testCopyRecipientPickerKeepsItsTargetOnFirstOpen() {
        let app = launch()
        app.buttons["compose-mail"].tap()
        let to = app.textFields["compose-to-input"]
        to.tap(); to.typeText("recipient@example.com\n")
        app.buttons["抄送 / 密送"].tap(); app.buttons["选择抄送"].tap()
        XCTAssertTrue(app.buttons["recipient-team@example.com"].waitForExistence(timeout: 5))
        app.buttons["recipient-team@example.com"].tap(); app.buttons["完成（1）"].tap()
        let cc = app.descendants(matching: .any).matching(identifier: "compose-cc").firstMatch
        let recipients = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        XCTAssertEqual(cc.value as? String, "team@example.com")
        XCTAssertEqual(recipients.value as? String, "recipient@example.com")
        attach("redesign-cc-recipient-target")
    }
    func testValidationFailureKeepsFormAndCanBeCancelled() {
        let app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture", "--ui-empty-accounts", "--ui-account-failure"]
        app.launch(); app.buttons["add-account"].tap()
        app.textFields["email"].tap(); app.textFields["email"].typeText("audit@example.com")
        app.secureTextFields["password"].tap(); app.secureTextFields["password"].typeText("synthetic-never-networked")
        app.swipeUp(); app.buttons["validate-account"].tap()
        XCTAssertTrue(app.buttons["取消验证"].waitForExistence(timeout: 2)); attach("redesign-account-validation-progress")
        app.buttons["取消验证"].tap()
        XCTAssertTrue(app.buttons["validate-account"].isEnabled)
        app.buttons["validate-account"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "account-error").firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["email"].value as? String, "audit@example.com"); attach("redesign-account-validation-failure")
    }
    func testReadFailurePreservesBackNavigation() {
        let app = launch(extra: ["--ui-read-failure"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        XCTAssertTrue(app.buttons["重试"].waitForExistence(timeout: 5)); attach("redesign-read-failure")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["compose-mail"].waitForExistence(timeout: 5))
    }
    func testUnknownSendAndPendingCopyRemainDistinct() {
        let app = launch(extra: ["--ui-records"])
        app.buttons["更多邮件操作"].tap(); app.buttons["草稿与发送记录"].tap()
        XCTAssertTrue(app.staticTexts["合成待办草稿"].waitForExistence(timeout: 5)); attach("redesign-drafts-list")
        app.segmentedControls.buttons["发送记录"].tap(); attach("redesign-send-records")
        app.buttons.containing(.staticText, identifier: "合成待确认记录").firstMatch.tap()
        XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        app.swipeUp()
        XCTAssertTrue(app.buttons["已确认未送达，继续编辑"].waitForExistence(timeout: 5)); attach("redesign-unknown-send")
        app.buttons["已确认未送达，继续编辑"].tap()
        XCTAssertTrue(app.buttons["保留记录"].waitForExistence(timeout: 5)); attach("redesign-unlock-send-confirmation")
        app.buttons["保留记录"].tap()
        XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
        // The list returns to the accessibility tree while the previous sheet is
        // still dismissing. Wait for a real hit target before opening the next record.
        let pending = app.buttons.containing(.staticText, identifier: "合成副本待存档").firstMatch
        XCTAssertTrue(app.buttons["关闭"].waitForNonExistence(timeout: 5))
        assertEventuallyHittable(pending)
        pending.tap()
        XCTAssertTrue(app.buttons["关闭"].waitForExistence(timeout: 5))
        app.swipeUp()
        XCTAssertTrue(app.buttons["重试保存副本"].waitForExistence(timeout: 5)); attach("redesign-pending-sent-copy")
        XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        app.buttons["重试保存副本"].tap()
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.buttons["重试保存副本"])
        waitForExpectations(timeout: 5)
    }
    func testAssistantRequiresScopeAndSummaryCannotBeAdoptedAsReply() {
        let app = launch(extra: ["--ui-assistant"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        app.buttons["更多邮件操作"].tap(); app.buttons["小邮助手"].tap()
        let scopeToggle = app.buttons.containing(NSPredicate(format: "label BEGINSWITH '查看发送范围'")).firstMatch
        XCTAssertTrue(scopeToggle.waitForExistence(timeout: 5))
        scopeToggle.tap()
        XCTAssertTrue(app.staticTexts["assistant-scope-text"].waitForExistence(timeout: 5)); attach("redesign-ai-scope-confirmation")
        app.buttons["提炼要点"].tap()
        XCTAssertFalse(app.buttons["开始处理"].exists)
        XCTAssertTrue(app.staticTexts["synthetic model response"].waitForExistence(timeout: 10)); attach("redesign-ai-summary-result")
        XCTAssertFalse(app.buttons["创建回复草稿"].exists)
        app.buttons["查看原文对照"].tap(); attach("redesign-ai-original-comparison")
        XCTAssertTrue(app.buttons["起草回复"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["起草回复"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["起草回复"].tap()
        XCTAssertTrue(app.buttons["创建回复草稿"].waitForExistence(timeout: 10))
        app.buttons["创建回复草稿"].tap()
        XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textViews["compose-body-editor"].value as? String, "synthetic model response")
        attach("redesign-ai-editable-reply")
    }
    func testNativePickersKeepUnsentDraftIntact() {
        let app = launch()
        app.buttons["compose-mail"].tap()
        let body = app.textViews["compose-body-editor"]
        body.tap(); body.typeText("Synthetic unsent draft")
        app.buttons["收起键盘"].tap()
        app.buttons["添加附件"].tap(); attach("redesign-attachment-source-menu")
        app.buttons["选择文件"].tap(); cancelSystemPicker(app, screenshot: "redesign-system-files")
        assertEventuallyHittable(body)
        XCTAssertEqual(body.value as? String, "Synthetic unsent draft")
        app.buttons["照片"].tap(); cancelSystemPicker(app, screenshot: "redesign-system-photos", photoLibrary: true)
        assertEventuallyHittable(body)
        XCTAssertEqual(body.value as? String, "Synthetic unsent draft")
        app.buttons["添加附件"].tap(); app.buttons["从照片选择"].tap()
        cancelSystemPicker(app, screenshot: "reading-space-photos-from-menu", photoLibrary: true)
        assertEventuallyHittable(body)
        XCTAssertEqual(body.value as? String, "Synthetic unsent draft")
        app.buttons["选择收件人"].tap(); app.buttons["从手机联系人选择"].tap()
        cancelSystemPicker(app, screenshot: "redesign-system-contacts", contactPicker: true)
        assertEventuallyHittable(app.buttons["从手机联系人选择"])
        app.buttons["取消"].firstMatch.tap()
        assertEventuallyHittable(body)
        XCTAssertEqual(body.value as? String, "Synthetic unsent draft")
        XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
    }
    private func dialogCancel(_ app: XCUIApplication) -> XCUIElement {
        let english = app.buttons["Cancel"].firstMatch
        return english.waitForExistence(timeout: 2) ? english : app.buttons["取消"].firstMatch
    }
    private func assertEventuallyHittable(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in element.exists && element.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed, file: file, line: line)
        XCTAssertTrue(element.isHittable, file: file, line: line)
    }
    private func cancelSystemPicker(_ app: XCUIApplication, screenshot: String, photoLibrary: Bool = false, contactPicker: Bool = false) {
        let labels = ["Cancel", "取消", "Close", "关闭"]
        var cancellationButtons = app.buttons
        if photoLibrary {
            let titles = ["Photos", "照片"]
            let navigation = app.navigationBars.matching(NSPredicate(format: "identifier IN %@ OR label IN %@", titles, titles)).firstMatch
            // The loading controller has its own cancel button. Wait for the
            // remote photo library before querying hittability or taking proof.
            XCTAssertTrue(navigation.segmentedControls.firstMatch.waitForExistence(timeout: 30), "Photo library must finish loading before cancellation is tested")
            cancellationButtons = navigation.buttons
        } else if contactPicker {
            // iOS 26 exposes the native picker's X as Close, while the parent
            // recipient sheet still has a Cancel button behind the picker.
            let titles = ["Contacts", "联系人", "通讯录"]
            let navigation = app.navigationBars.matching(NSPredicate(format: "identifier IN %@ OR label IN %@", titles, titles)).firstMatch
            guard navigation.waitForExistence(timeout: 30) else {
                attach(screenshot)
                XCTFail("Native contacts navigation must finish loading before cancellation is tested")
                return
            }
            cancellationButtons = navigation.buttons
        } else {
            // The document picker publishes both a hosting cancellation node
            // and the actual remote button. Resolve only its native navigation.
            let navigation = app.navigationBars["FullDocumentManagerViewControllerNavigationBar"]
            guard navigation.waitForExistence(timeout: 30) else {
                attach(screenshot)
                XCTFail("Native document navigation must finish loading before cancellation is tested")
                return
            }
            cancellationButtons = navigation.buttons
        }
        let cancel = cancellationButtons.matching(NSPredicate(format: "identifier IN %@ OR label IN %@", labels, labels)).firstMatch
        // Re-resolve the unique native control instead of indexing a combined
        // app/remote snapshot, whose count can change during presentation.
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cancel.exists && cancel.isHittable }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 30), .completed)
        attach(screenshot)
        let hierarchy = XCTAttachment(string: app.debugDescription)
        hierarchy.name = screenshot + "-hierarchy"; hierarchy.lifetime = .keepAlways; add(hierarchy)
        guard cancel.exists else { XCTFail("Native picker must offer cancellation"); return }
        XCTAssertTrue(cancel.isHittable); cancel.tap()
    }
    func testMailboxFiltersSelectionAndMovePicker() {
        let app = launch(extra: ["--ui-multiple-accounts"])
        app.buttons["inbox-filter"].tap(); app.buttons["星标"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["移动端设计评审"].waitForExistence(timeout: 5)); attach("redesign-flagged-filter")
        XCTAssertFalse(app.staticTexts["项目资料确认与下一步安排"].exists)
        app.buttons["clear-inbox-filter"].tap()
        app.buttons["更多邮件操作"].tap(); attach("redesign-inbox-menu")
        app.buttons["选择邮件"].tap()
        app.buttons["选择邮件"].firstMatch.tap()
        XCTAssertFalse(app.tabBars.firstMatch.exists); attach("redesign-bulk-selection")
        app.buttons["移动"].tap()
        XCTAssertTrue(app.buttons["取消"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.navigationBars["移动 1 封邮件"].exists)
        let currentFolder = app.buttons.containing(.staticText, identifier: "当前位置").firstMatch
        XCTAssertTrue(currentFolder.exists); XCTAssertFalse(currentFolder.isEnabled)
        attach("redesign-move-picker")
        app.buttons["取消"].tap(); app.buttons["完成"].firstMatch.tap()
        app.buttons["更多邮件操作"].tap(); app.otherElements["mail-action-panel"].buttons["邮箱与文件夹"].tap()
        XCTAssertTrue(app.buttons["所有收件箱"].waitForExistence(timeout: 5)); attach("redesign-mailboxes")
        app.buttons["所有收件箱"].tap()
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].waitForExistence(timeout: 5)); attach("redesign-unified-inbox")
    }
    func testHTMLModeAndExternalLinkConfirmation() {
        let app = launch(extra: ["--ui-html"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        let link = app.webViews.links["测试外部链接"]
        XCTAssertTrue(link.waitForExistence(timeout: 10)); attach("redesign-html-reader")
        link.tap()
        XCTAssertTrue(app.buttons["打开链接"].waitForExistence(timeout: 5)); attach("redesign-external-link-confirmation")
        dialogCancel(app).tap()
        app.buttons["更多邮件操作"].tap(); app.buttons["查看纯文本"].tap()
        XCTAssertFalse(app.webViews.firstMatch.exists); attach("redesign-plain-reader")
    }
    func testLegacyHTMLPaperInBothAppThemes() {
        for dark in [false, true] {
            let app = launch(dark: dark, extra: ["--ui-html-legacy"])
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
            let web = app.webViews.firstMatch
            XCTAssertTrue(web.staticTexts["企业邮件正文：请确认本周工作安排。"].waitForExistence(timeout: 30))
            XCTAssertTrue(web.staticTexts["资料确认"].exists)
            XCTAssertTrue(web.staticTexts["周五前完成"].exists)
            XCTAssertTrue(app.buttons["回复全部"].isHittable)
            // The assistant is secondary: no inline entry or reserved row.
            XCTAssertFalse(app.buttons["小邮助手"].exists)
            XCTAssertFalse(app.staticTexts["提炼要点"].exists)
            XCTAssertLessThanOrEqual(web.frame.minY - app.buttons["邮件详细信息"].frame.maxY, 24)
            attach(dark ? "reader-legacy-html-dark" : "reader-legacy-html-light")
            if dark {
                app.buttons["更多邮件操作"].tap(); app.buttons["查看原始样式"].tap()
                XCTAssertTrue(web.staticTexts["企业邮件正文：请确认本周工作安排。"].waitForExistence(timeout: 10))
                attach("reader-original-style-dark")
                app.buttons["更多邮件操作"].tap(); app.buttons["跟随系统主题"].tap()
                XCTAssertTrue(web.staticTexts["企业邮件正文：请确认本周工作安排。"].waitForExistence(timeout: 10))
                attach("reader-restored-adaptive-dark")
                app.buttons["更多邮件操作"].tap()
                XCTAssertTrue(app.buttons["小邮助手"].isHittable)
                attach("reader-secondary-actions-menu")
                app.buttons["小邮助手"].tap()
                XCTAssertTrue(app.buttons["配置小邮与模型服务"].waitForExistence(timeout: 5))
                app.buttons["完成"].tap()
                XCTAssertTrue(app.buttons["回复全部"].isHittable)
                XCTAssertFalse(app.buttons["小邮助手"].exists)
            }
        }
    }
    func testFixedWidthHTMLShowsWholeImageAndActionAndSupportsZoom() {
        for dark in [false, true] {
            let app = launch(dark: dark, extra: ["--ui-html-wide"])
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
            let web = app.webViews.firstMatch, action = web.links["查看合成详情"]
            XCTAssertTrue(web.staticTexts["正文末尾：这行内容也应完整显示。"].waitForExistence(timeout: 20))
            XCTAssertTrue(action.isHittable)
            XCTAssertGreaterThanOrEqual(action.frame.minX, web.frame.minX-1)
            XCTAssertLessThanOrEqual(action.frame.maxX, web.frame.maxX+1)
            XCTAssertTrue(app.buttons["回复全部"].isHittable)
            attach(dark ? "reader-wide-dark" : "reader-wide-light")
            action.tap(); XCTAssertTrue(app.buttons["打开链接"].waitForExistence(timeout: 5)); dialogCancel(app).tap()
            let image = web.images["合成二维码"]
            XCTAssertTrue(image.exists)
            let initialImageWidth = image.frame.width
            web.pinch(withScale: 2, velocity: 1)
            XCTAssertGreaterThan(image.frame.width, initialImageWidth * 1.25, "Pinch must actually enlarge the mail image")
            XCTAssertTrue(app.buttons["回复全部"].isHittable)
            attach(dark ? "reader-wide-zoom-dark" : "reader-wide-zoom-light")
        }
    }
    func testCorrespondenceSelectionExcludesPreviouslyDeletedSeed() {
        let app = launch(extra: ["--ui-start-trash"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
        XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["当前邮箱：demo@example.com"].exists)
        app.buttons["correspondence-actions"].tap(); app.buttons["选择邮件"].tap(); app.buttons["全选已加载"].tap()
        app.buttons["correspondence-delete"].tap()
        let alert = app.alerts["删除选中的往来邮件？"]
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS '2 封往来邮件（3 份文件夹记录）'")).firstMatch.waitForExistence(timeout: 5))
        attach("correspondence-from-trash-scope")
        alert.buttons["取消"].tap()
    }
    func testAccountContextOnlyAppearsWithMultipleAccounts() {
        for multiple in [false, true] {
            let app = launch(extra: multiple ? ["--ui-multiple-accounts"] : [])
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
            XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
            XCTAssertEqual(app.staticTexts["当前邮箱：demo@example.com"].exists, multiple)
            attach(multiple ? "correspondence-multiple-account-context" : "correspondence-single-account-clean")
            openSection("通讯录", in: app)
            if multiple { XCTAssertTrue(app.staticTexts["demo@example.com"].exists) }
            else { XCTAssertTrue(app.staticTexts["往来联系人"].exists); XCTAssertFalse(app.staticTexts["demo@example.com"].exists) }
            attach(multiple ? "contacts-multiple-account-context" : "contacts-single-account-clean")
        }
    }
    func testCorrespondenceBulkTrashConfirmsFolderCopiesAndCanUndo() {
        for dark in [false, true] {
            let app = launch(dark: dark)
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
            XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
            app.buttons["correspondence-actions"].tap(); app.buttons["选择邮件"].tap()
            app.buttons["全选已加载"].tap()
            XCTAssertTrue(app.navigationBars["已选 2 封"].exists)
            attach(dark ? "correspondence-selected-dark" : "correspondence-selected-light")
            app.buttons["correspondence-delete"].tap()
            let alert = app.alerts["删除选中的往来邮件？"]
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS '2 封往来邮件（3 份文件夹记录）'")).firstMatch.exists)
            attach(dark ? "correspondence-confirm-dark" : "correspondence-confirm-light")
            alert.buttons["取消"].tap()
            XCTAssertTrue(app.staticTexts["已发送的合成回复"].exists)
            app.buttons["correspondence-delete"].tap(); app.alerts.buttons["移到废纸篓"].tap()
            let undo = app.buttons["撤销"].firstMatch
            XCTAssertTrue(undo.waitForExistence(timeout: 5))
            XCTAssertFalse(app.staticTexts["已发送的合成回复"].exists)
            XCTAssertTrue(app.staticTexts["暂无往来记录"].exists)
            undo.tap()
            XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
            app.buttons["correspondence-actions"].tap(); app.buttons["仅对方发来的邮件"].tap()
            XCTAssertFalse(app.staticTexts["已发送的合成回复"].exists)
            XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
            attach(dark ? "correspondence-incoming-only-dark" : "correspondence-incoming-only-light")
        }
    }
    func testCorrespondenceLoadAllSelectsEarlierPagesBeforeDeleting() {
        let app = launch(extra: ["--ui-correspondence-many"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
        XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
        app.buttons["correspondence-actions"].tap(); app.buttons["加载并选择全部往来"].tap()
        XCTAssertTrue(app.navigationBars["已选 207 封"].waitForExistence(timeout: 15))
        attach("correspondence-all-pages-selected")
        app.buttons["correspondence-delete"].tap()
        let alert = app.alerts["删除选中的往来邮件？"]
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS '207 封往来邮件（208 份文件夹记录）'")).firstMatch.waitForExistence(timeout: 5))
        attach("correspondence-all-pages-confirmation")
        alert.buttons["移到废纸篓"].tap()
        XCTAssertTrue(app.staticTexts["暂无往来记录"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["撤销"].firstMatch.exists)
    }
    func testCorrespondencePartialMoveRequiresReconciliation() {
        let app = launch(extra: ["--ui-correspondence-move-failure"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
        XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
        app.buttons["correspondence-actions"].tap(); app.buttons["选择邮件"].tap(); app.buttons["全选已加载"].tap()
        app.buttons["correspondence-delete"].tap(); app.alerts.buttons["移到废纸篓"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '已确认移入 1 份记录'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["撤销"].exists)
        XCTAssertTrue(app.buttons["重试查询"].exists)
        XCTAssertTrue(app.staticTexts["已发送的合成回复"].exists)
        attach("correspondence-partial-move-reconciliation")
    }
    func testCorrespondenceIncludesSentAndPreservesCachedResultsOnFailure() {
        var app = launch()
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        app.buttons["reader-correspondence"].tap()
        XCTAssertTrue(app.navigationBars["往来邮件"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["已发送的合成回复"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
        attach("correspondence-incoming-and-sent")
        app.staticTexts["已发送的合成回复"].tap()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.navigationBars["往来邮件"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["reader-correspondence"].waitForExistence(timeout: 5))
        app.terminate()
        app = launch(extra: ["--ui-correspondence-failure"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["reader-correspondence"].tap()
        XCTAssertTrue(app.buttons["重试查询"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
        attach("correspondence-offline-cache")
    }
    func testBulkTrashRequiresConfirmationAndCanUndo() {
        for dark in [false, true] {
            let app = launch(dark: dark)
            app.buttons["更多邮件操作"].tap(); app.buttons["选择邮件"].tap()
            app.buttons.matching(identifier: "选择邮件").element(boundBy: 0).tap()
            app.buttons.matching(identifier: "选择邮件").element(boundBy: 1).tap()
            let delete = app.buttons["bulk-delete"]
            XCTAssertTrue(delete.isEnabled); XCTAssertTrue(delete.isHittable)
            attach(dark ? "bulk-selected-dark" : "bulk-selected-light")
            delete.tap()
            let alert = app.alerts["删除选中的邮件？"]
            XCTAssertTrue(alert.waitForExistence(timeout: 5))
            XCTAssertTrue(alert.staticTexts["将 2 封邮件移到废纸篓，可在废纸篓中找回。"].exists)
            attach(dark ? "bulk-confirm-dark" : "bulk-confirm-light")
            alert.buttons["取消"].tap()
            XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
            delete.tap(); app.alerts.buttons["移到废纸篓"].tap()
            XCTAssertTrue(app.buttons["撤销"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.staticTexts["项目资料确认与下一步安排"].exists)
            XCTAssertFalse(app.staticTexts["移动端设计评审"].exists)
            XCTAssertTrue(app.staticTexts["合同修订版本"].exists)
            app.buttons["撤销"].tap()
            XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].waitForExistence(timeout: 5))
        }
    }
    func testConversationExpandsActualMessages() {
        let app = launch(extra: ["--ui-threads"])
        app.buttons["更多邮件操作"].tap(); app.buttons["按会话显示"].tap()
        app.buttons.matching(NSPredicate(format: "label CONTAINS '2 封' AND label CONTAINS '未读'")).firstMatch.tap()
        let reply = app.staticTexts["Re: 项目资料确认与下一步安排"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5)); attach("redesign-conversation-list")
        app.buttons["thread-message-8"].tap()
        let older = app.buttons["展开会话邮件：测试联系人"]
        XCTAssertTrue(older.waitForExistence(timeout: 5)); attach("redesign-conversation-reader")
        older.tap()
        XCTAssertTrue(app.buttons["展开会话邮件：设计团队"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["回复全部"].exists)
    }
    func testAttachmentPreviewAndNativeShare() {
        let app = launch(extra: ["--ui-pdf"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        app.staticTexts["合成项目方案.pdf"].tap()
        // Quick Look first exposes its share button on an empty loading view.
        // Wait for the actual PDF before interacting with that remote toolbar.
        let document = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "仅用于 MailAI 界面验收")).firstMatch
        XCTAssertTrue(document.waitForExistence(timeout: 30))
        let englishShare = app.buttons["Share"].firstMatch
        let share = englishShare.waitForExistence(timeout: 5) ? englishShare : (app.buttons["共享"].firstMatch.exists ? app.buttons["共享"].firstMatch : app.buttons["分享"].firstMatch)
        XCTAssertTrue(share.waitForExistence(timeout: 5)); assertEventuallyHittable(share); attach("redesign-quicklook-pdf")
        share.tap()
        let copyAction = app.cells.matching(NSPredicate(format: "label IN %@", ["Copy", "拷贝", "复制"])).firstMatch
        assertEventuallyHittable(copyAction)
        // Newer share sheets put Chinese quotation marks around the Files app name.
        let saveActions = ["Save to Files", "存储到文件", "保存到文件", "存储到“文件”", "保存到“文件”"]
        let save = app.cells.matching(NSPredicate(format: "label IN %@", saveActions)).firstMatch
        assertEventuallyHittable(save)
        attach("redesign-system-share")
    }
    func testAttachmentCancellationAndFailureKeepBody() {
        var app = launch(extra: ["--ui-attachment-slow"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        app.staticTexts["测试说明.txt"].tap()
        XCTAssertTrue(app.buttons["取消下载"].waitForExistence(timeout: 3)); attach("redesign-attachment-progress")
        app.buttons["取消下载"].tap()
        XCTAssertTrue(app.buttons["回复全部"].exists)
        app.terminate()
        app = launch(extra: ["--ui-attachment-failure"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.staticTexts["测试说明.txt"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '合成附件下载失败'")).firstMatch.waitForExistence(timeout: 5)); attach("redesign-attachment-failure")
        XCTAssertTrue(app.buttons["回复全部"].exists)
    }
    private func allowNotificationPermission(in app: XCUIApplication) {
        if app.buttons["打开系统通知设置"].exists {
            app.buttons["打开系统通知设置"].tap()
            let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
            XCTAssertTrue(settings.wait(for: .runningForeground, timeout: 5))
            func allowSwitch() -> XCUIElement { settings.switches["Allow Notifications"].exists ? settings.switches["Allow Notifications"] : settings.switches["允许通知"] }
            if !allowSwitch().waitForExistence(timeout: 2) {
                for _ in 0..<8 {
                    let row = settings.staticTexts["Notifications"].exists ? settings.staticTexts["Notifications"] : settings.staticTexts["通知"]
                    if row.exists && row.isHittable { row.tap(); break }
                    settings.swipeUp()
                }
                if !allowSwitch().waitForExistence(timeout: 2) {
                    for _ in 0..<12 {
                        let mail = settings.staticTexts["MailAI"]
                        if mail.exists && mail.isHittable { mail.tap(); break }
                        settings.swipeUp()
                    }
                }
            }
            let toggle = allowSwitch()
            XCTAssertTrue(toggle.waitForExistence(timeout: 5)); if toggle.value as? String == "0" { toggle.tap() }
            app.activate()
        } else {
            app.buttons["申请通知权限"].tap()
            let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
            if alert.waitForExistence(timeout: 2) {
                let allow = alert.buttons["Allow"].exists ? alert.buttons["Allow"] : alert.buttons["允许"]
                XCTAssertTrue(allow.exists); allow.tap()
            }
        }
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '通知权限' AND label CONTAINS '已允许'")).firstMatch.waitForExistence(timeout: 5))
    }
    func testNotificationRouteOpensExactMessageAndRejectsStaleMailbox() {
        let app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture", "--ui-notification-open"]
        app.launch()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 10)); XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
        attach("notification-opens-mail-reader")
        app.terminate(); app.launchArguments.append("--ui-stale-notification"); app.launch()
        XCTAssertTrue(app.buttons["compose-mail"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '邮件可能已移动或删除'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["回复全部"].exists)
        attach("notification-stale-target-inbox")
    }
    func testNotificationRouteSurvivesRefreshDuringLookup() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture", "--ui-notification-open", "--ui-refresh-during-notification"]
        app.launch()
        XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists)
    }
    func testNotificationSettingsEnableCheckPreviewAndDisable() {
        let app = launch(); openSection("设置", in: app); app.buttons["后台收信与通知"].tap()
        allowNotificationPermission(in: app)
        let enabled = app.switches["background-mail-toggle"]
        XCTAssertTrue(enabled.waitForExistence(timeout: 5)); enabled.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["notification-check-now"].waitForExistence(timeout: 5))
        app.swipeUp()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '检查完成'")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["尚无系统后台检查记录"].exists, "Manual checks must not masquerade as an actual system background task")
        attach("notifications-enabled-and-checked")
        app.swipeDown(); app.swipeDown()
        app.switches["提醒中显示发件人和主题"].coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        attach("notifications-preview-opt-in")
        app.switches["background-mail-toggle"].coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        app.swipeUp(); XCTAssertFalse(app.buttons["notification-check-now"].isEnabled)
        attach("notifications-disabled")
    }
    func testLocalNotificationAppearsInBackgroundAndOpensSettings() {
        let app = launch(); openSection("设置", in: app); app.buttons["后台收信与通知"].tap()
        allowNotificationPermission(in: app)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 5))
        let test = app.buttons["notification-test"]
        // Permission approval changes the form height. Do not send a tap to a
        // partially visible row as it moves underneath the navigation bar.
        if !test.isHittable || test.frame.maxY > app.frame.maxY - 110 { app.swipeUp() }
        assertEventuallyHittable(test)
        XCTAssertTrue(test.isEnabled)
        test.tap()
        let submitted = app.staticTexts.containing(NSPredicate(format: "label CONTAINS '已提交测试提醒'")).firstMatch
        XCTAssertTrue(submitted.waitForExistence(timeout: 5))
        attach("notification-test-submitted")
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let notice = springboard.staticTexts["MailAI 测试提醒"]
        XCTAssertTrue(notice.waitForExistence(timeout: 18))
        assertEventuallyHittable(notice)
        attach("notification-background-banner")
        notice.tap()
        XCTAssertTrue(app.navigationBars["后台收信与通知"].waitForExistence(timeout: 8))
        attach("notification-tap-opens-settings")
    }
    func testNativeNotificationPermissionIsUserTriggered() {
        let app = launch()
        openSection("设置", in: app); app.buttons["后台收信与通知"].tap()
        let firstRequest = app.staticTexts.containing(NSPredicate(format: "label CONTAINS '通知权限' AND label CONTAINS '尚未申请'")).firstMatch.exists
        app.buttons["申请通知权限"].tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let alert = springboard.alerts.firstMatch
        if firstRequest {
            XCTAssertTrue(alert.waitForExistence(timeout: 5)); attach("redesign-system-notification-permission")
            let deny = alert.buttons["Don’t Allow"].exists ? alert.buttons["Don’t Allow"] : (alert.buttons["Don't Allow"].exists ? alert.buttons["Don't Allow"] : alert.buttons["不允许"])
            XCTAssertTrue(deny.exists); deny.tap()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '通知权限' AND label CONTAINS '已关闭'")).firstMatch.waitForExistence(timeout: 5))
        } else {
            XCTAssertFalse(alert.exists, "iOS must not ask again after a decision")
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '通知权限' AND label CONTAINS '已允许'")).firstMatch.exists || app.buttons["打开系统通知设置"].exists)
        }
    }
    func testDraftAttachmentsFormatAndDecisionDialogs() {
        let app = launch(extra: ["--ui-records"])
        app.buttons["更多邮件操作"].tap(); app.buttons["草稿与发送记录"].tap()
        openSavedDraft(in: app)
        XCTAssertTrue(app.buttons["移除附件 合成附件.txt"].waitForExistence(timeout: 5)); attach("redesign-composer-attachment")
        app.buttons["移除附件 合成附件.txt"].tap()
        XCTAssertFalse(app.staticTexts["合成附件.txt"].exists)
        app.buttons["文字格式"].tap(); attach("redesign-format-menu"); app.buttons["加粗"].tap()
        app.textViews["compose-body-editor"].typeText("Bold "); attach("redesign-formatted-composer")
        app.buttons["收起键盘"].tap()
        app.buttons["send-mail"].tap()
        XCTAssertTrue(app.buttons["确认发送"].waitForExistence(timeout: 5)); attach("redesign-send-confirmation")
        app.buttons["取消"].firstMatch.tap()
        app.buttons["关闭"].tap(); attach("redesign-exit-draft-confirmation")
        app.buttons["继续编辑"].tap()
        XCTAssertTrue(app.buttons["send-mail"].exists)
        app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
        // A full swipe can already present the confirmation. Reveal the action
        // with a short drag so we exercise the explicit delete button as well.
        let row = app.cells.containing(.staticText, identifier: "合成待办草稿").firstMatch
        assertEventuallyHittable(row)
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.90, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.5)),
                   withVelocity: .slow, thenHoldForDuration: 0.1)
        let delete = app.buttons["删除"].firstMatch
        assertEventuallyHittable(delete)
        delete.tap()
        XCTAssertTrue(app.buttons["删除草稿"].waitForExistence(timeout: 5)); attach("redesign-delete-draft-confirmation")
        app.buttons["Cancel"].firstMatch.exists ? app.buttons["Cancel"].firstMatch.tap() : app.buttons["取消"].firstMatch.tap()
    }
    func testContactMenusDetailAndEditingKeepAccountScope() {
        let app = launch()
        openSection("通讯录", in: app)
        app.buttons["联系人操作"].tap(); attach("redesign-contact-add-menu")
        app.buttons["新建联系人"].tap()
        let addressField = app.textFields["contact-email"]
        assertEventuallyHittable(addressField)
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        addressField.tap()
        // The sheet can expose the controls before its keyboard transition completes.
        // A hardware keyboard may keep the software keyboard hidden.
        if !app.keyboards.firstMatch.waitForExistence(timeout: 2) {
            assertEventuallyHittable(addressField)
            addressField.tap()
        }
        addressField.typeText("audit@example.com")
        XCTAssertEqual(addressField.value as? String, "audit@example.com")
        XCTAssertTrue(app.buttons["保存"].isEnabled); attach("redesign-new-contact")
        app.buttons["取消"].firstMatch.tap()
        XCTAssertFalse(app.staticTexts["audit@example.com"].exists)
        app.buttons["contact-team@example.com"].tap()
        XCTAssertTrue(app.buttons["编辑"].waitForExistence(timeout: 5)); attach("redesign-contact-detail")
        app.buttons["编辑"].tap()
        XCTAssertEqual(app.textFields["contact-email"].value as? String, "team@example.com"); attach("redesign-contact-editor")
        app.buttons["取消"].firstMatch.tap()
        app.buttons["写邮件"].tap()
        let to = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        XCTAssertTrue((to.value as? String)?.contains("team@example.com") == true)
    }
    func testReadFlagUndoAndLongPressMenu() {
        let app = launch()
        let cell = app.cells.containing(.staticText, identifier: "项目资料确认与下一步安排").firstMatch
        cell.swipeRight(); attach("redesign-mail-swipe-actions")
        app.buttons["已读"].firstMatch.tap()
        XCTAssertTrue(app.buttons["撤销"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["撤销"].frame.intersects(app.buttons["compose-mail"].frame))
        attach("redesign-mail-undo")
        app.buttons["撤销"].tap()
        app.cells.containing(.staticText, identifier: "项目资料确认与下一步安排").firstMatch.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["标为已读"].waitForExistence(timeout: 5)); attach("redesign-mail-context-menu")
    }
    func testForwardDoesNotCarryAnyOriginalRecipient() {
        let app = launch()
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
        app.buttons["转发"].tap(); attach("redesign-forward-source-menu")
        app.buttons["转发正文"].tap()
        XCTAssertTrue(app.buttons["send-mail"].waitForExistence(timeout: 5)); XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        let to = app.descendants(matching: .any).matching(identifier: "compose-to").firstMatch
        XCTAssertEqual(to.value as? String, "")
        app.buttons["抄送 / 密送"].tap()
        for field in ["compose-cc", "compose-bcc"] { XCTAssertEqual(app.descendants(matching: .any).matching(identifier: field).firstMatch.value as? String, "") }
        attach("redesign-forward-empty-recipients")
    }
    func testDraftSaveFailureKeepsInputAndBlocksExit() {
        let app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture", "--ui-save-failure"]; app.launch()
        let body = app.textViews["compose-body-editor"]
        XCTAssertTrue(body.waitForExistence(timeout: 5)); body.tap(); body.typeText("Unsaved synthetic text")
        app.buttons["收起键盘"].tap(); app.swipeUp()
        XCTAssertTrue(app.buttons["重试保存"].waitForExistence(timeout: 5)); attach("redesign-draft-save-failure")
        app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
        XCTAssertTrue(app.buttons["关闭"].exists)
        XCTAssertEqual(body.value as? String, "Unsaved synthetic text")
    }
    func testSubmissionDisablesControlsUntilServerResult() {
        let app = launch(extra: ["--ui-records", "--ui-send-slow"])
        app.buttons["更多邮件操作"].tap(); app.buttons["草稿与发送记录"].tap()
        openSavedDraft(in: app)
        app.buttons["send-mail"].tap(); app.buttons["确认发送"].tap()
        XCTAssertFalse(app.buttons["关闭"].isEnabled); XCTAssertFalse(app.buttons["send-mail"].exists && app.buttons["send-mail"].isEnabled)
        app.swipeUp(); attach("redesign-submitting")
        expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: app.buttons["send-mail"])
        waitForExpectations(timeout: 20)
        XCTAssertTrue((app.textViews["compose-body-editor"].value as? String)?.contains("用于设计验收") == true)
    }
    func testAssistantFailureAndCancellationNeverExposePartialResult() {
        var app = launch(extra: ["--ui-assistant", "--ui-ai-failure"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["更多邮件操作"].tap(); app.buttons["小邮助手"].tap()
        XCTAssertTrue(app.buttons["起草回复"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["起草回复"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["起草回复"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '未返回完整文字'")).firstMatch.waitForExistence(timeout: 10)); attach("redesign-ai-failure")
        XCTAssertFalse(app.buttons["创建回复草稿"].exists)
        app.terminate()
        modelFixtureControl("hold")
        defer { modelFixtureControl("release") }
        app = launch(extra: ["--ui-assistant", "--ui-ai-slow"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["更多邮件操作"].tap(); app.buttons["小邮助手"].tap()
        XCTAssertTrue(app.buttons["起草回复"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["起草回复"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["起草回复"].tap()
        // Hold the actual request until cancellation is observed. A fixed
        // response delay races screenshot capture and taps on slower runners.
        modelFixtureControl("await-request")
        XCTAssertTrue(app.buttons["取消"].firstMatch.waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["取消"].firstMatch.isHittable)
        attach("redesign-ai-processing")
        app.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["已取消，结果未采用。"].waitForExistence(timeout: 5)); attach("redesign-ai-cancelled")
        modelFixtureControl("release")
        let late = expectation(for: NSPredicate(format: "exists == true"), evaluatedWith: app.staticTexts["synthetic model response"])
        late.isInverted = true; waitForExpectations(timeout: 6)
        XCTAssertFalse(app.buttons["创建回复草稿"].exists)
    }
    private func modelFixtureControl(_ action: String) {
        let completed = expectation(description: "Synthetic model fixture " + action)
        let url = URL(string: "https://localhost:18443/__fixture/model/" + action)!
        var request = URLRequest(url: url); request.timeoutInterval = 15
        URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            completed.fulfill()
        }.resume()
        wait(for: [completed], timeout: 20)
    }
    func testPageTourInDarkAndAccessibilitySizes() {
        for (dark, large, variant) in [(true, false, "dark"), (true, true, "dark-large"), (false, true, "light-large")] {
            let app = launch(dark: dark, large: large, extra: ["--ui-assistant"])
            if large { XCTAssertLessThan(app.buttons["inbox-filter"].frame.height, 100) }; XCTAssertFalse(app.tabBars.firstMatch.exists)
            assertBalancedInboxHeader(app)
            attach("tour-" + variant + "-inbox")
            app.buttons["更多邮件操作"].tap(); app.otherElements["mail-action-panel"].buttons["邮箱与文件夹"].tap(); attach("tour-" + variant + "-mailboxes")
            app.buttons["close-mail-panel"].tap()
            app.buttons["搜索邮件"].tap()
            XCTAssertTrue(app.textFields["mail-search-input"].waitForExistence(timeout: 5)); attach("tour-" + variant + "-search")
            app.buttons["完成"].firstMatch.tap()
            app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap()
            XCTAssertTrue(app.buttons["回复全部"].waitForExistence(timeout: 5))
            if large { XCTAssertLessThan(app.buttons["回复全部"].frame.height, 80); XCTAssertTrue(app.buttons["回复全部"].isHittable) }
            attach("tour-" + variant + "-reader")
            app.buttons["更多邮件操作"].tap(); app.buttons["小邮助手"].tap(); attach("tour-" + variant + "-assistant")
            let scopeToggle = app.buttons.containing(NSPredicate(format: "label BEGINSWITH '查看发送范围'")).firstMatch
            XCTAssertTrue(scopeToggle.waitForExistence(timeout: 5)); scopeToggle.tap()
            XCTAssertTrue(app.staticTexts["assistant-scope-text"].waitForExistence(timeout: 5)); attach("tour-" + variant + "-scope")
            app.buttons["完成"].firstMatch.tap()
            app.buttons["回复全部"].tap(); attach("tour-" + variant + "-composer")
            app.buttons["关闭"].tap(); app.buttons["保存并返回"].tap()
            app.navigationBars.buttons.element(boundBy: 0).tap()
            openSection("通讯录", in: app); attach("tour-" + variant + "-contacts")
            app.buttons["contact-team@example.com"].tap(); attach("tour-" + variant + "-contact-detail")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            openSection("设置", in: app); attach("tour-" + variant + "-settings")
            app.buttons.containing(.staticText, identifier: "测试邮箱").firstMatch.tap()
            XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "account-protocol").firstMatch.waitForExistence(timeout: 5))
            XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "account-protocol").firstMatch.value as? String, "IMAP"); attach("tour-" + variant + "-account-detail")
            app.swipeUp(); attach("tour-" + variant + "-account-detail-preferences")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            app.buttons["appearance-settings"].tap(); attach("tour-" + variant + "-appearance")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            let modelSettings = app.buttons["小邮与模型服务"]
            if !modelSettings.isHittable { app.swipeUp() }
            assertEventuallyHittable(modelSettings)
            modelSettings.tap(); attach("tour-" + variant + "-model-settings")
            app.buttons["model-provider"].tap()
            let deepSeek = app.buttons["DeepSeek"]
            // The native picker opens at its selected (last) row. With
            // accessibility text the first preset may not be loaded yet.
            if !deepSeek.isHittable {
                let selected = app.collectionViews.buttons["其他／自部署服务"].firstMatch
                assertEventuallyHittable(selected)
                selected.swipeDown()
            }
            assertEventuallyHittable(deepSeek)
            deepSeek.tap()
            XCTAssertTrue(app.buttons["model-provider"].label.contains("DeepSeek"))
            XCTAssertFalse(app.textFields["model-endpoint"].exists)
            attach("refinement-" + variant + "-model-key-only")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            app.swipeUp(); app.buttons["后台收信与通知"].tap(); attach("tour-" + variant + "-background")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            app.swipeUp(); app.buttons["关于 MailAI"].tap(); attach("tour-" + variant + "-about")
            app.swipeUp(); app.buttons["隐私与数据"].tap(); attach("tour-" + variant + "-privacy")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            app.buttons["开源许可"].tap()
            XCTAssertTrue(app.buttons["license-0"].waitForExistence(timeout: 5)); attach("tour-" + variant + "-licenses")
            app.buttons["license-0"].tap()
            XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Apache'")).firstMatch.waitForExistence(timeout: 5)); attach("tour-" + variant + "-license-text")
            app.navigationBars.buttons.element(boundBy: 0).tap(); app.navigationBars.buttons.element(boundBy: 0).tap(); app.navigationBars.buttons.element(boundBy: 0).tap()
            app.swipeDown(); app.swipeDown(); app.buttons["添加邮箱"].tap()
            XCTAssertTrue(app.textFields["email"].waitForExistence(timeout: 5)); attach("tour-" + variant + "-account")
            app.swipeUp(); app.buttons["高级设置（可选）"].tap(); attach("tour-" + variant + "-advanced-account")
            app.terminate()
        }
    }
    func testPolishingKeepsQuotedMailAndCanRestoreDraft() {
        let app = launch(extra: ["--ui-assistant"])
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["回复全部"].tap()
        let body = app.textViews["compose-body-editor"]
        XCTAssertTrue(body.waitForExistence(timeout: 5)); body.tap(); body.typeText("Synthetic current draft")
        app.buttons["收起键盘"].tap(); app.buttons["小邮润色"].tap()
        XCTAssertFalse(app.buttons["开始处理"].exists)
        XCTAssertTrue(app.buttons["采用到正文"].waitForExistence(timeout: 10))
        let scopeToggle = app.buttons.containing(NSPredicate(format: "label BEGINSWITH '查看发送范围'")).firstMatch
        XCTAssertTrue(scopeToggle.waitForExistence(timeout: 5)); scopeToggle.tap()
        XCTAssertTrue(app.staticTexts["assistant-scope-text"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["assistant-scope-text"].label, "Synthetic current draft")
        XCTAssertFalse(app.staticTexts["assistant-scope-text"].label.contains("请于周五前确认测试材料"))
        app.buttons["采用到正文"].tap()
        XCTAssertEqual(body.value as? String, "synthetic model response")
        app.swipeUp(); app.buttons["原邮件 · 点击展开"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '请于周五前确认测试材料'")).firstMatch.waitForExistence(timeout: 5))
        attach("redesign-polish-retains-original-mail")
        app.swipeUp(); app.buttons["撤回润色"].tap()
        XCTAssertEqual(body.value as? String, "Synthetic current draft")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '请于周五前确认测试材料'")).firstMatch.exists)
    }
    func testEmptyInboxOfflineAndServerSearchSource() {
        var app = launch(extra: ["--ui-empty-inbox"])
        XCTAssertTrue(app.staticTexts["暂无邮件"].waitForExistence(timeout: 5)); attach("redesign-empty-inbox")
        XCTAssertTrue(app.buttons["compose-mail"].isHittable)
        app.terminate()
        app = launch(extra: ["--ui-offline"])
        XCTAssertTrue(app.buttons["关闭状态提示"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists); attach("redesign-offline-cache")
        app.buttons["关闭状态提示"].tap(); app.terminate()
        app = launch(extra: ["--ui-server-search"])
        app.buttons["搜索邮件"].tap()
        let search = app.textFields["mail-search-input"]
        search.tap(); search.typeText("sender")
        app.buttons["搜索服务器整个当前文件夹"].tap()
        XCTAssertTrue(app.staticTexts["服务器匹配 1 封 · 已显示 1 封"].waitForExistence(timeout: 5)); attach("redesign-server-search-results")
        XCTAssertFalse(app.staticTexts["本机缓存匹配"].exists)
        search.tap(); search.typeText("-no-match")
        XCTAssertTrue(app.staticTexts["没有匹配的邮件"].waitForExistence(timeout: 5)); attach("redesign-search-no-results")
    }
    func testUnconfiguredAssistantDoesNotOfferUploadActions() {
        let app = launch()
        app.staticTexts["项目资料确认与下一步安排"].firstMatch.tap(); app.buttons["更多邮件操作"].tap(); app.buttons["小邮助手"].tap()
        XCTAssertTrue(app.buttons["配置小邮与模型服务"].waitForExistence(timeout: 5)); attach("redesign-ai-unconfigured")
        XCTAssertFalse(app.buttons["提炼要点"].exists); XCTAssertFalse(app.buttons["起草回复"].exists); XCTAssertFalse(app.buttons["开始处理"].exists)
    }
    func testStorageFailureOffersRetryWithoutDeletingData() {
        let app = XCUIApplication(); app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "--ui-fixture", "--ui-storage-error"]; app.launch()
        XCTAssertTrue(app.buttons["重试"].waitForExistence(timeout: 5)); attach("redesign-storage-error")
        app.buttons["重试"].tap()
        XCTAssertTrue(app.buttons["compose-mail"].waitForExistence(timeout: 5))
    }
    func testSecondarySettingsAndConfirmationSurfaces() {
        let app = launch()
        openSection("设置", in: app)
        app.buttons.containing(.staticText, identifier: "测试邮箱").firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "account-protocol").firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "account-protocol").firstMatch.value as? String, "IMAP"); attach("redesign-account-detail")
        app.buttons.matching(NSPredicate(format: "label CONTAINS '收信服务器'")).firstMatch.tap()
        XCTAssertTrue(app.textFields["imap-host"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["imap-host"].value as? String, "imap.example.com"); attach("redesign-edit-server-settings")
        app.navigationBars.buttons.element(boundBy: 0).tap(); app.buttons["取消"].firstMatch.tap()
        app.buttons["修改密码 / 授权码"].tap()
        XCTAssertTrue(app.secureTextFields["password"].waitForExistence(timeout: 5)); attach("redesign-edit-account")
        app.swipeUp(); attach("redesign-edit-account-preferences")
        XCTAssertTrue(app.switches["保存已发送副本"].exists)
        app.buttons["取消"].firstMatch.tap()
        app.swipeUp()
        XCTAssertTrue(app.buttons["移除此邮箱"].waitForExistence(timeout: 5)); app.buttons["移除此邮箱"].tap()
        let cancelRemoval = dialogCancel(app)
        XCTAssertTrue(cancelRemoval.waitForExistence(timeout: 5)); attach("redesign-remove-account-confirmation")
        cancelRemoval.tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["小邮与模型服务"].tap()
        XCTAssertTrue(app.secureTextFields["API Key"].waitForExistence(timeout: 5)); attach("redesign-model-settings")
        app.swipeUp(); app.buttons["清除模型配置"].tap()
        let cancelClear = dialogCancel(app)
        XCTAssertTrue(cancelClear.waitForExistence(timeout: 5)); attach("redesign-clear-model-confirmation")
        cancelClear.tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["后台收信与通知"].tap()
        XCTAssertTrue(app.buttons["申请通知权限"].waitForExistence(timeout: 5)); attach("redesign-background-settings")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["关于 MailAI"].tap(); attach("redesign-about")
        app.buttons["隐私与数据"].tap()
        XCTAssertTrue(app.staticTexts["保存在你的设备"].waitForExistence(timeout: 5)); attach("redesign-privacy")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["开源许可"].tap()
        XCTAssertTrue(app.buttons["license-0"].waitForExistence(timeout: 5)); attach("redesign-licenses")
        app.buttons["license-0"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Apache'")).firstMatch.waitForExistence(timeout: 5)); attach("redesign-license-text")
    }
    func testSearchFailureKeepsLocalResultsAndRecentQuery() {
        let app = launch()
        app.buttons["搜索邮件"].tap()
        let search = app.textFields["mail-search-input"]
        XCTAssertTrue(search.waitForExistence(timeout: 5)); search.tap(); search.typeText("sender")
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].waitForExistence(timeout: 5)); attach("redesign-local-search")
        app.swipeUp()
        app.buttons["搜索服务器整个当前文件夹"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS '服务器搜索失败'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["项目资料确认与下一步安排"].exists); attach("redesign-search-failure-cache")
        app.buttons["完成"].firstMatch.tap()
        app.buttons["搜索邮件"].tap()
        XCTAssertTrue(app.buttons["清空最近搜索"].waitForExistence(timeout: 5)); attach("redesign-recent-search")
    }
    func testLargeTextKeepsComposeAndNavigationReachable() {
        let app = launch(dark: true, large: true)
        XCTAssertTrue(app.buttons["compose-mail"].isHittable)
        app.buttons["compose-mail"].tap()
        XCTAssertTrue(app.buttons["关闭"].waitForExistence(timeout: 5)); XCTAssertTrue(app.buttons["send-mail"].exists)
        attach("blue-compose-accessibility-dark")
        let body = app.textViews["compose-body-editor"]
        for _ in 0..<4 { if body.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(body.waitForExistence(timeout: 5)); XCTAssertTrue(body.isHittable); body.tap(); body.typeText("Synthetic accessibility draft")
        XCTAssertTrue(app.buttons["添加附件"].isHittable)
        XCTAssertTrue(app.buttons["收起键盘"].isHittable)
        attach("redesign-compose-accessibility-keyboard")
        app.buttons["收起键盘"].tap()
        XCTAssertTrue(app.buttons["关闭"].isHittable)
    }
    private func attach(_ name: String) {
        Thread.sleep(forTimeInterval: 0.5)
        let value = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); value.name = name; value.lifetime = .keepAlways; add(value)
    }
}
