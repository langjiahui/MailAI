import Foundation
import SwiftMail
import NIOSSL
import NIOCore
import MailAICore

struct NativeMailService: MailService {
    var listCompatibility = MailListCompatibility.shared

    /// Only fixed classification codes are persisted. Never record server
    /// responses, endpoint names, usernames, credentials or message contents.
    enum Phase: String { case imapConnect, imapLogin, imapRequest, imapFolders, imapSummaries, imapSelect, imapFetch, smtpConnect, smtpLogin }
    static func diagnostic(_ error: Error, phase: Phase) -> (MailConnectionFailure, [String: String]) {
        let underlying = Mirror(reflecting: error).children.first { $0.label == "parserError" }?.value
        let parser = underlying.map { Mirror(reflecting: $0) }
        let isSyntaxError = underlying.map { String(reflecting: type(of: $0)).hasSuffix(".ParserError") } == true || error is IMAPParseError
        let detail = String(reflecting: error).lowercased()
        let keywords = ["certificate", "hostname", "handshake", "ssl", "tls", "timeout", "parse", "unexpected", "closed", "capability", "authentication", "login"]
            .filter { detail.contains($0) }
        let issue = isSyntaxError ? .malformedResponse : classify(error)
        let safeCase: String
        if let imap = error as? IMAPError {
            switch imap {
            case .connectionFailed: safeCase = "connectionFailed"
            case .greetingFailed: safeCase = "greetingFailed"
            case .loginFailed: safeCase = "loginFailed"
            case .authFailed: safeCase = "authFailed"
            case .unsupportedAuthMechanism: safeCase = "unsupportedAuthMechanism"
            case .commandFailed: safeCase = "commandFailed"
            case .commandNotSupported: safeCase = "commandNotSupported"
            case .selectFailed: safeCase = "selectFailed"
            case .fetchFailed: safeCase = "fetchFailed"
            case .timeout: safeCase = "timeout"
            default: safeCase = "otherIMAPError"
            }
        } else if error is IMAPParseError { safeCase = "malformedResponse" }
        else if error is IMAPProtocolError { safeCase = "unexpectedTaggedResponse" }
        else if let tls = error as? NIOSSLError {
            switch tls {
            case .handshakeFailed: safeCase = "handshakeFailed"
            case .uncleanShutdown, .shutdownFailed, .writeDuringTLSShutdown: safeCase = "tlsConnectionClosed"
            case .noCertificateToValidate, .unableToValidateCertificate, .cannotMatchULabel: safeCase = "certificateValidationFailed"
            default: safeCase = "otherTLSError"
            }
        } else { safeCase = "other" }
        var record = ["phase": phase.rawValue, "category": issue.rawValue,
            "errorType": String(reflecting: type(of: error)), "errorCase": safeCase,
            "markers": keywords.joined(separator: ","), "date": ISO8601DateFormatter().string(from: Date())]
        if let parser,
           let file = parser.children.first(where: { $0.label == "file" })?.value as? String,
           file.hasPrefix("NIOIMAPCore/"), !file.contains(".."),
           let line = parser.children.first(where: { $0.label == "line" })?.value as? Int {
            record["parserFile"] = file; record["parserLine"] = String(line)
            if let hint = parser.children.first(where: { $0.label == "hint" })?.value as? String, hint == "Invalid UTF8" {
                record["parserHint"] = "InvalidUTF8"
            }
        }
        return (issue, record)
    }
    private static func classify(_ error: Error) -> MailConnectionFailure {
        if let failure = error as? MailConnectionFailure { return failure }
        if let tls = error as? NIOSSLError {
            switch tls {
            case .uncleanShutdown, .shutdownFailed, .writeDuringTLSShutdown:
                return .connectionClosed
            case .noCertificateToValidate, .unableToValidateCertificate, .cannotMatchULabel:
                return .certificate
            case .handshakeFailed(let cause):
                // The typed SSL error carries a local BoringSSL reason, not an IMAP reply.
                let reason = String(reflecting: cause).lowercased()
                return reason.contains("certificate_verify_failed") ? .certificate : .tlsNegotiation
            default:
                return .serverResponse
            }
        }
        if let tls = error as? NIOSSLExtraError,
           tls == .failedToValidateHostname || tls == .serverHostnameImpossibleToMatch {
            return .certificate
        }
        if error is NIOSSLCloseTimedOutError { return .connectionClosed }
        if let channel = error as? ChannelError {
            switch channel {
            case .connectTimeout: return .timedOut
            case .ioOnClosedChannel, .alreadyClosed, .inputClosed, .outputClosed, .eof: return .connectionClosed
            default: return .serverResponse
            }
        }
        if let imap = error as? IMAPConnectionError {
            switch imap {
            case .timeout: return .timedOut
            case .disconnected: return .connectionClosed
            }
        }
        if let imap = error as? IMAPError {
            switch imap {
            case .loginFailed, .authFailed, .unsupportedAuthMechanism: return .authentication
            case .timeout: return .timedOut
            case .connectionFailed(let reason):
                // SwiftMail represents STARTTLS refusal and disconnect as string payloads.
                if reason.hasPrefix("Server did not advertise STARTTLS on port ")
                    || reason == "Server rejected STARTTLS" || reason.hasPrefix("STARTTLS failed: ") {
                    return .tlsNegotiation
                }
                if reason.hasPrefix("Connection closed") || reason.hasPrefix("Server terminated connection:") {
                    return .connectionClosed
                }
                return .serverResponse
            default: return .serverResponse
            }
        }
        if let smtp = error as? SMTPError {
            switch smtp {
            case .authenticationFailed: return .authentication
            case .tlsFailed: return .tlsNegotiation
            default: return .serverResponse
            }
        }
        return .serverResponse
    }
    private static func step<T: Sendable>(_ phase: Phase, implicitTLSEndpoint: (host: String, port: Int)? = nil,
        _ action: @Sendable () async throws -> T) async throws -> T {
        do { return try await action() }
        catch {
            if error is CancellationError || Task.isCancelled { throw error }
            // Preserve the detailed inner FETCH/SELECT failure instead of
            // overwriting it with the enclosing summaries operation.
            if phase == .imapSummaries, error is MailConnectionFailure { throw error }
            let (issue, baseRecord) = diagnostic(error, phase: phase)
            var record = baseRecord
            if let endpoint = implicitTLSEndpoint, issue == .timedOut || issue == .tlsNegotiation {
                do {
                    try await MailConnectionGate.checkImplicitTLS(host: endpoint.host, port: endpoint.port)
                    record["systemTLS"] = "connected"
                } catch let probeFailure as MailConnectionFailure {
                    record["systemTLS"] = probeFailure.rawValue
                } catch {
                    try Task.checkCancellation()
                    record["systemTLS"] = "unknown"
                }
            }
            try Task.checkCancellation()
            if let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
               let data = try? JSONEncoder().encode(record) {
                try? data.write(to: directory.appendingPathComponent("mail-connection-diagnostic.json"), options: [.atomic, .completeFileProtection])
            }
            if error is MailFailure { throw error }
            throw issue
        }
    }
    private func security(_ value: TransportSecurity) -> MailTransportSecurity {
        value == .tls ? .implicitTLS : .startTLS
    }
    private func withIMAP<T: Sendable>(_ entry: AccountCredential, phase: Phase = .imapRequest,
        action: @Sendable (IMAPServer) async throws -> T) async throws -> T {
        let a = entry.account
        let server = IMAPServer(host: a.imapHost, port: a.imapPort,
            transportSecurity: security(a.imapSecurity), certificateVerificationPolicy: .fullVerification,
            minimumTLSVersion: .tlsv12)
        return try await withTaskCancellationHandler {
            do {
                try Task.checkCancellation()
                let tlsEndpoint = a.imapSecurity == .tls ? (a.imapHost, a.imapPort) : nil
                try await Self.step(.imapConnect, implicitTLSEndpoint: tlsEndpoint) {
                    try await MailConnectionGate.connect(host: a.imapHost, port: a.imapPort,
                        attempt: { try await server.connect() }, reset: { try? await server.disconnect() })
                }
                try await Self.step(.imapLogin) { try await server.login(username: a.username, password: entry.password) }
                let result = try await Self.step(phase) { try await action(server) }
                try? await server.disconnect()
                return result
            } catch { try? await server.disconnect(); throw error }
        } onCancel: { Task { try? await server.disconnect() } }
    }
    private func smtp(_ entry: AccountCredential) -> SMTPServer {
        let a = entry.account
        return SMTPServer(host: a.smtpHost, port: a.smtpPort,
            transportSecurity: security(a.smtpSecurity), certificateVerificationPolicy: .fullVerification,
            minimumTLSVersion: .tlsv12,
            submissionTimeouts: SMTPSubmissionTimeouts(contentUpload: 90, contentResponse: 120))
    }
    func validate(_ entry: AccountCredential) async throws {
        try await withIMAP(entry) { server in _ = try await server.examineMailbox("INBOX") }
        let server = smtp(entry)
        try await withTaskCancellationHandler {
            do {
                try await Self.step(.smtpConnect) {
                    try await MailConnectionGate.connect(host: entry.account.smtpHost, port: entry.account.smtpPort,
                        attempt: { try await server.connect() }, reset: { try? await server.disconnect() })
                }
                try await Self.step(.smtpLogin) { try await server.login(username: entry.account.username, password: entry.password) }
                try? await server.disconnect()
            } catch { try? await server.disconnect(); throw error }
        } onCancel: { Task { try? await server.disconnect() } }
    }
    func folders(_ entry: AccountCredential) async throws -> [MailFolder] {
        try await withIMAP(entry, phase: .imapFolders) { server in
            try await Self.listFolders(server)
        }
    }
    private static func listFolders(_ server: IMAPServer) async throws -> [MailFolder] {
        let list = try await server.listMailboxes().filter(\.isSelectable).map { item in
            var folder = MailFolder(name: item.name)
            if item.attributes.contains(.sent) { folder.role = "sent" }
            else if item.attributes.contains(.trash) { folder.role = "trash" }
            else if item.attributes.contains(.archive) || item.attributes.contains(.all) { folder.role = "archive" }
            else if item.attributes.contains(.drafts) { folder.role = "drafts" }
            else if item.attributes.contains(.junk) { folder.role = "junk" }
            return folder
        }
        return list.sorted { a, b in
            if (a.name.uppercased() == "INBOX") != (b.name.uppercased() == "INBOX") {
                return a.name.uppercased() == "INBOX"
            }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
    }
    func mailboxSnapshot(_ entry: AccountCredential, folder: String, limit: Int)
        async throws -> (folders: [MailFolder], messages: [MailSummary]) {
        let head = try await mailboxHead(entry, folder: folder, limit: limit, includeFolders: true, cached: [])
        return (head.folders ?? [], head.messages)
    }
    func mailboxHead(_ entry: AccountCredential, folder: String, limit: Int, includeFolders: Bool, cached: [MailSummary]) async throws -> MailboxHead {
        try await withListCompatibility(entry.account) { mode in
            try await withIMAP(entry, phase: .imapSummaries) { server in
                let folders = includeFolders ? try await Self.step(.imapFolders) { try await Self.listFolders(server) } : nil
                let messages = try await Self.fetchSummaries(server, folder: folder, limit: limit, mode: mode, cached: cached)
                var liveUIDs: Set<UInt32>?
                if messages.count == limit, let last = messages.last,
                   cached.contains(where: { $0.validity == last.validity && $0.uid <= last.uid }) {
                    // SEARCH returns only UIDs. Reconcile remote deletes without
                    // downloading the entire loaded history on every refresh.
                    let index: ExtendedSearchResult<UID> = try await server.extendedSearch(criteria: [.all])
                    let live = Set(index.all?.toArray().map(\.value) ?? [])
                    guard messages.allSatisfy({ live.contains($0.uid) }) else { throw MailFailure.changedMailbox }
                    liveUIDs = live
                }
                return (MailboxHead(folders: folders, messages: messages, liveUIDs: liveUIDs), !messages.isEmpty)
            }
        }
    }
    func summaries(_ entry: AccountCredential, folder: String, limit: Int) async throws -> [MailSummary] {
        try await withListCompatibility(entry.account) { mode in
            try await withIMAP(entry, phase: .imapSummaries) { server in
                let messages = try await Self.fetchSummaries(server, folder: folder, limit: limit, mode: mode)
                return (messages, !messages.isEmpty)
            }
        }
    }
    private func withListCompatibility<T: Sendable>(_ account: MailAccount,
        fetch: @Sendable (Int) async throws -> (T, Bool)) async throws -> T {
        // Reconnect only for read-only metadata queries rejected by the parser.
        let remembered = await listCompatibility.mode(account)
        for mode in remembered...2 {
            do {
                let (result, hasMessages) = try await fetch(mode)
                try Task.checkCancellation()
                if hasMessages, mode > remembered { await listCompatibility.remember(mode, for: account) }
                return result
            } catch {
                try Task.checkCancellation()
                guard error as? MailConnectionFailure == .malformedResponse, mode < 2 else { throw error }
            }
        }
        throw MailConnectionFailure.malformedResponse
    }
    private static func listOptions(_ mode: Int) -> FetchMessageInfoOptions {
        switch mode {
        case 0: return .slim.union(.bodyStructure)
        case 1: return .slim
        default: return [.flags, .internalDate, .size, .fullHeader]
        }
    }
    private static func fetchSummaries(_ server: IMAPServer, folder: String, limit: Int, mode: Int, cached: [MailSummary] = []) async throws -> [MailSummary] {
        let selection = try await Self.step(.imapSelect) { try await server.examineMailbox(folder) }
        guard let range = selection.latest(limit) else { return [] }
        return try await Self.step(.imapFetch) {
            // Existing UIDs have immutable headers within a UIDVALIDITY. Fetch
            // only flags first, then ask for metadata of previously unseen UIDs.
            let validity = selection.uidValidity.value
            let existing = Dictionary(cached.prefix(limit).filter { $0.validity == validity && $0.folder == folder }
                .map { ($0.uid, $0) }, uniquingKeysWith: { first, _ in first })
            var result: [MailSummary] = [], missing: [UID] = []
            let options = existing.isEmpty ? listOptions(mode) : .uidFlagsOnly
            for try await info in server.fetchMessageInfos(using: range, options: options) {
                try Task.checkCancellation()
                guard let uid = info.uid else { throw MailConnectionFailure.malformedResponse }
                if var previous = existing[uid.value] {
                    previous.unread = !info.flags.contains(.seen)
                    previous.isFlagged = info.flags.contains(.flagged)
                    result.append(previous)
                } else if existing.isEmpty {
                    result.append(summary(info, uid: uid.value, validity: validity, folder: folder, includesBodyStructure: mode == 0))
                } else { missing.append(uid) }
            }
            if !missing.isEmpty {
                result += try await fetchExact(server, uids: missing, validity: validity, folder: folder, mode: mode)
            }
            guard result.count == min(limit, selection.messageCount), Set(result.map(\.uid)).count == result.count else { throw MailFailure.changedMailbox }
            return result.sorted { $0.uid > $1.uid }
        }
    }
    func read(_ entry: AccountCredential, summary: MailSummary) async throws -> ReadResult {
        try await withIMAP(entry) { server in
            let selection = try await server.selectMailbox(summary.folder)
            guard selection.uidValidity.value == summary.validity else { throw MailFailure.changedMailbox }
            let uid = UID(summary.uid)
            guard let info = try await server.fetchMessageInfo(for: uid, options: [.envelope, .bodyStructure]) else {
                throw MailFailure.invalid(String(localized: "这封邮件已不在服务器上，请刷新列表。"))
            }
            // Fetch only this message's own displayable bodies; never download attachments implicitly.
            let candidates = Message(header: info, parts: info.parts).bodies
            let chosen = [candidates.first { $0.contentType.lowercased().hasPrefix("text/plain") },
                          candidates.first { $0.contentType.lowercased().hasPrefix("text/html") }].compactMap { $0 }
            var parts: [MessagePart] = []
            for var part in chosen {
                try Task.checkCancellation()
                guard (part.size ?? 0) <= 2_000_000 else { throw MailFailure.invalid(String(localized: "这封邮件正文超过首版的 2 MB 限制。")) }
                let raw = try await server.fetchPart(section: part.section, of: uid, offset: 0, count: 2_000_001)
                guard raw.count <= 2_000_000 else { throw MailFailure.invalid(String(localized: "这封邮件正文超过首版的 2 MB 限制。")) }
                part.data = raw
                parts.append(part)
            }
            let message = Message(header: info, parts: parts)
            let metadata = Message(header: info, parts: info.parts).attachments.map {
                MailAttachment(id: $0.section.description, name: $0.suggestedFilename, mimeType: $0.contentType, size: $0.size ?? 0)
            }
            let body = MailBody(text: message.textBody ?? "", html: message.htmlBody, attachments: metadata,
                recipients: Self.addresses(info.toAddresses.mailboxes), carbonCopies: Self.addresses(info.ccAddresses.mailboxes))
            var marked = false
            do { try await server.store(flags: [.seen], on: MessageIdentifierSet(uid), operation: .add); marked = true }
            catch { /* Reading succeeds even when the separate read-flag update is rejected. */ }
            return ReadResult(body: body, markedRead: marked)
        }
    }
    private static func addresses(_ values: [EmailAddress]) -> [MailAddress] {
        values.map { MailAddress(name: $0.name?.decodeMIMEHeader() ?? "", email: $0.address) }
    }
    private static func summary(_ info: MessageInfo, uid: UInt32, validity: UInt32, folder: String,
                                includesBodyStructure: Bool = true) -> MailSummary {
        let reply = (info.replyToAddresses.mailboxes.first ?? info.fromAddresses.mailboxes.first)?.address ?? ""
        var value = MailSummary(uid: uid, validity: validity, folder: folder,
            subject: info.subject ?? String(localized: "（无主题）"), sender: info.from ?? String(localized: "未知发件人"), replyAddress: reply,
            date: info.internalDate ?? info.date, unread: !info.flags.contains(.seen), messageID: info.messageId?.description)
        value.recipients = addresses(info.toAddresses.mailboxes); value.carbonCopies = addresses(info.ccAddresses.mailboxes)
        value.senderName = info.fromAddresses.mailboxes.first?.name?.decodeMIMEHeader()
        value.senderAddress = info.fromAddresses.mailboxes.first?.address
        value.isFlagged = info.flags.contains(.flagged)
        if includesBodyStructure { value.hasAttachments = !Message(header: info, parts: info.parts).attachments.isEmpty }
        value.parentMessageID = info.inReplyTo?.description
        value.references = info.references?.map(\.description).joined(separator: " ")
        return value
    }
    private static func email(_ entry: AccountCredential, draft: MailDraft) throws -> Email {
        var editable = draft; editable.state = .editing
        _ = try editable.validateForSending()
        let groups = try draft.recipientGroups()
        let attachments = try draft.attachments.map { item -> Attachment in
            guard let data = item.data else { throw MailFailure.invalid(String(localized: "附件数据不可用。")) }
            return Attachment(filename: MailAttachment.safeName(item.name), mimeType: item.mimeType, data: data)
        }
        var email = Email(sender: EmailAddress(name: entry.account.displayName, address: entry.account.email),
            recipients: groups.to.map { EmailAddress(address: $0) }, ccRecipients: groups.cc.map { EmailAddress(address: $0) },
            bccRecipients: groups.bcc.map { EmailAddress(address: $0) }, subject: draft.subject, textBody: draft.text,
            htmlBody: draft.html, attachments: attachments)
        email.messageID = MessageID("<\(draft.id)@mailai.local>")
        if let reply = draft.inReplyTo, !MailValidation.hasControl(reply), let parsed = MessageID(reply) {
            email.additionalHeaders = ["In-Reply-To": parsed.description, "References": parsed.description]
        }
        return email
    }
    func attachment(_ entry: AccountCredential, summary: MailSummary, attachment: MailAttachment) async throws -> Data {
        try await withIMAP(entry) { server in
            let selection = try await server.examineMailbox(summary.folder)
            guard selection.uidValidity.value == summary.validity else { throw MailFailure.changedMailbox }
            let uid = UID(summary.uid)
            guard let info = try await server.fetchMessageInfo(for: uid, options: [.bodyStructure]),
                  var part = Message(header: info, parts: info.parts).attachments.first(where: { $0.section.description == attachment.id }) else {
                throw MailFailure.invalid(String(localized: "附件已不存在，请刷新原邮件。"))
            }
            let encodedLimit = 22_000_000
            guard (part.size ?? 0) <= encodedLimit else { throw MailFailure.invalid(String(localized: "附件超过 15 MB 限制。")) }
            part.data = try await server.fetchPart(section: part.section, of: uid, offset: 0, count: encodedLimit + 1)
            guard (part.data?.count ?? 0) <= encodedLimit, let data = part.decodedData(), data.count <= MailAttachment.singleLimit else {
                throw MailFailure.invalid(String(localized: "附件过大或无法解码。"))
            }
            return data
        }
    }
    func perform(_ entry: AccountCredential, summaries: [MailSummary], action: MailAction) async throws {
        guard let first = summaries.first else { return }
        guard summaries.allSatisfy({ $0.folder == first.folder && $0.validity == first.validity }) else { throw MailFailure.changedMailbox }
        try await withIMAP(entry) { server in
            let selection = try await server.selectMailbox(first.folder)
            guard selection.uidValidity.value == first.validity else { throw MailFailure.changedMailbox }
            let ids = UIDSet(summaries.map { UID($0.uid) })
            switch action {
            case .read(let value): try await server.store(flags: [.seen], on: ids, operation: value ? .add : .remove)
            case .flagged(let value): try await server.store(flags: [.flagged], on: ids, operation: value ? .add : .remove)
            case .move(let target):
                guard target != first.folder, !MailValidation.hasControl(target) else { throw MailFailure.invalid(String(localized: "请选择其他文件夹。")) }
                _ = try await server.move(messages: ids, to: target)
            }
        }
    }
    func move(_ entry: AccountCredential, summaries: [MailSummary], to folder: String) async throws -> [MailSummary]? {
        guard let first = summaries.first, summaries.allSatisfy({ $0.folder == first.folder && $0.validity == first.validity }), folder != first.folder else { throw MailFailure.changedMailbox }
        return try await withIMAP(entry) { server in
            let selection = try await server.selectMailbox(first.folder)
            guard selection.uidValidity.value == first.validity else { throw MailFailure.changedMailbox }
            guard let receipt = try await server.move(messages: UIDSet(summaries.map { UID($0.uid) }), to: folder), receipt.mapping.count == summaries.count else { return nil }
            return receipt.mapping.compactMap { pair in
                summaries.first(where: { $0.uid == pair.source.value })?.relocated(uid: pair.destination.value, validity: receipt.destinationUIDValidity.value, folder: folder)
            }
        }
    }
    func olderMessages(_ entry: AccountCredential, folder: String, before: UInt32, validity: UInt32, limit: Int) async throws -> MailSearchResult {
        try await searchMessages(entry, folder: folder, criteria: [.all], limit: limit, beforeUID: before, validity: validity)
    }
    func notificationMessage(_ entry: AccountCredential, target: MailNotificationTarget) async throws -> MailSummary? {
        guard target.accountID == entry.account.id, target.uid > 0 else { return nil }
        let result = try await searchMessages(entry, folder: "INBOX", criteria: [.uid(Int(target.uid))], limit: 1)
        return result.messages.first { $0.uid == target.uid && $0.validity == target.validity }
    }
    func arrivalPage(_ entry: AccountCredential, after cursor: MailNotificationLedger.Cursor?, limit: Int) async throws -> MailSearchResult {
        // Only headers are needed to issue a notification. For a first run or
        // mailbox rebuild the newest UID is a baseline, not a historical alert.
        try await withListCompatibility(entry.account) { mode in
            try await withIMAP(entry, phase: .imapSummaries) { server in
                let selection = try await server.examineMailbox("INBOX")
                let validity = selection.uidValidity.value
                guard let range = selection.latest(1) else { return (.init(messages: [], total: 0, validity: validity), false) }
                let options = Self.listOptions(max(1, mode))
                guard let cursor, cursor.validity == nil || cursor.validity == validity else {
                    for try await info in server.fetchMessageInfos(using: range, options: options) {
                        guard let uid = info.uid else { throw MailConnectionFailure.malformedResponse }
                        let latest = Self.summary(info, uid: uid.value, validity: validity, folder: "INBOX", includesBodyStructure: false)
                        return (.init(messages: [latest], total: 1), true)
                    }
                    throw MailConnectionFailure.malformedResponse
                }
                // UIDNEXT is a hint, never a checkpoint. On an idle mailbox no
                // SEARCH, FETCH or body requests are needed.
                if selection.uidNext.value > 0 && UInt64(selection.uidNext.value) <= UInt64(cursor.uid) + 1 {
                    return (.init(messages: [], total: 0), false)
                }
                let result: ExtendedSearchResult<UID> = try await server.extendedSearch(criteria: [.all])
                let pending = (result.all?.toArray() ?? []).filter { $0.value > cursor.uid }.sorted { $0.value < $1.value }
                let chosen = Array(pending.prefix(max(1, limit)))
                guard !chosen.isEmpty else { return (.init(messages: [], total: 0), false) }
                let items = try await Self.fetchExact(server, uids: chosen, validity: validity, folder: "INBOX", mode: max(1, mode))
                return (.init(messages: items, total: pending.count, nextUID: pending.count > chosen.count ? chosen.last?.value : nil), true)
            }
        }
    }
    private static func fetchExact(_ server: IMAPServer, uids: [UID], validity: UInt32, folder: String, mode: Int) async throws -> [MailSummary] {
        var remaining = Set(uids.map(\.value)), messages: [MailSummary] = []
        for try await info in server.fetchMessageInfos(using: UIDSet(uids), options: listOptions(mode)) {
            try Task.checkCancellation()
            guard let uid = info.uid, remaining.remove(uid.value) != nil else { throw MailConnectionFailure.malformedResponse }
            messages.append(summary(info, uid: uid.value, validity: validity, folder: folder, includesBodyStructure: mode == 0))
        }
        // EXPUNGE during fetch is safe to retry from the same durable cursor.
        guard remaining.isEmpty else { throw MailFailure.changedMailbox }
        return messages.sorted { $0.uid > $1.uid }
    }
    func search(_ entry: AccountCredential, folder: String, query: String, limit: Int) async throws -> MailSearchResult {
        guard !query.isEmpty, query.count <= 256, !MailValidation.hasControl(query) else { throw MailFailure.invalid(String(localized: "请输入 1 至 256 字的搜索内容。")) }
        return try await searchMessages(entry, folder: folder, criteria: [.text(query)], limit: limit)
    }
    func correspondence(_ entry: AccountCredential, folder: String, address: String, limit: Int) async throws -> MailSearchResult {
        try await correspondencePage(entry, folder: folder, address: address, beforeUID: nil, limit: limit)
    }
    func correspondencePage(_ entry: AccountCredential, folder: String, address: String, beforeUID: UInt32?, limit: Int) async throws -> MailSearchResult {
        guard MailValidation.isAddress(address) else { throw MailFailure.invalid(String(localized: "发件人邮箱地址不可用。")) }
        let result = try await searchMessages(entry, folder: folder,
            criteria: [.or(.from(address), .or(.to(address), .cc(address)))], limit: limit, beforeUID: beforeUID)
        return MailSearchResult(messages: result.messages.filter { $0.involves(address) }, total: result.total, nextUID: result.nextUID)
    }
    private func searchMessages(_ entry: AccountCredential, folder: String, criteria: [SearchCriteria], limit: Int, beforeUID: UInt32? = nil, validity: UInt32? = nil) async throws -> MailSearchResult {
        try await withListCompatibility(entry.account) { mode in
            try await withIMAP(entry, phase: .imapSummaries) { server in
                let selection = try await server.examineMailbox(folder)
                if let validity, validity != selection.uidValidity.value { throw MailFailure.changedMailbox }
                let result: ExtendedSearchResult<UID> = try await server.extendedSearch(criteria: criteria)
                let all = result.all?.toArray().sorted { $0.value > $1.value } ?? []
                let remaining = all.filter { beforeUID == nil || $0.value < beforeUID! }
                let chosen = Array(remaining.prefix(min(500, max(1, limit))))
                guard !chosen.isEmpty else { return (MailSearchResult(messages: [], total: all.count), false) }
                let messages = try await Self.fetchExact(server, uids: chosen, validity: selection.uidValidity.value, folder: folder, mode: mode)
                return (MailSearchResult(messages: messages.sorted { $0.uid > $1.uid }, total: all.count,
                                         nextUID: remaining.count > chosen.count ? chosen.last?.value : nil), !messages.isEmpty)
            }
        }
    }
    func archiveSent(_ entry: AccountCredential, draft: MailDraft) async throws {
        let email = try Self.email(entry, draft: draft)
        try await withIMAP(entry) { server in
            _ = try await server.listSpecialUseMailboxes()
            let target: String
            if let configured = entry.account.sentFolder, !configured.isEmpty { target = configured }
            else { target = try await server.sentFolder.name }
            _ = try await server.examineMailbox(target)
            let found: ExtendedSearchResult<UID> = try await server.extendedSearch(criteria: [.header("Message-ID", "<\(draft.id)@mailai.local>")])
            if found.all?.toArray().isEmpty == false { return }
            _ = try await server.append(email: email, to: target, flags: [.seen])
        }
    }
    func send(_ entry: AccountCredential, draft: MailDraft) async throws {
        let email = try Self.email(entry, draft: draft)
        let server = smtp(entry)
        do {
            try await Self.step(.smtpConnect) {
                try await MailConnectionGate.connect(host: entry.account.smtpHost, port: entry.account.smtpPort,
                    attempt: { try await server.connect() }, reset: { try? await server.disconnect() })
            }
            try await Self.step(.smtpLogin) { try await server.login(username: entry.account.username, password: entry.password) }
        } catch {
            try? await server.disconnect()
            throw SubmissionFailure(uncertain: false, connectionFailure: error as? MailConnectionFailure)
        }
        do {
            _ = try await server.sendEmail(email)
            try? await server.disconnect()
        } catch let error as SMTPSendError {
            try? await server.disconnect()
            throw SubmissionFailure(uncertain: error.retryDisposition == .unsafeToRetry,
                                    rejectedRecipient: error.rejectedRecipient?.address)
        } catch {
            try? await server.disconnect()
            throw SubmissionFailure(uncertain: true)
        }
    }
}

actor MailListCompatibility {
    static let shared = MailListCompatibility(files: try? MailFiles())
    private struct Record: Codable {
        let mode: Int
        let expiresAt: Date
    }
    private let files: MailFiles?
    private var records: [UUID: [String: Record]] = [:]

    init(files: MailFiles?) { self.files = files }

    private func key(_ account: MailAccount) -> String {
        "imap-list-mode:v1:\(account.imapHost.lowercased()):\(account.imapPort):\(account.imapSecurity.rawValue)"
    }

    func mode(_ account: MailAccount, now: Date = Date()) -> Int {
        let key = key(account)
        let record = records[account.id]?[key] ?? (try? files?.read(Record.self, account: account.id, key: key))
        guard let record, (1...2).contains(record.mode), record.expiresAt > now else { return 0 }
        return record.mode
    }

    func remember(_ mode: Int, for account: MailAccount, now: Date = Date()) {
        guard (1...2).contains(mode), mode > self.mode(account, now: now) else { return }
        let key = key(account)
        let record = Record(mode: mode, expiresAt: now.addingTimeInterval(7 * 24 * 60 * 60))
        records[account.id, default: [:]][key] = record
        try? files?.write(record, account: account.id, key: key)
    }
}
