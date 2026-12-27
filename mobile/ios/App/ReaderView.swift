import SwiftUI
import WebKit
import QuickLook
import MailAICore

struct ReaderView: View {
    let store: MailStore
    @State private var summary: MailSummary
    let thread: [MailSummary]
    @State private var sharing = false
    @State private var ownerID: UUID?
    @State private var adoptedReply = false
    @State private var localFlag: Bool?
    init(store: MailStore, summary: MailSummary, thread: [MailSummary] = []) {
        self.store = store; _summary = State(initialValue: summary); self.thread = thread
        _ownerID = State(initialValue: store.selectedID)
    }
    @State private var bodyContent: MailBody?
    @State private var error: String?
    @State private var plainText = false
    @State private var originalHTML = false
    @State private var details = false
    @State private var htmlHeight: CGFloat = 260
    @State private var attachmentsExpanded = true
    @State private var composing = false
    @State private var retry = 0
    @State private var externalURL: URL?
    @State private var previewURL: URL?
    @State private var downloading = false
    @State private var downloadingID: String?
    @State private var assistant = false
    @State private var actionPanel: MailActionPanelData?
    @State private var moving = false
    @State private var correspondence = false
    @State private var readTask: Task<Void, Never>?
    @State private var downloadTask: Task<Void, Never>?
    @State private var showBottomActions = true
    @State private var lastScrollOffset: CGFloat = 0
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("mail.readerSize") private var readerSize = 17.0
    @ScaledMetric(relativeTo: .body) private var scaledBody = 17.0
    private struct ReaderScrollState: Equatable { let offset: CGFloat; let atTop: Bool; let atBottom: Bool }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text((thread.first ?? summary).subject.isEmpty ? String(localized: "（无主题）") : (thread.first ?? summary).subject).font(.title2.bold()).textSelection(.enabled)
                if thread.count > 1 {
                    ForEach(thread.sorted { ($0.date ?? .distantPast) < ($1.date ?? .distantPast) }) { item in
                        if item.id == summary.id { expandedMessage }
                        else { collapsedMessage(item) }
                    }
                } else { expandedMessage }
            }.padding(16)
        }.background(MailTheme.surface)
        .contentMargins(.bottom, 76, for: .scrollContent)
        .onScrollGeometryChange(for: ReaderScrollState.self) { geo in
            let offset = geo.contentOffset.y + geo.contentInsets.top
            let maxOffset = max(0, geo.contentSize.height - geo.containerSize.height + geo.contentInsets.top + geo.contentInsets.bottom)
            return ReaderScrollState(offset: offset, atTop: offset <= 16, atBottom: maxOffset <= 40 || offset >= maxOffset - 36)
        } action: { _, state in
            let delta = state.offset - lastScrollOffset
            if state.atTop || state.atBottom {
                if !showBottomActions { setBottomActions(true) }
                lastScrollOffset = state.offset
            } else if delta > 12 && state.offset > 32 {
                if showBottomActions { setBottomActions(false) }
                lastScrollOffset = state.offset
            } else if delta < -8 {
                if !showBottomActions { setBottomActions(true) }
                lastScrollOffset = state.offset
            }
        }
        .simultaneousGesture(TapGesture().onEnded { if !showBottomActions { setBottomActions(true) } })
        .navigationTitle(String(localized: "邮件")).navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { moveToRole("trash") } label: { Image(systemName: "trash") }.accessibilityLabel(String(localized: "移到废纸篓")).disabled(store.operating || store.selectedID != ownerID)
                Button { moveToRole("archive") } label: { Image(systemName: "archivebox") }.accessibilityLabel(String(localized: "归档邮件")).disabled(store.operating || store.selectedID != ownerID)
                Button { showReaderActions() } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel(String(localized: "更多邮件操作")).disabled(store.selectedID != ownerID)
            }
        }
        .toolbar(.hidden, for: .tabBar)
        .overlay(alignment: .bottom) {
            if showBottomActions {
                readerBottomCapsule
                    .padding(.horizontal, 16)
                    .padding(.bottom, 10)
                    .transition(reduceMotion ? .opacity : .asymmetric(
                        insertion: .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.86, anchor: .bottom)),
                        removal: .move(edge: .bottom).combined(with: .opacity).combined(with: .scale(scale: 0.9, anchor: .bottom))
                    ))
            }
        }
        .task(id: retry) { load() }
        .onDisappear { readTask?.cancel(); downloadTask?.cancel() }
        .onChange(of: summary.id) { _, _ in
            readTask?.cancel(); downloadTask?.cancel(); downloading = false; downloadingID = nil
            bodyContent = nil; error = nil; details = false; htmlHeight = 260; localFlag = nil; originalHTML = false; showBottomActions = true; lastScrollOffset = 0; load()
        }
        .onChange(of: store.selectedID) { _, id in if id != ownerID { readTask?.cancel(); downloadTask?.cancel(); bodyContent = nil; error = String(localized: "邮箱已切换，请返回列表重新打开这封邮件。") } }
        .onChange(of: scenePhase) { _, phase in if phase != .active { readTask?.cancel(); downloadTask?.cancel(); downloading = false; downloadingID = nil } else if bodyContent == nil { load() } }
        .mailActionPanel($actionPanel)
        .sheet(isPresented: $composing) { ComposerView(store: store) }
        .navigationDestination(isPresented: $correspondence) { CorrespondenceView(store: store, address: correspondent, seed: summary) }
        .sheet(isPresented: $moving) { MovePicker(store: store, items: [summary]) }
        .sheet(isPresented: $sharing) {
            NavigationStack {
                let content = MailChecks.protectedText(summary.subject + "\n\n" + (bodyContent?.text ?? ""))
                ScrollView { Text(content).textSelection(.enabled).padding() }
                    .navigationTitle(String(localized: "核对分享内容")).navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("取消") { sharing = false } }
                        ToolbarItem(placement: .confirmationAction) { ShareLink(item: content) }
                    }
            }
        }
        .sheet(isPresented: $assistant) {
            AssistantPanel(text: summary.subject + "\n" + (bodyContent?.text ?? ""), store: store, source: summary,
                           owner: ownerID, attachments: bodyContent?.attachments ?? []) { output in
                guard let bodyContent, !store.sending, store.selectedID == ownerID else { return false }
                do { try store.compose(mode: .reply, summary: summary, body: bodyContent); store.updateDraft { $0.text = output; $0.html = nil }; adoptedReply = true; return true }
                catch { self.error = error.localizedDescription; return false }
            }.onDisappear { if adoptedReply { adoptedReply = false; composing = true } }
        }
        .quickLookPreview($previewURL)
        .alert(String(localized: "用 Safari 打开外部链接？"), isPresented: Binding(get: { externalURL != nil }, set: { if !$0 { externalURL = nil } })) {
            if let url = externalURL { Button("打开链接") { openURL(url); externalURL = nil } }
            Button("取消", role: .cancel) { externalURL = nil }
        } message: { Text(externalURL?.host ?? "") }
    }
    private func showReaderActions() {
        var reading: [MailPanelAction] = []
        if bodyContent?.html != nil { reading.append(MailPanelAction(title: plainText ? String(localized: "查看图文") : String(localized: "查看纯文本"), symbol: plainText ? "doc.richtext" : "doc.plaintext") { plainText.toggle() }) }
        if bodyContent?.html != nil, !plainText { reading.append(MailPanelAction(title: originalHTML ? String(localized: "跟随系统主题") : String(localized: "查看原始样式"), symbol: "circle.lefthalf.filled") { originalHTML.toggle() }) }
        let organize = [
            MailPanelAction(title: String(localized: "往来邮件"), symbol: "arrow.left.arrow.right", enabled: MailValidation.isAddress(correspondent)) { correspondence = true },
            MailPanelAction(title: String(localized: "移动到…"), symbol: "folder") { moving = true },
            MailPanelAction(title: currentFlag ? String(localized: "取消星标") : String(localized: "添加星标"), symbol: currentFlag ? "star.fill" : "star") {
                guard store.selectedID == ownerID else { return }
                let next = !currentFlag
                Task { do { try await store.perform(.flagged(next), on: [summary]); localFlag = next } catch { self.error = String(localized: "标记失败，请刷新核对。") } }
            }
        ]
        var help = [MailPanelAction(title: String(localized: "小邮助手"), symbol: "sparkles", enabled: bodyContent != nil) { assistant = true }]
        if let bodyContent, !bodyContent.text.isEmpty {
            help.append(MailPanelAction(title: String(localized: "分享邮件文字"), symbol: "square.and.arrow.up") { sharing = true })
        }
        actionPanel = MailActionPanelData(title: String(localized: "邮件操作"), groups: reading.isEmpty ? [organize, help] : [reading, organize, help])
    }
    private func setBottomActions(_ visible: Bool) {
        if reduceMotion { showBottomActions = visible }
        else { withAnimation(visible ? .spring(response: 0.38, dampingFraction: 0.74) : .spring(response: 0.28, dampingFraction: 0.88)) { showBottomActions = visible } }
    }
    @ViewBuilder private var readerBottomCapsule: some View {
        let content = HStack(spacing: 2) {
            Button { compose(.reply) } label: { replyActionLabel(String(localized: "回复"), symbol: "arrowshape.turn.up.left") }
                .accessibilityLabel(String(localized: "回复"))
                .sensoryFeedback(.selection, trigger: composing)
                .disabled(bodyContent == nil || store.sending)
            Button { compose(.replyAll) } label: { replyActionLabel(String(localized: "回复全部"), symbol: "arrowshape.turn.up.left.2") }
                .accessibilityLabel(String(localized: "回复全部"))
                .sensoryFeedback(.selection, trigger: composing)
                .disabled(bodyContent == nil || store.sending)
            Button {
                var actions = [MailPanelAction(title: String(localized: "转发正文"), symbol: "arrowshape.turn.up.right") { compose(.forward) }]
                if bodyContent?.attachments?.isEmpty == false { actions.append(MailPanelAction(title: String(localized: "转发正文与全部附件"), symbol: "paperclip") { forwardWithAttachments() }) }
                actionPanel = MailActionPanelData(title: String(localized: "转发邮件"), groups: [actions])
            } label: { replyActionLabel(String(localized: "转发"), symbol: "arrowshape.turn.up.right") }
                .accessibilityLabel(String(localized: "转发"))
                .sensoryFeedback(.selection, trigger: actionPanel?.id)
                .disabled(bodyContent == nil || store.sending || downloading)
        }
        .buttonStyle(MailPressButtonStyle(cornerRadius: 20, pressedScale: 0.90))
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        if #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: Capsule())
        } else {
            content.background(.ultraThinMaterial, in: Capsule())
                .overlay { Capsule().stroke(Color.primary.opacity(0.08), lineWidth: 0.5) }
                .shadow(color: .black.opacity(0.10), radius: 14, y: 6)
        }
    }
    @ViewBuilder private func replyActionLabel(_ title: String, symbol: String) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            Image(systemName: symbol).font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(MailTheme.blue).frame(minWidth: 48, minHeight: 44)
        } else {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 14, weight: .semibold))
                Text(title).font(.subheadline.weight(.medium)).lineLimit(1)
            }
            .foregroundStyle(MailTheme.blue)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
    }
    private var expandedMessage: some View {
        VStack(alignment: .leading, spacing: 8) {
            messageHeader
            VStack(alignment: .leading, spacing: 20) { messageContents }
        }
    }
    private var messageHeader: some View {
        VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 12) {
                    SenderAvatar(name: summary.displaySender, size: 40)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(summary.displaySender).font(.subheadline.weight(.semibold)).textSelection(.enabled)
                        if dynamicTypeSize.isAccessibilitySize, let date = summary.date { Text(date.formatted()).font(.caption2).foregroundStyle(MailTheme.secondary) }
                        HStack(spacing: 8) {
                            Button { details.toggle() } label: { HStack(spacing: 4) { Text(String(localized: "发送至 ") + (bodyContent?.recipients ?? summary.recipients ?? []).map { $0.title }.joined(separator: String(localized: "、"))).lineLimit(2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true); Image(systemName: "chevron.down").rotationEffect(.degrees(details ? 180 : 0)).font(.caption2) }.font(.caption).foregroundStyle(MailTheme.secondary).frame(minHeight: 44, alignment: .leading) }.buttonStyle(.plain).accessibilityLabel(String(localized: "邮件详细信息"))
                            Spacer(minLength: 0)
                            Button("往来邮件") { correspondence = true }
                                .font(.caption).foregroundStyle(MailTheme.blue).fixedSize()
                                .frame(minHeight: 44).buttonStyle(MailPressButtonStyle())
                                .disabled(!MailValidation.isAddress(correspondent)).accessibilityIdentifier("reader-correspondence")
                        }
                    }
                    Spacer(minLength: 4)
                    if !dynamicTypeSize.isAccessibilitySize, let date = summary.date { Text(date.formatted(date: .omitted, time: .shortened)).font(.caption2).foregroundStyle(MailTheme.secondary).fixedSize().accessibilityLabel(date.formatted()) }
                }
                if details {
                    VStack(alignment: .leading, spacing: 8) {
                        if let date = summary.date { Text(String(localized: "时间：") + date.formatted()) }
                        Text(String(localized: "发件人：") + (summary.contactAddresses.first.map { $0.title == $0.email ? $0.email : $0.title + " <" + $0.email + ">" } ?? summary.displaySender))
                        Text(String(localized: "收件人：") + (bodyContent?.recipients ?? summary.recipients ?? []).map { $0.title == $0.email ? $0.email : $0.title + " <" + $0.email + ">" }.joined(separator: "; "))
                        if let cc = bodyContent?.carbonCopies ?? summary.carbonCopies, !cc.isEmpty { Text(String(localized: "抄送：") + cc.map(\.email).joined(separator: "; ")) }
                    }.font(.footnote).foregroundStyle(MailTheme.secondary).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
        }
    }
    @ViewBuilder private var messageContents: some View {
                ForEach(MailChecks.incoming(summary, body: bodyContent), id: \.self) { warning in
                    Label(warning, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.secondary)
                }
                if let bodyContent {
                    if let html = bodyContent.html, !plainText {
                        SafeMailHTML(html: html, externalURL: $externalURL, fontSize: readerSize * scaledBody / 17, originalStyle: originalHTML, contentHeight: $htmlHeight)
                            .frame(height: htmlHeight).clipShape(RoundedRectangle(cornerRadius: 12))
                    } else {
                        let parts = MailChecks.splitHistory(bodyContent.text)
                        Text(parts.current.isEmpty ? String(localized: "这封邮件没有纯文本正文，可切换原版查看。") : parts.current)
                            .font(.system(size: readerSize * scaledBody / 17)).lineSpacing(6).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                        if let history = parts.history {
                            DisclosureGroup("历史引用") { Text(history).textSelection(.enabled).foregroundStyle(.secondary).padding(.vertical, 8) }
                        }
                    }
                    if let attachments = bodyContent.attachments, !attachments.isEmpty {
                        DisclosureGroup(String(localized: "附件（\(attachments.count)）"), isExpanded: $attachmentsExpanded) {
                            VStack(spacing: 8) {
                                ForEach(attachments) { item in
                                    Button { download(item) } label: {
                                        HStack(spacing: 12) {
                                            Image(systemName: "doc.text").font(.title3)
                                            VStack(alignment: .leading, spacing: 4) { Text(item.name).font(.subheadline).foregroundStyle(MailTheme.ink).lineLimit(2); Text(ByteCountFormatter.string(fromByteCount: Int64(item.size), countStyle: .file)).font(.caption).foregroundStyle(MailTheme.secondary) }
                                            Spacer(); if downloadingID == item.id { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.down.circle") }
                                        }.padding(12).frame(minHeight: 56).background(MailTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                                    }.disabled(downloading)
                                    if downloadingID == item.id { Button("取消下载") { downloadTask?.cancel(); downloading = false; downloadingID = nil }.font(.footnote).frame(minHeight: 44) }
                                }
                            }.padding(.top, 12)
                        }.font(.subheadline).padding(.top, 8)
                    }
                    if bodyContent.attachments == nil { MailNotice(text: String(localized: "附件信息等待联网更新，已缓存正文仍可阅读。"), symbol: "wifi.slash") }
                } else if let error {
                    ContentUnavailableView { Label("暂时无法阅读", systemImage: "wifi.exclamationmark") } description: { Text(error) } actions: { Button("重试") { retry += 1 } }
                } else { ProgressView("加载正文…").frame(maxWidth: .infinity, minHeight: 220) }
                if downloading && downloadingID == nil { HStack { ProgressView(); Text("正在下载附件…"); Spacer(); Button("取消") { downloadTask?.cancel(); downloading = false } }.font(.footnote) }
                if bodyContent != nil, let error { MailNotice(text: error, critical: true) }
    }
    private func collapsedMessage(_ item: MailSummary) -> some View {
        Button { summary = item } label: {
            HStack(alignment: .top, spacing: 12) {
                SenderAvatar(name: item.displaySender, size: 40)
                VStack(alignment: .leading, spacing: 5) {
                    HStack { Text(item.displaySender).font(.subheadline.weight(.semibold)).foregroundStyle(MailTheme.ink); Spacer(); if let date = item.date { Text(date.formatted(date: .abbreviated, time: .shortened)).font(.caption2).foregroundStyle(MailTheme.secondary) } }
                    Text(item.preview ?? item.subject).font(.subheadline).foregroundStyle(MailTheme.secondary).lineLimit(1)
                }
                Image(systemName: "chevron.down").font(.caption).padding(.top, 4)
            }.padding(.vertical, 12).frame(minHeight: 64).overlay(alignment: .bottom) { Divider() }
        }.buttonStyle(.plain).accessibilityLabel(String(localized: "展开会话邮件：") + (item.displaySender))
    }
    private func moveToRole(_ role: String) {
        guard store.selectedID == ownerID else { return }
        let configured = role == "trash" ? store.selected?.trashFolder : store.selected?.archiveFolder
        guard let target = configured ?? store.folders.first(where: { $0.kind == (role == "trash" ? .trash : .archive) })?.name else { moving = true; return }
        Task { do { try await store.perform(.move(target), on: [summary]); dismiss() } catch { self.error = String(localized: "操作未完成，请刷新核对服务器状态。") } }
    }
    private var correspondent: String { summary.correspondent(ownAddress: store.selected?.email ?? "") }
    private var currentFlag: Bool { localFlag ?? store.messages.first(where: { $0.id == summary.id })?.isFlagged ?? summary.isFlagged ?? false }
    private func load() {
        error = nil; readTask?.cancel()
        readTask = Task {
            do {
                let result = try await store.body(for: summary); try Task.checkCancellation()
                guard store.selectedID == ownerID else { throw CancellationError() }
                bodyContent = result
                if result.attachments == nil {
                    if let upgraded = try? await store.body(for: summary, refreshMetadata: true) {
                        try Task.checkCancellation(); guard store.selectedID == ownerID else { throw CancellationError() }
                        bodyContent = upgraded
                    }
                } else { try? await store.markReadIfNeeded(summary) }
            }
            catch { if !Task.isCancelled { self.error = (error as? MailFailure)?.localizedDescription ?? (error as? MailConnectionFailure)?.localizedDescription ?? String(localized: "请检查网络后重试，已缓存的正文可离线阅读。") } }
        }
    }
    private func compose(_ mode: DraftMode) {
        guard let bodyContent else { return }
        do { try store.compose(mode: mode, summary: summary, body: bodyContent); composing = true }
        catch { self.error = error.localizedDescription }
    }
    private func download(_ item: MailAttachment) {
        downloading = true; downloadingID = item.id; error = nil
        downloadTask = Task {
            do { let data = try await store.attachmentData(item, summary: summary); try Task.checkCancellation(); guard let ownerID, store.selectedID == ownerID else { throw MailFailure.changedMailbox }
                previewURL = try MailFiles.previewURL(name: item.name, data: data, account: ownerID) }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            if !Task.isCancelled { downloading = false; downloadingID = nil }
        }
    }
    private func forwardWithAttachments() {
        guard let bodyContent else { return }; downloading = true; error = nil
        downloadTask = Task {
            do {
                let items = bodyContent.attachments ?? []
                guard items.count <= 20 else { throw MailFailure.invalid(String(localized: "附件超过 20 个，可选择仅转发正文并手动添加需要的附件。")) }
                var loaded: [(MailAttachment, Data)] = []; var total = 0
                for item in items {
                    let data = try await store.attachmentData(item, summary: summary); try Task.checkCancellation()
                    total += data.count; guard total <= MailAttachment.totalLimit else { throw MailFailure.invalid(String(localized: "附件合计超过 25 MB，请选择转发正文并手动添加附件。")) }
                    loaded.append((item, data))
                }
                try store.compose(mode: .forward, summary: summary, body: bodyContent)
                for (item, data) in loaded { try store.addAttachment(name: item.name, mimeType: item.mimeType, data: data) }
                composing = true
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            if !Task.isCancelled { downloading = false }
        }
    }
}
struct SafeMailHTML: UIViewRepresentable {
    let html: String
    @Binding var externalURL: URL?
    var fontSize: Double = 17
    var originalStyle = false
    @Binding var contentHeight: CGFloat
    @Environment(\.colorScheme) private var colorScheme
    func makeCoordinator() -> Coordinator { Coordinator(externalURL: $externalURL, height: $contentHeight) }
    static func makeMailWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.ignoresViewportScaleLimits = true
        configuration.userContentController.addUserScript(WKUserScript(source: MailHTMLDocument.layoutScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        configuration.userContentController.addUserScript(WKUserScript(source: MailHTMLDocument.appearanceScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        return view
    }
    func makeUIView(context: Context) -> WKWebView {
        let view = Self.makeMailWebView()
        view.navigationDelegate = context.coordinator
        context.coordinator.observation = view.scrollView.observe(\.contentSize, options: [.new]) { [weak coordinator = context.coordinator] scroll, _ in
            let height = min(30000, max(200, scroll.contentSize.height / max(1, scroll.zoomScale)))
            DispatchQueue.main.async { [weak coordinator, weak scroll] in
                guard let coordinator, let scroll else { return }
                if abs(coordinator.height.wrappedValue - height) > 1 { coordinator.height.wrappedValue = height }
                scroll.isScrollEnabled = scroll.contentSize.height > 30000 || scroll.contentSize.width > scroll.bounds.width + 1 || scroll.zoomScale > scroll.minimumZoomScale + 0.01
            }
        }
        load(view, coordinator: context.coordinator)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {
        if context.coordinator.loadedHTML != html || context.coordinator.fontSize != fontSize || context.coordinator.dark != dark { load(view, coordinator: context.coordinator) }
    }
    private var dark: Bool { colorScheme == .dark && !originalStyle }
    private func load(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.loadedHTML = html; coordinator.fontSize = fontSize; coordinator.dark = dark
        view.overrideUserInterfaceStyle = dark ? .dark : .light
        let paper = dark ? UIColor(red: 23/255, green: 35/255, blue: 48/255, alpha: 1) : .white
        view.backgroundColor = paper; view.scrollView.backgroundColor = paper
        view.loadHTMLString(MailHTMLDocument.render(html, fontSize: fontSize, dark: dark), baseURL: nil)
    }
    final class Coordinator: NSObject, WKNavigationDelegate {
        @Binding var externalURL: URL?
        let height: Binding<CGFloat>
        var observation: NSKeyValueObservation?
        var loadedHTML = ""
        var fontSize: Double = 0
        var dark = false
        init(externalURL: Binding<URL?>, height: Binding<CGFloat>) { _externalURL = externalURL; self.height = height }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.navigationType == .linkActivated, let url = action.request.url, url.scheme?.lowercased() == "https", url.host != nil {
                externalURL = url
            }
            let initial = action.navigationType == .other && action.request.url?.absoluteString == "about:blank"
            decisionHandler(initial ? .allow : .cancel)
        }
    }
}
