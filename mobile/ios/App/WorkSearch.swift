import SwiftUI
import MailAICore

private struct Evidence: Identifiable {
    let id = UUID()
    let owner: UUID
    let text: String
    let rows: [LocatedMessage]
}

struct WorkSearch: View {
    let store: MailStore
    let unified: Bool
    let rows: [LocatedMessage]
    @Environment(\.scenePhase) private var phase
    @FocusState private var searching: Bool
    @State private var input = ""
    @State private var query = WorkQuery("")
    @State private var online: [LocatedMessage] = []
    @State private var filtering: Task<Void, Never>?
    @State private var results: [LocatedMessage] = []
    @State private var selection: [LocatedMessage] = []
    @State private var task: Task<Void, Never>?
    @State private var scoped: Evidence?
    @State private var status: String?
    @State private var cap = 0
    @State private var page = 50
    @State private var more = false
    private var local: [LocatedMessage] {
        guard !unified, let id = store.selectedID else { return rows }
        return store.messages.map { LocatedMessage(accountID: id, summary: $0) }
    }
    private var scope: String {
        unified ? String(localized: "所有收件箱") : (store.selected?.email ?? "") + " · " + (store.folders.first { $0.name == store.folder } ?? MailFolder(name: store.folder)).title
    }
    var body: some View {
        List {
            Section {
                MailSearchField(text: $input, prompt: String(localized: "如：上周林晓雨发来的合同附件"))
                    .focused($searching)
                if !input.isEmpty {
                    ScrollView(.horizontal) {
                        HStack {
                            if let sender = query.sender { chip(String(localized: "发件人 ") + sender) { query.sender = nil } }
                            if let period = query.period { chip(NSLocalizedString(period, comment: "")) { query.interval = nil; query.period = nil } }
                            if query.attached { chip(String(localized: "附件")) { query.attached = false } }
                            if query.unread { chip(String(localized: "未读")) { query.unread = false } }
                            ForEach(Array(query.words.enumerated()), id: \.offset) { idx, word in
                                chip(word) { query.words.remove(at: idx) }
                            }
                            Button("重置") { query = WorkQuery(input) }.frame(minHeight: 44)
                        }
                    }
                }
                if task != nil {
                    HStack { ProgressView("查询中…"); Spacer(); Button("取消") { reset(); status = String(localized: "已取消，保留本机结果。") } }
                } else if let term = query.serverTerm, cap == 0 || (more && cap < 500) {
                    Button((cap == 0 ? String(localized: "补查服务器") : String(localized: "继续查找")) + " · " + term, systemImage: "network") { search(term) }
                }
                if let status { Text(status).font(.footnote).foregroundStyle(.secondary) }
            } footer: {
                Text(scope + " · " + (cap == 0 ? String(localized: "仅本机列表") : String(localized: "含服务器结果")) + " · " + String(localized: "关键词匹配发件人、主题和可用摘要，附件信息可能不完整。"))
            }
            Section("匹配 \(results.count) 封") {
                ForEach(results.prefix(page)) { row in
                    HStack(spacing: 8) {
                        let checked = selection.contains { $0.id == row.id }
                        Button {
                            searching = false
                            if checked { selection.removeAll { $0.id == row.id } }
                            else { selection.append(row) }
                        } label: {
                            MailSelectionIcon(selected: checked)
                        }.accessibilityLabel((checked ? String(localized: "移除来源 ") : String(localized: "选择来源 ")) + row.summary.subject)
                            .buttonStyle(MailPressButtonStyle(cornerRadius: 22))
                            .disabled(!checked && (selection.count >= 5 || (selection.first?.accountID ?? row.accountID) != row.accountID))
                        NavigationLink { UnifiedReaderView(store: store, item: row) } label: {
                            MailRow(summary: row.summary, account: unified ? store.accounts.first { $0.id == row.accountID }?.email : nil)
                        }
                    }
                }
                if page < results.count { Button("显示更多") { page += 50 } }
            }
        }
        .safeAreaInset(edge: .bottom) {
            MailGlassGroup(phase: selection.isEmpty) { glass in
                if !selection.isEmpty {
                    VStack(spacing: 6) {
                        Text("同一邮箱最多 5 封，仅使用已缓存的文字。").font(.caption).foregroundStyle(.secondary)
                        Button("核对来源 · \(selection.count)") { prepare() }.mailPrimary().mailGlassID("review", in: glass).accessibilityIdentifier("work-evidence")
                    }.padding(.horizontal).padding(.vertical, 8).background(MailTheme.surface)
                }
            }
        }
        .sensoryFeedback(.selection, trigger: selection.count) { _, count in count > 0 }
        .sheet(item: $scoped) { evidence in
            AssistantPanel(text: evidence.text, store: store, owner: evidence.owner, evidence: evidence.rows)
        }
        .onChange(of: input) { _, value in let updated = WorkQuery(value); if updated == query { reset() } else { query = updated } }
        .onChange(of: query) { _, _ in reset() }
        .onChange(of: store.lastRefresh) { _, _ in filter() }
        .onChange(of: store.selectedID) { _, _ in if !unified { reset() } }
        .onChange(of: phase) { _, value in if value != .active { task?.cancel(); task = nil } }
        .onAppear { filter() }
        .onDisappear { task?.cancel(); task = nil; filtering?.cancel() }
    }
    private func chip(_ title: String, remove: @escaping () -> Void) -> some View {
        Button(action: remove) {
            HStack { Text(title); Image(systemName: "xmark").font(.caption2) }
                .font(.subheadline).padding(.horizontal, 12).padding(.vertical, 7)
                .background(MailTheme.blue.opacity(0.09), in: Capsule()).frame(minHeight: 44)
        }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityLabel(String(localized: "移除条件 ") + title)
    }
    private func reset() {
        task?.cancel(); task = nil; selection = []; online = []; cap = 0; page = 50; status = nil; filter()
    }
    private func filter() {
        filtering?.cancel()
        let all = online + local, criteria = query
        filtering = Task {
            if all.count > 500 { try? await Task.sleep(for: .milliseconds(135)) }
            guard !Task.isCancelled else { return }
            let matches = await Self.find(criteria, in: all)
            guard !Task.isCancelled else { return }
            results = matches
            selection.removeAll { item in !matches.contains { $0.id == item.id } }
        }
    }
    nonisolated private static func find(_ criteria: WorkQuery, in all: [LocatedMessage]) async -> [LocatedMessage] {
        var seen = Set<String>(), matches: [LocatedMessage] = []
        for row in all {
            guard !Task.isCancelled else { return [] }
            if seen.insert(row.id).inserted, criteria.matches(row.summary) { matches.append(row) }
        }
        return matches
    }
    private func search(_ word: String) {
        let next = cap + 50
        task = Task {
            defer { if !Task.isCancelled { task = nil } }
            do {
                if unified {
                    let found = try await store.searchInboxes(word, limit: next)
                    try Task.checkCancellation()
                    online = found
                    more = Dictionary(grouping: found, by: \.accountID).values.contains { $0.count >= next }
                    let failed = store.accounts.filter { store.searchFailures[$0.id] != nil }.map(\.email)
                    status = failed.isEmpty ? nil : String(localized: "未完成：") + failed.joined(separator: String(localized: "、"))
                } else if let owner = store.selectedID {
                    let found = try await store.search(word, limit: next)
                    try Task.checkCancellation()
                    guard owner == store.selectedID else { throw MailFailure.changedMailbox }
                    online = found.map { LocatedMessage(accountID: owner, summary: $0) }
                    more = store.searchTotal > found.count
                    status = nil
                }
                cap = next; filter()
                if more { status = (status ?? "") + String(localized: " 每箱最多已查 \(cap) 封。") + (cap == 500 ? String(localized: "请缩小范围。") : "") }
                if status != nil && online.isEmpty { cap = 0 }
            } catch { if !Task.isCancelled { status = String(localized: "服务器查询未完成，仍可查看本机已有邮件。") } }
        }
    }
    private func prepare() {
        do {
            guard let owner = selection.first?.accountID, selection.allSatisfy({ $0.accountID == owner }),
                  store.accounts.contains(where: { $0.id == owner }) else { throw MailFailure.changedMailbox }
            let parts = try selection.enumerated().map { index, row in
                let body = try store.cachedSource(row)?.text
                let label = "[\(index + 1)] " + row.summary.subject + " · " + row.summary.displaySender + " · " + (row.summary.date?.formatted() ?? String(localized: "时间未知"))
                let value = body.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "仅标题和摘要，正文未缓存。\n") + (row.summary.preview ?? "")
                return String(label.prefix(350)) + "\n" + String(value.prefix(3400)) + (value.count > 3400 ? String(localized: "\n（已截取）") : "")
            }
            scoped = Evidence(owner: owner, text: parts.joined(separator: "\n\n"), rows: selection)
        } catch { status = String(localized: "无法读取所选原信，请重新核对邮箱与邮件。") }
    }
}
