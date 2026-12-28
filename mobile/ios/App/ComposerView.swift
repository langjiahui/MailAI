import SwiftUI
import UIKit
import MailAICore
import UniformTypeIdentifiers
import PhotosUI
import QuickLook
import ImageIO

struct ComposerView: View {
    @Bindable var store: MailStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var confirmSend = false
    @State private var confirmExit = false
    @State private var confirmRetry = false
    @State private var copies = false
    @State private var importing = false
    @State private var choosingPhoto = false
    @State private var photoTask: Task<Void, Never>?
    @State private var importDraftID = ""
    @State private var photo: PhotosPickerItem?
    @State private var previewURL: URL?
    @State private var recipientRequest: RecipientSelectionRequest?
    @State private var polishRequest: DraftPolishRequest?
    @State private var undoHTML: String?
    @State private var undoDraftID = ""
    @State private var undoText: String?
    @State private var adoptedText: String?
    @State private var error: String?
    @State private var quotedExpanded = false
    @State private var editor = ComposerEditorCommands()
    @State private var following: MailWorkItem?
    @State private var confirmed: MailDraft?
    @State private var confirmedAccount: MailAccount?
    private var showingResult: Bool { store.draft.state == .sent || store.draft.state == .uncertain }
    private var editable: Bool { store.draft.state == .editing && !store.sending }
    private func field(_ keyPath: WritableKeyPath<MailDraft, String>) -> Binding<String> {
        Binding(get: { store.draft[keyPath: keyPath] }, set: { value in store.updateDraft { $0[keyPath: keyPath] = value } })
    }
    var body: some View {
        NavigationStack {
            Group {
                if showingResult { submissionResult }
                else { editorContent }
            }
            .navigationTitle(store.draft.state == .sent ? String(localized: "发送完成") : (store.draft.state == .uncertain ? String(localized: "发送结果待确认") : String(localized: "写邮件"))).navigationBarTitleDisplayMode(.inline)
                .background(MailTheme.surface)
                .safeAreaInset(edge: .bottom, spacing: 0) { submissionBar }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("关闭") { confirmExit = true }.disabled(store.sending) }
                    ToolbarItem(placement: .confirmationAction) {
                        if !showingResult { Button("发送") { do { _ = try store.draft.validateForSending(); confirmed = store.draft; confirmedAccount = store.selected; confirmSend = true } catch { self.error = error.localizedDescription } }.disabled(!editable || (try? store.draft.validateForSending()) == nil).accessibilityIdentifier("send-mail") }
                    }
                }
                .sensoryFeedback(.success, trigger: store.draft.state == .sent) { _, sent in sent }
                .sensoryFeedback(.warning, trigger: store.draft.state == .uncertain) { _, uncertain in uncertain }
                .interactiveDismissDisabled(store.sending || store.draftSaveFailed || !store.draft.isEmpty)
                .alert(String(localized: "发送这封邮件？"), isPresented: $confirmSend) {
                    Button("确认发送") { Task { do { guard store.draft == confirmed, confirmedAccount == store.selected else { throw MailFailure.changedMailbox }
                        try await store.send(undoSeconds: 5) } catch { self.error = error.localizedDescription } } }
                    Button("取消", role: .cancel) {}
                } message: { Text(String(localized: "发件人：\(store.selected?.email ?? "")\n收件人：\(store.draft.to)\n抄送：\(store.draft.cc.isEmpty ? String(localized: "无") : store.draft.cc)\n密送：\(store.draft.bcc.isEmpty ? String(localized: "无") : store.draft.bcc)\n\(store.draft.subject)\n附件：\(store.draft.attachments.count) 个") + MailChecks.beforeSending(store.draft, from: store.selected?.email ?? "").map { "\n" + $0 }.joined()) }
                .alert(String(localized: "离开写信？"), isPresented: $confirmExit) {
                    Button("保存并返回") { do { try store.saveDraft(); dismiss() } catch { self.error = error.localizedDescription } }
                    Button(store.draft.state == .editing ? String(localized: "继续编辑") : String(localized: "继续查看"), role: .cancel) {}
                    if store.draft.state == .editing || store.draft.state == .sent {
                        Button(store.draft.state == .editing ? String(localized: "放弃草稿") : String(localized: "删除本机发送记录"), role: .destructive) { do { try store.discardDraft(store.draft.id); dismiss() } catch { self.error = error.localizedDescription } }
                    }
                }
                .alert(String(localized: "确认邮件未送达？"), isPresented: $confirmRetry) {
                    Button("确认未送达，解除发送锁定") { do { try store.resolveUncertain() } catch { self.error = error.localizedDescription } }
                    Button("保留记录", role: .cancel) {}
                } message: { Text("请先核对收件方或服务器。已发送文件夹没有副本，并不代表未送达。只有确认上一封未送达后再解除锁定，避免重复发送。") }
                .sheet(isPresented: $importing) {
                    DraftFilePicker { urls in
                        importing = false
                        guard !urls.isEmpty else { return }
                        do { guard store.draft.id == importDraftID, editable else { throw MailFailure.invalid(String(localized: "草稿已改变，文件未添加。")) }; for url in urls { try importFile(url) } } catch { self.error = String(localized: "部分文件未添加：\(error.localizedDescription)") }
                    }
                }
                .onChange(of: photo) { _, value in
                    guard let value else { return }
                    let draftID = store.draft.id, accountID = store.selectedID
                    photoTask?.cancel()
                    photoTask = Task {
                        do {
                            if let data = try await value.loadTransferable(type: Data.self) {
                                try Task.checkCancellation()
                                guard store.draft.id == draftID, store.selectedID == accountID, editable else { throw MailFailure.invalid(String(localized: "草稿已改变，照片未添加。")) }
                                let attachment = try ImportedMailPhoto.attachment(data)
                                try store.addAttachment(name: attachment.name, mimeType: attachment.mimeType, data: data)
                            } else { throw MailFailure.invalid(String(localized: "照片读取失败，请从相册重新选择。")) }
                        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
                        if !Task.isCancelled { photo = nil }
                    }
                }
                .sheet(item: $recipientRequest) { request in RecipientPicker(store: store) { emails in
                    guard editable, store.draft.id == request.draftID else { return }
                    for email in emails { switch request.target { case "cc": store.updateDraft { $0.cc = append(email, to: $0.cc) }; case "bcc": store.updateDraft { $0.bcc = append(email, to: $0.bcc) }; default: store.updateDraft { $0.to = append(email, to: $0.to) } } }
                } }
                .sheet(item: $following) { WorkEditor(store: store, item: $0) }
                .sheet(item: $polishRequest) { request in AssistantPanel(text: request.text, composing: true) { output in
                    guard editable, store.draft.id == request.draftID, store.draft.text == request.fullText else { return false }
                    undoText = request.fullText; undoHTML = store.draft.html; undoDraftID = store.draft.id
                    adoptedText = output + request.quote
                    store.updateDraft { $0.text = output + request.quote; $0.html = nil }; return true
                } }
                .quickLookPreview($previewURL)
                .onDisappear { photoTask?.cancel() }
        }
        // Both photo actions share a stable presenter outside the toolbar/menu hierarchy.
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images, preferredItemEncoding: .current)
    }
    private var editorContent: some View {
        ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(spacing: 0) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 12) { fieldLabel(String(localized: "发件人")); Text(store.selected?.email ?? "").font(.subheadline).lineLimit(1).fixedSize(); Spacer(minLength: 0) }.frame(minHeight: 48)
                            VStack(alignment: .leading, spacing: 8) { fieldLabel(String(localized: "发件人")); Text(store.selected?.email ?? "").font(.subheadline).textSelection(.enabled) }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
                        }
                        Divider()
                        address(String(localized: "收件人"), target: "to", binding: field(\.to))
                        if copies || !store.draft.cc.isEmpty || !store.draft.bcc.isEmpty {
                            Divider(); address(String(localized: "抄送"), target: "cc", binding: field(\.cc))
                            Divider(); address(String(localized: "密送"), target: "bcc", binding: field(\.bcc))
                        }
                        if store.draft.cc.isEmpty && store.draft.bcc.isEmpty {
                            Button(copies ? String(localized: "收起抄送与密送") : String(localized: "抄送 / 密送")) { copies.toggle() }.font(.caption).frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
                        }
                        Divider()
                        if dynamicTypeSize.isAccessibilitySize {
                            VStack(alignment: .leading, spacing: 8) { fieldLabel(String(localized: "主题")); subjectField }.padding(.vertical, 12)
                        } else { HStack(spacing: 12) { fieldLabel(String(localized: "主题")).frame(width: 56, alignment: .leading); subjectField }.frame(minHeight: 52) }
                        Divider()
                    }.mailChange(copies).disabled(!editable)
                    if !store.draft.attachments.isEmpty {
                        VStack(spacing: 8) { ForEach(store.draft.attachments) { attachmentRow($0) } }.padding(.vertical, 12)
                    }
                    ZStack(alignment: .topLeading) {
                        if editingText.isEmpty { Text("填写邮件正文").foregroundStyle(.tertiary).padding(.top, 12).padding(.leading, 5).allowsHitTesting(false) }
                        RichComposerEditor(text: editingText, html: editingHTML, editable: editable, commands: editor) { text, html in
                            store.updateDraft { draft in
                                let quote = quotedText ?? ""
                                draft.text = text + quote
                                draft.html = htmlWithQuote(html, quote: quote)
                            }
                        }.frame(minHeight: 320)
                    }
                    if let quotedText {
                        DisclosureGroup("原邮件 · 点击展开", isExpanded: $quotedExpanded) {
                            Text(quotedText).font(.subheadline).foregroundStyle(MailTheme.secondary).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
                        }.font(.subheadline).padding(.vertical, 12)
                    }
                    if let undoText, store.draft.id == undoDraftID, store.draft.text == adoptedText {
                        Button("撤回润色") { store.updateDraft { $0.text = undoText; $0.html = undoHTML }; self.undoText = nil; undoHTML = nil; adoptedText = nil }.font(.subheadline).frame(minHeight: 44)
                    }
                    VStack(alignment: .leading, spacing: 8) { status }.padding(.vertical, 16)
                    if let error { MailNotice(text: error, critical: true).padding(.bottom, 12) }
                }.padding(.horizontal, 16)
            }.scrollDismissesKeyboard(.interactively)
    }
    private var submissionResult: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(spacing: 16) {
                    Image(systemName: store.draft.state == .sent ? "checkmark" : "exclamationmark")
                        .font(.system(size: 32, weight: .semibold)).foregroundStyle(store.draft.state == .sent ? MailTheme.blue : .orange)
                        .frame(width: 76, height: 76).background((store.draft.state == .sent ? MailTheme.blue : .orange).opacity(0.10), in: Circle())
                    Text(store.draft.state == .sent ? String(localized: "服务器已接受邮件") : String(localized: "发送结果待确认")).font(.title2.bold())
                    Text(store.draft.state == .sent ? String(localized: "邮件已提交给服务器，尚不代表收件人已阅读或已送达对方。") : String(localized: "尚未收到明确的服务器结果。请先核对收件方或服务器，避免重复发送。"))
                        .font(.subheadline).foregroundStyle(MailTheme.secondary).multilineTextAlignment(.center)
                }.frame(maxWidth: .infinity).padding(.top, 24)
                VStack(alignment: .leading, spacing: 12) {
                    resultField(String(localized: "收件人"), value: store.draft.to)
                    if !store.draft.cc.isEmpty { resultField(String(localized: "抄送"), value: store.draft.cc) }
                    if !store.draft.bcc.isEmpty { resultField(String(localized: "密送"), value: store.draft.bcc) }
                    resultField(String(localized: "主题"), value: store.draft.subject.isEmpty ? String(localized: "（无主题）") : store.draft.subject)
                    if let date = store.draft.updatedAt { resultField(String(localized: "时间"), value: date.formatted(date: .abbreviated, time: .shortened)) }
                    resultField(String(localized: "附件"), value: String(localized: "\(store.draft.attachments.count) 个 · ") + ByteCountFormatter.string(fromByteCount: Int64(store.draft.attachments.reduce(0) { $0 + $1.size }), countStyle: .file))
                }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(MailTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                DisclosureGroup("查看邮件内容") {
                    Text(store.draft.text).font(.body).lineSpacing(5).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
                    ForEach(store.draft.attachments) { item in attachmentRow(item) }
                }.font(.subheadline)
                VStack(alignment: .leading, spacing: 16) { status }
                if let error { MailNotice(text: error, critical: true) }
                Button("返回邮件") { dismiss() }.frame(maxWidth: .infinity, minHeight: 48).mailSecondary()
            }.padding(24)
        }
    }
    private func resultField(_ title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) { Text(title).font(.caption).foregroundStyle(MailTheme.secondary); Text(value).font(.subheadline).textSelection(.enabled) }
    }
    @ViewBuilder private var status: some View {
        switch store.draft.state {
        case .editing:
            if store.draftSaveFailed {
                Label("草稿尚未保存，请保留当前页面", systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                Button("重试保存") { do { try store.saveDraft() } catch { self.error = error.localizedDescription } }
            } else { Label("草稿自动保存在本机", systemImage: "checkmark.circle").font(.footnote).foregroundStyle(.secondary) }
        case .submitting: HStack { ProgressView(); Text("正在提交，请等待服务器确认…") }
        case .uncertain:
            Text("请先核对收件方或服务器已发送邮件。不会自动重发。服务器已发送无副本也不代表未送达。").font(.footnote)
            Button("已确认未送达，继续编辑") { confirmRetry = true }.mailSecondary().frame(maxWidth: .infinity, minHeight: 48)
        case .sent:
            if store.archivingSentCopy { ProgressView("正在保存已发送副本…") }
            else if store.draft.sentCopyPending == true {
                Text("已发送副本待保存；重试存档不会重新发送邮件。").font(.footnote)
                Button("重试保存副本") { Task { do { try await store.retrySentCopy() } catch { self.error = error.localizedDescription } } }.mailPrimary().disabled(store.sending)
            }
            if let account = store.selectedID, let group = try? store.draft.recipientGroups(), !group.to.isEmpty {
                Button("跟进回复", systemImage: "clock") {
                    following = MailWorkItem(account: account, title: store.draft.subject, due: Date().addingTimeInterval(86400),
                                             kind: .followUp, people: group.to + group.cc, messageID: "<\(store.draft.id)@mailai.local>",
                                             created: store.draft.updatedAt ?? Date())
                }.frame(minHeight: 44)
            }
            Button("写一封新邮件") { do { try store.newDraft() } catch { self.error = error.localizedDescription } }
        }
    }
    private static let quoteHTMLMarker = "<!--MailAI-quoted-original-->"
    private var editingHTML: String? {
        guard quotedText != nil else { return store.draft.html }
        guard let html = store.draft.html, let marker = html.range(of: Self.quoteHTMLMarker) else { return nil }
        return String(html[..<marker.lowerBound]) + "</body></html>"
    }
    private func htmlWithQuote(_ html: String?, quote: String) -> String? {
        guard !quote.isEmpty else { return html }
        guard var html else { return nil }
        let suffix = "</body></html>"
        if html.hasSuffix(suffix) { html.removeLast(suffix.count) }
        let escaped = quote.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\n", with: "<br>")
        return html + Self.quoteHTMLMarker + "<blockquote>" + escaped + "</blockquote>" + suffix
    }
    private var quotedText: String? {
        guard store.draft.inReplyTo != nil || store.draft.subject.lowercased().hasPrefix("fwd:") else { return nil }
        // Existing drafts must keep their quote boundary after a language change.
        let separators = ["\n\n—— 原邮件 ——\n", "\n\n—— Original Message ——\n"]
        guard let start = separators.compactMap({ store.draft.text.range(of: $0)?.lowerBound }).min() else { return nil }
        return String(store.draft.text[start...])
    }
    private var editingText: String {
        guard let quote = quotedText else { return store.draft.text }
        return String(store.draft.text.dropLast(quote.count))
    }
    private enum SubmissionBarPhase { case editing, checking, undo, result }
    private var submissionPhase: SubmissionBarPhase {
        if store.canCancelSubmission { return .undo }
        if store.sending && store.draft.followUp != nil && store.draft.state == .editing { return .checking }
        return showingResult ? .result : .editing
    }

    private var submissionBar: some View {
        let phase = submissionPhase
        return MailGlassGroup(phase: phase, spacing: 16) { glass in
            if phase != .result {
                HStack(spacing: phase == .undo ? 20 : 0) {
                    switch phase {
                    case .editing:
                        composerTools
                            .padding(.horizontal, 6).frame(minHeight: 48)
                            .mailPiece("tools", in: glass)
                        Button { editor.dismissKeyboard() } label: { Image(systemName: "keyboard.chevron.compact.down").frame(minWidth: 44, minHeight: 44) }.accessibilityLabel(String(localized: "收起键盘"))
                            .frame(width: 48, height: 48)
                            .mailPiece("action", in: glass)
                    case .undo:
                        Text("即将提交邮件…").font(.subheadline)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .mailPiece("tools", in: glass, interactive: false)
                        Button { store.cancelSubmission() } label: {
                            Text("撤销发送").fontWeight(.semibold)
                                .padding(.horizontal, 14).frame(minHeight: 48)
                        }
                            .accessibilityIdentifier("cancel-submission")
                            .mailPiece("action", in: glass)
                    case .checking:
                        ProgressView("正在核对最新回复…").frame(maxWidth: .infinity, minHeight: 48)
                            .mailPiece("tools", in: glass, interactive: false)
                    case .result:
                        EmptyView()
                    }
                }
                .disabled(phase == .editing && !editable)
                .buttonStyle(MailPressButtonStyle(cornerRadius: 22))
                .font(.callout).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .padding(.horizontal, 16).padding(.vertical, 6)
            }
        }
    }

    private var composerTools: some View {
        HStack(spacing: 0) {
            Menu {
                Button("选择文件", systemImage: "doc") { importDraftID = store.draft.id; importing = true }
                Button { editor.dismissKeyboard(); choosingPhoto = true } label: { Label("从照片选择", systemImage: "photo") }
            } label: { Image(systemName: "paperclip").frame(minWidth: 44, minHeight: 44) }.accessibilityLabel(String(localized: "添加附件")).frame(maxWidth: .infinity)
            Button { editor.dismissKeyboard(); choosingPhoto = true } label: { Image(systemName: "photo").frame(minWidth: 44, minHeight: 44) }.accessibilityLabel(String(localized: "照片")).frame(maxWidth: .infinity)
            Menu {
                Button("加粗", systemImage: "bold") { editor.format(.bold) }
                Button("斜体", systemImage: "italic") { editor.format(.italic) }
                Button("下划线", systemImage: "underline") { editor.format(.underline) }
            } label: { Text("Aa").frame(minWidth: 44, minHeight: 44) }.accessibilityLabel(String(localized: "文字格式")).frame(maxWidth: .infinity)
            Button { polishRequest = DraftPolishRequest(draftID: store.draft.id, text: editingText, fullText: store.draft.text, quote: quotedText ?? "") } label: { PocketBird(size: 30).frame(width: 44, height: 44).accessibilityHidden(false) }.accessibilityLabel(String(localized: "小邮润色")).disabled(store.draft.text.isEmpty).frame(maxWidth: .infinity)
        }
    }
    private func attachmentRow(_ item: MailAttachment) -> some View {
        HStack(spacing: 12) {
            Button { Task { do { guard let owner = store.selectedID else { throw MailFailure.changedMailbox }
                let id = store.draft.id, bytes = try await store.attachmentData(item)
                guard owner == store.selectedID, id == store.draft.id else { throw MailFailure.changedMailbox }
                previewURL = try MailFiles.previewURL(name: item.name, data: bytes, account: owner) } catch { self.error = error.localizedDescription } } } label: {
                Label { VStack(alignment: .leading, spacing: 3) { Text(item.name).lineLimit(1); Text(ByteCountFormatter.string(fromByteCount: Int64(item.size), countStyle: .file)).font(.caption).foregroundStyle(MailTheme.secondary) } } icon: { Image(systemName: "doc.text").font(.title3) }
            }.buttonStyle(MailPressButtonStyle(pressedScale: 0.99))
            Spacer()
            if editable { Button { store.updateDraft { $0.attachments.removeAll { $0.id == item.id } } } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityLabel(String(localized: "移除附件 \(item.name)")) }
        }.padding(.leading, 12).background(MailTheme.canvas, in: RoundedRectangle(cornerRadius: 10))
    }
    private func fieldLabel(_ title: String) -> some View { Text(title).font(.subheadline).foregroundStyle(MailTheme.secondary).fixedSize(horizontal: true, vertical: false) }
    private var subjectField: some View { TextField("填写主题", text: field(\.subject), axis: .vertical).accessibilityIdentifier("compose-subject") }
    private func recipientButton(_ title: String, target: String) -> some View {
        Button { editor.dismissKeyboard(); recipientRequest = RecipientSelectionRequest(draftID: store.draft.id, target: target) } label: { Image(systemName: "person.crop.circle.badge.plus").font(.body).frame(width: 44, height: 44) }.accessibilityLabel(String(localized: "选择\(title)"))
    }
    @ViewBuilder private func address(_ title: String, target: String, binding: Binding<String>) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 4) {
                HStack { fieldLabel(title); Spacer(); recipientButton(title, target: target) }
                RecipientEntry(value: binding, identifier: "compose-" + target, contacts: store.contacts)
            }.padding(.vertical, 8)
        } else {
            HStack(alignment: .top, spacing: 8) {
                fieldLabel(title).frame(width: 56, alignment: .leading).padding(.top, 14)
                RecipientEntry(value: binding, identifier: "compose-" + target, contacts: store.contacts).padding(.vertical, 6)
                recipientButton(title, target: target)
            }.frame(minHeight: 48)
        }
    }
    private func append(_ email: String, to current: String) -> String {
        let all = [store.draft.to, store.draft.cc, store.draft.bcc].joined(separator: ",").lowercased().split(whereSeparator: { ",;，；".contains($0) }).map { $0.trimmingCharacters(in: .whitespaces) }
        guard !all.contains(email.lowercased()) else { return current }
        return current.isEmpty ? email : current + ", " + email
    }
    private func importFile(_ url: URL) throws {
        let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
        let info = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .isRegularFileKey])
        guard info.isRegularFile == true, (info.fileSize ?? Int.max) <= MailAttachment.singleLimit else { throw MailFailure.invalid(String(localized: "文件不可读或超过 15 MB。")) }
        try store.addAttachment(name: url.lastPathComponent, mimeType: info.contentType?.preferredMIMEType ?? "application/octet-stream", data: Data(contentsOf: url))
    }
}

enum ImportedMailPhoto {
    /// The picker advertises all supported representations, which may differ
    /// from the bytes returned by Data Transferable. Identify the actual file;
    /// retain its original bytes rather than encoding a second time.
    static func attachment(_ data: Data) throws -> MailAttachment {
        guard !data.isEmpty, data.count <= MailAttachment.singleLimit else {
            throw MailFailure.invalid(String(localized: "照片不可读或超过 15 MB，请重新选择。"))
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetStatus(source) == .statusComplete,
              CGImageSourceGetCount(source) > 0,
              let identifier = CGImageSourceGetType(source),
              let type = UTType(identifier as String), type.conforms(to: .image),
              let ext = type.preferredFilenameExtension, let mime = type.preferredMIMEType,
              CGImageSourceCreateImageAtIndex(source, 0, nil) != nil else {
            throw MailFailure.invalid(String(localized: "照片数据不完整或格式无法识别，请从相册重新选择。"))
        }
        if type == .png {
            guard data.suffix(12) == Data([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]) else {
                throw MailFailure.invalid(String(localized: "照片数据不完整，请从相册重新选择。"))
            }
        }
        return MailAttachment(name: String(localized: "照片.") + ext, mimeType: mime, data: data)
    }
}
// Keep the document picker in its own presentation. Cancelling it must only
// close this sheet, never the composer that owns the unsent draft.
private struct DraftFilePicker: UIViewControllerRepresentable {
    let selected: ([URL]) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(selected: selected) }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: false)
        picker.allowsMultipleSelection = true
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}
    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let selected: ([URL]) -> Void
        init(selected: @escaping ([URL]) -> Void) { self.selected = selected }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { selected(urls) }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { selected([]) }
    }
}
private struct RecipientSelectionRequest: Identifiable {
    let id = UUID()
    let draftID: String
    let target: String
}
private struct DraftPolishRequest: Identifiable {
    let id = UUID()
    let draftID: String
    let text: String
    let fullText: String
    let quote: String
}
struct RecipientPicker: View {
    let store: MailStore; let selected: ([String]) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var phone = false
    @State private var chosen = Set<String>()
    @State private var phoneAddresses: [MailAddress] = []
    private var addresses: [MailAddress] {
        var seen = Set<String>()
        return (phoneAddresses + store.contacts.map { MailAddress(name: $0.name.isEmpty ? $0.title : $0.name, email: $0.email) }).filter { seen.insert($0.email.lowercased()).inserted }
    }
    var body: some View {
        NavigationStack {
            List {
                Button("从手机联系人选择", systemImage: "person.crop.circle") { phone = true }
                Section("最近联系人") {
                    ForEach(addresses.filter { query.isEmpty || ($0.name + $0.email).localizedCaseInsensitiveContains(query) }, id: \.email) { address in
                        Button { if chosen.contains(address.email) { chosen.remove(address.email) } else { chosen.insert(address.email) } } label: {
                            HStack(spacing: 12) {
                                SenderAvatar(name: address.name.isEmpty ? address.email : address.name)
                                VStack(alignment: .leading, spacing: 4) { Text(address.name.isEmpty ? address.email : address.name).foregroundStyle(MailTheme.ink); Text(address.email).font(.caption).foregroundStyle(MailTheme.secondary) }
                                Spacer(); Image(systemName: chosen.contains(address.email) ? "checkmark.circle.fill" : "circle").font(.title3)
                            }.frame(minHeight: 48)
                        }.accessibilityIdentifier("recipient-" + address.email).accessibilityValue(chosen.contains(address.email) ? String(localized: "已选择") : String(localized: "未选择")).listRowBackground(MailTheme.surface)
                    }
                }
            }.listStyle(.plain).scrollContentBackground(.hidden).background(MailTheme.surface)
                .safeAreaInset(edge: .top, spacing: 0) { MailSearchField(text: $query, prompt: String(localized: "姓名或邮箱")).padding(.horizontal, 16).padding(.vertical, 8).background(MailTheme.surface) }
                .navigationTitle(String(localized: "选择联系人")).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button(String(localized: "完成（\(chosen.count)）")) { selected(addresses.filter { chosen.contains($0.email) }.map(\.email)); dismiss() }.disabled(chosen.isEmpty) }
                }
                .sheet(isPresented: $phone) { PhoneContactPicker { address in phoneAddresses.append(address); chosen.insert(address.email); phone = false } }
        }
    }
}
/// Every keystroke remains in the draft. Chips commit only on submit, separator or focus loss.
struct RecipientEntry: View {
    @Binding var value: String
    let identifier: String
    var contacts: [MailContact] = []
    @State private var chips: [String] = []
    @State private var input = ""
    @FocusState private var focused: Bool
    private var serialized: String { (chips + (input.isEmpty ? [] : [input])).joined(separator: ", ") }
    var body: some View {
        RecipientFlow(spacing: 6) {
            ForEach(chips, id: \.self) { email in
                HStack(spacing: 4) {
                    Text(recipientName(email)).lineLimit(1).truncationMode(.middle).accessibilityLabel(recipientName(email) == email ? email : recipientName(email) + String(localized: "，") + email)
                        .contextMenu { Button("复制邮箱地址", systemImage: "doc.on.doc") { UIPasteboard.general.string = email } }
                    Button { chips.removeAll { $0 == email }; persist() } label: { Image(systemName: "xmark").font(.caption).frame(minWidth: 44, minHeight: 44) }.buttonStyle(MailPressButtonStyle(cornerRadius: 22)).accessibilityLabel(String(localized: "移除收件人 \(email)"))
                }.font(.subheadline).padding(.leading, 12).foregroundStyle(MailTheme.blue).background(MailTheme.blue.opacity(0.10), in: Capsule())
            }
            TextField(chips.isEmpty ? String(localized: "填写邮箱") : String(localized: "添加"), text: $input).font(.subheadline).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused).submitLabel(.done)
                .frame(minWidth: 90, minHeight: 36).accessibilityIdentifier(identifier + "-input")
                .onSubmit { commit() }
                .onChange(of: input) { _, newValue in if newValue.last.map({ ",;，；".contains($0) }) == true { commit() } else { persist() } }
                .onChange(of: focused) { _, active in if !active { commit() } }
        }.mailChange(chips.count).accessibilityElement(children: .contain).accessibilityIdentifier(identifier).accessibilityValue(value)
            .onAppear { load() }.onChange(of: value) { _, newValue in if newValue != serialized { load() } }
    }
    private func recipientName(_ email: String) -> String {
        let name = contacts.first { $0.email.caseInsensitiveCompare(email) == .orderedSame }?.name.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? email : name
    }
    private func persist() { if value != serialized { value = serialized } }
    private func load() {
        let parts = value.split(whereSeparator: { ",;，；".contains($0) }).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        chips = []; var remaining: [String] = []
        for part in parts { if MailValidation.isAddress(part) { if !chips.contains(part) { chips.append(part) } } else { remaining.append(part) } }
        input = remaining.joined(separator: ", ")
    }
    private func commit() {
        let parts = input.split(whereSeparator: { ",;，；".contains($0) }).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        var remaining: [String] = []
        for part in parts { if MailValidation.isAddress(part) { if !chips.contains(where: { $0.lowercased() == part.lowercased() }) { chips.append(part) } } else { remaining.append(part) } }
        input = remaining.joined(separator: ", "); persist()
    }
}
struct RecipientFlow: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { arrange(width: proposal.width ?? 260, subviews: subviews).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let layout = arrange(width: bounds.width, subviews: subviews)
        for (index, point) in layout.positions.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: ProposedViewSize(layout.sizes[index]))
        }
    }
    private func arrange(width: CGFloat, subviews: Subviews) -> (size: CGSize, positions: [CGPoint], sizes: [CGSize]) {
        let width = max(1, width); var x: CGFloat = 0; var y: CGFloat = 0; var height: CGFloat = 0
        var positions: [CGPoint] = []; var sizes: [CGSize] = []
        for view in subviews {
            let itemWidth = min(view.sizeThatFits(.unspecified).width, width)
            let size = view.sizeThatFits(ProposedViewSize(width: itemWidth, height: nil))
            if x > 0 && x + itemWidth > width { y += height + spacing; x = 0; height = 0 }
            positions.append(CGPoint(x: x, y: y)); sizes.append(CGSize(width: itemWidth, height: size.height))
            x += itemWidth + spacing; height = max(height, size.height)
        }
        return (CGSize(width: width, height: y + height), positions, sizes)
    }
}
