import SwiftUI
import UserNotifications
import MailAICore

/// These are explicitly saved, device-only reminders. They share no UID cursor
/// or notification preference with background new-mail delivery.
@Observable @MainActor final class WorkAlerts {
    static let shared = WorkAlerts()
    var pending: String?
    var revision = 0
    private let center = UNUserNotificationCenter.current()
    private var generations: [String: UUID] = [:]

    func clear(except owners: Set<UUID>) async {
        let pending = await center.pendingNotificationRequests()
        let shown = await center.deliveredNotifications().map(\.request)
        guard !Task.isCancelled else { return }
        let stale = (pending + shown).filter { request in
            guard request.identifier.hasPrefix("work.") else { return false }
            return !owners.contains { request.identifier.hasPrefix("work." + $0.uuidString + ".") }
        }.map(\.identifier)
        center.removePendingNotificationRequests(withIdentifiers: stale)
        center.removeDeliveredNotifications(withIdentifiers: stale)
    }

    func cancel(_ item: MailWorkItem) {
        generations[item.notificationID] = nil
        center.removePendingNotificationRequests(withIdentifiers: [item.notificationID])
        center.removeDeliveredNotifications(withIdentifiers: [item.notificationID])
        revision += 1
    }

    func schedule(_ item: MailWorkItem, store: MailStore) async -> String? {
        cancel(item)
        guard !item.finished, let due = item.due else { return nil }
        let key = item.notificationID, generation = UUID()
        generations[key] = generation
        defer { if generations[key] == generation { generations[key] = nil } }
        do {
            guard try await center.requestAuthorization(options: [.alert, .sound]) else { return String(localized: "已保存在本机，通知未开启。可在系统设置中允许提醒。") }
            guard generations[key] == generation, (try? store.workItems(account: item.account).contains(item)) == true else { return nil }
            guard due > Date() else { return String(localized: "已保存在本机。所选时间已过，请调整提醒时间。") }
            let content = UNMutableNotificationContent()
            content.title = String(localized: "MailAI · 待处理")
            content.body = String(localized: "有一项邮件事务需要核对。")
            content.sound = .default
            content.userInfo = ["mailai.type": "work", "workID": key]
            let date = Calendar.current.dateComponents([.calendar,.timeZone,.year,.month,.day,.hour,.minute,.second], from: due)
            try await center.add(.init(identifier: key, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: date, repeats: false)))
            if !store.accounts.contains(where: { $0.id == item.account }) { cancel(item) }
            return nil
        } catch { return String(localized: "已保存在本机，系统未能设置提醒。请检查通知权限并重新设置。") }
    }
}

struct WorkEditor: View {
    let store: MailStore
    let previous: MailWorkItem?
    @State private var item: MailWorkItem
    @State private var contacts: String
    @State private var hasDate: Bool
    @State private var date: Date
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    @State private var feedback: String?
    @State private var saved = false
    init(store: MailStore, item: MailWorkItem, editing: Bool = false) {
        self.store = store; previous = editing ? item : nil; _item = State(initialValue: item)
        _contacts = State(initialValue: item.people.joined(separator: ", "))
        _hasDate = State(initialValue: item.due != nil)
        _date = State(initialValue: max(item.due ?? .distantPast, Date().addingTimeInterval(3600)))
        if let original = item.due, original > Date() { _date = State(initialValue: original) }
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(store.accounts.first { $0.id == item.account }?.email ?? String(localized: "账号已失效")).foregroundStyle(.secondary)
                    TextField("标题", text: $item.title, axis: .vertical).accessibilityIdentifier("work-title")
                    if item.kind == .collection {
                        TextField("邮件主题关键词", text: $item.details)
                        TextField("参与人邮箱，用逗号分隔", text: $contacts, axis: .vertical).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Text("从建立任务起，在本机收件箱核对来自名单、主题匹配且含附件的邮件。未同步或附件信息不全时请手动核实。")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else if item.kind == .followUp {
                        Text(item.people.joined(separator: String(localized: "、"))).font(.subheadline)
                        Text("仅核对同一封已发邮件的直接回复或引用，未匹配时仍需查看原信。").font(.footnote)
                    } else {
                        TextField("补充说明（可选）", text: $item.details, axis: .vertical).lineLimit(1...6)
                    }
                } footer: {
                    if let source = item.source { Text(String(localized: "关联原信 · ") + source.subject) }
                }
                if item.kind != .note {
                    Section {
                        Toggle("在本机提醒", isOn: $hasDate)
                        if hasDate {
                            DatePicker("提醒时间", selection: $date, in: Date()...)
                            Text(TimeZone.current.identifier).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if let feedback { Section { Text(feedback).foregroundStyle(.secondary) } }
            }
            .disabled(saving || saved)
            .navigationTitle(item.kind == .collection ? String(localized: "收集材料") : (item.kind == .followUp ? String(localized: "跟进回复") : String(localized: "邮件待办")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(saved ? String(localized: "完成") : String(localized: "取消")) { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if !saved {
                        Button("保存") { save() }.disabled(saving || item.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .accessibilityIdentifier("work-save")
                    }
                }
            }
        }.interactiveDismissDisabled(saving)
    }
    private func save() {
        guard !saving, !saved else { return }
        do {
            if item.kind == .collection {
                guard !item.details.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw MailFailure.invalid(String(localized: "请填写主题关键词。")) }
                item.people = try MailValidation.recipients(contacts)
                guard !item.people.isEmpty else { throw MailFailure.invalid(String(localized: "请至少添加一位参与人。")) }
            }
            guard !hasDate || date > Date() else { throw MailFailure.invalid(String(localized: "请选择未来的提醒时间。")) }
            item.due = hasDate ? date : nil
            let stored = try store.saveWork(item, replacing: previous)
            saved = true
            guard stored.id == item.id else { feedback = String(localized: "此邮件已有待办，可在小邮的「待处理」里调整。"); return }
            saving = true
            Task {
                feedback = await WorkAlerts.shared.schedule(stored, store: store)
                saving = false
                if feedback == nil { dismiss() }
            }
        } catch { feedback = error.localizedDescription }
    }
}
