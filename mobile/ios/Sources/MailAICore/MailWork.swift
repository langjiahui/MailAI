import Foundation

/// Mailbox-scoped user decisions. A suggestion never creates a record on its own.
public struct MailWorkItem: Codable, Identifiable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case reminder, followUp, collection, note }
    public let id: UUID
    public let account: UUID
    public var title: String
    public var due: Date?
    public var source: MailSummary?
    public var kind: Kind
    public var people: [String]
    public var messageID: String?
    public var created: Date
    public var finished: Bool
    public var details: String
    public var notificationID: String { "work." + account.uuidString + "." + id.uuidString }
    public init(account: UUID, title: String, due: Date?, source: MailSummary? = nil,
                kind: Kind = .reminder, people: [String] = [], messageID: String? = nil,
                created: Date = Date(), details: String = "") {
        id = UUID(); self.account = account; self.title = title; self.due = due; self.source = source
        self.kind = kind; self.created = created; self.details = details; self.messageID = messageID
        self.people = people; finished = false
    }

    /// Sources are positive evidence only. Missing local history never proves non-delivery.
    public func received(in rows: [LocatedMessage]) -> [String: MailSummary] {
        var result: [String: MailSummary] = [:]
        let members = Set(people.map { $0.lowercased() })
        for record in rows where record.accountID == account {
            let row = record.summary
            guard let date = row.date, date >= created, row.id != source?.id,
                  let sender = row.contactAddresses.first?.email.lowercased(), members.contains(sender),
                  !["自动回复", "自动答复", "out of office", "automatic reply", "auto-reply"].contains(where: row.subject.lowercased().contains)
            else { continue }
            if kind == .collection {
                let keyword = details.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !keyword.isEmpty, row.subject.localizedCaseInsensitiveContains(keyword),
                      row.hasAttachments == true else { continue }
            } else {
                guard let mid = messageID, !mid.isEmpty else { continue }
                let references = [row.references, row.parentMessageID].compactMap { $0 }.joined(separator: " ")
                guard references.split(whereSeparator: { $0.isWhitespace }).contains(where: {
                    $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>")) == mid.trimmingCharacters(in: CharacterSet(charactersIn: "<>"))
                }) else { continue }
            }
            if (result[sender]?.date ?? .distantPast) < date { result[sender] = row }
        }
        return result
    }
}

extension MailStore {
    public func workItems(account: UUID) throws -> [MailWorkItem] {
        guard accounts.contains(where: { $0.id == account }) else { throw MailFailure.changedMailbox }
        let items = try files.read([MailWorkItem].self, account: account, key: "work-items-v1") ?? []
        return items.filter { $0.account == account }
    }

    @discardableResult public func saveWork(_ item: MailWorkItem, replacing previous: MailWorkItem? = nil) throws -> MailWorkItem {
        var all = try workItems(account: item.account)
        guard !item.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              item.title.count <= 300, item.details.count <= 32000, item.people.count <= 50,
              item.people.allSatisfy(MailValidation.isAddress) else { throw MailFailure.invalid(String(localized: "请核对标题、名单和内容长度。")) }
        if let previous {
            guard let index = all.firstIndex(of: previous), item.id == previous.id else { throw MailFailure.changedMailbox }
            all[index] = item
        } else {
            guard all.count < 500 else { throw MailFailure.invalid(String(localized: "请先清理已完成的事项。")) }
            if let matching = all.first(where: { existing in
                !existing.finished && existing.kind == item.kind &&
                ((item.kind == .reminder && item.source != nil && item.source?.id == existing.source?.id) ||
                 (item.kind == .followUp && item.messageID != nil && item.messageID == existing.messageID))
            }) { return matching }
            all.insert(item, at: 0)
        }
        try files.write(all, account: item.account, key: "work-items-v1")
        return item
    }

    public func removeWork(_ item: MailWorkItem) throws {
        var items = try workItems(account: item.account)
        guard let index = items.firstIndex(of: item) else { throw MailFailure.changedMailbox }
        items.remove(at: index)
        try files.write(items, account: item.account, key: "work-items-v1")
    }

    public func cachedSource(_ row: LocatedMessage) throws -> MailBody? {
        guard accounts.contains(where: { $0.id == row.accountID }) else { throw MailFailure.changedMailbox }
        return try files.read(MailBody.self, account: row.accountID, key: "body:" + row.summary.id)
    }
}

public struct WorkQuery: Equatable, Sendable {
    public var words: [String]
    public var unread: Bool
    public var attached: Bool
    public var interval: DateInterval?
    public var period: String?
    public var sender: String?
    public var serverTerm: String? { words.first ?? sender }
    public init(_ text: String, now: Date = Date(), calendar: Calendar = .current) {
        var value = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        for (en, zh) in [("last week","上周"),("this week","本周"),("last month","上月"),("this month","本月"),("today","今天"),("yesterday","昨天")] {
            value = value.replacingOccurrences(of: "\\b" + en + "\\b(?![.@])", with: zh, options: .regularExpression)
        }
        value = value.replacingOccurrences(of: #"(?<![:@])\b(?:with )?attachments?\b(?![.@])"#, with: " has:attachment ", options: .regularExpression)
            .replacingOccurrences(of: #"(?<![:@])\bunread\b(?![.@])"#, with: " is:unread ", options: .regularExpression)
        unread = value.contains("未读") || value.contains("is:unread")
        attached = value.contains("附件") || value.contains("has:attachment")
        for (phrase, unit, shift) in [("上周", Calendar.Component.weekOfYear, -1), ("本周", .weekOfYear, 0), ("今天", .day, 0), ("昨天", .day, -1), ("本月", .month, 0), ("上月", .month, -1)] where value.contains(phrase) {
            if let day = calendar.date(byAdding: unit, value: shift, to: now) {
                interval = calendar.dateInterval(of: unit, for: day); period = phrase
                value = value.replacingOccurrences(of: phrase, with: " ")
            }
            break
        }
        for phrase in ["帮我找一下", "帮我找", "请查找", "找一下"] { value = value.replacingOccurrences(of: phrase, with: " ") }
        for pattern in [#"(?:from:|\bfrom\s+|发件人[:：])\s*([^\s，,]+)"#, #"([^\s，,]+?)(?:发给我的|发来的|发送的)"#] {
            if let match = try? NSRegularExpression(pattern: pattern).firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
               let address = Range(match.range(at: 1), in: value), let full = Range(match.range, in: value) {
                sender = String(value[address])
                value.replaceSubrange(full, with: " ")
                break
            }
        }
        for phrase in ["has:attachment", "is:unread", "发给我的", "发来的", "发送的", "带有", "带附件", "有附件", "未读", "附件", "的邮件", "邮件", "只看", "只要", "关于", "有哪些", "from:", "subject:"] {
            value = value.replacingOccurrences(of: phrase, with: " ")
        }
        words = value.components(separatedBy: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "，,、。？?的"))).map { $0.hasPrefix("带") && $0.count > 1 ? String($0.dropFirst()) : $0 }.filter { !$0.isEmpty && $0 != "带" }
    }
    public func matches(_ m: MailSummary) -> Bool {
        if unread && !m.unread || attached && m.hasAttachments != true { return false }
        if let interval, m.date.map({ $0 >= interval.start && $0 < interval.end }) != true { return false }
        if let sender, ![m.sender, m.senderName ?? "", m.senderAddress ?? ""].contains(where: { $0.localizedCaseInsensitiveContains(sender) }) { return false }
        guard !words.isEmpty else { return true }
        let value = [m.subject, m.sender, m.senderName ?? "", m.senderAddress ?? "", m.preview ?? ""].joined(separator: " ")
        return words.allSatisfy { value.localizedCaseInsensitiveContains($0) }
    }
}

public enum MailChecks {
    public static func protectedText(_ text: String) -> String {
        let clipped = String(text.prefix(100_000))
        let clean = clipped.replacingOccurrences(of: #"(?i)(?:bearer\s+|(?:password|api[_-]?key|密码|口令)\s*[:：=]\s*)[^\s,;]+"#, with: "••••••", options: .regularExpression)
        guard clean.range(of: #"(?i)验证码|安全码|动态码|口令|verification code|one.time (?:code|password)|OTP|2FA"#, options: .regularExpression) != nil else { return clean }
        return clean.replacingOccurrences(of: #"(?<![0-9])(?:[0-9][ -]?){3,7}[0-9](?![0-9])"#, with: "••••••", options: .regularExpression)
    }
    public static func beforeSending(_ draft: MailDraft, from email: String) -> [String] {
        let text = splitHistory(draft.text).current
        var risks = [String]()
        if draft.attachments.isEmpty && ["见附件", "随附", "附件中", "请查收附件", "attached", "enclosed"].contains(where: text.lowercased().contains) {
            risks.append(String(localized: "正文提到了附件，但没有添加文件。"))
        }
        if let group = try? draft.recipientGroups() {
            let visible = group.to + group.cc
            let domain = email.lowercased().split(separator: "@").last
            let external = (visible + group.bcc).filter { $0.lowercased().split(separator: "@").last != domain }
            if !external.isEmpty { risks.append(String(localized: "含 \(external.count) 位不同域名的收件人。")) }
            if visible.count >= 5 { risks.append(String(localized: "收件和抄送地址会对彼此可见。")) }
        }
        if let range = text.range(of: #"(?:\d{4}[-年/.])?\d{1,2}[-月/.]\d{1,2}日?|\d{1,2}\s*日(?:交货|送达|完成|交付|前)|(?:今天|明天|后天|周[一二三四五六日])\s*(?:上午|下午)?\s*\d{1,2}\s*(?:点|[:：]\d{2})"#, options: .regularExpression) {
            risks.append(String(localized: "请核对正文中的时间「\(text[range])」。"))
        }
        if text.range(of: #"(?i)验证码|登录口令|密码[:：]|身份证号|银行卡号|api[_-]?key"#, options: .regularExpression) != nil {
            risks.append(String(localized: "正文可能含敏感信息，请核对。"))
        }
        return risks
    }
    public static func incoming(_ row: MailSummary, body: MailBody? = nil) -> [String] {
        var risks: [String] = []
        if let real = (row.senderAddress ?? row.contactAddresses.first?.email)?.lowercased(), !real.isEmpty {
            if MailValidation.isAddress(row.replyAddress), row.replyAddress.lowercased() != real {
                risks.append(String(localized: "发件地址 \(real) 与回复地址 \(row.replyAddress) 不同。"))
            }
            if let name = row.senderName, MailValidation.isAddress(name), name.lowercased() != real {
                risks.append(String(localized: "显示名称与真实邮箱 \(real) 不同。"))
            }
        }
        if body?.attachments?.contains(where: { ["apk","exe","cmd","js","bat","scr","vbs","mobileconfig"].contains(($0.name as NSString).pathExtension.lowercased()) }) == true {
            risks.append(String(localized: "包含可执行文件或配置文件，打开前请核对来源。"))
        }
        return risks
    }

    public static func needsAttention(_ row: MailSummary, now: Date = Date()) -> Bool {
        guard row.folder.uppercased() == "INBOX", incoming(row).isEmpty, let d = row.date, d <= now,
              now.timeIntervalSince(d) < 7 * 86400 else { return false }
        let text = row.subject + " " + (row.preview ?? "")
        guard text.range(of: #"(?i)验证码|动态码|安全码|\bOTP\b|自动回复|automatic reply|out of office"#, options: .regularExpression) == nil else { return false }
        return ["请确认", "请回复", "请反馈", "请核对", "待确认", "待审批", "请于", "please confirm", "please reply"].contains(where: text.lowercased().contains)
    }
}

extension MailChecks {
    public static func textRows(_ data: Data, start: Int, end: Int) throws -> String {
        guard data.count <= 512 * 1024, let decoded = String(data: data, encoding: .utf8), !decoded.contains("\0")
        else { throw MailFailure.invalid(String(localized: "仅支持 512 KB 内的 UTF-8 文本。")) }
        let rows = decoded.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        guard start > 0, end >= start, end <= rows.count, end - start < 100 else { throw MailFailure.invalid(String(localized: "请核对行号，共 \(rows.count) 行。")) }
        let value = rows[(start - 1)..<end].joined(separator: "\n")
        guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, value.count <= 4000 else { throw MailFailure.invalid(String(localized: "请选取 1–4000 字的范围。")) }
        return value
    }
}

extension MailChecks {
    /// Use the message's day for relative terms. An unqualified clock time, an
    /// unsupported zone or a nonexistent local time must not create an event.
    public static func proposedTime(_ row: MailSummary, calendar: Calendar = .current) -> Date? {
        guard let sent = row.date else { return nil }
        let text = row.subject + " " + (row.preview ?? "")
        guard text.range(of: #"(?i)\b(UTC|GMT|CST|PST|EST|PDT|EDT|CET|JST)\b|时区|时间[（(]|[+-]\d\d:?\d\d"#, options: .regularExpression) == nil else { return nil }
        let pattern = #"(今天|明天|后天|(?:(\d{4})[-年/.])?(\d{1,2})[-月/.](\d{1,2})日?)\s*(上午|下午|晚上)?\s*([01]?\d|2[0-3])\s*(?:(?:[:：]([0-5]\d))|(?:点(?:([0-5]?\d)分?)?))(?!\d|半)"#
        guard let match = try? NSRegularExpression(pattern: pattern).firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        func part(_ index: Int) -> String { Range(match.range(at: index), in: text).map { String(text[$0]) } ?? "" }
        guard var hour = Int(part(6)) else { return nil }
        if part(5) == "上午" && hour == 12 { hour = 0 }
        if (part(5) == "下午" || part(5) == "晚上") && hour < 12 { hour += 12 }
        let shift = part(1) == "明天" ? 1 : part(1) == "后天" ? 2 : 0
        guard let date = calendar.date(byAdding: .day, value: shift, to: sent) else { return nil }
        var fields = calendar.dateComponents([.year,.month,.day], from: date)
        if let month = Int(part(3)) {
            fields.month = month; fields.day = Int(part(4)); fields.year = Int(part(2)) ?? fields.year
        }
        fields.hour = hour; fields.minute = Int(part(7)) ?? Int(part(8)) ?? 0
        guard let result = calendar.date(from: fields), calendar.date(result, matchesComponents: fields) else { return nil }
        return result
    }
    public static func isMeeting(_ row: MailSummary) -> Bool {
        let text = (row.subject + " " + (row.preview ?? "")).lowercased()
        return ["会议", "开会", "评审会", "例会", "meeting", "conference"].contains(where: text.contains)
            && !["取消", "cancelled", "canceled", "会议纪要"].contains(where: text.contains)
    }
    public static func splitHistory(_ text: String) -> (current: String, history: String?) {
        guard let range = text.range(of: #"(?im)^(?:[-—]{2,}\s*(?:原邮件|原始邮件|original message|forwarded message)\s*[-—]{2,}|On .{1,300} wrote:|在.{1,250}写道[：:]|> )"#, options: .regularExpression) else {
            return (text, nil)
        }
        let current = text[..<range.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
        return current.isEmpty ? (text, nil) : (current, String(text[range.lowerBound...]))
    }
}

/// Stored with reminder drafts so even reopening one after a restart cannot
/// bypass the check immediately before SMTP submission.
public struct FollowUpCheck: Codable, Equatable, Sendable {
    let itemID: UUID
    let account: UUID
    let title: String
    let person: String
    let keyword: String?
    let messageID: String?
    public init(item: MailWorkItem, person: String) {
        itemID = item.id; account = item.account; self.person = person.lowercased()
        keyword = item.kind == .collection ? item.details : nil
        messageID = item.messageID; title = item.title
    }
}

extension MailStore {
    func verifyFollowUp(_ check: FollowUpCheck, account: UUID, draft: MailDraft) async throws {
        let recipients = try draft.recipientGroups()
        guard check.account == account, recipients.to.map({ $0.lowercased() }) == [check.person],
              recipients.cc.isEmpty, recipients.bcc.isEmpty else {
            throw MailFailure.invalid(String(localized: "催办对象已改变，请根据新的收件人单独拟信。"))
        }
        do { try await refreshInbox(account: account) }
        catch { throw MailFailure.invalid(String(localized: "未能核对最新回复，尚未发送。请先检查网络和邮箱。")) }
        guard let current = try workItems(account: account).first(where: { $0.id == check.itemID }),
              !current.finished, current.kind == .collection || current.kind == .followUp,
              current.people.contains(where: { $0.lowercased() == check.person }),
              FollowUpCheck(item: current, person: check.person) == check else {
            throw MailFailure.invalid(String(localized: "跟进事项已改变，尚未发送。请返回事项重新核对。"))
        }
        let inbox = try cachedInbox().filter { $0.accountID == account }
        guard !inboxHasMore(account: account) || inbox.contains(where: { ($0.summary.date ?? .distantFuture) <= current.created }) else {
            throw MailFailure.invalid(String(localized: "跟进期间的邮件尚未加载完整，请补收更早的邮件再试。"))
        }
        guard current.received(in: inbox)[check.person] == nil else {
            throw MailFailure.invalid(String(localized: "核对时发现新回复，已停止发送。请先查看原信。"))
        }
    }
}
