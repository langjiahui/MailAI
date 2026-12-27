import XCTest
@testable import MailAICore

@MainActor private final class MemoryVault: CredentialStorage {
    var entries: [AccountCredential] = []
    var fail = false
    func load() throws -> [AccountCredential] { entries }
    func save(_ credentials: [AccountCredential]) throws {
        if fail { throw MailFailure.invalid("模拟钥匙串失败") }
        entries = credentials
    }
}

private actor MockMailService: MailService {
    enum Outcome { case accepted, rejected, unknown, network }
    var outcome: Outcome = .accepted
    var submissions = 0
    private var inbox: [MailSummary] = []
    func arrive(_ row: MailSummary) { inbox.append(row) }
    func setOutcome(_ value: Outcome) { outcome = value }
    func count() -> Int { submissions }
    func validate(_ credential: AccountCredential) async throws {}
    func folders(_ credential: AccountCredential) async throws -> [MailFolder] { [.init(name: "INBOX")] }
    func summaries(_ credential: AccountCredential, folder: String, limit: Int) async throws -> [MailSummary] { inbox }
    func read(_ credential: AccountCredential, summary: MailSummary) async throws -> ReadResult {
        ReadResult(body: .init(text: "合成正文", html: nil), markedRead: true)
    }
    func send(_ credential: AccountCredential, draft: MailDraft) async throws {
        submissions += 1
        switch outcome {
        case .accepted: return
        case .rejected: throw SubmissionFailure(uncertain: false)
        case .unknown: throw SubmissionFailure(uncertain: true)
        case .network: throw SubmissionFailure(uncertain: false, connectionFailure: .unavailable)
        }
    }
}

@MainActor final class MailCoreTests: XCTestCase {
    private var directory: URL!
    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: directory) }
    private func account(_ email: String = "demo@example.com") -> MailAccount {
        var a = MailAccount(); a.email = email; a.username = email
        a.imapHost = "imap.example.com"; a.smtpHost = "smtp.example.com"
        return a
    }
    private func setup() async throws -> (MailStore, MemoryVault, MockMailService, MailFiles) {
        let vault = MemoryVault(); let service = MockMailService(); let files = try MailFiles(root: directory)
        let store = MailStore(vault: vault, files: files, service: service)
        try await store.addAccount(account(), password: "synthetic-test-password")
        store.cancelRefresh()
        store.updateDraft { $0.to = "recipient@example.com"; $0.subject = "合成测试"; $0.text = "离线模拟邮件" }
        return (store, vault, service, files)
    }
    func testHeaderInjectionAndRecipientValidation() throws {
        XCTAssertThrowsError(try MailValidation.recipients("a@example.com\r\nBcc: b@example.com"))
        XCTAssertThrowsError(try MailValidation.recipients("wrong-address"))
        XCTAssertEqual(try MailValidation.recipients("a@example.com，A@example.com; b@example.com"), ["a@example.com", "b@example.com"])
        var draft = MailDraft(); draft.to = "a@example.com"; draft.text = "body"; draft.subject = "subject\nBcc: x@example.com"
        XCTAssertThrowsError(try draft.validateForSending())
    }
    func testServerValidationAndExactProviderMatching() throws {
        var a = account(); a.email = "a@qq.com.evil.example"; a.suggestServers()
        XCTAssertEqual(a.imapHost, "imap.qq.com.evil.example")
        a.email = "a@qq.com"; a.suggestServers(); XCTAssertEqual(a.imapHost, "imap.qq.com")
        for host in ["localhost", "127.0.0.1", "169.254.1.1", "::1", "https://imap.example.com", "a@example.com"] {
            a.imapHost = host; XCTAssertThrowsError(try a.validated(), host)
        }
        a.imapHost = "10.42.0.8"; XCTAssertNoThrow(try a.validated())
        a.imapHost = "imap.corp.example"; XCTAssertNoThrow(try a.validated())
    }
    func testNoSMTPSubmissionDuringAccountValidation() async throws {
        let (_, _, service, _) = try await setup()
        let count = await service.count(); XCTAssertEqual(count, 0)
    }
    func testSuccessfulRefreshClearsOnlyPreviousReceiveError() async throws {
        let (store, _, _, _) = try await setup()
        for message in ["收信失败，已保留缓存。旧错误", "合成的其他操作错误"] {
            store.error = message; store.refresh()
            for _ in 0..<100 {
                if !store.busy { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertFalse(store.busy); XCTAssertNotNil(store.lastRefresh)
            XCTAssertEqual(store.error, message.hasPrefix("收信失败") ? nil : message)
        }
    }
    func testNetworkFailureBeforeSMTPKeepsDraftEditableAndShowsIntranetGuidance() async throws {
        let (store, _, service, _) = try await setup()
        await service.setOutcome(.network)
        do { try await store.send(); XCTFail("Expected network failure") }
        catch { XCTAssertTrue(error.localizedDescription.contains("VPN")) }
        XCTAssertEqual(store.draft.state, .editing)
        XCTAssertEqual(store.draft.text, "离线模拟邮件")
        let count = await service.count(); XCTAssertEqual(count, 1, "Never automatically repeat a failed send")
    }
    func testUnknownAcceptanceLocksRetryAndSurvivesRestart() async throws {
        let (store, vault, service, files) = try await setup()
        await service.setOutcome(.unknown)
        do { try await store.send(); XCTFail("Expected uncertainty") } catch { XCTAssertEqual(error as? MailFailure, .uncertainSend) }
        XCTAssertEqual(store.draft.state, .uncertain)
        do { try await store.send(); XCTFail("Must not resubmit") } catch {}
        let count = await service.count(); XCTAssertEqual(count, 1)
        let recovered = MailStore(vault: vault, files: files, service: service)
        XCTAssertEqual(recovered.draft.state, .uncertain)
        XCTAssertEqual(recovered.draft.text, "离线模拟邮件")
    }
    func testInterruptedSubmissionRecoversConservatively() async throws {
        let (store, vault, service, files) = try await setup()
        var interrupted = store.draft; interrupted.state = .submitting
        try files.write(interrupted, account: store.selectedID!, key: "draft")
        let recovered = MailStore(vault: vault, files: files, service: service)
        XCTAssertEqual(recovered.draft.state, .uncertain)
        let count = await service.count(); XCTAssertEqual(count, 0)
    }
    func testExplicitRejectionPreservesEditableDraft() async throws {
        let (store, _, service, _) = try await setup(); await service.setOutcome(.rejected)
        do { try await store.send(); XCTFail("Expected rejection") } catch {}
        XCTAssertEqual(store.draft.state, .editing); XCTAssertEqual(store.draft.text, "离线模拟邮件")
    }
    func testAcceptedMailCannotBeSentAgain() async throws {
        let (store, _, service, _) = try await setup()
        try await store.send(); XCTAssertEqual(store.draft.state, .sent)
        do { try await store.send(); XCTFail("Must not resend accepted mail") } catch {}
        let count = await service.count(); XCTAssertEqual(count, 1)
    }
    func testKeychainFailureDoesNotAddAccount() async throws {
        let vault = MemoryVault(); vault.fail = true
        let store = MailStore(vault: vault, files: try MailFiles(root: directory), service: MockMailService())
        do { try await store.addAccount(account(), password: "synthetic"); XCTFail("Expected persistence failure") } catch {}
        XCTAssertTrue(store.accounts.isEmpty)
    }
    func testDraftsAndCachesAreIsolatedByAccountAndUIDValidity() async throws {
        let (store, _, _, files) = try await setup()
        let first = store.selectedID!
        try await store.addAccount(account("second@example.com"), password: "synthetic")
        store.cancelRefresh(); XCTAssertTrue(store.draft.isEmpty)
        store.updateDraft { $0.text = "第二账号草稿" }
        try store.selectAccount(first); XCTAssertEqual(store.draft.text, "离线模拟邮件")
        let a = MailSummary(uid: 1, validity: 10, folder: "INBOX", subject: "", sender: "", replyAddress: "", date: nil, unread: false)
        let b = MailSummary(uid: 1, validity: 11, folder: "INBOX", subject: "", sender: "", replyAddress: "", date: nil, unread: false)
        try files.write(MailBody(text: "旧正文", html: nil), account: first, key: "body:" + a.id)
        XCTAssertNil(try files.read(MailBody.self, account: first, key: "body:" + b.id))
    }
    func testCachedBodyRemainsAvailableOffline() async throws {
        let (store, _, _, files) = try await setup()
        let a = MailSummary(uid: 1, validity: 10, folder: "INBOX", subject: "", sender: "", replyAddress: "", date: nil, unread: false)
        try files.write(MailBody(text: "离线邮件", html: nil), account: store.selectedID!, key: "body:" + a.id)
        let body = try await store.body(for: a); XCTAssertEqual(body.text, "离线邮件")
    }
    func testStorageFailureKeepsUnsavedDraftInMemoryAndCanRetry() async throws {
        let (store, _, _, _) = try await setup()
        let directory = self.directory!
        try FileManager.default.removeItem(at: directory)
        try Data("synthetic storage fault".utf8).write(to: directory)
        store.updateDraft { $0.text = "保存失败时仍保留的新输入" }
        XCTAssertTrue(store.draftSaveFailed)
        XCTAssertEqual(store.draft.text, "保存失败时仍保留的新输入")
        try FileManager.default.removeItem(at: directory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try store.saveDraft(); XCTAssertFalse(store.draftSaveFailed)
    }
}

extension MailCoreTests {
    func testReminderDedupAndStaleWriteNeverRecreateDeletedMailbox() async throws {
        let (store, _, _, files) = try await setup()
        let owner = try XCTUnwrap(store.selectedID)
        let source = MailSummary(uid: 1, validity: 42, folder: "INBOX", subject: "交付", sender: "lin@example.test", replyAddress: "lin@example.test", date: Date(), unread: true)
        let reminder = MailWorkItem(account: owner, title: "提醒", due: Date(), source: source)
        try store.saveWork(reminder)
        let duplicate = MailWorkItem(account: owner, title: "同一封", due: Date(), source: source)
        XCTAssertEqual(try store.saveWork(duplicate), reminder)
        var changed = reminder; changed.finished = true
        try store.saveWork(changed, replacing: reminder)
        XCTAssertThrowsError(try store.saveWork(reminder, replacing: reminder))
        XCTAssertThrowsError(try store.removeWork(reminder))
        XCTAssertEqual(try store.workItems(account: owner), [changed])
        let row = LocatedMessage(accountID: owner, summary: source)
        XCTAssertNil(try store.cachedSource(row))
        try files.write(MailBody(text: "已缓存", html: nil), account: owner, key: "body:" + source.id)
        XCTAssertEqual(try store.cachedSource(row)?.text, "已缓存")
        XCTAssertTrue(source.unread)
        try store.removeAccount(owner)
        XCTAssertThrowsError(try store.saveWork(reminder))
        XCTAssertThrowsError(try store.cachedSource(row))
        XCTAssertNil(try files.read([MailWorkItem].self, account: owner, key: "work-items-v1"))
    }
}

extension MailCoreTests {
    func testFollowUpChecksSurviveRelaunchAndRejectStaleRecipientsBeforeSMTP() async throws {
        let (store, vault, service, files) = try await setup()
        let owner = try XCTUnwrap(store.selectedID)
        let person = "recipient@example.com"
        let task = MailWorkItem(account: owner, title: "交货", due: nil, kind: .followUp, people: [person], messageID: "<origin>")
        try store.saveWork(task)
        store.updateDraft { $0.followUp = FollowUpCheck(item: task, person: person); $0.cc = "other@example.com" }
        try store.saveDraft()
        let restored = MailStore(vault: vault, files: files, service: service)
        XCTAssertEqual(restored.draft.followUp, store.draft.followUp)
        do { try await restored.send(); XCTFail("收件人已变化") } catch { }
        restored.updateDraft { $0.cc = "" }
        try restored.removeWork(task)
        do { try await restored.send(); XCTFail("已删除跟进") } catch { }
        let count = await service.count()
        XCTAssertEqual(count, 0)
        XCTAssertEqual(restored.draft.state, .editing)
    }
}

extension MailCoreTests {
    func testLateReplyBetweenDraftAndConfirmationPreventsDelivery() async throws {
        let (store, _, service, _) = try await setup()
        let owner = try XCTUnwrap(store.selectedID), person = "recipient@example.com"
        let task = MailWorkItem(account: owner, title: "交货", due: nil, kind: .followUp, people: [person], messageID: "<order>")
        try store.saveWork(task)
        store.updateDraft { $0.followUp = FollowUpCheck(item: task, person: person) }
        var answer = MailSummary(uid: 3, validity: 1, folder: "INBOX", subject: "Re: 交货", sender: person, replyAddress: person,
                                 date: Date().addingTimeInterval(1), unread: true)
        answer.parentMessageID = "<order>"
        await service.arrive(answer)
        do { try await store.send(); XCTFail("对方已回复，不能再投递催办") }
        catch { XCTAssertTrue(error.localizedDescription.contains("新回复")) }
        let count = await service.count()
        XCTAssertEqual(count, 0)
        XCTAssertEqual(store.draft.state, .editing)
        XCTAssertEqual(store.messages.first?.unread, true)
    }
}
