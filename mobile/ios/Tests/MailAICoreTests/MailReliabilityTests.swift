import XCTest
@testable import MailAICore

@MainActor private final class ReliabilityVault: CredentialStorage {
    private var entries: [AccountCredential]
    init(_ entries: [AccountCredential]) { self.entries = entries }
    func load() throws -> [AccountCredential] { entries }
    func save(_ credentials: [AccountCredential]) throws { entries = credentials }
}

private actor ReliabilityTransport: MailService {
    var rows: [UUID: [MailSummary]] = [:]
    var failures = Set<UUID>()
    var failAfter: UInt32?
    var archiveSuspended = false
    var sendingRejected = false
    var active = 0, peak = 0, sent = 0, archived = 0, reads = 0
    func seed(_ items: [MailSummary], account: UUID) { rows[account] = items.sorted { $0.uid > $1.uid } }
    func fail(_ account: UUID) { failures.insert(account) }
    func interrupt(after: UInt32?) { failAfter = after }
    func suspendArchive(_ value: Bool) { archiveSuspended = value }
    func rejectEnvelope() { sendingRejected = true }
    func metrics() -> (peak: Int, sent: Int, archived: Int, reads: Int) { (peak, sent, archived, reads) }
    func validate(_ credential: AccountCredential) async throws {}
    func folders(_ credential: AccountCredential) async throws -> [MailFolder] { [.init(name: "INBOX")] }
    func summaries(_ credential: AccountCredential, folder: String, limit: Int) async throws -> [MailSummary] {
        active += 1; peak = max(peak, active); defer { active -= 1 }
        try await Task.sleep(for: .milliseconds(5))
        if failures.contains(credential.account.id) { throw MailConnectionFailure.timedOut }
        return Array((rows[credential.account.id] ?? []).prefix(limit))
    }
    func search(_ credential: AccountCredential, folder: String, query: String, limit: Int) async throws -> MailSearchResult {
        let items = try await summaries(credential, folder: folder, limit: limit)
        return .init(messages: items.filter { $0.subject.contains(query) }, total: items.count)
    }
    func arrivalPage(_ credential: AccountCredential, after cursor: MailNotificationLedger.Cursor?, limit: Int) async throws -> MailSearchResult {
        if let failAfter, failAfter == cursor?.uid { throw MailConnectionFailure.connectionClosed }
        let rows = try await summaries(credential, folder: "INBOX", limit: 10_000)
        let changed = rows.filter { $0.uid > (cursor?.uid ?? 0) }.sorted { $0.uid < $1.uid }
        let page = Array(changed.prefix(limit))
        return .init(messages: page, total: changed.count, nextUID: changed.count > limit ? page.last?.uid : nil)
    }
    func read(_ credential: AccountCredential, summary: MailSummary) async throws -> ReadResult {
        reads += 1
        try await Task.sleep(for: .milliseconds(40))
        return .init(body: .init(text: "合成内容", html: nil), markedRead: true)
    }
    func send(_ credential: AccountCredential, draft: MailDraft) async throws {
        if sendingRejected { throw SubmissionFailure(uncertain: false, rejectedRecipient: "rejected@example.test") }
        sent += 1
    }
    func archiveSent(_ credential: AccountCredential, draft: MailDraft) async throws {
        archived += 1
        while archiveSuspended { try await Task.sleep(for: .milliseconds(4)) }
    }
}

@MainActor final class MailReliabilityTests: XCTestCase {
    private var root: URL!
    private let service = ReliabilityTransport()
    private var files: MailFiles!
    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        files = try MailFiles(root: root)
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }
    private func entry() -> AccountCredential {
        var account = MailAccount()
        account.email = account.id.uuidString + "@example.test"; account.suggestServers()
        return .init(account: account, password: "synthetic-only")
    }
    private func item(_ n: Int, validity: UInt32 = 7) -> MailSummary {
        .init(uid: UInt32(n * 3), validity: validity, folder: "INBOX", subject: "测试 \(n)", sender: "synthetic@example.test",
              replyAddress: "synthetic@example.test", date: Date(timeIntervalSince1970: Double(n)), unread: true)
    }
    private func readyDraft(_ store: MailStore) {
        store.updateDraft { $0.text = "待核实的交付日期"; $0.to = "friend@example.test"; $0.subject = "合成测试" }
    }
    func testDisplayUsesDatesWhileOlderPagesUseUIDs() async throws {
        let entry = entry(), id = entry.account.id
        let store = MailStore(vault: ReliabilityVault([entry]), files: files, service: service)
        let reversed = (1...71).map { n -> MailSummary in
            var row = item(n); row.date = Date(timeIntervalSince1970: Double(100 - n)); return row
        }
        await service.seed(reversed, account: id)
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages.map(\.uid), (22...71).map { UInt32($0 * 3) })
        try await store.refreshAllInboxes(more: true)
        XCTAssertEqual(store.messages.map(\.uid), reversed.map(\.uid))
        XCTAssertEqual(try store.cachedInbox().map(\.summary.uid), reversed.map(\.uid))
        XCTAssertFalse(store.hasMore)
    }
    func testTenThousandHeaderSnapshotsReuseStorageAndInvalidateAfterWrite() async throws {
        let entry = entry(), id = entry.account.id, vault = ReliabilityVault([entry])
        let rows = (1...10_000).reversed().map { item($0) }
        try files.write(rows, account: id, key: "list:INBOX")
        let store = MailStore(vault: vault, files: files, service: service)
        let first = try store.cachedInbox()
        XCTAssertEqual(first.count, 10_000)
        for _ in 0..<5 {
            let copied = try store.cachedInbox()
            first.withUnsafeBufferPointer { a in
                copied.withUnsafeBufferPointer { b in XCTAssertEqual(a.baseAddress, b.baseAddress) }
            }
        }
        try files.write([item(1)], account: id, key: "list:INBOX")
        XCTAssertEqual(try store.cachedInbox().count, 1)
    }
    func testPreviewRedactionAndEmptyRebuildResetWithoutOldAlerts() throws {
        let id = UUID()
        var first = item(2)
        first.subject = "验证码 805336"
        var ledger = MailNotificationLedger()
        try ledger.observe(account: id, messages: [item(1)], permitted: true, preview: true)
        try ledger.observe(account: id, messages: [first], permitted: true, preview: true)
        XCTAssertFalse(try XCTUnwrap(ledger.pending.first?.subject).contains("805336"))
        try ledger.observe(account: id, messages: [], permitted: true, preview: true, validity: 8)
        XCTAssertTrue(ledger.pending.isEmpty)
        try ledger.observe(account: id, messages: [item(1, validity: 8)], permitted: true, preview: true)
        XCTAssertEqual(ledger.pending.map(\.target.uid), [3])
    }
    func testBoundedUnifiedRefreshKeepsFailedAccountAndSearchIsolatesOwners() async throws {
        let entries = [entry(), entry(), entry()], ids = entries.map { $0.account.id }
        try files.write([item(1)], account: ids[0], key: "list:INBOX")
        await service.fail(ids[0])
        for id in ids.suffix(2) { await service.seed([item(2)], account: id) }
        let store = MailStore(vault: ReliabilityVault(entries), files: files, service: service)
        try await store.refreshAllInboxes()
        let inbox = try store.cachedInbox()
        XCTAssertEqual(inbox.count, 3)
        XCTAssertEqual(Set(inbox.map(\.accountID)), Set(ids))
        XCTAssertNotNil(store.inboxFailures[ids[0]])
        let result = try await store.searchInboxes("测试")
        XCTAssertEqual(Set(result.map(\.accountID)), Set(ids.suffix(2)))
        XCTAssertEqual(Set(store.searchFailures.keys), [ids[0]])
        let stats = await service.metrics()
        XCTAssertEqual(stats.peak, 2); XCTAssertEqual(stats.reads, 0)
    }
    func testVerificationOfAnotherInboxDoesNotSwitchAccountsOrReadMail() async throws {
        let first = entry(), other = entry(), id = other.account.id
        let store = MailStore(vault: ReliabilityVault([first, other]), files: files, service: service)
        readyDraft(store)
        let draft = store.draft
        await service.seed((1...80).map { item($0) }, account: id)
        try await store.refreshInbox(account: id)
        XCTAssertEqual(store.selectedID, first.account.id); XCTAssertEqual(store.draft, draft)
        XCTAssertTrue(store.messages.isEmpty); XCTAssertTrue(store.contacts.isEmpty)
        XCTAssertTrue(store.inboxHasMore(account: id))
        XCTAssertEqual(try store.cachedInbox().count, 50)
        let stats = await service.metrics(); XCTAssertEqual(stats.reads, 0)
        await service.fail(id)
        do { try await store.refreshInbox(account: id); XCTFail("Cannot verify stale inbox") }
        catch { XCTAssertEqual(error as? MailConnectionFailure, .timedOut) }
        XCTAssertNotNil(store.inboxFailures[id])
        XCTAssertEqual(try store.cachedInbox().count, 50)
    }
    func testOfflineEightyWithSparseUIDsBackfillsAndUIDValidityRebases() async throws {
        let entry = entry(), id = entry.account.id
        let store = MailStore(vault: ReliabilityVault([entry]), files: files, service: service)
        await service.seed((1...50).map { item($0) }, account: id)
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages.count, 50)
        await service.seed((1...130).map { item($0) }, account: id)
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages.map(\.uid), (1...130).reversed().map { UInt32($0 * 3) })
        let disk = try files.read([MailSummary].self, account: id, key: "list:INBOX")
        XCTAssertEqual(disk, store.messages)
        await service.seed([item(1, validity: 8)], account: id)
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages, [item(1, validity: 8)])
        XCTAssertFalse(store.hasMore)
    }
    func testPagingBeyondFiveHundredAndNotificationOutsideFirstPage() async throws {
        let entry = entry(), id = entry.account.id
        let store = MailStore(vault: ReliabilityVault([entry]), files: files, service: service)
        await service.seed((1...523).map { item($0) }, account: id)
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages.count, 50)
        let target = try await store.messageForNotification(.init(accountID: id, uid: 3, validity: 7))
        XCTAssertEqual(target?.uid, 3)
        _ = try await store.body(for: XCTUnwrap(target))
        try await store.refreshAllInboxes()
        XCTAssertEqual(store.messages.last?.uid, 3)
        XCTAssertEqual(store.messages.count, 51)
        for _ in 0..<10 { try await store.refreshAllInboxes(more: true) }
        XCTAssertEqual(store.messages.count, 523)
        XCTAssertEqual(Set(store.messages.map(\.uid)).count, 523)
        XCTAssertFalse(store.hasMore); XCTAssertFalse(store.unifiedHasMore)
    }
    func testNotificationInterruptionResumesWithoutDuplicateOrLostUIDs() async throws {
        let entry = entry(), id = entry.account.id
        let file = try MailNotificationFile(root: root)
        var ledger = MailNotificationLedger(), delivered: [UInt32] = []
        try ledger.observe(account: id, messages: [item(1)], permitted: true, preview: false)
        try file.save(ledger)
        await service.seed((1...451).map { item($0) }, account: id)
        await service.interrupt(after: 201 * 3)
        for _ in 0..<2 {
            let result = try await MailNotificationCheck.run(credentials: [entry], service: service, file: file, permitted: true, preview: false) { batch in
                delivered += batch.map(\.target.uid)
            }
            if delivered.count == 200 {
                XCTAssertEqual(result.failedAccounts, 1)
                XCTAssertEqual(try file.load().cursors[id]?.uid, 201 * 3)
                await service.interrupt(after: nil)
            }
        }
        XCTAssertEqual(delivered.count, 450)
        XCTAssertEqual(Set(delivered), Set((2...451).map { UInt32($0 * 3) }))
        XCTAssertTrue(try file.load().pending.isEmpty)
    }
    func testCancellationBeforeSMTPAndArchiveIndependentOfNewDraft() async throws {
        let entry = entry(), vault = ReliabilityVault([entry]), store = MailStore(vault: vault, files: files, service: service)
        readyDraft(store)
        let first = store.draft
        let send = Task { try await store.send(undoSeconds: 5) }
        for _ in 0..<100 where !store.canCancelSubmission { try await Task.sleep(for: .milliseconds(2)) }
        XCTAssertTrue(store.canCancelSubmission)
        try await store.send()
        store.cancelSubmission(); try await send.value
        XCTAssertEqual(store.draft, first)
        let before = await service.metrics(); XCTAssertEqual(before.sent, 0)
        await service.suspendArchive(true)
        let timeout = Task { try await Task.sleep(for: .seconds(2)); await service.suspendArchive(false) }
        defer { timeout.cancel() }
        try await store.send()
        XCTAssertTrue(store.archivingSentCopy)
        XCTAssertFalse(store.sending); XCTAssertFalse(store.canCancelSubmission)
        XCTAssertEqual(store.draft.state, .sent)
        try store.newDraft(); store.updateDraft { $0.text = "另一封信" }
        await service.suspendArchive(false)
        for _ in 0..<100 where store.drafts.first(where: { $0.id == first.id })?.sentCopyPending == true { try await Task.sleep(for: .milliseconds(4)) }
        let recovered = MailStore(vault: vault, files: files, service: service)
        XCTAssertEqual(recovered.draft.text, "另一封信")
        XCTAssertEqual(recovered.drafts.first(where: { $0.id == first.id })?.sentCopyPending, false)
        let after = await service.metrics(); XCTAssertEqual(after.sent, 1); XCTAssertEqual(after.archived, 1)
    }
    func testSameLengthAttachmentReplacementBlocksSendAndRejectionPreservesDraft() async throws {
        let entry = entry(), store = MailStore(vault: ReliabilityVault([entry]), files: files, service: service)
        readyDraft(store)
        try store.addAttachment(name: "合成.txt", mimeType: "text/plain", data: Data("first".utf8))
        let key = try XCTUnwrap(store.draft.attachments.first?.localReference)
        try files.writeData(Data("other".utf8), account: entry.account.id, key: "attachment:" + key)
        do { try await store.send(); XCTFail("Changed file must not send") }
        catch { XCTAssertTrue(error.localizedDescription.contains("附件")) }
        store.updateDraft { $0.attachments = [] }
        await service.rejectEnvelope()
        do { try await store.send(); XCTFail("Rejected envelope cannot be accepted") }
        catch { XCTAssertTrue(error.localizedDescription.contains("rejected@example.test")) }
        XCTAssertEqual(store.draft.state, .editing)
        let stats = await service.metrics(); XCTAssertEqual(stats.sent, 0); XCTAssertEqual(stats.archived, 0)
    }
    func testAccountRemovalDropsLateReadAndPrivatePreviewOnlyForRemovedAccount() async throws {
        let first = entry(), second = entry()
        let store = MailStore(vault: ReliabilityVault([first, second]), files: files, service: service)
        let target = item(1)
        let read = Task { try await store.body(for: target) }
        for _ in 0..<100 {
            if await service.metrics().reads > 0 { break }
            try await Task.sleep(for: .milliseconds(1))
        }
        let preview = try MailFiles.previewURL(name: "synthetic.txt", data: Data(), account: first.account.id)
        let other = try MailFiles.previewURL(name: "synthetic.txt", data: Data(), account: second.account.id)
        let recent = "mail.recentSearch." + first.account.id.uuidString + ".INBOX"
        UserDefaults.standard.set(["synthetic"], forKey: recent)
        defer { UserDefaults.standard.removeObject(forKey: recent); try? files.remove(account: second.account.id) }
        try store.removeAccount(first.account.id)
        do { _ = try await read.value; XCTFail("Late read must be discarded") } catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(first.account.id.uuidString).path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: preview.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: other.path))
        XCTAssertNil(UserDefaults.standard.object(forKey: recent))
    }
}
