import Foundation

/// Ошибка ответа Supabase (PostgREST или Auth).
struct SupabaseError: LocalizedError {
    let status: Int
    let message: String
    let code: String?

    var errorDescription: String? { message }

    /// Ошибка в самих данных — код PostgreSQL класса 22 (неверное значение), 23 (нарушено ограничение)
    /// или 42501 (запрещено правилами доступа). Сразу повторять бессмысленно, но правка остаётся в очереди.
    /// Всё остальное (сеть, истёкшая сессия PGRST301/303, сбой сервера) прерывает синхронизацию целиком.
    var isDataError: Bool {
        guard let c = code, c.count == 5 else { return false }
        return c == "42501" || c.hasPrefix("22") || c.hasPrefix("23")
    }

    static func from(data: Data, status: Int) -> SupabaseError {
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let message = (json["message"] ?? json["msg"] ?? json["error_description"] ?? json["error"]) as? String
        let code = (json["code"] as? String) ?? (json["error_code"] as? String)
        return SupabaseError(status: status, message: message ?? "Ошибка сервера (\(status))", code: code)
    }
}

/// Минимальный клиент Supabase поверх URLSession: Auth (вход по коду из письма) и PostgREST.
/// Используются только документированные HTTP-эндпоинты Supabase, без сторонних библиотек.
struct SupabaseService {
    let config: SupabaseConfig

    // MARK: Auth

    func sendOTP(email: String) async throws {
        _ = try await request("auth/v1/otp", method: "POST", json: ["email": email, "create_user": true])
    }

    func verifyOTP(email: String, code: String) async throws -> AuthSession {
        let data = try await request("auth/v1/verify", method: "POST", json: ["type": "email", "email": email, "token": code])
        return try decodeSession(data, fallbackEmail: email)
    }

    func refresh(_ session: AuthSession) async throws -> AuthSession {
        let data = try await request("auth/v1/token", method: "POST",
                                     query: [URLQueryItem(name: "grant_type", value: "refresh_token")],
                                     json: ["refresh_token": session.refreshToken])
        return try decodeSession(data, fallbackEmail: session.email)
    }

    private struct TokenResponse: Decodable {
        struct User: Decodable {
            let id: String?
            let email: String?
        }
        let access_token: String
        let refresh_token: String
        let expires_in: Double?
        let expires_at: Double?
        let user: User?
    }

    private func decodeSession(_ data: Data, fallbackEmail: String) throws -> AuthSession {
        let t = try JSONDecoder().decode(TokenResponse.self, from: data)
        let expires = t.expires_at.map { Date(timeIntervalSince1970: $0) }
            ?? Date().addingTimeInterval(t.expires_in ?? 3600)
        return AuthSession(accessToken: t.access_token, refreshToken: t.refresh_token,
                           expiresAt: expires, email: t.user?.email ?? fallbackEmail,
                           userID: t.user?.id)
    }

    // MARK: Data

    func fetchHabits(token: String) async throws -> [Habit] {
        let data = try await request("rest/v1/habits", query: [
            URLQueryItem(name: "select", value: "*"),
            URLQueryItem(name: "order", value: "position.asc"),
        ], token: token)
        return try JSONDecoder().decode([Habit].self, from: data)
    }

    func fetchChecks(since: String, token: String) async throws -> [CheckRow] {
        var all: [CheckRow] = []
        let page = 1000
        var offset = 0
        while true {
            let data = try await request("rest/v1/checks", query: [
                URLQueryItem(name: "select", value: "habit_id,day,value"),
                URLQueryItem(name: "day", value: "gte.\(since)"),
                // Второй ключ обязателен: в одном дне много отметок, без него страницы могут терять строки.
                URLQueryItem(name: "order", value: "day.asc,habit_id.asc"),
                URLQueryItem(name: "limit", value: String(page)),
                URLQueryItem(name: "offset", value: String(offset)),
            ], token: token)
            let rows = try JSONDecoder().decode([CheckRow].self, from: data)
            all += rows.map { CheckRow(habitID: $0.habitID.lowercased(), day: $0.day, value: $0.value) }
            if rows.count < page { break }
            offset += page
        }
        return all
    }

    func upsert<T: Encodable>(_ table: String, rows: [T], onConflict: String, token: String) async throws {
        guard !rows.isEmpty else { return }
        _ = try await request("rest/v1/\(table)", method: "POST",
                              query: [URLQueryItem(name: "on_conflict", value: onConflict)],
                              body: try JSONEncoder().encode(rows), token: token,
                              headers: ["Prefer": "resolution=merge-duplicates,return=minimal"])
    }

    func deleteChecks(habitID: String, days: [String], token: String) async throws {
        _ = try await request("rest/v1/checks", method: "DELETE", query: [
            URLQueryItem(name: "habit_id", value: "eq.\(habitID)"),
            URLQueryItem(name: "day", value: "in.(\(days.joined(separator: ",")))"),
        ], token: token)
    }

    func deleteHabits(ids: [String], token: String) async throws {
        _ = try await request("rest/v1/habits", method: "DELETE", query: [
            URLQueryItem(name: "id", value: "in.(\(ids.joined(separator: ",")))"),
        ], token: token)
    }

    // MARK: HTTP

    private func request(_ path: String, method: String = "GET", query: [URLQueryItem] = [],
                         json: [String: Any]? = nil, body: Data? = nil, token: String? = nil,
                         headers: [String: String] = [:]) async throws -> Data {
        var comps = URLComponents(url: config.url.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        if !query.isEmpty { comps?.queryItems = query }
        guard let url = comps?.url else { throw SupabaseError(status: 0, message: "Неверный адрес Supabase", code: nil) }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue(config.key, forHTTPHeaderField: "apikey")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let json {
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        } else if let body {
            req.httpBody = body
        }
        if req.httpBody != nil { req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw SupabaseError.from(data: data, status: status) }
        return data
    }
}
