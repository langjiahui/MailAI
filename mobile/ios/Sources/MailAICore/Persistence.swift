import Foundation
import Security
import CryptoKit
import Synchronization

public struct AccountCredential: Codable, Sendable {
    public var account: MailAccount
    public var password: String
    public init(account: MailAccount, password: String) { self.account = account; self.password = password }
}

@MainActor public protocol CredentialStorage {
    func load() throws -> [AccountCredential]
    func save(_ credentials: [AccountCredential]) throws
}

@MainActor public final class KeychainVault: CredentialStorage {
    private let service: String
    private let backgroundAccess: Bool
    public init(service: String = "com.mailai.ios.accounts.v1", backgroundAccess: Bool = false) { self.service = service; self.backgroundAccess = backgroundAccess }
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: "accounts"]
    }
    public func load() throws -> [AccountCredential] {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { throw keychainError(status) }
        return try JSONDecoder().decode([AccountCredential].self, from: data)
    }
    public func save(_ credentials: [AccountCredential]) throws {
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(credentials),
            kSecAttrAccessible as String: backgroundAccess ? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly : kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw keychainError(status) }
    }
    public func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw keychainError(status) }
    }
    private func keychainError(_ status: OSStatus) -> Error {
        let message = status == errSecMissingEntitlement
            ? String(localized: "应用签名缺少钥匙串权限，请使用匹配的证书和描述文件重新签名安装。")
            : String(localized: "钥匙串暂时不可用，请解锁设备后重试。")
        return NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: [
            NSLocalizedDescriptionKey: message
        ])
    }
}

/// Private on-device cache. Credentials never pass through this class.
public final class MailFiles: Sendable {
    private let root: URL
    // Shared immutable snapshots; only inbox metadata is retained, never
    // account passwords, bodies or attachment bytes. Disk remains authoritative.
    private struct Inboxes {
        var revision = UUID()
        var values: [UUID: [MailSummary]] = [:]
    }
    private let inboxMemory = Mutex(Inboxes())
    var inboxRevision: UUID { inboxMemory.withLock { $0.revision } }
    func inbox(account: UUID) throws -> [MailSummary] {
        let (snapshot, revision) = inboxMemory.withLock { ($0.values[account], $0.revision) }
        if let snapshot { return snapshot }
        let disk = try read([MailSummary].self, account: account, key: "list:INBOX") ?? []
        return inboxMemory.withLock { state in
            if state.revision == revision { state.values[account] = disk }
            return state.values[account] ?? disk
        }
    }
    public init(root: URL? = nil) throws {
        self.root = try root ?? FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("MailAI", isDirectory: true)
        try FileManager.default.createDirectory(at: self.root, withIntermediateDirectories: true)
        var url = self.root
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }
    var storageAvailable: Bool {
        var isDirectory: ObjCBool = false
        return FileManager.default.fileExists(atPath: root.path, isDirectory: &isDirectory) && isDirectory.boolValue
    }
    private func url(account: UUID, key: String, create: Bool = false) throws -> URL {
        let directory = root.appendingPathComponent(account.uuidString, isDirectory: true)
        if create { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest + ".json")
    }
    public func read<T: Decodable>(_ type: T.Type, account: UUID, key: String) throws -> T? {
        let path = try url(account: account, key: key)
        guard FileManager.default.fileExists(atPath: path.path) else { return nil }
        return try JSONDecoder().decode(type, from: Data(contentsOf: path))
    }
    public func write<T: Encodable>(_ value: T, account: UUID, key: String) throws {
        let data = try JSONEncoder().encode(value)
        #if os(iOS)
        try data.write(to: url(account: account, key: key, create: true), options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: url(account: account, key: key, create: true), options: .atomic)
        #endif
        if key == "list:INBOX" {
            let snapshot = value as? [MailSummary]
            inboxMemory.withLock { state in
                state.values[account] = snapshot
                state.revision = UUID()
            }
        }
    }
    public func writeData(_ data: Data, account: UUID, key: String) throws {
        #if os(iOS)
        try data.write(to: url(account: account, key: key, create: true).appendingPathExtension("bin"), options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: url(account: account, key: key, create: true).appendingPathExtension("bin"), options: .atomic)
        #endif
    }
    public func readData(account: UUID, key: String) throws -> Data? {
        let path = try url(account: account, key: key).appendingPathExtension("bin")
        return FileManager.default.fileExists(atPath: path.path) ? try Data(contentsOf: path) : nil
    }
    public static func previewURL(name: String, data: Data, account: UUID) throws -> URL {
        let folder = previewRoot.appendingPathComponent(account.uuidString, isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(MailAttachment.safeName(name))
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: url, options: .atomic)
        #endif
        return url
    }
    private static var previewRoot: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("MailAI-Previews", isDirectory: true)
    }
    public static func clearPreviews() throws {
        if FileManager.default.fileExists(atPath: previewRoot.path) { try FileManager.default.removeItem(at: previewRoot) }
    }
    public func remove(account: UUID) throws {
        inboxMemory.withLock { state in
            state.values[account] = nil; state.revision = UUID()
        }
        let prefix = "mail.recentSearch." + account.uuidString + "."
        let defaults = UserDefaults.standard
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) { defaults.removeObject(forKey: key) }
        let previews = Self.previewRoot.appendingPathComponent(account.uuidString)
        if FileManager.default.fileExists(atPath: previews.path) { try FileManager.default.removeItem(at: previews) }
        let directory = root.appendingPathComponent(account.uuidString)
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }
}
