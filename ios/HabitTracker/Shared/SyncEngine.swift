import Foundation

/// Синхронизация: отправить очередь локальных правок → загрузить данные сервера.
/// Используется и приложением, и виджетом (кнопки виджета, обновление таймлайна).
enum SyncEngine {
    static let historyDays = 400
    /// «С начала времён» — для загрузки всей истории при первой синхронизации устройства.
    static let fullHistorySince = "0001-01-01"

    enum Outcome { case notConfigured, signedOut, synced }

    /// Действующая сессия; при необходимости обновляет токен.
    static func session(_ service: SupabaseService) async throws -> AuthSession? {
        guard var s = SessionStore.load() else { return nil }
        if s.expiresAt.timeIntervalSinceNow < 120 {
            do {
                s = try await service.refresh(s)
                SessionStore.save(s)
            } catch let e as SupabaseError where e.status == 400 || e.status == 401 {
                // Токен обновления недействителен — нужно войти заново.
                SessionStore.clear()
                throw SupabaseError(status: 401, message: "Сессия истекла — войди заново в настройках", code: nil)
            }
        }
        return s
    }

    @discardableResult
    static func sync(pushOnly: Bool = false) async throws -> Outcome {
        guard let config = SupabaseConfig.current else { return .notConfigured }
        let service = SupabaseService(config: config)
        guard let s = try await session(service) else { return .signedOut }
        // Первая синхронизация устройства с этим аккаунтом — загружаем всю историю, дальше только последние дни.
        let before = SharedStore.load()
        let fullHistory = before.lastSync == nil || before.syncUser != s.userID
        try await linkIfNeeded(service, session: s)
        let rejected = try await flush(service, session: s)
        if !pushOnly { try await pull(service, session: s, fullHistory: fullHistory) }
        if let first = rejected.first {
            throw SupabaseError(status: 0, message: "Сервер не принял изменений: \(rejected.count) (\(first)). Они сохранены на устройстве и будут отправлены снова.", code: nil)
        }
        return .synced
    }

    /// Прерывает синхронизацию, если за время её работы вышли из аккаунта или вошли другим.
    private static func ensureSameUser(_ s: AuthSession) throws {
        guard SessionStore.load()?.userID == s.userID else {
            throw SupabaseError(status: 0, message: "Аккаунт сменился — синхронизация прервана", code: nil)
        }
    }

    /// Первая синхронизация с этим аккаунтом: склеиваем одинаковые привычки, чтобы не было дублей
    /// (например, если привычки перенесены и сюда, и на сайт). На сайте в этом случае задаётся вопрос,
    /// здесь — безопасное объединение без удаления.
    private static func linkIfNeeded(_ service: SupabaseService, session s: AuthSession) async throws {
        guard let uid = s.userID, SharedStore.load().syncUser != uid else { return }
        let local = SharedStore.load()
        if local.syncUser != nil, (!local.habits.isEmpty || !local.queue.isEmpty) {
            // Устройство раньше было связано с ДРУГИМ аккаунтом: его данные в этот аккаунт не отправляем.
            // Если всё уже отправлено прежнему аккаунту — данные лежат в его облаке, здесь их можно заменить.
            guard local.queue.isEmpty else {
                throw SupabaseError(status: 0, message: "На устройстве есть неотправленные изменения другого аккаунта. Войди в него, чтобы отправить их.", code: nil)
            }
            SharedStore.update {
                $0.habits = []
                $0.checks = [:]
                $0.syncUser = uid
            }
            return
        }
        if !local.habits.isEmpty {
            async let habits = service.fetchHabits(token: s.accessToken)
            async let checks = service.fetchChecks(since: fullHistorySince, token: s.accessToken)
            let (h, c) = try await (habits, checks)
            try ensureSameUser(s)
            SharedStore.update { $0.mergeByName(server: h, checks: c) }
        }
        SharedStore.update { $0.syncUser = uid }
    }

    /// Отправляет строки; возвращает ключи очереди тех, что сервер отклонил из-за данных (они остаются в очереди).
    private static func upsertCollectingRejected<T: Encodable>(_ service: SupabaseService, table: String, rows: [T],
                                                               onConflict: String, token: String,
                                                               key: (T) -> String) async throws -> [String: String] {
        do {
            try await service.upsert(table, rows: rows, onConflict: onConflict, token: token)
            return [:]
        } catch let e as SupabaseError where e.isDataError {
            // Пакет отклонён (например, привычку удалили на другом устройстве) — по одной, чтобы прошли остальные.
            var rejected: [String: String] = [:]
            for row in rows {
                do {
                    try await service.upsert(table, rows: [row], onConflict: onConflict, token: token)
                } catch let e as SupabaseError where e.isDataError {
                    print("Сервер не принял запись \(table): \(e.message)")
                    rejected[key(row)] = e.message
                }
            }
            return rejected
        }
    }

    /// Отправляет очередь. Из очереди убирается только то, что сервер подтвердил.
    /// Возвращает сообщения об отклонённых сервером операциях.
    private static func flush(_ service: SupabaseService, session s: AuthSession) async throws -> [String] {
        let token = s.accessToken
        let snap = SharedStore.load()
        let queued = snap.queue
        guard !queued.isEmpty else { return [] }
        var rejected: [String: String] = [:]   // ключ очереди -> сообщение сервера
        func sent(_ keys: [String]) -> [String] { keys.filter { rejected[$0] == nil } }

        let habitUpserts = queued.filter { $0.key.hasPrefix("h:") && $0.value.hasPrefix("upsert") }.map(\.key)
        let habitDeletes = queued.filter { $0.key.hasPrefix("h:") && $0.value.hasPrefix("delete") }.map(\.key)
        let checkKeys = queued.keys.filter { $0.hasPrefix("c:") }

        let rows = habitUpserts.compactMap { snap.habit(String($0.dropFirst(2))) }
        let badHabits = try await upsertCollectingRejected(service, table: "habits", rows: rows, onConflict: "id",
                                                           token: token, key: { "h:\($0.id)" })
        rejected.merge(badHabits) { a, _ in a }
        let sentUpserts = sent(habitUpserts)
        SharedStore.update { $0.clearQueue(sentUpserts, snapshot: queued) }
        try ensureSameUser(s)

        var sets: [CheckRow] = []
        var dels: [String: [String]] = [:]
        for key in checkKeys {
            let parts = key.split(separator: ":", maxSplits: 2).map(String.init)
            guard parts.count == 3, snap.habit(parts[1]) != nil else { continue }
            let v = snap.value(parts[1], parts[2])
            if v > 0 { sets.append(CheckRow(habitID: parts[1], day: parts[2], value: v)) } else { dels[parts[1], default: []].append(parts[2]) }
        }
        let badChecks = try await upsertCollectingRejected(service, table: "checks", rows: sets, onConflict: "habit_id,day",
                                                           token: token, key: { "c:\($0.habitID):\($0.day)" })
        rejected.merge(badChecks) { a, _ in a }
        for (hid, days) in dels {
            try ensureSameUser(s)
            do {
                try await service.deleteChecks(habitID: hid, days: days, token: token)
            } catch let e as SupabaseError where e.isDataError {
                print("Сервер не принял удаление отметок: \(e.message)")
                for day in days { rejected["c:\(hid):\(day)"] = e.message }
            }
        }
        let sentChecks = sent(Array(checkKeys))
        SharedStore.update { $0.clearQueue(sentChecks, snapshot: queued) }

        if !habitDeletes.isEmpty {
            try ensureSameUser(s)
            let ids = habitDeletes.map { String($0.dropFirst(2)) }
            do {
                try await service.deleteHabits(ids: ids, token: token)
            } catch let e as SupabaseError where e.isDataError {
                print("Сервер не принял удаление привычек: \(e.message)")
                for k in habitDeletes { rejected[k] = e.message }
            }
            let sentDeletes = sent(habitDeletes)
            SharedStore.update { $0.clearQueue(sentDeletes, snapshot: queued) }
        }
        return Array(rejected.values)
    }

    private static func pull(_ service: SupabaseService, session s: AuthSession, fullHistory: Bool) async throws {
        let since = fullHistory ? fullHistorySince : DateKey.add(-historyDays, to: DateKey.today)
        async let habits = service.fetchHabits(token: s.accessToken)
        async let checks = service.fetchChecks(since: since, token: s.accessToken)
        let (h, c) = try await (habits, checks)
        try ensureSameUser(s)
        SharedStore.update {
            $0.replaceFromServer(habits: h, checks: c, since: since)
            $0.lastSync = Date()
        }
    }
}
