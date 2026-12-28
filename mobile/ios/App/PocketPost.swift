import SwiftUI
import MailAICore

@MainActor @Observable final class PocketPost {
    static let shared = PocketPost()
    private let key = "mail.pocket.progress"
    private(set) var progress: PocketProgress

    private init() {
        progress = UserDefaults.standard.data(forKey: key).flatMap {
            try? JSONDecoder().decode(PocketProgress.self, from: $0)
        } ?? PocketProgress()
    }

    func visit() {
        var next = progress
        next.visit(Date())
        if next != progress { save(next) }
    }

    func claimUpgrade() -> Bool {
        var next = progress
        guard next.claimUpgrade() else { return false }
        save(next)
        return true
    }

    private func save(_ next: PocketProgress) {
        progress = next
        if let data = try? JSONEncoder().encode(next) { UserDefaults.standard.set(data, forKey: key) }
    }
}

struct PocketLogo: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Image(scheme == .dark ? "pocket_logo_dark" : "pocket_logo")
            .resizable().scaledToFit().frame(width: 72, height: 72).accessibilityHidden(true)
    }
}

struct PocketBird: View {
    var size: CGFloat
    var preview: PocketStage?
    var assistant = false
    var working = false
    var happy = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var arriving: PocketStage?
    @State private var smiling = false
    private var stage: PocketStage { preview ?? PocketPost.shared.progress.stage }
    private var motion: Bool { !reduceMotion && !ProcessInfo.processInfo.isLowPowerModeEnabled && phase == .active }

    var body: some View {
        ZStack {
            layer("body")
            layer(smiling || happy ? "smile" : "eyes")
            if stage != .arrival { layer("scarf", accessory: .scarf) }
            layer("letter")
            if stage == .cap || stage == .feather { layer("cap", accessory: .cap) }
            if stage == .feather { layer("feather", accessory: .feather) }
        }
        .frame(width: size, height: size)
        .rotationEffect(.degrees(working && motion ? -5 : 0))
        .animation(motion ? .easeInOut(duration: 0.22) : nil, value: working)
        .accessibilityHidden(true)
        .task(id: assistant && motion ? stage : nil) {
            guard assistant, phase == .active, PocketPost.shared.claimUpgrade(), motion else { return }
            arriving = stage
            defer { arriving = nil; smiling = false }
            do {
                try await Task.sleep(for: .milliseconds(100))
                withAnimation(.spring(duration: 0.48, bounce: 0.22)) { arriving = nil }
                try await Task.sleep(for: .milliseconds(330))
                smiling = true
                try await Task.sleep(for: .milliseconds(260))
            } catch { return }
        }
    }

    private func layer(_ name: String, accessory: PocketStage? = nil) -> some View {
        let entering = accessory != nil && accessory == arriving && motion
        return Image("pocket_" + name).resizable().scaledToFit()
            .offset(y: entering ? -size * 0.16 : 0)
            .opacity(entering ? 0 : 1)
    }
}

struct PocketEntry: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var body: some View {
        HStack(spacing: 4) {
            PocketBird(size: 30)
            if !textSize.isAccessibilitySize { Text("小邮").lineLimit(1).fixedSize() }
        }.accessibilityElement(children: .ignore).accessibilityLabel(Text("小邮"))
    }
}

private extension PocketStage {
    var title: String {
        switch self {
        case .arrival: String(localized: "初见")
        case .scarf: String(localized: "小小信使")
        case .cap: String(localized: "见习邮差")
        case .feather: String(localized: "金羽邮差")
        }
    }
}

struct PocketJourney: View {
    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var textSize
    private var progress: PocketProgress { PocketPost.shared.progress }
    var body: some View {
        Section {
            DisclosureGroup(isExpanded: $expanded) {
                ForEach(PocketStage.allCases, id: \.rawValue) { step in
                    HStack(spacing: 12) {
                        PocketBird(size: 54, preview: step)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(step.title).font(.body.weight(.medium))
                            Text("第 \(step.rawValue) 天").font(.subheadline).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        if progress.days >= step.rawValue {
                            Image(systemName: "checkmark").foregroundStyle(MailTheme.blue).accessibilityLabel(Text("已获得"))
                        }
                    }.accessibilityElement(children: .combine)
                }
                Text("使用邮箱每天累计一次，中断也不会清零。成长记录仅保存在本机。")
                    .font(.footnote).foregroundStyle(.secondary)
            } label: {
                HStack(spacing: 10) {
                    PocketBird(size: textSize.isAccessibilitySize ? 48 : 78, happy: expanded)
                        .mailChange(expanded)
                    VStack(alignment: .leading, spacing: 5) {
                        if progress.days == 1 { Text("小邮陪伴你的第一天").font(.headline) }
                        else { Text("小邮已陪伴你 \(progress.days) 天").font(.headline) }
                        Text(progress.stage.title).font(.subheadline).foregroundStyle(.secondary)
                    }.fixedSize(horizontal: false, vertical: true)
                }
            }.accessibilityIdentifier("pocket-journey")
        }.listRowBackground(MailTheme.surface)
    }
}
