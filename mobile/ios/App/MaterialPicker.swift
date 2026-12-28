import SwiftUI
import PDFKit
import MailAICore

struct MaterialPicker: View {
    let store: MailStore
    let owner: UUID
    let source: MailSummary
    let item: MailAttachment
    let select: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var first = "1"
    @State private var last = "1"
    @State private var excerpt: String?
    @State private var failure: String?
    @State private var task: Task<Void, Never>?
    private var pdf: Bool { (item.name as NSString).pathExtension.lowercased() == "pdf" }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(item.name).font(.headline)
                    Text(source.subject).font(.footnote)
                    Text(ByteCountFormatter.string(fromByteCount: Int64(item.size), countStyle: .file)).foregroundStyle(.secondary)
                }
                Section {
                    TextField("从", text: $first).keyboardType(.numberPad)
                    TextField("至", text: $last).keyboardType(.numberPad)
                    Button("在本机提取并预览") { preview() }.disabled(task != nil)
                } header: { Text(pdf ? String(localized: "PDF 页码 · 最多 5 页") : String(localized: "UTF-8 文本、CSV 或 TSV · 最多 100 行")) }
                footer: { Text("按需下载到本机。仅提取可读文字，需核对顺序和完整性，不含扫描图片。") }
                if task != nil { ProgressView() }
                if let failure { Text(failure).foregroundStyle(.secondary) }
                if let excerpt {
                    Text(excerpt).textSelection(.enabled)
                    Button("仅加入以上文字") { select(excerpt); dismiss() }.mailPrimary().listRowBackground(Color.clear)
                }
            }.navigationTitle(String(localized: "选择附件范围")).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
            .onChange(of: [first, last]) { _, _ in task?.cancel(); task = nil; failure = nil; excerpt = nil }
            .onDisappear { task?.cancel() }
        }
    }
    private func preview() {
        guard task == nil else { return }
        failure = nil; excerpt = nil
        let format = (item.name as NSString).pathExtension.lowercased()
        guard ["txt", "csv", "tsv", "md", "pdf"].contains(format) else { failure = String(localized: "此格式请用原信预览，未加入分析。"); return }
        guard let start = Int(first), let end = Int(last), start >= 1, end >= start, end - start < (pdf ? 5 : 100) else {
            failure = String(localized: "请核对起止范围。"); return
        }
        task = Task {
            defer { if !Task.isCancelled { task = nil } }
            do {
                guard store.selectedID == owner else { throw MailFailure.changedMailbox }
                let bytes = try await store.attachmentData(item, summary: source)
                try Task.checkCancellation()
                let value = try await Self.extract(bytes, pdf: format == "pdf", start: start, end: end)
                try Task.checkCancellation()
                guard store.selectedID == owner else { throw MailFailure.changedMailbox }
                excerpt = MailChecks.protectedText(String(localized: "\(item.name) · 第 \(start)–\(end) \(pdf ? String(localized: "页") : String(localized: "行"))\n") + value)
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }
    nonisolated static func extract(_ data: Data, pdf: Bool, start: Int, end: Int) async throws -> String {
        let value: String
        if pdf {
            guard let doc = PDFDocument(data: data) else { throw MailFailure.invalid(String(localized: "无法解析 PDF。")) }
            guard !doc.isLocked else { throw MailFailure.invalid(String(localized: "PDF 已加密。")) }
            guard end <= doc.pageCount else { throw MailFailure.invalid(String(localized: "共 \(doc.pageCount) 页，请调整页码。")) }
            value = try (start...end).map { index in
                try Task.checkCancellation()
                guard let text = doc.page(at: index-1)?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                else { throw MailFailure.invalid(String(localized: "第 \(index) 页没有可提取的文字。")) }
                return "P\(index) " + text
            }.joined(separator: "\n")
        } else {
            value = try MailChecks.textRows(data, start: start, end: end)
        }
        guard !value.isEmpty, value.count <= 4000 else { throw MailFailure.invalid(String(localized: "请选取 1–4000 字的范围。")) }
        return value
    }
}
