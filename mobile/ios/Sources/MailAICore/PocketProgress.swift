import Foundation

public enum PocketStage: Int, CaseIterable {
    case arrival = 1, scarf = 7, cap = 30, feather = 90
}

/// A single device-wide counter. No account ID, message metadata or history of visits.
public struct PocketProgress: Codable, Equatable {
    public private(set) var days = 0
    private var lastDay = 0
    private var celebrated = false
    public init() {}

    public var stage: PocketStage {
        PocketStage.allCases.last(where: { days >= $0.rawValue }) ?? .arrival
    }

    public mutating func visit(_ date: Date, in zone: TimeZone = .current) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        guard let year = parts.year, let month = parts.month, let day = parts.day else { return }
        let key = year * 10000 + month * 100 + day
        guard key > lastDay else { return }
        lastDay = key
        days += 1
        celebrated = false
    }

    public mutating func claimUpgrade() -> Bool {
        guard !celebrated, stage != .arrival, days == stage.rawValue else { return false }
        celebrated = true
        return true
    }
}
