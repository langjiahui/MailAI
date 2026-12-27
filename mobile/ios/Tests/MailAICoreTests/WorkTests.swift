import XCTest
@testable import MailAICore

final class WorkTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1800000000)
    private let owner = UUID()
    private let address = "lin@example.test"
    private var source: MailSummary {
        MailSummary(uid: 10, validity: 3, folder: "INBOX", subject: "采购合同", sender: "林晓雨 <lin@example.test>", replyAddress: address, date: now, unread: true)
    }
    func testQueryRangeAndEditableFilters() throws {
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
        var query = WorkQuery("上周林晓雨发来的带合同附件的邮件", now: now, calendar: cal)
        XCTAssertEqual(query.words, ["合同"])
        XCTAssertEqual(query.sender, "林晓雨")
        XCTAssertTrue(query.attached)
        var row = source
        row.date = cal.date(byAdding: .day, value: -7, to: now)
        XCTAssertFalse(query.matches(row))
        row.hasAttachments = true
        XCTAssertTrue(query.matches(row))
        row.date = query.interval?.end
        XCTAssertFalse(query.matches(row))
        query.interval = nil
        XCTAssertTrue(query.matches(row))
        row.subject = "林晓雨与采购合同"; row.sender = "其他人 <other@example.test>"
        XCTAssertFalse(query.matches(row))
        query.sender = nil
        XCTAssertTrue(query.matches(row))
        query.unread = true; row.unread = false
        XCTAssertFalse(query.matches(row))
    }
    func testEnglishQueryMapsToSameScope() {
        let query = WorkQuery("contract attachment from Alex last week")
        XCTAssertEqual(query.sender, "alex")
        XCTAssertEqual(query.words, ["contract"])
        XCTAssertEqual(query.period, "上周")
        XCTAssertTrue(query.attached)
        XCTAssertTrue(WorkQuery("has:attachment").words.isEmpty)
    }
    func testRepliesNeedAddressesTimeAndExactThread() {
        let item = MailWorkItem(account: owner, title: "合同", due: nil, kind: .followUp, people: [address], messageID: "<orig>", created: now.addingTimeInterval(-60))
        var row = source
        func matched() -> Bool { !item.received(in: [LocatedMessage(accountID: owner, summary: row)]).isEmpty }
        XCTAssertFalse(matched())
        row.references = "<prefix-orig> <orig-too>"
        XCTAssertFalse(matched())
        row.parentMessageID = "<orig>"
        XCTAssertTrue(matched())
        XCTAssertTrue(item.received(in: [LocatedMessage(accountID: UUID(), summary: row)]).isEmpty)
        row.subject = "自动回复：合同"
        XCTAssertFalse(matched())
        row.subject = "RE: 合同"; row.date = .distantPast
        XCTAssertFalse(matched())
        row.date = now; row.sender = "other@example.test"
        XCTAssertFalse(matched())
    }
    func testCollectionOnlyAcceptsExpectedMaterial() {
        var item = MailWorkItem(account: owner, title: "汇总", due: nil, kind: .collection, people: [address], created: now.addingTimeInterval(-60), details: "合同")
        var row = source
        func matched() -> Bool { !item.received(in: [LocatedMessage(accountID: owner, summary: row)]).isEmpty }
        XCTAssertFalse(matched())
        row.hasAttachments = true
        XCTAssertTrue(matched())
        row.subject = "报价单"; XCTAssertFalse(matched())
        row.subject = "合同"; item.people = ["other@example.test"]
        XCTAssertFalse(matched())
    }
    func testScopeOnlyRowsAndSensitiveInformation() throws {
        let data = Data("secret\r\none\r\ntwo\nsecret".utf8)
        XCTAssertEqual(try MailChecks.textRows(data, start: 2, end: 3), "one\ntwo")
        XCTAssertThrowsError(try MailChecks.textRows(data, start: 0, end: 2))
        XCTAssertThrowsError(try MailChecks.textRows(Data([0xff]), start: 1, end: 1))
        XCTAssertThrowsError(try MailChecks.textRows(Data(repeating: 65, count: 512 * 1024 + 1), start: 1, end: 1))
        let result = MailChecks.protectedText("OTP 998833 密码:synthetic-key")
        XCTAssertFalse(result.contains("998833"))
        XCTAssertFalse(result.contains("synthetic-key"))
        XCTAssertEqual(MailChecks.protectedText("数量 123456"), "数量 123456")
    }
    func testConcreteGuardReasonsDoNotChangeDraft() {
        var row = source
        row.preview = "请于下午回复"; row.senderAddress = address
        XCTAssertTrue(MailChecks.needsAttention(row, now: now))
        row.replyAddress = "other@example.test"
        XCTAssertFalse(MailChecks.needsAttention(row, now: now))
        XCTAssertEqual(MailChecks.incoming(row).count, 1)
        var draft = MailDraft()
        draft.text = "请查收附件，验证码：123456"; draft.to = "external@other.test"
        let previous = draft
        XCTAssertEqual(MailChecks.beforeSending(draft, from: address).count, 3)
        XCTAssertEqual(draft, previous)
    }
}

extension WorkTests {
    func testMeetingUsesMessageDayOnlyWhenUnambiguous() throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
        var row = source
        row.subject = "产品例会"; row.preview = "明天下午 3:30 开会"
        XCTAssertTrue(MailChecks.isMeeting(row))
        let date = try XCTUnwrap(MailChecks.proposedTime(row, calendar: cal))
        XCTAssertEqual(cal.component(.hour, from: date), 15)
        XCTAssertEqual(cal.component(.minute, from: date), 30)
        XCTAssertTrue(cal.isDate(date, inSameDayAs: try XCTUnwrap(cal.date(byAdding: .day, value: 1, to: now))))
        row.preview = "今天 16 点前回复"
        XCTAssertEqual(MailChecks.proposedTime(row, calendar: cal).map { cal.component(.hour, from: $0) }, 16)
        for text in ["今天16点半", "16:30 见", "2026-02-30 15:00", "今天15:00 PST"] {
            row.preview = text
            XCTAssertNil(MailChecks.proposedTime(row, calendar: cal), text)
        }
        row.subject = "会议已取消"; XCTAssertFalse(MailChecks.isMeeting(row))
    }
    func testQuotedTextCanBeReopened() {
        let content = "请核对\n\n—— 原邮件 ——\n昨天的记录"
        let split = MailChecks.splitHistory(content)
        XCTAssertEqual(split.current, "请核对")
        XCTAssertEqual(split.history, "—— 原邮件 ——\n昨天的记录")
        XCTAssertNil(MailChecks.splitHistory("> 保留原文").history)
    }
}
