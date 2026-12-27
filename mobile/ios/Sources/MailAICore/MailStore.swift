import Foundation
import Observation
import CryptoKit

public struct ReadResult: Sendable {
    public var body: MailBody
    public var markedRead: Bool
    public init(body: MailBody, markedRead: Bool) { self.body = body; self.markedRead = markedRead }
}

public struct SubmissionFailure: Error, Sendable {
    public var uncertain: Bool
    public var connectionFailure: MailConnectionFailure?
    public var rejectedRecipient: String?
    public init(uncertain: Bool, connectionFailure: MailConnectionFailure? = nil, rejectedRecipient: String? = nil) {
        self.rejectedRecipient = rejectedRecipient
        self.uncertain = uncertain; self.connectionFailure = connectionFailure
    }
}

public struct MailboxHead: Sendable {
    public let folders: [MailFolder]?
    public let messages: [MailSummary]
    public let liveUIDs: Set<UInt32>?
    public init(folders: [MailFolder]?, messages: [MailSummary], liveUIDs: Set<UInt32>? = nil) {
        self.folders = folders; self.messages = messages; self.liveUIDs = liveUIDs
    }
}

public protocol MailService: Sendable {
    func mailboxHead(_ credential: AccountCredential, folder: String, limit: Int, includeFolders: Bool, cached: [MailSummary]) async throws -> MailboxHead
    func validate(_ credential: AccountCredential) async throws
    func mailboxSnapshot(_ credential: AccountCredential, folder: String, limit: Int)
        async throws -> (folders: [MailFolder], messages: [MailSummary])
    func olderMessages(_ credential: AccountCredential, folder: String, before: UInt32, validity: UInt32, limit: Int) async throws -> MailSearchResult
    func arrivalPage(_ credential: AccountCredential, after cursor: MailNotificationLedger.Cursor?, limit: Int) async throws -> MailSearchResult
    func notificationMessage(_ credential: AccountCredential, target: MailNotificationTarget) async throws -> MailSummary?
    func folders(_ credential: AccountCredential) async throws -> [MailFolder]
    func summaries(_ credential: AccountCredential, folder: String, limit: Int) async throws -> [MailSummary]
    func read(_ credential: AccountCredential, summary: MailSummary) async throws -> ReadResult
    func send(_ credential: AccountCredential, draft: MailDraft) async throws
    func attachment(_ credential: AccountCredential, summary: MailSummary, attachment: MailAttachment) async throws -> Data
    func perform(_ credential: AccountCredential, summaries: [MailSummary], action: MailAction) async throws
    func search(_ credential: AccountCredential, folder: String, query: String, limit: Int) async throws -> MailSearchResult
    func correspondence(_ credential: AccountCredential, folder: String, address: String, limit: Int) async throws -> MailSearchResult
    func correspondencePage(_ credential: AccountCredential, folder: String, address: String, beforeUID: UInt32?, limit: Int) async throws -> MailSearchResult
    func archiveSent(_ credential: AccountCredential, draft: MailDraft) async throws
    func move(_ credential: AccountCredential, summaries: [MailSummary], to folder: String) async throws -> [MailSummary]?
}
public extension MailService {
    func mailboxHead(_ credential: AccountCredential, folder: String, limit: Int, includeFolders: Bool, cached: [MailSummary]) async throws -> MailboxHead {
        if includeFolders {
            let snapshot = try await mailboxSnapshot(credential, folder: folder, limit: limit)
            return MailboxHead(folders: snapshot.folders, messages: snapshot.messages)
        }
        return MailboxHead(folders: nil, messages: try await summaries(credential, folder: folder, limit: limit))
    }

    // Snapshot-only transports (previews and legacy adapters) must never advance
    // a cursor over an unverified gap. Production uses bounded UID queries.
    func olderMessages(_ credential: AccountCredential, folder: String, before: UInt32, validity: UInt32, limit: Int) async throws -> MailSearchResult {
        let items = try await summaries(credential, folder: folder, limit: Int.max)
        guard items.allSatisfy({ $0.validity == validity && $0.folder == folder }) else { throw MailFailure.changedMailbox }
        let older = items.filter { $0.uid < before }.sorted { $0.uid > $1.uid }
        let page = Array(older.prefix(limit))
        return .init(messages: page, total: items.count, nextUID: older.count > limit ? page.last?.uid : nil)
    }
    func arrivalPage(_ credential: AccountCredential, after cursor: MailNotificationLedger.Cursor?, limit: Int) async throws -> MailSearchResult {
        let items = try await summaries(credential, folder: "INBOX", limit: cursor == nil ? limit : Int.max)
        guard let cursor, cursor.validity == nil || cursor.validity == items.first?.validity else {
            return .init(messages: items, total: items.count)
        }
        let delta = items.filter { $0.uid > cursor.uid }.sorted { $0.uid < $1.uid }
        let page = Array(delta.prefix(limit))
        return .init(messages: page, total: delta.count, nextUID: delta.count > limit ? page.last?.uid : nil)
    }
    func notificationMessage(_ credential: AccountCredential, target: MailNotificationTarget) async throws -> MailSummary? {
        try await summaries(credential, folder: "INBOX", limit: Int.max).first { $0.uid == target.uid && $0.validity == target.validity }
    }

    func mailboxSnapshot(_ credential: AccountCredential, folder: String, limit: Int)
        async throws -> (folders: [MailFolder], messages: [MailSummary]) {
        let folders = try await folders(credential)
        let messages = try await summaries(credential, folder: folder, limit: limit)
        return (folders, messages)
    }

    func correspondencePage(_ credential: AccountCredential, folder: String, address: String, beforeUID: UInt32?, limit: Int) async throws -> MailSearchResult {
        guard beforeUID == nil else { throw MailFailure.invalid(String(localized: "当前服务不支持继续加载往来邮件。")) }
        let result = try await correspondence(credential, folder: folder, address: address, limit: limit)
        guard result.total <= limit || result.nextUID != nil else { throw MailFailure.invalid(String(localized: "查询尚未完整，不能选择全部往来。")) }
        return result
    }
    func move(_ credential: AccountCredential, summaries: [MailSummary], to folder: String) async throws -> [MailSummary]? {
        try await perform(credential, summaries: summaries, action: .move(folder)); return nil
    }
    func attachment(_ credential: AccountCredential, summary: MailSummary, attachment: MailAttachment) async throws -> Data { throw MailFailure.invalid(String(localized: "当前服务不支持附件下载。")) }
    func perform(_ credential: AccountCredential, summaries: [MailSummary], action: MailAction) async throws { throw MailFailure.invalid(String(localized: "当前服务不支持邮件整理。")) }
    func search(_ credential: AccountCredential, folder: String, query: String, limit: Int) async throws -> MailSearchResult { throw MailFailure.invalid(String(localized: "当前服务不支持服务器搜索。")) }
    func correspondence(_ credential: AccountCredential, folder: String, address: String, limit: Int) async throws -> MailSearchResult { throw MailFailure.invalid(String(localized: "当前服务不支持往来邮件查询。")) }
    func archiveSent(_ credential: AccountCredential, draft: MailDraft) async throws { throw MailFailure.invalid(String(localized: "已发送副本尚未保存。邮件已提交，请勿重复发送。")) }
}

@MainActor @Observable public final class MailStore {
    public private(set) var startupReady = false
    public private(set) var accounts: [MailAccount] = []
    public private(set) var selectedID: UUID?
    public private(set) var folders: [MailFolder] = [.init(name: "INBOX")]
    public private(set) var folder = "INBOX"
    public private(set) var messages: [MailSummary] = []
    public private(set) var draft = MailDraft()
    public private(set) var busy = false
    public private(set) var sending = false
    public var canCancelSubmission: Bool { submissionDelay != nil }
    private var submissionDelay: Task<Void, Error>?
    private var archiveTasks: [String: Task<Void, Never>] = [:]
    public var archivingSentCopy: Bool {
        guard let selectedID else { return false }
        return archiveTasks[selectedID.uuidString + ":" + draft.id] != nil
    }
    @ObservationIgnored private var pendingDraftWrite: Task<Void, Never>?
    public private(set) var draftSaveFailed = false
    public private(set) var lastRefresh: Date?
    public private(set) var drafts: [MailDraft] = []
    public private(set) var contacts: [MailContact] = []
    public private(set) var operating = false
    public private(set) var searchTotal = 0
    public private(set) var undoID: UUID?
    public private(set) var undoTitle = ""
    @ObservationIgnored private var undoAccount: UUID?
    @ObservationIgnored private var undoExpiry = Date.distantPast
    @ObservationIgnored private var undoActions: [(MailAction, [MailSummary])] = []
    public var error: String?
    @ObservationIgnored private let vault: CredentialStorage
    @ObservationIgnored let files: MailFiles
    @ObservationIgnored private let service: any MailService
    @ObservationIgnored private var credentials: [AccountCredential] = []
    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var generation = UUID()
    private static let pageSize = 50
    public private(set) var hasMore = false
    public private(set) var inboxFailures: [UUID: String] = [:]
    public private(set) var searchFailures: [UUID: String] = [:]
    private var inboxMore: [UUID: Bool] = [:]
    private var verifyingInboxes = Set<UUID>()
    private var provisionalInboxes: [UUID: [MailSummary]] = [:]
    @ObservationIgnored private var combinedInbox: (revision: UUID, ids: [UUID], items: [LocatedMessage])?
    private var searchGeneration = UUID()
    private var selectedGeneration = UUID()
    private var notificationRow: MailSummary?
    public var unifiedHasMore: Bool { accounts.contains { inboxMore[$0.id] ?? true } }

    public init(vault: CredentialStorage, files: MailFiles, service: any MailService) {
        self.vault = vault; self.files = files; self.service = service
        do {
            credentials = try vault.load(); accounts = credentials.map(\.account)
            if let first = accounts.first { try selectAccount(first.id) }
            startupReady = true
        } catch { self.error = String(localized: "本地数据读取失败：\(error.localizedDescription)") }
    }
    public var selected: MailAccount? { accounts.first { $0.id == selectedID } }
    private func credential() throws -> AccountCredential {
        guard let value = credentials.first(where: { $0.account.id == selectedID }) else { throw MailFailure.missingPassword }
        return value
    }
    public func addAccount(_ input: MailAccount, password: String) async throws {
        let account = try input.validated()
        guard !password.isEmpty else { throw MailFailure.invalid(String(localized: "请填写密码或邮箱授权码。")) }
        guard !accounts.contains(where: { $0.email.lowercased() == account.email.lowercased() }) else {
            throw MailFailure.invalid(String(localized: "这个邮箱已添加，请在账号设置编辑配置。"))
        }
        let entry = AccountCredential(account: account, password: password)
        try await service.validate(entry)
        try Task.checkCancellation()
        guard !sending, !operating, !accounts.contains(where: { $0.id == account.id || $0.email.caseInsensitiveCompare(account.email) == .orderedSame }) else {
            throw MailFailure.invalid(String(localized: "邮箱或发送状态已变化，请核对后重试。"))
        }
        if draftSaveFailed || pendingDraftWrite != nil { try saveDraft() }
        let updated = credentials + [entry]
        try vault.save(updated)
        credentials = updated; accounts = updated.map(\.account)
        try selectAccount(account.id)
        refresh()
    }
    public func selectAccount(_ id: UUID) throws {
        guard !sending, !operating else { throw MailFailure.invalid(String(localized: "请等待当前邮件操作结束后切换账号。")) }
        if draftSaveFailed || pendingDraftWrite != nil { try saveDraft() }
        guard credentials.contains(where: { $0.account.id == id }) else { throw MailFailure.missingPassword }
        cancelRefresh(); searchGeneration = UUID(); selectedGeneration = UUID(); clearUndo(); selectedID = id; folder = "INBOX"; draft = MailDraft(); draftSaveFailed = false
        folders = try files.read([MailFolder].self, account: id, key: "folders") ?? [.init(name: "INBOX")]
        try loadCache()
        draft = try files.read(MailDraft.self, account: id, key: "draft") ?? MailDraft()
        if draft.identifier == nil { draft.identifier = UUID().uuidString }
        draft.recoverAfterInterruption()
        drafts = try files.read([MailDraft].self, account: id, key: "drafts-v2") ?? []
        contacts = try files.read([MailContact].self, account: id, key: "contacts") ?? []
        try persistDraft()
        try learnContacts(messages.flatMap(\.contactAddresses), account: id)
    }
    public func selectFolder(_ name: String) throws {
        cancelRefresh(); folder = name; try loadCache()
        if let id = selectedID { try learnContacts(messages.flatMap(\.contactAddresses), account: id) }
        refresh()
    }
    // UIDs define synchronization and pagination, never chronological order.
    nonisolated private static func newestFirst(_ a: MailSummary, _ b: MailSummary) -> Bool {
        if a.date == b.date { return a.uid > b.uid }
        return (a.date ?? .distantPast) > (b.date ?? .distantPast)
    }
    private func loadCache() throws {
        notificationRow = nil; messages = []; lastRefresh = nil
        if let id = selectedID {
            let values = folder == "INBOX" ? try files.inbox(account: id) : (try files.read([MailSummary].self, account: id, key: "list:" + folder) ?? [])
            messages = values.sorted(by: Self.newestFirst)
        }
        hasMore = messages.count >= Self.pageSize
    }
    public func cancelRefresh() {
        generation = UUID(); syncTask?.cancel(); syncTask = nil; busy = false
        provisionalInboxes.removeAll()
    }
    public func refresh(more: Bool = false) {
        guard let entry = try? credential(), !more || hasMore else { return }
        cancelRefresh()
        let token = generation, folder = self.folder
        busy = true
        syncTask = Task { [weak self] in
            guard let self else { return }
            do {
                try await reload(entry, folder: folder, more: more, includeFolders: true, token: token)
                if self.error?.hasPrefix(String(localized: "收信失败，已保留缓存。")) == true { self.error = nil }
            } catch {
                if generation == token, !Task.isCancelled {
                    self.error = String(localized: "收信失败，已保留缓存。") + Self.failureText(error)
                }
            }
            if generation == token { busy = false }
        }
    }
    private static func failureText(_ error: Error) -> String {
        (error as? MailConnectionFailure)?.localizedDescription ?? String(localized: "请检查服务器、证书与授权码后重试。")
    }
    private func checkCurrent(_ entry: AccountCredential, token: UUID) throws {
        try Task.checkCancellation()
        guard generation == token, accounts.contains(entry.account) else { throw CancellationError() }
    }
    private func reload(_ entry: AccountCredential, folder: String, more: Bool, includeFolders: Bool, token: UUID, learn: Bool = true) async throws {
        try checkCurrent(entry, token: token)
        let account = entry.account.id, pageSize = Self.pageSize, key = "list:" + folder
        let cache = files
        let cached = try await Task.detached(priority: .userInitiated) {
            folder == "INBOX" ? try cache.inbox(account: account) : (try cache.read([MailSummary].self, account: account, key: key) ?? [])
        }.value
        try checkCurrent(entry, token: token)
        let selected = selectedID == account && self.folder == folder
        var list: [MailSummary], moreAvailable: Bool
        if more, let last = cached.min(by: { $0.uid < $1.uid }) {
            let page = try await service.olderMessages(entry, folder: folder, before: last.uid, validity: last.validity, limit: pageSize)
            try checkCurrent(entry, token: token)
            guard page.messages.allSatisfy({ $0.uid < last.uid && $0.validity == last.validity && $0.folder == folder }),
                  page.nextUID == nil || !page.messages.isEmpty else { throw MailFailure.changedMailbox }
            list = cached + page.messages
            moreAvailable = page.nextUID != nil
        } else {
            let head = try await service.mailboxHead(entry, folder: folder, limit: pageSize + 1,
                                                     includeFolders: includeFolders, cached: cached)
            try checkCurrent(entry, token: token)
            if let folders = head.folders {
                try files.write(folders, account: account, key: "folders")
                if selected { self.folders = folders }
            }
            if let pin = notificationRow, selected, let live = head.liveUIDs, !live.contains(pin.uid) { notificationRow = nil }
            let newest = head.messages.sorted { $0.uid > $1.uid }
            guard newest.allSatisfy({ $0.folder == folder && $0.uid > 0 && $0.validity == newest.first?.validity }),
                  Set(newest.map(\.uid)).count == newest.count else { throw MailFailure.changedMailbox }
            list = Array(newest.prefix(pageSize))
            moreAvailable = newest.count > pageSize
            if moreAvailable, let last = list.last {
                let retained = cached.filter { $0.validity == last.validity && $0.folder == folder }
                if let anchor = retained.map(\.uid).max(), anchor < last.uid {
                    // Make the first page visible right away, but never make a
                    // partially bridged page the next durable high-water mark.
                    if selected && learn { messages = list.sorted(by: Self.newestFirst) }
                    if learn && folder == "INBOX" { provisionalInboxes[account] = list; lastRefresh = Date() }
                    var before = last.uid
                    while before > anchor {
                        let page = try await service.olderMessages(entry, folder: folder, before: before, validity: last.validity, limit: 200)
                        try checkCurrent(entry, token: token)
                        guard page.messages.allSatisfy({ $0.uid < before && $0.validity == last.validity && $0.folder == folder }) else { throw MailFailure.changedMailbox }
                        list += page.messages.filter { $0.uid > anchor }
                        guard let next = page.nextUID else { break }
                        guard next < before, next == page.messages.map(\.uid).min() else { throw MailFailure.changedMailbox }
                        before = next
                    }
                }
                // Keep previously loaded history only for this mailbox generation.
                // A UID index excludes messages deleted/moved from another device.
                let boundary = list.last?.uid ?? last.uid
                list += retained.filter { $0.uid < boundary && (head.liveUIDs?.contains($0.uid) ?? true) }
                if let live = head.liveUIDs { moreAvailable = live.count > list.count }
            }
        }
        var seen = Set<String>()
        list = list.filter { seen.insert($0.id).inserted }.sorted { $0.uid > $1.uid }
        let cachedByID = Dictionary(cached.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for i in list.indices {
            guard let previous = cachedByID[list[i].id] else { continue }
            if list[i].preview == nil { list[i].preview = previous.preview }
            if list[i].hasAttachments == nil { list[i].hasAttachments = previous.hasAttachments }
        }
        try checkCurrent(entry, token: token)
        if list != cached { try files.write(list, account: account, key: key) }
        if selected {
            if list != cached || messages.count != list.count || notificationRow != nil {
                messages = list.sorted(by: Self.newestFirst)
            }
            hasMore = moreAvailable
            if let pinned = notificationRow {
                if seen.contains(pinned.id) || pinned.validity != list.first?.validity || !moreAvailable {
                    notificationRow = nil
                } else {
                    messages.append(pinned); messages.sort(by: Self.newestFirst)
                }
            }
        }
        if folder == "INBOX" {
            inboxFailures[account] = nil; inboxMore[account] = moreAvailable; provisionalInboxes[account] = nil
        }
        lastRefresh = Date()
        if learn, list != cached { try? learnContacts(list.prefix(pageSize).flatMap(\.contactAddresses), account: account) }
    }
    private func saveCurrentList(account: UUID) throws {
        // A message reached via a notification can be far below the loaded
        // window. It must not become the pagination cursor and skip intervening UIDs.
        var rows = messages
        if let pin = notificationRow {
            notificationRow = messages.first { $0.id == pin.id }
            rows.removeAll { $0.id == pin.id }
        }
        try files.write(rows.sorted { $0.uid > $1.uid }, account: account, key: "list:" + folder)
    }
    public func body(for summary: MailSummary, refreshMetadata: Bool = false) async throws -> MailBody {
        let entry = try credential()
        if let cached = try files.read(MailBody.self, account: entry.account.id, key: "body:" + summary.id), !refreshMetadata || cached.attachments != nil {
            try? learnContacts(summary.contactAddresses + (cached.recipients ?? []) + (cached.carbonCopies ?? []), account: entry.account.id)
            return cached
        }
        let selection = selectedGeneration
        let result = try await service.read(entry, summary: summary)
        try Task.checkCancellation()
        guard selectedGeneration == selection, selectedID == entry.account.id, accounts.contains(entry.account) else { throw CancellationError() }
        try files.write(result.body, account: entry.account.id, key: "body:" + summary.id)
        try? learnContacts(summary.contactAddresses + (result.body.recipients ?? []) + (result.body.carbonCopies ?? []), account: entry.account.id)
        if selectedID == entry.account.id, folder == summary.folder, result.markedRead,
           let index = messages.firstIndex(where: { $0.id == summary.id }) {
            messages[index].unread = false
            messages[index].preview = String(result.body.text.replacingOccurrences(of: "\n", with: " ").prefix(180))
            try saveCurrentList(account: entry.account.id)
        }
        return result.body
    }
    public func markReadIfNeeded(_ summary: MailSummary) async throws {
        let entry = try credential()
        guard messages.first(where: { $0.id == summary.id })?.unread == true else { return }
        try await service.perform(entry, summaries: [summary], action: .read(true)); try Task.checkCancellation()
        guard selectedID == entry.account.id, folder == summary.folder, let index = messages.firstIndex(where: { $0.id == summary.id }) else { return }
        messages[index].unread = false
        try saveCurrentList(account: entry.account.id)
    }
    public func updateDraft(_ update: (inout MailDraft) -> Void) {
        guard !sending, draft.state == .editing, selectedID != nil else { return }
        var next = draft; update(&next)
        guard next != draft else { return }
        next.updatedAt = Date(); draft = next
        // The current draft is a small atomic recovery journal. Do not rewrite
        // every prior message on every keystroke. Commit the leading edit,
        // attachment changes and every lifecycle boundary immediately.
        let leading = pendingDraftWrite == nil
        pendingDraftWrite?.cancel()
        if leading || draftSaveFailed || !files.storageAvailable { saveEditingJournal() }
        pendingDraftWrite = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            if !leading { self.saveEditingJournal() }
            self.pendingDraftWrite = nil
        }
    }
    private func saveEditingJournal() {
        guard let id = selectedID else { return }
        do {
            try files.write(draft, account: id, key: "draft")
            draftSaveFailed = false
        } catch {
            draftSaveFailed = true
            self.error = String(localized: "草稿保存失败，输入仍保留在当前页面，请重试保存。")
        }
    }
    public func saveDraft() throws {
        try persistDraft()
        draftSaveFailed = false
    }
    public func newDraft(replyingTo summary: MailSummary? = nil) throws {
        guard !sending, selectedID != nil else { throw MailFailure.invalid(String(localized: "请等待发送完成并选择邮箱。")) }
        try saveDraft()
        var next = MailDraft()
        next.text = selected?.signature ?? ""
        if let summary {
            next.to = summary.replyAddress
            next.subject = summary.subject.lowercased().hasPrefix("re:") ? summary.subject : "Re: " + summary.subject
            next.inReplyTo = summary.messageID
        }
        draft = next; try persistDraft(); draftSaveFailed = false
    }
    public func resolveUncertain() throws {
        guard draft.state == .uncertain, selectedID != nil else { return }
        var next = draft; next.state = .editing
        draft = next; try persistDraft()
    }
    public func cancelSubmission() { submissionDelay?.cancel() }
    public func send(undoSeconds: Int = 0) async throws {
        guard !sending else { return }
        _ = try draft.validateForSending()
        let entry = try credential()
        let id = entry.account.id
        try saveDraft()
        let snapshot = draft
        sending = true
        defer { sending = false; submissionDelay = nil }
        if undoSeconds > 0 {
            let delay = Task { try await Task.sleep(for: .seconds(min(30, undoSeconds))) }
            submissionDelay = delay
            do {
                try await withTaskCancellationHandler(operation: { try await delay.value }, onCancel: { delay.cancel() })
            } catch is CancellationError { return }
            guard !delay.isCancelled else { return }
            submissionDelay = nil
        }
        try Task.checkCancellation()
        if let check = snapshot.followUp {
            try await verifyFollowUp(check, account: id, draft: snapshot)
            try Task.checkCancellation()
        }
        guard draft == snapshot, selectedID == id else { throw MailFailure.invalid(String(localized: "草稿已变更，请重新核对。")) }
        let attachments = draft.attachments
        var submitted = try hydrated(draft, account: id); submitted.state = .submitting
        var durable = submitted; durable.attachments = attachments
        // Persist BEFORE SMTP; keep attachment payloads in their separate protected files.
        try files.write(durable, account: id, key: "draft")
        draft = durable; draftSaveFailed = false
        do {
            try await service.send(entry, draft: submitted)
            submitted.state = .sent
            submitted.sentCopyPending = entry.account.shouldSaveSentCopy
            submitted.attachments = attachments
            draft = submitted
            try persistDraft()
            let groups = try submitted.recipientGroups()
            try? learnContacts((groups.to + groups.cc + groups.bcc).map { MailAddress(email: $0) }, account: id)
            if entry.account.shouldSaveSentCopy {
                archiveInBackground(entry, message: submitted)
            }
        } catch {
            if submitted.state == .sent {
                draft = submitted; draftSaveFailed = true
                throw MailFailure.invalid(String(localized: "邮件已提交，但本地状态保存失败。请勿重复发送。"))
            }
            submitted.attachments = attachments
            let uncertain = (error as? SubmissionFailure)?.uncertain ?? true
            submitted.state = uncertain ? .uncertain : .editing
            // Even a disk failure leaves the durable state as submitting (conservative recovery).
            try? files.write(submitted, account: id, key: "draft")
            if selectedID == id { draft = submitted; try? persistDraft() }
            if uncertain { throw MailFailure.uncertainSend }
            if let rejected = (error as? SubmissionFailure)?.rejectedRecipient {
                // SwiftMail aborts the entire envelope before DATA on a rejected RCPT.
                throw MailFailure.invalid(String(localized: "服务器拒绝收件地址 \(rejected)，所有收件人均未提交。请核对后重新发送。"))
            }
            if let issue = (error as? SubmissionFailure)?.connectionFailure {
                throw MailFailure.invalid(String(localized: "邮件未发送。") + issue.localizedDescription)
            }
            throw MailFailure.invalid(String(localized: "邮件未发送，请检查网络、授权码及收件地址后手动重试。"))
        }
    }
    private func persistDraft() throws {
        guard let id = selectedID else { return }
        pendingDraftWrite?.cancel(); pendingDraftWrite = nil
        if let index = drafts.firstIndex(where: { $0.id == draft.id }) { drafts[index] = draft }
        else if !draft.isEmpty { drafts.insert(draft, at: 0) }
        try files.write(draft, account: id, key: "draft")
        try files.write(drafts, account: id, key: "drafts-v2")
    }
    public func openDraft(_ id: String) throws {
        guard !sending else { return }
        try saveDraft()
        guard let next = drafts.first(where: { $0.id == id }) else { return }
        draft = next; try persistDraft()
    }
    public func discardDraft(_ id: String) throws {
        guard !sending else { return }
        guard !drafts.contains(where: { $0.id == id && ($0.state == .uncertain || $0.state == .submitting) }) else { throw MailFailure.uncertainSend }
        drafts.removeAll { $0.id == id }
        if draft.id == id { draft = MailDraft() }
        try persistDraft()
    }
    public func compose(mode: DraftMode, summary: MailSummary, body: MailBody) throws {
        try newDraft()
        var next = draft
        let quoted = "\n\n" + String(localized: "—— 原邮件 ——") + "\n\(summary.sender)\n\(summary.subject)\n\(body.text)"
        if mode == .forward {
            next.subject = "Fwd: " + summary.subject
            next.text += quoted
        } else {
            let own = selected?.email.lowercased() ?? ""
            let recipients = body.recipients ?? summary.recipients ?? []
            next.to = summary.replyAddress.lowercased() == own ? recipients.filter { $0.email.lowercased() != own }.map(\.email).joined(separator: ", ") : summary.replyAddress
            next.subject = summary.subject.lowercased().hasPrefix("re:") ? summary.subject : "Re: " + summary.subject
            next.inReplyTo = summary.messageID
            if mode == .replyAll {
                var seen = Set([selected?.email.lowercased() ?? "", summary.replyAddress.lowercased()])
                next.cc = ((body.recipients ?? summary.recipients ?? []) + (body.carbonCopies ?? summary.carbonCopies ?? []))
                    .filter { seen.insert($0.email.lowercased()).inserted }.map(\.email).joined(separator: ", ")
            }
            next.text += quoted
        }
        draft = next; try persistDraft()
    }
    public func addAttachment(name: String, mimeType: String, data: Data) throws {
        guard let id = selectedID, draft.state == .editing, !sending else { return }
        guard data.count <= MailAttachment.singleLimit, draft.attachments.count < 20,
              draft.attachments.reduce(data.count, { $0 + $1.size }) <= MailAttachment.totalLimit else {
            throw MailFailure.invalid(String(localized: "附件最多 20 个，单个 15 MB，合计 25 MB。"))
        }
        var item = MailAttachment(name: name, mimeType: mimeType, data: data)
        item.localReference = UUID().uuidString
        item.contentDigest = Data(SHA256.hash(data: data))
        try files.writeData(data, account: id, key: "attachment:" + item.localReference!)
        item.data = nil
        updateDraft { $0.attachments.append(item) }
        try saveDraft()
    }
    private func hydrated(_ source: MailDraft, account: UUID) throws -> MailDraft {
        var next = source
        next.attachments = try source.attachments.map { item in
            var loaded = item
            if loaded.data == nil, let key = item.localReference { loaded.data = try files.readData(account: account, key: "attachment:" + key) }
            guard let data = loaded.data, data.count == loaded.size,
                  loaded.contentDigest.map({ $0 == Data(SHA256.hash(data: data)) }) ?? true else {
                throw MailFailure.invalid(String(localized: "附件文件不可用或内容已改变，请重新添加。"))
            }
            return loaded
        }
        return next
    }
    public func attachmentData(_ item: MailAttachment, summary: MailSummary? = nil) async throws -> Data {
        let entry = try credential()
        if let data = item.data { return data }
        let key = summary.map { "download:" + $0.id + ":" + item.id } ?? "attachment:" + (item.localReference ?? item.id)
        if let cached = try files.readData(account: entry.account.id, key: key) { return cached }
        guard let summary else { throw MailFailure.invalid(String(localized: "附件文件不可用。")) }
        let selection = selectedGeneration
        let data = try await service.attachment(entry, summary: summary, attachment: item)
        try Task.checkCancellation()
        guard selectedGeneration == selection, selectedID == entry.account.id, accounts.contains(entry.account) else { throw CancellationError() }
        guard data.count <= MailAttachment.singleLimit else { throw MailFailure.invalid(String(localized: "附件超过 15 MB 限制。")) }
        try files.writeData(data, account: entry.account.id, key: key)
        return data
    }
    public func perform(_ action: MailAction, on items: [MailSummary]) async throws {
        guard !operating, !items.isEmpty else { return }
        let entry = try credential(); cancelRefresh(); operating = true
        defer { operating = false }
        clearUndo()
        var undo: [(MailAction, [MailSummary])] = []
        switch action {
        case .move(let target):
            if let moved = try await service.move(entry, summaries: items, to: target), let source = items.first?.folder {
                undo = [(.move(source), moved)]
            }
        case .read:
            try await service.perform(entry, summaries: items, action: action)
            for read in [true, false] {
                let previous = items.filter { !$0.unread == read }
                if !previous.isEmpty { undo.append((.read(read), previous)) }
            }
        case .flagged:
            try await service.perform(entry, summaries: items, action: action)
            for flagged in [true, false] {
                let previous = items.filter { ($0.isFlagged ?? false) == flagged }
                if !previous.isEmpty { undo.append((.flagged(flagged), previous)) }
            }
        }
        guard selectedID == entry.account.id else { return }
        let ids = Set(items.map(\.id))
        switch action {
        case .move: try invalidateCorrespondence(account: entry.account.id); messages.removeAll { ids.contains($0.id) }
        case .read(let value): for index in messages.indices where ids.contains(messages[index].id) { messages[index].unread = !value }
        case .flagged(let value): for index in messages.indices where ids.contains(messages[index].id) { messages[index].isFlagged = value }
        }
        try saveCurrentList(account: entry.account.id)
        if !undo.isEmpty {
            undoAccount = entry.account.id; undoActions = undo; undoExpiry = Date(timeIntervalSinceNow: 8)
            undoTitle = String(localized: "邮件操作已完成"); undoID = UUID()
        }
    }
    public func clearUndo() { undoID = nil; undoActions = []; undoAccount = nil }
    public func undoLastAction() async throws {
        guard !operating, undoExpiry > Date(), undoAccount == selectedID, !undoActions.isEmpty else { clearUndo(); return }
        let entry = try credential(), actions = undoActions
        clearUndo(); cancelRefresh(); operating = true
        defer { operating = false; refresh() }
        for (action, items) in actions { try await service.perform(entry, summaries: items, action: action) }
        try invalidateCorrespondence(account: entry.account.id)
    }
    public func search(_ query: String, limit: Int = 50) async throws -> [MailSummary] {
        let entry = try credential(), currentFolder = folder
        let result = try await service.search(entry, folder: currentFolder, query: query, limit: min(500, limit))
        try Task.checkCancellation()
        guard selectedID == entry.account.id, folder == currentFolder else { throw CancellationError() }
        searchTotal = result.total; return result.messages
    }
    private func archiveInBackground(_ entry: AccountCredential, message: MailDraft) {
        let account = entry.account.id, key = account.uuidString + ":" + message.id
        guard archiveTasks[key] == nil else { return }
        archiveTasks[key] = Task { [weak self] in
            guard let self else { return }
            defer { archiveTasks[key] = nil }
            do {
                try Task.checkCancellation()
                try await service.archiveSent(entry, draft: try hydrated(message, account: account))
                try Task.checkCancellation()
                guard accounts.contains(entry.account) else { return }
                // The user may have started a new draft or switched accounts.
                if selectedID == account {
                    guard let index = drafts.firstIndex(where: { $0.id == message.id && $0.state == .sent }) else { return }
                    drafts[index].sentCopyPending = false
                    if draft.id == message.id { draft.sentCopyPending = false; try persistDraft() }
                    else { try files.write(drafts, account: account, key: "drafts-v2") }
                } else {
                    var records = try files.read([MailDraft].self, account: account, key: "drafts-v2") ?? []
                    guard let index = records.firstIndex(where: { $0.id == message.id && $0.state == .sent }) else { return }
                    records[index].sentCopyPending = false
                    if let current = try files.read(MailDraft.self, account: account, key: "draft"), current.id == message.id {
                        try files.write(records[index], account: account, key: "draft")
                    }
                    try files.write(records, account: account, key: "drafts-v2")
                }
            } catch {
                if !Task.isCancelled, selectedID == account {
                    self.error = String(localized: "邮件已提交，但已发送副本保存失败。可在草稿记录中重试存档，请勿重复发送。")
                }
            }
        }
    }
    func waitForSentCopy() async {
        guard let account = selectedID else { return }
        await archiveTasks[account.uuidString + ":" + draft.id]?.value
    }
    public func retrySentCopy() async throws {
        guard let account = selectedID, draft.state == .sent, draft.sentCopyPending == true, !sending else { return }
        let draftID = draft.id
        await waitForSentCopy()
        try Task.checkCancellation()
        guard selectedID == account, draft.id == draftID, draft.sentCopyPending == true, !sending else { return }
        let entry = try credential(); sending = true; defer { sending = false }
        try await service.archiveSent(entry, draft: try hydrated(draft, account: account))
        draft.sentCopyPending = false; try persistDraft()
    }
    public func updateAccount(_ input: MailAccount, password: String?) async throws {
        guard !sending else { throw MailFailure.invalid(String(localized: "请等待邮件发送完成。")) }
        let account = try input.validated()
        guard let index = credentials.firstIndex(where: { $0.account.id == account.id }) else { throw MailFailure.missingPassword }
        guard !accounts.contains(where: { $0.id != account.id && $0.email.lowercased() == account.email.lowercased() }) else { throw MailFailure.invalid(String(localized: "此邮箱已经添加。")) }
        let entry = AccountCredential(account: account, password: password?.isEmpty == false ? password! : credentials[index].password)
        let previous = credentials[index]
        try await service.validate(entry); try Task.checkCancellation()
        guard !sending, credentials.indices.contains(index), credentials[index].account == previous.account,
              credentials[index].password == previous.password else { throw CancellationError() }
        cancelRefresh(); searchGeneration = UUID(); selectedGeneration = UUID()
        var next = credentials; next[index] = entry; try vault.save(next)
        credentials = next; accounts = next.map(\.account)
    }
    public func saveContact(_ contact: MailContact, replacingEmail: String? = nil) throws {
        guard let id = selectedID, MailValidation.isAddress(contact.email), !MailValidation.hasControl(contact.name), !MailValidation.hasControl(contact.note) else { throw MailFailure.invalid(String(localized: "请填写有效的联系人邮箱。")) }
        var edited = contact; edited.manuallyEdited = true
        var updated = contacts.filter { $0.id != edited.id && $0.id != replacingEmail?.lowercased() }
        updated.append(edited)
        try files.write(updated, account: id, key: "contacts"); contacts = updated
    }
    private func learnContacts(_ addresses: [MailAddress], account id: UUID) throws {
        let original = selectedID == id ? contacts : (try files.read([MailContact].self, account: id, key: "contacts") ?? [])
        var updated = original
        var indexes = Dictionary(updated.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        let ownAddress = accounts.first { $0.id == id }?.email.lowercased()
        for address in addresses {
            let email = address.email.trimmingCharacters(in: .whitespacesAndNewlines)
            guard MailValidation.isAddress(email), email.lowercased() != ownAddress else { continue }
            let name = MailAddress.cleanedName(address.name, email: email)
            if let index = indexes[email.lowercased()] {
                if !updated[index].manuallyEdited, MailAddress.cleanedName(updated[index].name, email: email).isEmpty, !name.isEmpty { updated[index].name = name }
            } else {
                indexes[email.lowercased()] = updated.count
                updated.append(MailContact(email: email, name: name))
            }
        }
        guard updated != original else { return }
        try files.write(updated, account: id, key: "contacts")
        if selectedID == id { contacts = updated }
    }
    public func cachedInbox() throws -> [LocatedMessage] {
        let ids = accounts.map(\.id), revision = files.inboxRevision
        if provisionalInboxes.isEmpty, let combinedInbox, combinedInbox.revision == revision, combinedInbox.ids == ids {
            return combinedInbox.items
        }
        let result = try ids.flatMap { id in
            let list = try provisionalInboxes[id] ?? files.inbox(account: id)
            return list.map { LocatedMessage(accountID: id, summary: $0) }
        }.sorted { Self.newestFirst($0.summary, $1.summary) }
        if provisionalInboxes.isEmpty { combinedInbox = (revision, ids, result) }
        return result
    }
    private func correspondenceKey(_ address: String, folder: String, account: UUID) throws -> String {
        let revision = try files.read(Int.self, account: account, key: "correspondence-revision") ?? 0
        return "correspondence:" + address.lowercased() + ":" + folder + (revision == 0 ? "" : ":r\(revision)")
    }
    private func invalidateCorrespondence(account: UUID) throws {
        let revision = try files.read(Int.self, account: account, key: "correspondence-revision") ?? 0
        try files.write(revision + 1, account: account, key: "correspondence-revision")
    }
    public func isCorrespondenceFolder(_ name: String) -> Bool {
        let kind = (folders.first { $0.name == name } ?? MailFolder(name: name)).kind
        return selected?.trashFolder != name && ![.drafts, .trash, .junk].contains(kind)
    }
    public func cachedCorrespondence(with address: String) throws -> [MailSummary] {
        Self.correspondenceMessages(try cachedCorrespondenceRecords(with: address), address: address)
    }
    public func cachedCorrespondenceRecords(with address: String) throws -> [MailSummary] {
        let entry = try credential()
        guard MailValidation.isAddress(address) else { throw MailFailure.invalid(String(localized: "发件人邮箱地址不可用。")) }
        let names = Set((folders.map(\.name) + [folder, "INBOX"] + [entry.account.sentFolder].compactMap { $0 }).filter(isCorrespondenceFolder))
        var result: [MailSummary] = []
        for name in names {
            result += try files.read([MailSummary].self, account: entry.account.id, key: "list:" + name) ?? []
            result += try files.read([MailSummary].self, account: entry.account.id, key: correspondenceKey(address, folder: name, account: entry.account.id)) ?? []
        }
        var seen = Set<String>()
        return result.filter { $0.involves(address) && seen.insert($0.id).inserted }
    }
    public func correspondenceFolders() async throws -> [MailFolder] {
        let entry = try credential()
        let list = try await service.folders(entry)
        try Task.checkCancellation()
        guard selectedID == entry.account.id else { throw CancellationError() }
        try files.write(list, account: entry.account.id, key: "folders"); folders = list
        return list.filter { isCorrespondenceFolder($0.name) }
    }
    public func correspondence(with address: String, folder: String, limit: Int = 50) async throws -> MailSearchResult {
        let entry = try credential()
        guard MailValidation.isAddress(address) else { throw MailFailure.invalid(String(localized: "发件人邮箱地址不可用。")) }
        let result = try await service.correspondence(entry, folder: folder, address: address, limit: min(500, max(1, limit)))
        try Task.checkCancellation()
        guard selectedID == entry.account.id else { throw CancellationError() }
        let messages = Self.correspondenceMessages(result.messages, address: address)
        try files.write(messages, account: entry.account.id, key: correspondenceKey(address, folder: folder, account: entry.account.id))
        return MailSearchResult(messages: messages, total: result.total)
    }
    public func correspondencePage(with address: String, folder: String, beforeUID: UInt32?, limit: Int) async throws -> MailSearchResult {
        let entry = try credential()
        guard MailValidation.isAddress(address) else { throw MailFailure.invalid(String(localized: "往来邮箱地址不可用。")) }
        let result = try await service.correspondencePage(entry, folder: folder, address: address, beforeUID: beforeUID, limit: min(500, max(1, limit)))
        try Task.checkCancellation(); guard selectedID == entry.account.id else { throw CancellationError() }
        if let next = result.nextUID, let beforeUID, next >= beforeUID { throw MailFailure.invalid(String(localized: "服务器分页未前进，请刷新后重试。")) }
        let key = try correspondenceKey(address, folder: folder, account: entry.account.id)
        let previous = beforeUID == nil ? [] : (try files.read([MailSummary].self, account: entry.account.id, key: key) ?? [])
        var seen = Set<String>()
        let page = result.messages.filter { $0.involves(address) }
        try files.write((previous + page).filter { seen.insert($0.id).inserted }, account: entry.account.id, key: key)
        return MailSearchResult(messages: page, total: result.total, nextUID: result.nextUID)
    }
    /// Operate on physical folder records, not display-deduplicated Message-IDs.
    /// Stop after any uncertain batch; never silently retry a destructive request.
    public func moveCorrespondence(_ items: [MailSummary], address: String, to target: String) async throws -> MailBatchMoveResult {
        guard !operating else { throw MailFailure.invalid(String(localized: "请等待当前邮件操作结束。")) }
        let entry = try credential()
        guard MailValidation.isAddress(address), !target.isEmpty, !MailValidation.hasControl(target),
              items.allSatisfy({ $0.involves(address) && $0.folder != target && isCorrespondenceFolder($0.folder) }) else { throw MailFailure.invalid(String(localized: "往来邮件或目标文件夹已变化，请重新查询。")) }
        cancelRefresh(); operating = true; clearUndo(); defer { operating = false }
        var seen = Set<String>(), completed: [MailSummary] = [], undo: [(MailAction, [MailSummary])] = []
        var uncertain = false
        let records = items.filter { seen.insert($0.id).inserted }
        let groups = Dictionary(grouping: records, by: { $0.folder + ":" + String($0.validity) })
        batchLoop: for key in groups.keys.sorted() {
            let group = groups[key]!
            for start in stride(from: 0, to: group.count, by: 100) {
                let batch = Array(group[start..<min(start+100, group.count)])
                do {
                    let receipt = try await service.move(entry, summaries: batch, to: target)
                    completed += batch
                    if let receipt, receipt.count == batch.count { undo.append((.move(batch[0].folder), receipt)) }
                    let ids = Set(batch.map(\.id))
                    let source = batch[0].folder
                    var cached = try files.read([MailSummary].self, account: entry.account.id, key: "list:" + source) ?? []
                    cached.removeAll { ids.contains($0.id) }
                    try files.write(cached, account: entry.account.id, key: "list:" + source)
                    if folder == source {
                        messages.removeAll { ids.contains($0.id) }
                        if let pin = notificationRow, ids.contains(pin.id) { notificationRow = nil }
                    }
                } catch { uncertain = true; break batchLoop }
            }
        }
        // Invalidates cached queries for every correspondent, including stale
        // folder copies. The next query always reconciles with the server.
        try invalidateCorrespondence(account: entry.account.id)
        if !completed.isEmpty && !uncertain && undo.reduce(0, { $0 + $1.1.count }) == completed.count {
            undoAccount = entry.account.id; undoActions = undo; undoExpiry = Date(timeIntervalSinceNow: 8)
            undoTitle = String(localized: "已移到废纸篓"); undoID = UUID()
        }
        return MailBatchMoveResult(completed: completed, needsReconciliation: uncertain)
    }
    public static func correspondenceMessages(_ input: [MailSummary], address: String) -> [MailSummary] {
        var seen = Set<String>()
        return input.filter { $0.involves(address) }.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }.filter {
            seen.insert($0.correspondenceID).inserted
        }
    }
    public func messageForNotification(_ target: MailNotificationTarget) async throws -> MailSummary? {
        guard accounts.contains(where: { $0.id == target.accountID }) else { throw MailFailure.invalid(String(localized: "通知对应的邮箱已移除。")) }
        if selectedID != target.accountID { try selectAccount(target.accountID) }
        try selectFolder("INBOX"); cancelRefresh()
        let entry = try credential()
        let token = generation
        let message = try await service.notificationMessage(entry, target: target)
        try checkCurrent(entry, token: token)
        guard let message, message.folder == "INBOX", message.validity == target.validity, message.uid == target.uid else { return nil }
        if !messages.contains(where: { $0.id == message.id }) { notificationRow = message }
        messages.removeAll { $0.validity != message.validity || $0.uid == message.uid }
        messages.append(message); messages.sort(by: Self.newestFirst)
        // A specific notification UID is not a completed mailbox page.
        return message
    }
    public func inboxHasMore(account: UUID) -> Bool { inboxMore[account] ?? true }

    /// Verify a single inbox without selecting the account, marking mail read,
    /// changing the draft or claiming that unobserved history was searched.
    public func refreshInbox(account: UUID) async throws {
        guard let entry = credentials.first(where: { $0.account.id == account }) else { throw MailFailure.missingPassword }
        guard !busy, !operating, verifyingInboxes.insert(account).inserted else {
            throw MailFailure.invalid(String(localized: "邮箱正在同步或整理，请稍后重新核对。"))
        }
        defer { verifyingInboxes.remove(account) }
        let token = generation
        do {
            try await reload(entry, folder: "INBOX", more: false, includeFolders: false, token: token, learn: false)
            try checkCurrent(entry, token: token)
        } catch {
            if generation == token, !Task.isCancelled {
                inboxFailures[account] = Self.failureText(error)
                provisionalInboxes[account] = nil
            }
            throw error
        }
    }
    public func refreshAllInboxes(more: Bool = false) async throws {
        cancelRefresh()
        let token = generation
        busy = true
        defer { if generation == token { busy = false } }
        let entries = credentials.filter { !more || inboxMore[$0.account.id] != false }
        await withTaskGroup(of: Void.self) { group in
            for (offset, entry) in entries.enumerated() {
                if offset >= 2 { await group.next() }
                guard generation == token, !Task.isCancelled else { group.cancelAll(); break }
                group.addTask { await self.refreshOneInbox(entry, more: more, token: token) }
            }
        }
        try Task.checkCancellation()
        guard token == generation else { throw CancellationError() }
    }
    private func refreshOneInbox(_ entry: AccountCredential, more: Bool, token: UUID) async {
        do {
            try await reload(entry, folder: "INBOX", more: more, includeFolders: false, token: token)
        } catch {
            guard generation == token, !Task.isCancelled else { return }
            let id = entry.account.id
            provisionalInboxes[id] = nil
            inboxFailures[id] = Self.failureText(error)
        }
    }
    public func searchInboxes(_ query: String, limit: Int = 50) async throws -> [LocatedMessage] {
        let token = UUID(), initial = accounts, service = self.service
        searchGeneration = token; searchFailures = [:]
        var messages: [LocatedMessage] = []
        await withTaskGroup(of: (UUID, [MailSummary], String?).self) { group in
            @MainActor func collect(_ result: (UUID, [MailSummary], String?)?) {
                guard let (id, rows, error) = result, token == searchGeneration, initial == accounts, !Task.isCancelled else { return }
                searchFailures[id] = error
                messages += rows.map { LocatedMessage(accountID: id, summary: $0) }
            }
            for (offset, entry) in credentials.enumerated() {
                if offset >= 2 { collect(await group.next()) }
                guard token == searchGeneration, initial == accounts, !Task.isCancelled else { group.cancelAll(); break }
                group.addTask {
                    do {
                        let page = try await service.search(entry, folder: "INBOX", query: query, limit: min(500, max(1, limit)))
                        return (entry.account.id, page.messages.filter { $0.folder == "INBOX" }, nil)
                    } catch { return (entry.account.id, [], await Self.failureText(error)) }
                }
            }
            for await result in group { collect(result) }
        }
        try Task.checkCancellation()
        guard searchGeneration == token, accounts == initial else { throw CancellationError() }
        return messages.sorted { ($0.summary.date ?? .distantPast) > ($1.summary.date ?? .distantPast) }
    }
    public func removeSelectedAccount() throws {
        guard let id = selectedID else { return }
        try removeAccount(id)
    }
    public func removeAccount(_ id: UUID) throws {
        guard !sending, !operating else { throw MailFailure.invalid(String(localized: "请等待当前操作完成后再移除邮箱。")) }
        guard accounts.contains(where: { $0.id == id }) else { return }
        let removingSelected = selectedID == id
        let updated = credentials.filter { $0.account.id != id }
        try vault.save(updated)
        cancelRefresh()
        for (key, task) in archiveTasks where key.hasPrefix(id.uuidString + ":") { task.cancel() }
        if removingSelected { pendingDraftWrite?.cancel(); pendingDraftWrite = nil; draftSaveFailed = false }
        credentials = updated; accounts = updated.map(\.account)
        combinedInbox = nil; inboxMore[id] = nil; inboxFailures[id] = nil; searchFailures[id] = nil
        try files.remove(account: id)
        guard removingSelected else { return }
        clearUndo()
        selectedID = nil; messages = []; folders = [.init(name: "INBOX")]; draft = MailDraft(); drafts = []; contacts = []
        if let first = accounts.first { try selectAccount(first.id); refresh() }
    }
}
