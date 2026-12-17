import Foundation
import Security

/// Общий контейнер приложения и виджета (App Group).
enum AppGroup {
    static var id: String {
        (Bundle.main.object(forInfoDictionaryKey: "AppGroupID") as? String) ?? "group.io.github.habittracker"
    }

    static var containerURL: URL {
        if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) {
            return url
        }
        // Без App Group (например, сборка без подписи) — личная папка; виджет тогда данных не увидит.
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }

    static var defaults: UserDefaults { UserDefaults(suiteName: id) ?? .standard }
}

/// Снимок данных в файле внутри App Group. Запись координируется, т.к. приложение и виджет — разные процессы.
enum SharedStore {
    private static var url: URL { AppGroup.containerURL.appendingPathComponent("snapshot.json") }

    static func load() -> Snapshot {
        var result = Snapshot()
        var error: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { u in
            result = read(u)
        }
        return result
    }

    @discardableResult
    static func update(_ body: (inout Snapshot) -> Void) -> Snapshot {
        var result = Snapshot()
        var error: NSError?
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forMerging, error: &error) { u in
            var s = read(u)
            body(&s)
            write(s, to: u)
            result = s
        }
        return result
    }

    private static func read(_ u: URL) -> Snapshot {
        guard let data = try? Data(contentsOf: u) else { return Snapshot() }
        return (try? JSONDecoder().decode(Snapshot.self, from: data)) ?? Snapshot()
    }

    private static func write(_ s: Snapshot, to u: URL) {
        guard let data = try? JSONEncoder().encode(s) else { return }
        try? data.write(to: u, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// Адрес и публичный ключ Supabase: из настроек приложения или вшитые при сборке.
struct SupabaseConfig: Equatable {
    let url: URL
    let key: String

    private static let urlKey = "supabaseURL"
    private static let keyKey = "supabaseKey"

    static var current: SupabaseConfig? {
        let d = AppGroup.defaults
        let info = Bundle.main.infoDictionary ?? [:]
        let infoHost = clean(info["SupabaseHost"] as? String)
        let urlString = clean(d.string(forKey: urlKey)) ?? infoHost.map { "https://\($0)" }
        let key = clean(d.string(forKey: keyKey)) ?? clean(info["SupabaseAnonKey"] as? String)
        guard let s = urlString, let u = URL(string: s), u.scheme == "https", u.host != nil, let k = key else { return nil }
        return SupabaseConfig(url: u, key: k)
    }

    static var savedURL: String { AppGroup.defaults.string(forKey: urlKey) ?? "" }
    static var savedKey: String { AppGroup.defaults.string(forKey: keyKey) ?? "" }

    static func save(url: String, key: String) {
        let d = AppGroup.defaults
        var u = url.trimmingCharacters(in: .whitespacesAndNewlines)
        while u.hasSuffix("/") { u.removeLast() }
        d.set(u, forKey: urlKey)
        d.set(key.trimmingCharacters(in: .whitespacesAndNewlines), forKey: keyKey)
    }

    private static func clean(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty, !t.hasPrefix("$(") else { return nil }
        return t
    }
}

/// Сессия входа (токены Supabase Auth).
struct AuthSession: Codable {
    var accessToken: String
    var refreshToken: String
    var expiresAt: Date
    var email: String
    var userID: String?
}

/// Токены хранятся в Связке ключей, общей для приложения и виджета (группа доступа = App Group).
enum SessionStore {
    private static let service = "habit-tracker.supabase"
    private static let account = "session"

    static func load() -> AuthSession? {
        for group in [true, false] {
            var q = query(useGroup: group)
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            var out: CFTypeRef?
            if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data {
                return try? JSONDecoder().decode(AuthSession.self, from: data)
            }
        }
        return nil
    }

    static func save(_ session: AuthSession) {
        guard let data = try? JSONEncoder().encode(session) else { return }
        clear()
        var q = query(useGroup: true)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        if SecItemAdd(q as CFDictionary, nil) == errSecMissingEntitlement {
            // Нет общей группы (сборка без подписи) — храним только для приложения.
            var q2 = query(useGroup: false)
            q2[kSecValueData as String] = data
            q2[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            SecItemAdd(q2 as CFDictionary, nil)
        }
    }

    static func clear() {
        SecItemDelete(query(useGroup: true) as CFDictionary)
        SecItemDelete(query(useGroup: false) as CFDictionary)
    }

    private static func query(useGroup: Bool) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if useGroup { q[kSecAttrAccessGroup as String] = AppGroup.id }
        return q
    }
}
