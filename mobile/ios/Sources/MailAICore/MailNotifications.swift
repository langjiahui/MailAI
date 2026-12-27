import Foundation

public struct MailNotificationTarget: Codable, Equatable, Sendable {
    public let accountID: UUID
    public let uid: UInt32
    public let validity: UInt32
    public init(accountID: UUID, uid: UInt32, validity: UInt32) { self.accountID = accountID; self.uid = uid; self.validity = validity }
    public var identifier: String { "mail." + accountID.uuidString + ".\(validity).\(uid)" }
}
public struct MailNotice: Codable, Equatable, Sendable {
    public let target: MailNotificationTarget
    public var sender: String?
    public var subject: String?
    public init(accountID: UUID, summary: MailSummary, preview: Bool) {
        target = .init(accountID: accountID, uid: summary.uid, validity: summary.validity)
        sender = preview ? MailChecks.protectedText(summary.senderName ?? summary.sender) : nil
        subject = preview ? MailChecks.protectedText(summary.subject) : nil
    }
}
public struct MailNotificationLedger: Codable, Sendable {
    public struct Cursor: Codable, Equatable, Sendable { public var validity: UInt32?; public var uid: UInt32 }
    public private(set) var cursors: [UUID: Cursor] = [:]
    public private(set) var pending: [MailNotice] = []
    public init() {}
    public mutating func retainAccounts(_ ids: Set<UUID>) { cursors = cursors.filter { ids.contains($0.key) }; pending.removeAll { !ids.contains($0.target.accountID) } }
    public mutating func hidePreviews() { for i in pending.indices { pending[i].sender = nil; pending[i].subject = nil } }
    mutating func sanitizePreviews() {
        for i in pending.indices {
            pending[i].sender = pending[i].sender.map(MailChecks.protectedText)
            pending[i].subject = pending[i].subject.map(MailChecks.protectedText)
        }
    }
    public mutating func observe(account: UUID, messages: [MailSummary], permitted: Bool, preview: Bool, validity: UInt32? = nil) throws {
        guard messages.allSatisfy({ $0.folder == "INBOX" && $0.uid > 0 }), Set(messages.map(\.validity)).count <= 1 else { throw MailFailure.changedMailbox }
        let newest = messages.max { $0.uid < $1.uid }
        let previous = cursors[account]
        // Empty first checks still establish a baseline; later first mail must alert.
        guard let newest else {
            let reset = validity != nil && previous?.validity != validity
            if previous == nil || reset { cursors[account] = Cursor(validity: validity, uid: 0) }
            if !permitted || reset { pending.removeAll { $0.target.accountID == account } }
            return
        }
        let changed = previous?.validity != nil && previous?.validity != newest.validity
        if changed || !permitted { pending.removeAll { $0.target.accountID == account } }
        if let previous, !changed, permitted {
            var seen = Set(pending.map { $0.target.identifier })
            for item in messages.filter({ $0.uid > previous.uid && $0.unread }).sorted(by: { $0.uid < $1.uid }) {
                let notice = MailNotice(accountID: account, summary: item, preview: preview)
                if seen.insert(notice.target.identifier).inserted { pending.append(notice) }
            }
        }
        // A truncated/stale response cannot move the cursor backwards.
        cursors[account] = Cursor(validity: newest.validity, uid: changed ? newest.uid : max(previous?.uid ?? 0, newest.uid))
        if !preview { hidePreviews() }
    }
    public mutating func acknowledge(_ notices: [MailNotice]) { let ids = Set(notices.map { $0.target.identifier }); pending.removeAll { ids.contains($0.target.identifier) } }
}

/// Contains only notification cursors and opt-in preview text, never credentials,
/// mail bodies, attachments or drafts. The main MailFiles protection is unchanged.
public final class MailNotificationFile {
    public let url: URL
    public init(root: URL? = nil) throws {
        let root = try root ?? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("MailAI-Notifications", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var directory = root; var values = URLResourceValues(); values.isExcludedFromBackup = true; try directory.setResourceValues(values)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: root.path)
        #endif
        url = root.appendingPathComponent("state.json")
    }
    public func load() throws -> MailNotificationLedger {
        guard FileManager.default.fileExists(atPath: url.path) else { return MailNotificationLedger() }
        return try JSONDecoder().decode(MailNotificationLedger.self, from: Data(contentsOf: url))
    }
    public func save(_ ledger: MailNotificationLedger) throws {
        let data = try JSONEncoder().encode(ledger)
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
    public func remove() throws { if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) } }
}

@MainActor public enum MailNotificationCheck {
    public struct Result: Sendable {
        public var checkedAccounts = 0
        public var failedAccounts = 0
        public var submittedMessages = 0
        public var deliveryFailures = 0
        public var deferredAccounts = 0
        public var hasNewHeaders = false
    }
    public static func run(credentials: [AccountCredential], service: any MailService, file: MailNotificationFile, permitted: Bool, preview: Bool,
                           current: @MainActor () -> Bool = { true },
                           deliver: @MainActor ([MailNotice]) async throws -> Void) async throws -> Result {
        try Task.checkCancellation()
        guard current() else { throw CancellationError() }
        var ledger = try file.load(), result = Result()
        ledger.retainAccounts(Set(credentials.map { $0.account.id }))
        if preview { ledger.sanitizePreviews() } else { ledger.hidePreviews() }
        if !permitted { ledger.acknowledge(ledger.pending) }
        try file.save(ledger)
        // Fetch at most two accounts concurrently. One task per account at a
        // time, in round-robin order, and only this coordinator mutates disk.
        var seen = Set<UUID>()
        var queue = credentials.filter { seen.insert($0.account.id).inserted }.map { ($0, 0) }
        try await withThrowingTaskGroup(of: (AccountCredential, Int, MailSearchResult?).self) { group in
            var running = 0
            while !queue.isEmpty || running > 0 {
                try Task.checkCancellation()
                guard current() else { throw CancellationError() }
                while !queue.isEmpty && running < 2 {
                    let (entry, pageIndex) = queue.removeFirst()
                    let cursor = ledger.cursors[entry.account.id]
                    group.addTask {
                        do {
                            let page = try await service.arrivalPage(entry, after: cursor, limit: 200)
                            return (entry, pageIndex, page)
                        } catch {
                            try Task.checkCancellation()
                            return (entry, pageIndex, nil)
                        }
                    }
                    running += 1
                }
                guard let (entry, pageIndex, fetched) = try await group.next() else { break }
                running -= 1
                try Task.checkCancellation()
                guard current() else { throw CancellationError() }
                let account = entry.account.id
                guard let page = fetched else { result.failedAccounts += 1; continue }
                let cursor = ledger.cursors[account]
                if let next = page.nextUID, next <= (cursor?.uid ?? 0) || next != page.messages.map(\.uid).max() {
                    result.failedAccounts += 1; continue
                }
                do {
                    try ledger.observe(account: account, messages: page.messages, permitted: permitted,
                                       preview: preview, validity: page.validity)
                } catch { result.failedAccounts += 1; continue }
                // Never advance past an uncommitted page. A task expiration,
                // disconnect or disk error resumes from the preceding checkpoint.
                if cursor != ledger.cursors[account] {
                    try file.save(ledger)
                    if cursor != nil { result.hasNewHeaders = true }
                }
                if page.nextUID == nil { result.checkedAccounts += 1 }
                else if pageIndex < 7 { queue.append((entry, pageIndex + 1)) }
                else { result.deferredAccounts += 1 }
            }
        }
        if permitted {
            for account in Set(ledger.pending.map { $0.target.accountID }).sorted(by: { $0.uuidString < $1.uuidString }) {
                try Task.checkCancellation()
                guard current() else { throw CancellationError() }
                let batch = ledger.pending.filter { $0.target.accountID == account }
                do {
                    try await deliver(batch); try Task.checkCancellation()
                    guard current() else { throw CancellationError() }
                    ledger.acknowledge(batch); try file.save(ledger); result.submittedMessages += batch.count
                } catch {
                    try Task.checkCancellation()
                    guard current() else { throw CancellationError() }
                    result.deliveryFailures += 1
                }
            }
        }
        return result
    }
}
