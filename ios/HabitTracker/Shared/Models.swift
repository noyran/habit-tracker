import Foundation

enum HabitType: String, Codable, CaseIterable {
    case check, counter
}

/// Привычка. Поля и имена колонок совпадают с таблицей public.habits в Supabase.
struct Habit: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var note: String
    var details: String
    var type: HabitType
    var target: Int
    var category: String
    var days: [Int]          // 0 = понедельник … 6 = воскресенье
    var reminderTime: String
    var position: Int
    var createdOn: String    // локальная дата "yyyy-MM-dd"

    enum CodingKeys: String, CodingKey {
        case id, name, note, type, target, category, days, position
        case details = "description"
        case reminderTime = "reminder_time"
        case createdOn = "created_on"
    }

    init(id: String = UUID().uuidString.lowercased(), name: String, note: String = "", details: String = "",
         type: HabitType = .check, target: Int = 1, category: String = "", days: [Int] = Array(0...6),
         reminderTime: String = "", position: Int = 0, createdOn: String = DateKey.today) {
        self.id = id
        self.name = name
        self.note = note
        self.details = details
        self.type = type
        self.target = type == .counter ? max(1, min(99, target)) : 1
        self.category = category
        self.days = days.isEmpty ? Array(0...6) : days.sorted()
        self.reminderTime = reminderTime
        self.position = position
        self.createdOn = createdOn
    }
}

extension Habit {
    // Терпимый к отсутствующим полям декодер (лишние поля сервера, например user_id, игнорируются).
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = (try? c.decode(HabitType.self, forKey: .type)) ?? .check
        self.init(
            id: try c.decode(String.self, forKey: .id).lowercased(),
            name: (try? c.decode(String.self, forKey: .name)) ?? "Без названия",
            note: (try? c.decode(String.self, forKey: .note)) ?? "",
            details: (try? c.decode(String.self, forKey: .details)) ?? "",
            type: type,
            target: (try? c.decode(Int.self, forKey: .target)) ?? 1,
            category: (try? c.decode(String.self, forKey: .category)) ?? "",
            days: (try? c.decode([Int].self, forKey: .days)) ?? Array(0...6),
            reminderTime: (try? c.decode(String.self, forKey: .reminderTime)) ?? "",
            position: (try? c.decode(Int.self, forKey: .position)) ?? 0,
            createdOn: (try? c.decode(String.self, forKey: .createdOn)) ?? DateKey.today
        )
    }
}

/// Строка таблицы public.checks.
struct CheckRow: Codable, Hashable {
    var habitID: String
    var day: String
    var value: Int

    enum CodingKeys: String, CodingKey {
        case habitID = "habit_id"
        case day, value
    }
}

/// Статус дня — те же правила, что на сайте.
enum DayStatus: String, Codable {
    case done      // выполнено
    case pending   // сегодня, ещё не отмечено — НЕ провал до конца местного дня
    case missed    // день прошёл, не выполнено
    case off       // не по графику
    case before    // до начала отслеживания
    case future    // будущий день
}

/// Всё, что хранится на устройстве и общее для приложения и виджета (через App Group).
struct Snapshot: Codable {
    var habits: [Habit] = []
    var checks: [String: [String: Int]] = [:]   // habitID -> день -> значение
    var queue: [String: String] = [:]           // неотправленные изменения: ключ -> "операция:номер"
    var seq: Int = 0
    var lastSync: Date?
    var syncUser: String?                       // id пользователя Supabase, с которым устройство уже связано

    init() {}
}

extension Snapshot {
    // Терпимый декодер: если формат файла расширится, старые данные не потеряются.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        habits = (try? c.decode([Habit].self, forKey: .habits)) ?? []
        checks = (try? c.decode([String: [String: Int]].self, forKey: .checks)) ?? [:]
        queue = (try? c.decode([String: String].self, forKey: .queue)) ?? [:]
        seq = (try? c.decode(Int.self, forKey: .seq)) ?? 0
        lastSync = try? c.decode(Date.self, forKey: .lastSync)
        syncUser = try? c.decode(String.self, forKey: .syncUser)
    }
}
