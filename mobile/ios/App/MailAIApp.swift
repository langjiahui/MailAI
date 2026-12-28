import SwiftUI
import MailAICore
import Logging

@main struct MailAIApp: App {
    @State private var store: MailStore?
    @State private var startupError: String?
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("mail.appearance") private var appearance = "system"
    init() {
        LoggingSystem.bootstrap { _ in SwiftLogNoOpLogHandler() }
        BackgroundMail.shared.register()
        try? MailFiles.clearPreviews()
        #if DEBUG
        if CommandLine.arguments.contains("--ui-storage-error") {
            _startupError = State(initialValue: String(localized: "无法打开本地存储，请重试。现有数据会保留。"))
            return
        }
        if CommandLine.arguments.contains("--ui-fixture") {
            do { _store = State(initialValue: try DebugPreview.store()) } catch { _startupError = State(initialValue: String(localized: "界面验收数据不可用")) }
            return
        }
        #endif
        do { _store = State(initialValue: MailStore(vault: KeychainVault(), files: try MailFiles(), service: NativeMailService())) }
        catch { _startupError = State(initialValue: String(localized: "无法打开本地存储，请重启应用后重试。")) }
    }
    var body: some Scene {
        WindowGroup {
            Group {
                if let store, store.startupReady {
                    if store.accounts.isEmpty { WelcomeView(store: store) }
                    else { InboxView(store: store) }
                }
                else {
                    ContentUnavailableView { Label("存储暂不可用", systemImage: "externaldrive.badge.exclamationmark") } description: { Text(startupError ?? store?.error ?? String(localized: "请重试，现有数据会保留。")) } actions: {
                        Button("重试") { retryStorage() }.mailPrimary()
                    }
                }
            }.tint(MailTheme.blue)
                .preferredColorScheme(appearance == "system" ? nil : (appearance == "dark" ? .dark : .light))
                .onChange(of: scenePhase == .active && store?.startupReady == true && store?.accounts.isEmpty == false, initial: true) { _, active in
                    if active { PocketPost.shared.visit() }
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
                    if scenePhase == .active, let store, store.startupReady, !store.accounts.isEmpty { PocketPost.shared.visit() }
                }
                .task { if scenePhase == .active { BackgroundMail.shared.activate() } }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in if store?.startupReady != true { retryStorage() } }
                .onChange(of: store?.accounts) { _, _ in try? BackgroundMail.shared.synchronizeAccounts() }
                .task(id: store?.accounts.map(\.id)) {
                    guard let store, store.startupReady else { return }
                    await WorkAlerts.shared.clear(except: Set(store.accounts.map(\.id)))
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { if let store, !store.startupReady { retryStorage() }; BackgroundMail.shared.activate() }
                    else if phase == .inactive { try? BackgroundMail.shared.synchronizeAccounts() }
                    else if phase == .background { store?.cancelSubmission(); try? store?.saveDraft(); store?.cancelRefresh(); BackgroundMail.shared.enterBackground() }
                }
        }
    }
    private func retryStorage() {
        do {
            #if DEBUG
            if CommandLine.arguments.contains("--ui-fixture") { store = try DebugPreview.store(); startupError = nil; return }
            #endif
            store = MailStore(vault: KeychainVault(), files: try MailFiles(), service: NativeMailService()); startupError = nil
        } catch { startupError = String(localized: "仍无法打开本地存储。请稍后重试，现有数据会保留。") }
    }

}
/// Keep first-run setup independent of inbox navigation and tab selection.
struct WelcomeView: View {
    let store: MailStore
    @State private var addingAccount = false
    var body: some View {
        NavigationStack {
            if addingAccount {
                AccountView(store: store, onClose: { addingAccount = false })
            } else {
                ScrollView {
                    VStack(spacing: 20) {
                        PocketLogo()
                        Text("把邮箱，放进口袋").font(.title.bold())
                        Text("连接你的邮箱，开始轻松处理邮件。\n账号与邮件保存在你的设备上。")
                            .foregroundStyle(MailTheme.secondary).multilineTextAlignment(.center)
                    }.padding(24).frame(maxWidth: .infinity).padding(.top, 64)
                }.safeAreaInset(edge: .bottom) {
                    Button("添加邮箱", systemImage: "plus") { addingAccount = true }
                        .mailPrimary().accessibilityIdentifier("add-account").padding(24).background(MailTheme.surface)
                }
                    .background(MailTheme.surface).navigationTitle("MailAI").navigationBarTitleDisplayMode(.inline)
            }
        }
        .alert(String(localized: "操作提示"), isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("知道了") { store.error = nil }
        } message: { Text(store.error ?? "") }
    }
}

struct InboxView: View {
    @Bindable var store: MailStore
    @State private var addingAccount = false
    @State private var composing = false
    @State private var mailboxes = false
    @State private var searching = false
    @State private var searchHeaderVisible = true
    @State private var searchHeaderHeight: CGFloat = 44
    private let searchHeaderInset: CGFloat = 8
    @State private var showingDrafts = false
    // ReaderView stores its initial account and message in @State. Even when
    // navigation is already presented, a second destination needs a new reader.
    private struct NotificationReader {
        let id = UUID()
        let message: MailSummary
    }
    @State private var notificationReader: NotificationReader?
    @State private var notificationTask: Task<Void, Never>?
    @Environment(\.scenePhase) private var scenePhase
    @State private var notificationOpening = false
    @State private var refreshAfterNotification = false
    @State private var notificationGeneration = UUID()
    @State private var actionPanel: MailActionPanelData?
    @State private var selecting = false
    @State private var selection = Set<String>()
    @State private var moveRequest: MailMoveRequest?
    @State private var deleting: MailMoveRequest?
    @State private var destination: InboxDestination?
    @State private var pendingDestination: InboxDestination?
    @State private var filter = "all"
    @State private var grouped = false
    @State private var unified = false
    @State private var unifiedMessages: [LocatedMessage] = []
    @State private var workRoute: WorkRoute?
    @State private var todayCount = 0
    @State private var focusID: String?
    private func matches(_ message: MailSummary) -> Bool {
        switch filter { case "unread": return message.unread; case "flagged": return message.isFlagged == true; case "attachments": return message.hasAttachments == true; default: return true }
    }
    private var filtered: [MailSummary] { store.messages.filter(matches) }
    private var threads: [MailThread] { MailThread.group(store.messages).filter { $0.messages.contains(where: matches) } }
    private var mailboxTitle: String { unified ? String(localized: "所有收件箱") : (store.folders.first { $0.name == store.folder }?.title ?? String(localized: "收件箱")) }
    private var filterTitle: String {
        switch filter { case "unread": return String(localized: "未读"); case "flagged": return String(localized: "星标"); case "attachments": return String(localized: "附件"); default: return String(localized: "全部邮件") }
    }
    private var unreadCount: Int { unified ? unifiedMessages.filter { $0.summary.unread }.count : store.messages.filter(\.unread).count }
    var body: some View {
        NavigationStack {
            mailContent.navigationDestination(isPresented: Binding(
                get: { notificationReader != nil },
                set: { if !$0 { notificationReader = nil } }
            )) {
                if let reader = notificationReader {
                    ReaderView(store: store, summary: reader.message).id(reader.id)
                }
            }
                .navigationDestination(item: $destination) { destination in
                switch destination {
                case .contacts: ContactsView(store: store).toolbar(.visible, for: .navigationBar)
                case .settings: SettingsView(store: store, addingAccount: $addingAccount).toolbar(.visible, for: .navigationBar)
                case .notifications: BackgroundSettingsView()
                }
            }
        }
        .disabled(notificationOpening)
        .overlay {
            if notificationOpening {
                VStack(spacing: 14) { ProgressView("正在打开通知邮件…"); Button("取消打开") { notificationTask?.cancel() } }
                    .padding(24).mailSurface(RoundedRectangle(cornerRadius: 24))
            }
        }
        .sheet(item: $workRoute, onDismiss: { focusID = nil }) { route in
            WorkHub(store: store, unified: unified, route: route, focusID: focusID)
        }
        .onChange(of: WorkAlerts.shared.pending, initial: true) { _, value in
            guard let value else { return }
            WorkAlerts.shared.pending = nil
            do {
                guard !store.sending, !store.operating, !composing, !addingAccount,
                      let account = store.accounts.first(where: { value.hasPrefix("work." + $0.id.uuidString + ".") }),
                      let item = try store.workItems(account: account.id).first(where: { $0.notificationID == value && !$0.finished })
                else { throw MailFailure.invalid(String(localized: "请先完成当前操作，或在小邮中核对待办。")) }
                try store.saveDraft()
                if store.selectedID != account.id { try store.selectAccount(account.id) }
                mailboxes = false; searching = false; showingDrafts = false
                if let source = item.source { workRoute = nil; notificationReader = NotificationReader(message: source) }
                else { focusID = value; workRoute = .today }
            } catch { store.error = error.localizedDescription }
        }
        .onChange(of: BackgroundMail.shared.pendingTarget, initial: true) { _, target in
            guard let target else { return }
            BackgroundMail.shared.pendingTarget = nil
            notificationTask?.cancel()
            let token = UUID()
            notificationGeneration = token
            notificationOpening = true
            notificationTask = Task {
                defer {
                    if notificationGeneration == token {
                        notificationOpening = false
                        if refreshAfterNotification {
                            refreshAfterNotification = false
                            // The Task may have captured an inactive launch scene.
                            if UIApplication.shared.applicationState == .active { store.refresh() }
                        }
                    }
                }
                do {
                    guard !store.sending, !store.operating else { throw MailFailure.invalid(String(localized: "请等待当前操作完成。")) }
                    try store.saveDraft()
                    let message = try await store.messageForNotification(target)
                    try Task.checkCancellation(); guard notificationGeneration == token else { return }
                    composing = false; addingAccount = false; mailboxes = false; searching = false; showingDrafts = false; destination = nil
                    workRoute = nil
                    notificationReader = message.map { NotificationReader(message: $0) }
                    if message == nil {
                        unified = false; filter = "all"
                        store.error = String(localized: "邮件可能已移动或删除，已打开对应收件箱供你核对。")
                    }
                }
                catch { if !Task.isCancelled { store.error = String(localized: "暂时无法打开通知邮件，请保存当前编辑或操作后重试。") } }
            }
        }
        .onChange(of: BackgroundMail.shared.pendingSettings, initial: true) { _, value in if value { BackgroundMail.shared.pendingSettings = false; destination = .notifications } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { refreshWhenReady() }
        }
        .onChange(of: BackgroundMail.shared.refreshID) { _, _ in
            if store.folder == "INBOX" && !store.operating { refreshWhenReady() }
        }
        .sheet(isPresented: $addingAccount) { NavigationStack { AccountView(store: store) } }
        .sheet(isPresented: $composing) { ComposerView(store: store) }
        .sheet(isPresented: $showingDrafts) { DraftsView(store: store) }
        .sheet(isPresented: $searching) { MailSearchView(store: store) }
        .mailActionPanel($actionPanel)
        .sheet(isPresented: $mailboxes, onDismiss: {
            if let pendingDestination { destination = pendingDestination; self.pendingDestination = nil }
        }) { MailboxesView(store: store, unified: $unified) { pendingDestination = $0 } }
        .sheet(item: $moveRequest) { request in MovePicker(store: store, items: request.items, destinationRole: request.destinationRole) }
        .alert(String(localized: "删除选中的邮件？"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { request in
            Button("移到废纸篓", role: .destructive) { deleting = nil; moveToRole("trash", request.items) }
            Button("取消", role: .cancel) { deleting = nil }
        } message: { request in Text(String(localized: "将 \(request.items.count) 封邮件移到废纸篓，可在废纸篓中找回。")) }
        .alert(String(localized: "操作提示"), isPresented: Binding(get: { store.error != nil && destination != nil }, set: { if !$0 { store.error = nil } })) {
            Button("知道了") { store.error = nil }
        } message: { Text(store.error ?? "") }
        .task {
            #if DEBUG
            if CommandLine.arguments.contains("--ui-fixture"), CommandLine.arguments.contains("--ui-save-failure") {
                do { try store.newDraft(); try DebugPreview.makeStorageReadOnly(); composing = true } catch { store.error = error.localizedDescription }
                return
            }
            #endif
            refreshWhenReady()
        }
        .onChange(of: store.selectedID) { _, _ in selection = []; selecting = false; deleting = nil }
        .onChange(of: store.folder) { _, _ in selection = []; selecting = false; deleting = nil }
        .onChange(of: filter) { _, _ in selection = [] }
        .onChange(of: unified) { _, value in if value { unifiedMessages = (try? store.cachedInbox()) ?? [] } }
        .onChange(of: store.lastRefresh) { _, _ in if unified { unifiedMessages = (try? store.cachedInbox()) ?? [] } }
        .task(id: WorkRevision(store: store, unified: unified)) {
            let count = try? await WorkSnapshot(store: store, unified: unified).count
            if !Task.isCancelled { todayCount = count ?? 0 }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
            WorkAlerts.shared.revision += 1
        }
    }
    private func refreshWhenReady() {
        // A list refresh advances MailStore's generation. During a notification
        // lookup that would cancel validation of the account, UID and UIDVALIDITY.
        // Coalesce startup, foreground and periodic refreshes until it finishes.
        if notificationOpening || BackgroundMail.shared.pendingTarget != nil {
            refreshAfterNotification = true
        } else {
            store.refresh()
        }
    }
    private func loadUnified(more: Bool) async {
        do { try await store.refreshAllInboxes(more: more); unifiedMessages = try store.cachedInbox() }
        catch is CancellationError { }
        catch { store.error = String(localized: "部分邮箱同步失败，已保留缓存。") }
    }
    @ViewBuilder private var mailContent: some View {
        Group {
            if store.accounts.isEmpty {
                VStack(spacing: 22) {
                    Spacer()
                    PocketLogo()
                    Text("邮件，随身而行").font(.largeTitle.bold())
                    Text("连接你的邮箱，开始轻松处理邮件。\n账号与邮件保存在你的设备上。")
                        .foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Button("添加邮箱", systemImage: "plus") { addingAccount = true }
                        .mailPrimary().accessibilityIdentifier("add-account")
                    Spacer()
                }.padding(24).frame(maxWidth: .infinity).background(MailTheme.canvas)
            } else {
                List {
                    HStack(spacing: 10) {
                        if unified {
                            Button { workRoute = .search } label: {
                                Label("搜索所有收件箱", systemImage: "magnifyingglass").font(.subheadline)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .padding(.horizontal, 12).mailSurface(Capsule(), interactive: true)
                            }.foregroundStyle(MailTheme.secondary).buttonStyle(MailPressButtonStyle(cornerRadius: 22, pressedScale: 0.99))
                        } else { inboxControls }
                        Button { workRoute = .today } label: {
                            PocketEntry().font(.subheadline.weight(.medium))
                                .frame(minWidth: 44, minHeight: 44)
                        }.accessibilityIdentifier("inbox-work").buttonStyle(MailPressButtonStyle(cornerRadius: 22)).foregroundStyle(MailTheme.blue)
                    }.disabled(selecting)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                            if height > 0 { searchHeaderHeight = height }
                        }
                        .listRowInsets(EdgeInsets(top: searchHeaderInset, leading: 16, bottom: 8, trailing: 16))
                        .listRowSeparator(.hidden).listRowBackground(MailTheme.surface)
                    if !selecting && todayCount > 0 && (unified || store.folder == "INBOX") && filter == "all" {
                        Button { workRoute = .today } label: {
                            HStack {
                                Label("今天待处理", systemImage: "checklist").font(.subheadline.weight(.medium))
                                Spacer()
                                Text(todayCount, format: .number).monospacedDigit()
                                Image(systemName: "chevron.right").font(.caption)
                            }.foregroundStyle(MailTheme.blue).frame(minHeight: 44)
                        }.accessibilityIdentifier("inbox-today").listRowSeparator(.hidden).listRowBackground(MailTheme.surface)
                    }
                    if unified, !store.inboxFailures.isEmpty {
                        ForEach(store.accounts.filter { store.inboxFailures[$0.id] != nil }) { account in
                            Text(account.email + " · " + (store.inboxFailures[account.id] ?? String(localized: "未同步"))).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if let error = store.error {
                        HStack(alignment: .top, spacing: 4) {
                            MailNotice(text: error, symbol: "wifi.exclamationmark")
                            Button { store.error = nil } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.accessibilityLabel(String(localized: "关闭状态提示"))
                        }.listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 8, trailing: 16))
                            .listRowSeparator(.hidden).listRowBackground(MailTheme.surface)
                    }
                        Section {
                            if unified {
                                ForEach(unifiedMessages) { item in
                                    NavigationLink { UnifiedReaderView(store: store, item: item) } label: {
                                        MailRow(summary: item.summary, account: store.accounts.first { $0.id == item.accountID }?.email)
                                    }.compactMailInboxRow()
                                }
                            } else if grouped {
                                ForEach(threads) { thread in
                                    if thread.messages.count == 1, let message = thread.messages.first {
                                        NavigationLink { ReaderView(store: store, summary: message, thread: thread.messages) } label: { MailRow(summary: message) }.compactMailInboxRow()
                                    } else {
                                        DisclosureGroup {
                                            ForEach(thread.messages) { message in
                                                NavigationLink { ReaderView(store: store, summary: message, thread: thread.messages) } label: { MailRow(summary: message) }.accessibilityIdentifier("thread-message-\(message.uid)").compactMailInboxRow()
                                            }
                                        } label: {
                                            VStack(alignment: .leading, spacing: 4) {
                                                Text(thread.messages.first?.subject ?? String(localized: "邮件会话")).font(.headline)
                                                Text(String(localized: "\(thread.messages.count) 封 · \(thread.messages.filter(\.unread).count) 封未读")).font(.caption).foregroundStyle(.secondary)
                                            }.padding(.vertical, 6)
                                        }.compactMailInboxRow()
                                    }
                                }
                            } else {
                                ForEach(filtered) { message in
                                    HStack(spacing: 8) {
                                        if selecting {
                                            Button { if selection.contains(message.id) { selection.remove(message.id) } else { selection.insert(message.id) } } label: {
                                                MailSelectionIcon(selected: selection.contains(message.id))
                                            }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityAddTraits(selection.contains(message.id) ? .isSelected : []).accessibilityLabel(String(localized: "选择邮件"))
                                            MailRow(summary: message).contentShape(Rectangle()).onTapGesture { if selection.contains(message.id) { selection.remove(message.id) } else { selection.insert(message.id) } }
                                        } else {
                                            NavigationLink { ReaderView(store: store, summary: message) } label: { MailRow(summary: message) }
                                        }
                                    }
                                    .swipeActions(edge: .leading, allowsFullSwipe: false) {
                                        Button { run(.read(message.unread), [message]) } label: { Label(message.unread ? String(localized: "已读") : String(localized: "未读"), systemImage: message.unread ? "envelope.open" : "envelope.badge") }.tint(MailTheme.blue)
                                        Button { run(.flagged(message.isFlagged != true), [message]) } label: { Label("星标", systemImage: "star") }.tint(.orange)
                                    }
                                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                        Button { moveToRole("trash", [message]) } label: { Label("废纸篓", systemImage: "trash") }.tint(.red)
                                        Button { moveToRole("archive", [message]) } label: { Label("归档", systemImage: "archivebox") }.tint(MailTheme.blue)
                                    }
                                    .contextMenu {
                                        Button("选择并批量操作", systemImage: "checkmark.circle") { selecting = true; selection = [message.id] }
                                        Button(message.unread ? String(localized: "标为已读") : String(localized: "标为未读")) { run(.read(message.unread), [message]) }
                                        Button(message.isFlagged == true ? String(localized: "取消星标") : String(localized: "添加星标")) { run(.flagged(message.isFlagged != true), [message]) }
                                        Button("移动到…") { moveRequest = MailMoveRequest(items: [message]) }
                                    }
                                    .compactMailInboxRow()
                                    .listRowBackground(selecting && selection.contains(message.id) ? MailTheme.blue.opacity(0.06) : MailTheme.surface)
                                }
                            }
                            if (unified ? unifiedMessages.isEmpty : filtered.isEmpty) {
                                ContentUnavailableView("暂无邮件", systemImage: "tray", description: Text("下拉刷新，或切换文件夹与筛选条件。"))
                            }
                        }.listRowBackground(MailTheme.surface)
                            .listSectionSeparator(.hidden)
                        if unified && store.unifiedHasMore {
                            Button("加载更多") { Task { await loadUnified(more: true) } }.disabled(store.busy)
                        } else if !unified && store.hasMore {
                            Button("加载更多") { store.refresh(more: true) }.disabled(store.busy)
                        }
                        Section {
                            HStack(spacing: 6) {
                                if store.busy { ProgressView().controlSize(.small) }
                                Text(store.busy ? String(localized: "正在同步…") : (store.lastRefresh.map { String(localized: "更新于 ") + $0.formatted(date: .omitted, time: .shortened) } ?? String(localized: "显示本机缓存")))
                                Spacer()
                                Text(String(localized: "\(unified ? unifiedMessages.count : store.messages.count) 封已加载"))
                            }.font(.caption).foregroundStyle(.secondary)
                        }.listRowBackground(Color.clear).listRowSeparator(.hidden).listSectionSeparator(.hidden)
                    }.listStyle(.plain).navigationLinkIndicatorVisibility(.hidden).scrollContentBackground(.hidden).background(MailTheme.surface)
                        // List can recycle the first row before its visibility callback fires.
                        // A narrow dead band prevents a bouncing scroll from reversing the morph.
                        .onScrollGeometryChange(for: Bool?.self) { geometry in
                            let remaining = searchHeaderInset + searchHeaderHeight
                                - geometry.contentOffset.y - geometry.contentInsets.top
                            if remaining <= searchHeaderHeight * 0.1 { return false }
                            if remaining >= searchHeaderHeight * 0.25 { return true }
                            return nil
                        } action: { _, visible in
                            if let visible { searchHeaderVisible = visible }
                        }
                        .refreshable {
                            if unified { await loadUnified(more: false) }
                            else { store.refresh() }
                        }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(mailboxTitle)
        .sensoryFeedback(.selection, trigger: selection.count) { _, _ in selecting }
        .toolbar(store.accounts.isEmpty ? .hidden : .visible, for: .navigationBar)
        .toolbar {
            if !store.accounts.isEmpty {
                ToolbarItem(placement: .topBarLeading) { accountButton }
                ToolbarItem(placement: .principal) { inboxTitleMenu }
                if #available(iOS 26, *) {
                    ToolbarItem(placement: .topBarTrailing) {
                        InboxActions(headerVisible: $searchHeaderVisible, unified: unified, selecting: selecting) {
                            finishSelection
                        } searchButton: {
                            searchButton
                        } composeButton: {
                            composeButton
                        }
                    }.sharedBackgroundVisibility(.hidden)
                } else if selecting {
                    ToolbarItem(placement: .topBarTrailing) { finishSelection }
                } else {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if !unified && !searchHeaderVisible { searchButton.mailNavigationButton() }
                        composeButton.mailNavigationButton()
                    }
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !store.accounts.isEmpty {
                MailGlassGroup(phase: [selecting, store.undoID != nil]) { glass in
                    VStack(spacing: 0) {
                        if store.undoID != nil {
                            HStack { Text(store.undoTitle).font(.subheadline); Spacer(); Button("撤销") { Task { do { try await store.undoLastAction() } catch { store.error = String(localized: "撤销未完成，请刷新核对。") } } }.frame(minWidth: 44, minHeight: 44) }
                                .padding(.horizontal, 10).mailFloatingBar("undo", in: glass)
                                .task(id: store.undoID) { do { try await Task.sleep(for: .seconds(8)); store.clearUndo() } catch {} }
                        }
                        if selecting {
                            HStack(spacing: 16) {
                                Button(selection.count == filtered.count ? String(localized: "取消全选") : String(localized: "全选")) { selection = selection.count == filtered.count ? [] : Set(filtered.map(\.id)) }
                                Spacer()
                                Button("标记", systemImage: "checkmark.circle") {
                                    let items = chosen
                                    actionPanel = MailActionPanelData(title: String(localized: "标记邮件"), groups: [[
                                        MailPanelAction(title: String(localized: "标为已读"), symbol: "envelope.open") { run(.read(true), items) },
                                        MailPanelAction(title: String(localized: "标为未读"), symbol: "envelope.badge") { run(.read(false), items) },
                                        MailPanelAction(title: String(localized: "添加星标"), symbol: "star") { run(.flagged(true), items) }
                                    ]])
                                }.disabled(selection.isEmpty)
                                Button("移动", systemImage: "folder") { moveRequest = MailMoveRequest(items: chosen) }.disabled(selection.isEmpty)
                                Button("删除", systemImage: "trash", role: .destructive) { deleting = MailMoveRequest(items: chosen) }
                                    .disabled(selection.isEmpty || store.folders.first(where: { $0.name == store.folder })?.kind == .trash)
                                    .accessibilityIdentifier("bulk-delete")
                            }.font(.subheadline).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(minHeight: 44).padding(.horizontal, 10).mailFloatingBar("selection", in: glass)
                        }
                    }
                }
            }
        }
        .disabled(store.operating)
    }
    private var inboxTitleMenu: some View {
        Button { showInboxActions() } label: {
            HStack(spacing: 4) {
                Text(selecting ? String(localized: "已选 \(selection.count) 封") : (filter == "all" || unified ? mailboxTitle : mailboxTitle + " · " + filterTitle))
                    .font(.headline).lineLimit(1).minimumScaleFactor(0.8)
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
            }
            .foregroundStyle(MailTheme.ink).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 10).frame(minHeight: 36).contentShape(Capsule())
        }
        .buttonStyle(MailPressButtonStyle(cornerRadius: 18))
        .mailChange(selecting)
        .accessibilityIdentifier("inbox-title")
        .accessibilityLabel(String(localized: "更多邮件操作"))
        .accessibilityValue(mailboxTitle + String(localized: "，") + (unified ? String(localized: "全部邮件") : filterTitle) + String(localized: "，\(unreadCount) 封未读"))
    }
    private var accountInitial: String {
        let name = store.selected.map { $0.displayName.isEmpty ? $0.email : $0.displayName } ?? String(localized: "邮")
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return String((trimmed.isEmpty ? String(localized: "邮") : trimmed).prefix(1)).uppercased()
    }
    private var finishSelection: some View {
        Button { selecting = false; selection = [] } label: {
            Text("完成").font(.body.weight(.semibold)).lineLimit(1)
                .minimumScaleFactor(0.7).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
    }
    private var accountButton: some View {
        Button { mailboxes = true } label: {
            Text(accountInitial)
                .font(.system(size: 17, weight: .semibold, design: .rounded))
                .lineLimit(1).minimumScaleFactor(0.7)
                .contentTransition(.opacity).mailChange(accountInitial)
                .frame(width: 44, height: 44)
        }
        .mailNavigationButton()
        .accessibilityLabel(String(localized: "邮箱与文件夹"))
        .accessibilityValue(store.selected?.email ?? "")
        .accessibilityIdentifier("account-avatar")
    }
    private var searchButton: some View {
        Button { searching = true } label: { Image(systemName: "magnifyingglass").frame(width: 44, height: 44).contentShape(Rectangle()) }
            .accessibilityLabel(String(localized: "搜索邮件")).accessibilityIdentifier("inbox-search-toolbar")
    }
    private var composeButton: some View {
        Button { do { try store.newDraft(); composing = true } catch { store.error = error.localizedDescription } } label: {
            Image(systemName: "square.and.pencil").frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "写邮件")).accessibilityIdentifier("compose-mail").disabled(store.sending)
    }
    private var inboxControls: some View {
        MailGlassGroup(phase: filter, spacing: 30) { glass in
            HStack(spacing: 0) {
                Button { searching = true } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").font(.system(size: 16, weight: .regular))
                        Text("搜索邮件").font(.subheadline).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(MailTheme.secondary).padding(.leading, 12).frame(minHeight: 44)
                    .contentShape(Rectangle())
                }.buttonStyle(MailPressButtonStyle(cornerRadius: 22, pressedScale: 0.99)).accessibilityLabel(String(localized: "搜索邮件")).accessibilityIdentifier("inbox-search-header")
                    .mailPiece("search", in: glass)
                if filter != "all" {
                    Button { filter = "all" } label: {
                        HStack(spacing: 4) { Text(filterTitle); Image(systemName: "xmark").font(.system(size: 10, weight: .medium)) }
                            .font(.caption).lineLimit(1).foregroundStyle(MailTheme.blue)
                            .padding(.horizontal, 9).padding(.vertical, 5)
                            .frame(minWidth: 44, minHeight: 44)
                    }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityLabel(String(localized: "清除筛选：") + filterTitle).accessibilityIdentifier("clear-inbox-filter")
                        .mailPiece("filterValue", in: glass)
                }
                Button {
                    actionPanel = MailActionPanelData(title: String(localized: "筛选邮件"), groups: [[
                        MailPanelAction(title: String(localized: "全部邮件"), symbol: "tray", selected: filter == "all") { filter = "all" },
                        MailPanelAction(title: String(localized: "未读"), symbol: "envelope.badge", selected: filter == "unread") { filter = "unread" },
                        MailPanelAction(title: String(localized: "星标"), symbol: "star", selected: filter == "flagged") { filter = "flagged" },
                        MailPanelAction(title: String(localized: "附件"), symbol: "paperclip", selected: filter == "attachments") { filter = "attachments" }
                    ]])
                } label: {
                    Image(systemName: "line.3.horizontal.decrease").font(.system(size: 17, weight: .medium))
                        .foregroundStyle(filter == "all" ? MailTheme.secondary : MailTheme.blue).frame(width: 44, height: 44)
                }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityLabel(String(localized: "筛选邮件")).accessibilityValue(filterTitle).accessibilityIdentifier("inbox-filter")
                    .mailPiece("filter", in: glass)
            }
        }.disabled(selecting)
    }
    private func showInboxActions() {
        var organization: [MailPanelAction] = []
        if !unified {
            if filter != "all" { organization.append(MailPanelAction(title: String(localized: "显示全部邮件"), symbol: "tray") { filter = "all" }) }
            organization.append(MailPanelAction(title: grouped ? String(localized: "逐封显示") : String(localized: "按会话显示"), symbol: grouped ? "list.bullet" : "bubble.left.and.bubble.right") { grouped.toggle(); selecting = false; selection = [] })
            if !grouped { organization.append(MailPanelAction(title: selecting ? String(localized: "完成选择") : String(localized: "选择邮件"), symbol: "checkmark.circle") { selecting.toggle(); selection = [] }) }
        }
        let navigation = [
            MailPanelAction(title: String(localized: "邮箱与文件夹"), symbol: "tray.2") { mailboxes = true },
            MailPanelAction(title: String(localized: "草稿与发送记录"), symbol: "doc.text") { showingDrafts = true },
            MailPanelAction(title: String(localized: "添加邮箱"), symbol: "plus") { addingAccount = true }
        ]
        actionPanel = MailActionPanelData(title: mailboxTitle + String(localized: "操作"), groups: organization.isEmpty ? [navigation] : [navigation, organization])
    }
    private var chosen: [MailSummary] { store.messages.filter { selection.contains($0.id) } }
    private func run(_ action: MailAction, _ items: [MailSummary]) {
        Task { do { try await store.perform(action, on: items); selection = []; selecting = false } catch { store.error = String(localized: "操作未完成，请刷新核对服务器状态后重试。"); store.refresh() } }
    }
    private func moveToRole(_ role: String, _ items: [MailSummary]) {
        let configured = role == "trash" ? store.selected?.trashFolder : store.selected?.archiveFolder
        if let target = configured ?? store.folders.first(where: { $0.kind == (role == "trash" ? .trash : .archive) })?.name { run(.move(target), items) }
        else { moveRequest = MailMoveRequest(items: items, destinationRole: role == "trash" ? "trash" : nil) }
    }
}
private extension View {
    func compactMailInboxRow() -> some View {
        listRowSeparator(.hidden).listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
    }
}
struct MailRow: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let summary: MailSummary
    var account: String? = nil
    var keyword = ""
    private var displaySender: String { summary.displaySender }
    private var indicators: some View {
        HStack(spacing: 6) {
            if summary.isFlagged == true { Image(systemName: "star.fill").foregroundStyle(.orange).transition(.opacity).accessibilityLabel(String(localized: "星标")) }
            if summary.hasAttachments == true { Image(systemName: "paperclip").accessibilityLabel(String(localized: "含附件")) }
        }.font(.caption2).dynamicTypeSize(...DynamicTypeSize.xxxLarge).foregroundStyle(MailTheme.secondary)
            .mailChange(summary.isFlagged)
    }
    private func matched(_ value: String) -> Text {
        var text = AttributedString(value)
        if !keyword.isEmpty, let range = text.range(of: keyword, options: [.caseInsensitive, .diacriticInsensitive]) {
            text[range].backgroundColor = MailTheme.blue.opacity(0.12)
            text[range].foregroundColor = MailTheme.blue
        }
        return Text(text)
    }
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            InboxSenderAvatar(name: displaySender, address: summary.senderAddress ?? summary.replyAddress, unread: summary.unread).padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                if dynamicTypeSize.isAccessibilitySize {
                    matched(displaySender).font(.headline.weight(summary.unread ? .bold : .semibold))
                    HStack(spacing: 6) {
                        indicators
                        if let date = summary.date { Text(date.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(MailTheme.secondary) }
                    }
                } else {
                    HStack(alignment: .firstTextBaseline) {
                        matched(displaySender).font(.headline.weight(summary.unread ? .bold : .semibold)).lineLimit(1)
                        Spacer(minLength: 8)
                        indicators.fixedSize()
                        if let date = summary.date { Text(Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.month().day())).font(.caption2).foregroundStyle(.secondary).fixedSize() }
                    }
                }
                matched(summary.subject.isEmpty ? String(localized: "（无主题）") : summary.subject).font(.subheadline).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                if let preview = summary.preview, !preview.isEmpty { matched(preview).font(.caption).foregroundStyle(MailTheme.secondary).lineLimit(1) }
                if let account { Text(account).font(.caption2).foregroundStyle(MailTheme.secondary).lineLimit(1) }
            }
        }.padding(.vertical, 12).foregroundStyle(MailTheme.ink)
            .overlay(alignment: .bottom) { Rectangle().fill(MailTheme.separator.opacity(0.5)).frame(height: 0.5).padding(.leading, 52).accessibilityHidden(true) }
            .accessibilityValue(summary.unread ? String(localized: "未读") : String(localized: "已读"))
    }
}
struct UnifiedReaderView: View {
    let store: MailStore; let item: LocatedMessage
    @State private var ready = false
    @State private var failure: String?
    var body: some View {
        Group { if let failure { Text(failure) } else if ready { ReaderView(store: store, summary: item.summary) } else { ProgressView("打开邮件…") } }
            .toolbar(.visible, for: .navigationBar)
            .task { do { if store.selectedID != item.accountID { try store.selectAccount(item.accountID) }; ready = true } catch { failure = error.localizedDescription } }
    }
}

private extension View {
    func mailNavigationButton() -> some View {
        // Native toolbar glass contributes four points on each side of a custom label.
        buttonStyle(MailPressButtonStyle(cornerRadius: 22))
            .padding(.horizontal, -4)
    }
}

// Observe the scroll threshold in the navigation bar so a morph doesn't rebuild the inbox list.
@available(iOS 26, *)
private struct InboxActions<Done: View, Search: View, Compose: View>: View {
    @Binding var headerVisible: Bool
    let unified: Bool
    let selecting: Bool
    @ViewBuilder let finishSelection: Done
    @ViewBuilder let searchButton: Search
    @ViewBuilder let composeButton: Compose

    var body: some View {
        let showSearch = !unified && !headerVisible
        MailNavigationCluster(phase: selecting ? .done : (showSearch ? .pair : .single)) { glass in
            if selecting {
                finishSelection.padding(.horizontal, 8)
                    .mailPiece("primary", in: glass)
            } else {
                if showSearch {
                    searchButton.mailPiece("search", in: glass)
                }
                composeButton.mailPiece("primary", in: glass)
            }
        }
    }
}
