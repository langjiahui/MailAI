import SwiftUI
import MailAICore

enum WorkRoute: String, Identifiable {
    case today, search
    var id: String { rawValue }
}

struct WorkRevision: Equatable {
    let account: UUID?
    let ids: [UUID]
    let folder: String
    let refresh: Date?
    let unified: Bool
    let revision: Int
    let sent: [String]
    @MainActor init(store: MailStore, unified: Bool) {
        account = store.selectedID; ids = store.accounts.map(\.id); folder = store.folder
        refresh = store.lastRefresh; self.unified = unified; revision = WorkAlerts.shared.revision
        sent = store.drafts.filter { $0.state == .sent }.compactMap(\.inReplyTo)
    }
}

struct WorkSnapshot: Sendable {
    var todayMail: [LocatedMessage] = []
    var rows: [LocatedMessage] = []
    var tasks: [MailWorkItem] = []
    var suggestions: [LocatedMessage] = []
    var today: [MailWorkItem] = []
    var times: [String: Date] = [:]
    var meetings: Set<String> = []
    var conflicts: Set<Date> = []
    var count: Int { today.count + suggestions.count }

    @MainActor init(store: MailStore, unified: Bool) async throws {
        let owners = store.accounts.filter { unified || $0.id == store.selectedID }
        tasks = try owners.flatMap { try store.workItems(account: $0.id) }
            .sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
        if !unified, let id = store.selectedID, store.folder == "INBOX" {
            rows = store.messages.map { LocatedMessage(accountID: id, summary: $0) }
        } else {
            rows = try store.cachedInbox().filter { unified || $0.accountID == store.selectedID }
        }
        let account = store.selectedID, replies = Set(store.drafts.filter { $0.state == .sent }.compactMap(\.inReplyTo))
        try await evaluate(account: account, replies: replies)
    }

    // Never scan message text on the main actor or let a cancelled scan publish results.
    nonisolated private mutating func evaluate(account: UUID?, replies: Set<String>) async throws {
        let now = Date(), calendar = Calendar.current
        let day = calendar.dateInterval(of: .day, for: now)
        let end = day?.end ?? now
        todayMail = rows.filter { ($0.summary.date ?? .distantPast) >= (day?.start ?? now) && ($0.summary.date ?? .distantFuture) < end }
        today = tasks.filter { !$0.finished && $0.kind != .note && ($0.due ?? .distantFuture) < end }
        let linked = Set(tasks.compactMap { item in
            item.kind == .reminder ? item.source.map { LocatedMessage(accountID: item.account, summary: $0).id } : nil
        })
        for row in rows where !linked.contains(row.id) {
            try Task.checkCancellation()
            let summary = row.summary
            guard summary.isFlagged == true || (summary.date ?? .distantPast) > now.addingTimeInterval(-604800) else { continue }
            let attention = summary.isFlagged == true || MailChecks.needsAttention(summary, now: now)
            let meeting = MailChecks.isMeeting(summary)
            guard attention || meeting else { continue }
            if row.accountID == account, let mid = summary.messageID, replies.contains(mid) { continue }
            let proposed = MailChecks.proposedTime(summary)
            if meeting, let proposed, proposed > now, MailChecks.incoming(summary).isEmpty {
                meetings.insert(row.id)
            } else if !attention { continue }
            times[row.id] = proposed
            suggestions.append(row)
        }
        let byTime = Dictionary(grouping: meetings.compactMap { times[$0] }, by: { $0 })
        conflicts = Set(byTime.filter { $0.value.count > 1 }.keys)
        let deadlines = times
        suggestions.sort { (deadlines[$0.id] ?? .distantFuture) < (deadlines[$1.id] ?? .distantFuture) }
    }
}

struct WorkHub: View {
    let store: MailStore
    let unified: Bool
    @State var route: WorkRoute
    let focusID: String?
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: WorkSnapshot?
    @State private var editor: MailWorkItem?
    @State private var failure: String?
    @State private var meeting: LocatedMessage?
    @State private var showBrief = false
    private var email: String { store.selected?.email ?? "" }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("小邮", selection: $route) {
                    Text("待处理").tag(WorkRoute.today)
                    Text("找邮件").tag(WorkRoute.search)
                }.pickerStyle(.segmented).padding(.horizontal).padding(.bottom, 10)
                if let failure { MailNotice(text: failure, critical: true).padding() }
                if let snapshot {
                    Group {
                        if route == .today { agenda(snapshot) }
                        else { WorkSearch(store: store, unified: unified, rows: snapshot.rows) }
                    }.mailChange(route)
                }
            }
            .navigationTitle(String(localized: "小邮")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    if route == .today, let id = store.selectedID {
                        Menu {
                            Button("添加待办", systemImage: "checklist") {
                                editor = MailWorkItem(account: id, title: "", due: nil)
                            }
                            Button("收集材料", systemImage: "tray.and.arrow.down") {
                                editor = MailWorkItem(account: id, title: "", due: nil, kind: .collection)
                            }
                        } label: { Label("新建", systemImage: "plus") }
                        .accessibilityIdentifier("work-add")
                    }
                }
            }
            .sheet(item: $meeting) { row in
                if let date = snapshot?.times[row.id] { MeetingEditor(title: row.summary.subject, start: date) }
            }
            .sheet(item: $editor) { WorkEditor(store: store, item: $0) }
            .task(id: WorkRevision(store: store, unified: unified)) {
                do {
                    let result = try await WorkSnapshot(store: store, unified: unified)
                    try Task.checkCancellation()
                    snapshot = result; failure = nil
                } catch is CancellationError { }
                catch { snapshot = nil; failure = error.localizedDescription }
            }
        }.presentationDetents([.large]).presentationDragIndicator(.visible)
    }
    private func agenda(_ data: WorkSnapshot) -> some View {
        let other = data.tasks.filter { !$0.finished && $0.kind != .note && !data.today.contains($0) }
        let completed = data.tasks.filter { $0.finished || $0.kind == .note }
        let todayMail = data.todayMail
        let brief = String(localized: "今日简报") + " · " + (unified ? String(localized: "所有收件箱") : email) +
            "\n" + String(localized: "今天收到 \(todayMail.count) 封，未读 \(todayMail.filter(\.summary.unread).count) 封。到期 \(data.today.count) 项，建议核对 \(data.suggestions.count) 封。") +
            "\n" + (data.today.map(\.title) + data.suggestions.map(\.summary.subject)).prefix(12).joined(separator: "\n")
        return ScrollViewReader { proxy in
            List {
                Section {
                    DisclosureGroup(isExpanded: $showBrief) {
                        Text(brief).font(.subheadline).textSelection(.enabled)
                        ForEach(todayMail.prefix(5)) { row in link(row) }
                        if !unified, let account = store.selectedID {
                            Button("保存简报") { editor = MailWorkItem(account: account, title: String(localized: "今日简报"), due: nil, kind: .note, details: brief) }
                        }
                        ShareLink(item: MailChecks.protectedText(brief)) { Label("分享简报", systemImage: "square.and.arrow.up") }
                    } label: {
                        HStack(spacing: 10) {
                            PocketBird(size: 48, assistant: true)
                            Text("今日简报").font(.headline)
                        }.foregroundStyle(.primary)
                    }
                } footer: {
                    Text("\(unified ? String(localized: "所有收件箱") : email) · 仅统计本机已同步的邮件。")
                }
                if !data.today.isEmpty { Section("今天及逾期") { workRows(data.today) } }
                if !data.suggestions.isEmpty {
                    Section {
                        ForEach(data.suggestions) { row in
                            VStack(alignment: .leading, spacing: 4) {
                                link(row)
                                if let text = row.summary.preview, !text.isEmpty {
                                    Text(text).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
                                }
                                if let date = data.times[row.id] {
                                    Text("推测时间 · \(date.formatted()) · \(TimeZone.current.identifier)").font(.caption).foregroundStyle(.secondary)
                                    if data.meetings.contains(row.id) {
                                        if data.conflicts.contains(date) {
                                            Label("同一时间还有其他会议", systemImage: "calendar.badge.exclamationmark").font(.subheadline)
                                        }
                                        Button("在日历中核对", systemImage: "calendar") { meeting = row }
                                            .font(.subheadline).buttonStyle(.borderless).frame(minHeight: 44)
                                    }
                                }
                                HStack(spacing: 20) {
                                    Button("提醒我", systemImage: "bell") {
                                        editor = MailWorkItem(account: row.accountID, title: row.summary.subject,
                                                              due: data.times[row.id].flatMap { $0 > Date() ? $0 : nil } ?? Date().addingTimeInterval(3600), source: row.summary)
                                    }
                                    Button("忽略") { ignore(row) }
                                }.font(.subheadline).buttonStyle(.borderless).frame(minHeight: 44)
                            }
                        }
                    } header: { Text("建议核对") } footer: { Text("根据星标和近期邮件中的请求筛选。忽略后可在已完成中恢复。") }
                }
                if !other.isEmpty { Section("待跟进") { workRows(other) } }
                if data.count == 0 && other.isEmpty {
                    ContentUnavailableView("暂无待处理", systemImage: "checkmark.circle",
                                           description: Text("从原信添加提醒，或点右上角新建待办。"))
                }
                if !completed.isEmpty {
                    DisclosureGroup("已完成和已保存 · \(completed.count)") { workRows(completed) }
                }
            }
            .onAppear { if let focusID { proxy.scrollTo(focusID, anchor: .center) } }
        }
    }
    private func link(_ row: LocatedMessage) -> some View {
        NavigationLink {
            UnifiedReaderView(store: store, item: row)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(row.summary.subject).font(.body.weight(.medium)).lineLimit(2)
                Text(row.summary.displaySender + (unified ? " · " + (store.accounts.first { $0.id == row.accountID }?.email ?? "") : ""))
                    .font(.caption).foregroundStyle(.secondary)
            }.frame(minHeight: 44)
        }
    }
    private func workRows(_ items: [MailWorkItem]) -> some View {
        ForEach(items) { item in
            NavigationLink { WorkDetail(store: store, item: item) } label: {
                HStack(spacing: 12) {
                    Image(systemName: item.finished ? "checkmark.circle" : item.kind == .collection ? "tray.and.arrow.down" : item.kind == .followUp ? "arrowshape.turn.up.left" : item.kind == .note ? "doc.text" : "bell")
                        .foregroundStyle(MailTheme.blue)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title).lineLimit(2)
                        if let due = item.due { Text(due.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundStyle(.secondary) }
                        if unified { Text(store.accounts.first { $0.id == item.account }?.email ?? "").font(.caption).foregroundStyle(.secondary) }
                    }
                }.frame(minHeight: 44)
            }.id(item.notificationID)
        }
    }
    private func ignore(_ row: LocatedMessage) {
        do {
            var item = MailWorkItem(account: row.accountID, title: row.summary.subject, due: nil, source: row.summary)
            item.finished = true
            try store.saveWork(item)
            WorkAlerts.shared.revision += 1
        } catch { failure = error.localizedDescription }
    }
}

private struct WorkDetail: View {
    let store: MailStore
    @State var item: MailWorkItem
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var received: [String: MailSummary] = [:]
    @State private var status: String?
    @State private var candidate: String?
    @State private var composing = false
    @State private var checking: Task<Void, Never>?
    @State private var verified: Date?
    var body: some View {
        List {
            Section {
                Text(item.title).font(.title3.weight(.semibold))
                if let due = item.due { Label(due.formatted(), systemImage: "bell") }
                if !item.details.isEmpty { Text(item.details).textSelection(.enabled) }
                if let source = item.source { original(source) }
                if let status { Text(status).font(.footnote).foregroundStyle(.secondary) }
            } footer: { Text(store.accounts.first { $0.id == item.account }?.email ?? String(localized: "邮箱已移除")) }
            if !item.people.isEmpty {
                Section {
                    if checking != nil { ProgressView("正在核对最新回复…") }
                    else { Button("重新核对", systemImage: "arrow.clockwise") { check(nil) } }
                    ForEach(item.people, id: \.self) { person in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(person).font(.body.weight(.medium))
                            if let row = received[person.lowercased()] { original(row) }
                            else {
                                Text("已同步范围内未匹配").font(.footnote).foregroundStyle(.secondary)
                                if !item.finished { Button("核对后拟提醒") { check(person) }.disabled(checking != nil).frame(minHeight: 44) }
                            }
                        }
                    }
                } header: { Text("已匹配 \(received.count) / \(item.people.count)") }
                footer: { Text((verified.map { String(localized: "更新于 ") + $0.formatted() + String(localized: "。") } ?? "") + String(localized: "仅查本机收件箱，排除常见自动回复。未同步的邮件和其他文件夹请另行核实。")) }
            }
            Section {
                if item.kind != .note { Button(item.finished ? String(localized: "恢复待办") : String(localized: "标记完成"), systemImage: item.finished ? "arrow.uturn.backward" : "checkmark.circle") { finish() }
                        .sensoryFeedback(.success, trigger: item.finished) { _, done in done }
                        .mailChange(item.finished) }
                Button("编辑") { editing = true }
                ShareLink(item: MailChecks.protectedText(item.title + "\n" + item.details))
                Button("删除", role: .destructive) { confirmDelete = true }
            }.disabled(checking != nil)
        }
        .navigationTitle(String(localized: "事项详情")).navigationBarTitleDisplayMode(.inline)
        .onAppear { load() }
        .onDisappear { checking?.cancel(); checking = nil }
        .sheet(isPresented: $editing, onDismiss: load) { WorkEditor(store: store, item: item, editing: true) }
        .sheet(isPresented: $composing) { ComposerView(store: store) }
        .alert(String(localized: "删除本机记录？"), isPresented: $confirmDelete) {
            Button("删除", role: .destructive) {
                do { try store.removeWork(item); WorkAlerts.shared.cancel(item); dismiss() }
                catch { status = error.localizedDescription }
            }
            Button("取消", role: .cancel) {}
        }
        .alert(String(localized: "创建提醒草稿？"), isPresented: Binding(get: { candidate != nil }, set: { if !$0 { candidate = nil } })) {
            Button("创建草稿") { if let candidate { draft(candidate) } }
            Button("取消", role: .cancel) {}
        } message: { Text("已刷新收件箱。请核对其他文件夹及历史记录，确认是否需要向 \(candidate ?? "") 发信。") }
    }
    private func original(_ summary: MailSummary) -> some View {
        NavigationLink { UnifiedReaderView(store: store, item: LocatedMessage(accountID: item.account, summary: summary)) } label: {
            Label(summary.subject, systemImage: "envelope").foregroundStyle(MailTheme.blue)
        }
    }
    private func load() {
        do {
            guard let current = try store.workItems(account: item.account).first(where: { $0.id == item.id }) else { dismiss(); return }
            item = current
            received = item.received(in: try store.cachedInbox())
        } catch { status = error.localizedDescription }
    }
    private func finish() {
        do {
            var next = item; next.finished.toggle()
            if !next.finished && (next.due ?? .distantFuture) <= Date() { next.due = nil }
            try store.saveWork(next, replacing: item); item = next
            Task { status = await WorkAlerts.shared.schedule(next, store: store) }
        } catch { status = error.localizedDescription }
    }
    private func check(_ person: String?) {
        guard checking == nil else { return }
        status = nil; candidate = nil; verified = nil
        checking = Task {
            defer { checking = nil }
            do {
                try await store.refreshInbox(account: item.account)
                try Task.checkCancellation()
                guard try store.workItems(account: item.account).contains(item) else { throw MailFailure.changedMailbox }
                received = item.received(in: try store.cachedInbox())
                verified = Date()
                if let person, !item.finished {
                    if received[person.lowercased()] == nil { candidate = person }
                    else { status = String(localized: "发现新的往来，请先查看原信。") }
                }
            } catch { if !Task.isCancelled { status = String(localized: "核对未完成，请先检查网络和邮箱，再重试。") } }
        }
    }
    private func draft(_ person: String) {
        do {
            guard !item.finished, item.people.contains(person), try store.workItems(account: item.account).contains(item),
                  item.received(in: try store.cachedInbox())[person.lowercased()] == nil,
                  let verified, Date().timeIntervalSince(verified) < 60 else { throw MailFailure.changedMailbox }
            if store.selectedID != item.account { try store.selectAccount(item.account) }
            try store.newDraft()
            store.updateDraft {
                $0.to = person
                $0.followUp = FollowUpCheck(item: item, person: person)
                $0.subject = "Re: " + item.title
                $0.inReplyTo = item.messageID
                $0.text = String(localized: "您好，想跟进一下「\(item.title)」的进展，方便时请告知。谢谢！\n\n") + $0.text
            }
            composing = true
        } catch { status = String(localized: "请重新核对最新进度，草稿尚未创建。") }
    }
}
