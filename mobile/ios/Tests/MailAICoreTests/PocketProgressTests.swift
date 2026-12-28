import XCTest
import MailAICore

final class PocketProgressTests: XCTestCase {
    func testVisitsAndMilestonesSurviveRestart() throws {
        var progress = PocketProgress()
        for n in 1...92 {
            let date = Date(timeIntervalSince1970: Double(n * 172800))
            progress.visit(date)
            progress.visit(date)
            progress.visit(date.addingTimeInterval(-172800))
            XCTAssertEqual(progress.days, n)
            XCTAssertEqual(progress.stage.rawValue, n < 7 ? 1 : n < 30 ? 7 : n < 90 ? 30 : 90)
            XCTAssertEqual(progress.claimUpgrade(), [7, 30, 90].contains(n))
            progress = try JSONDecoder().decode(PocketProgress.self, from: JSONEncoder().encode(progress))
            XCTAssertFalse(progress.claimUpgrade())
        }
    }

    func testLocalMidnightAndMissedCelebration() {
        var progress = PocketProgress()
        let zone = TimeZone(secondsFromGMT: 28800)!
        for day in 0..<7 {
            progress.visit(Date(timeIntervalSince1970: Double(day * 86400 + 57599)), in: zone)
        }
        XCTAssertEqual(progress.days, 7)
        progress.visit(Date(timeIntervalSince1970: Double(6 * 86400 + 57600)), in: zone)
        XCTAssertEqual(progress.days, 8)
        XCTAssertFalse(progress.claimUpgrade())
    }
}
