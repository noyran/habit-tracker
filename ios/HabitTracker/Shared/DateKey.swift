import Foundation

/// Ключи дней "yyyy-MM-dd" по ЛОКАЛЬНОМУ календарю устройства — точно как на сайте (web/js/dates.js).
enum DateKey {
    static var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .current
        return c
    }

    static func key(for date: Date = Date()) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    static var today: String { key(for: Date()) }

    /// Полдень этого дня (полдень не попадает в «дыру» перехода на летнее время).
    static func date(from key: String) -> Date? {
        let p = key.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 12))
    }

    static func add(_ days: Int, to key: String) -> String {
        guard let d = date(from: key), let n = calendar.date(byAdding: .day, value: days, to: d) else { return key }
        return Self.key(for: n)
    }

    /// 0 = понедельник … 6 = воскресенье
    static func weekday(_ key: String) -> Int {
        guard let d = date(from: key) else { return 0 }
        return (calendar.component(.weekday, from: d) + 5) % 7
    }

    static func monday(of key: String) -> String { add(-weekday(key), to: key) }

    static func week(of key: String) -> [String] {
        let start = monday(of: key)
        return (0..<7).map { add($0, to: start) }
    }

    static func nextMidnight(after date: Date = Date()) -> Date {
        let start = calendar.startOfDay(for: date)
        return calendar.date(byAdding: .day, value: 1, to: start) ?? date.addingTimeInterval(3600)
    }

    static let shortWeekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

    static func dayNumber(_ key: String) -> String {
        String(key.suffix(2)).replacingOccurrences(of: "^0", with: "", options: .regularExpression)
    }
}
