import Foundation

/// Статусы, серии и изменения данных. Логика повторяет web/js/store.js один в один.
extension Snapshot {
    var sortedHabits: [Habit] {
        habits.sorted { ($0.position, $0.createdOn, $0.name) < ($1.position, $1.createdOn, $1.name) }
    }

    func habit(_ id: String) -> Habit? { habits.first { $0.id == id } }

    func value(_ habitID: String, _ day: String) -> Int { checks[habitID]?[day] ?? 0 }

    func target(_ h: Habit) -> Int { h.type == .counter ? max(1, h.target) : 1 }

    func isDone(_ h: Habit, _ day: String) -> Bool { value(h.id, day) >= target(h) }

    func isScheduled(_ h: Habit, _ day: String) -> Bool { h.days.contains(DateKey.weekday(day)) }

    /// Первый учитываемый день: дата создания или самая ранняя отметка.
    func startDay(_ h: Habit) -> String {
        let earliest = checks[h.id]?.keys.min() ?? h.createdOn
        return min(h.createdOn, earliest)
    }

    func status(_ h: Habit, _ day: String, today: String = DateKey.today) -> DayStatus {
        if day > today { return .future }
        if isDone(h, day) { return .done }
        if day < startDay(h) { return .before }
        if !isScheduled(h, day) { return .off }
        if day == today { return .pending }
        return .missed
    }

    func currentStreak(_ h: Habit, today: String = DateKey.today) -> Int {
        var n = 0
        var day = today
        let start = startDay(h)
        var i = 0
        while i < 4000 && day >= start {
            switch status(h, day, today: today) {
            case .done: n += 1
            case .missed: return n
            default: break
            }
            day = DateKey.add(-1, to: day)
            i += 1
        }
        return n
    }

    /// (выполнено, запланировано) на сегодня.
    func todayProgress(today: String = DateKey.today) -> (done: Int, total: Int) {
        var done = 0
        var total = 0
        for h in habits {
            let s = status(h, today, today: today)
            if s == .done { done += 1; total += 1 } else if s == .pending { total += 1 }
        }
        return (done, total)
    }

    // MARK: - Изменения (с этого устройства)

    mutating func enqueue(_ key: String, _ op: String) {
        seq += 1
        queue[key] = "\(op):\(seq)"
    }

    /// Убирает из очереди отправленные ключи, если их не меняли за время отправки.
    mutating func clearQueue(_ keys: [String], snapshot: [String: String]) {
        for k in keys where queue[k] == snapshot[k] {
            queue[k] = nil
        }
    }

    mutating func setValue(_ habitID: String, day: String, value: Int) {
        let v = max(0, min(99, value))
        var map = checks[habitID] ?? [:]
        map[day] = v > 0 ? v : nil
        checks[habitID] = map.isEmpty ? nil : map
        enqueue("c:\(habitID):\(day)", "set")
    }

    /// Обычная привычка: отметить/снять. Счётчик: +1, а на полном — сброс.
    mutating func tap(_ h: Habit, day: String) {
        let v = value(h.id, day)
        let t = target(h)
        let next = h.type == .counter ? (v >= t ? 0 : v + 1) : (v >= 1 ? 0 : 1)
        setValue(h.id, day: day, value: next)
    }

    mutating func upsert(_ habit: Habit) {
        if let i = habits.firstIndex(where: { $0.id == habit.id }) {
            habits[i] = habit
        } else {
            var h = habit
            h.position = (habits.map(\.position).max() ?? -1) + 1
            habits.append(h)
        }
        enqueue("h:\(habit.id)", "upsert")
    }

    mutating func delete(_ id: String) {
        habits.removeAll { $0.id == id }
        checks[id] = nil
        queue = queue.filter { !$0.key.hasPrefix("c:\(id):") }
        enqueue("h:\(id)", "delete")
    }

    // MARK: - Первая привязка к аккаунту

    /// Локальные привычки с тем же названием и типом, что у облачных, склеиваются с ними
    /// (отметки — максимум из двух), остальные будут отправлены как новые. Ничего не удаляет.
    /// Повторяет mergeByName из web/js/store.js.
    @discardableResult
    mutating func mergeByName(server: [Habit], checks rows: [CheckRow]) -> Int {
        func key(_ h: Habit) -> String {
            let name = h.name.lowercased()
                .split(whereSeparator: { $0.isWhitespace })
                .joined(separator: " ")
            return "\(h.type.rawValue)|\(name)"
        }
        let serverIDs = Set(server.map(\.id))
        let localIDs = Set(habits.map(\.id))
        var serverValue: [String: Int] = [:]
        for r in rows { serverValue["\(r.habitID)|\(r.day)"] = r.value }
        var free: [String: Habit] = [:]
        for s in server where !localIDs.contains(s.id) && free[key(s)] == nil {
            free[key(s)] = s
        }
        var merged = 0
        for h in habits where !serverIDs.contains(h.id) {
            guard let s = free.removeValue(forKey: key(h)) else { continue }
            // Облачная привычка нужна на устройстве сразу, иначе отправка её отметок будет пропущена.
            if !habits.contains(where: { $0.id == s.id }) {
                var copy = s
                copy.position = h.position
                habits.append(copy)
            }
            for (day, v) in checks[h.id] ?? [:] {
                let sv = serverValue["\(s.id)|\(day)"] ?? 0
                checks[s.id, default: [:]][day] = max(v, sv)
                if v > sv { enqueue("c:\(s.id):\(day)", "set") }
            }
            checks[h.id] = nil
            habits.removeAll { $0.id == h.id }
            queue = queue.filter { $0.key != "h:\(h.id)" && !$0.key.hasPrefix("c:\(h.id):") }
            merged += 1
        }
        return merged
    }

    // MARK: - Данные с сервера

    /// Заменяет локальные данные серверными, сохраняя неотправленные локальные правки.
    mutating func replaceFromServer(habits server: [Habit], checks rows: [CheckRow], since: String) {
        let local = Dictionary(habits.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var next: [Habit] = []
        var seen = Set<String>()
        for row in server {
            seen.insert(row.id)
            let op = queue["h:\(row.id)"] ?? ""
            if op.hasPrefix("delete") { continue }
            if op.hasPrefix("upsert"), let l = local[row.id] { next.append(l) } else { next.append(row) }
        }
        for h in habits where !seen.contains(h.id) && (queue["h:\(h.id)"] ?? "").hasPrefix("upsert") {
            next.append(h)
        }
        let alive = Set(next.map(\.id))
        var newChecks: [String: [String: Int]] = [:]
        for (hid, days) in checks where alive.contains(hid) {
            for (day, v) in days where day < since { newChecks[hid, default: [:]][day] = v }
        }
        for r in rows where alive.contains(r.habitID) && r.value > 0 {
            newChecks[r.habitID, default: [:]][r.day] = r.value
        }
        for key in queue.keys where key.hasPrefix("c:") {
            let parts = key.split(separator: ":", maxSplits: 2).map(String.init)
            guard parts.count == 3, alive.contains(parts[1]) else { continue }
            let v = value(parts[1], parts[2])
            if v > 0 {
                newChecks[parts[1], default: [:]][parts[2]] = v
            } else {
                newChecks[parts[1]]?[parts[2]] = nil
            }
        }
        habits = next
        checks = newChecks
    }
}
