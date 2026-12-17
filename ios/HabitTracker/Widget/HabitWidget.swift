import SwiftUI
import WidgetKit
import AppIntents

// MARK: - Данные для виджета

struct WidgetHabit: Identifiable {
    let id: String
    let name: String
    let status: DayStatus
    let value: Int
    let target: Int
    let isCounter: Bool
    let streak: Int
    let week: [DayStatus]   // пн…вс текущей недели
}

struct HabitEntry: TimelineEntry {
    let date: Date
    let today: String
    let items: [WidgetHabit]
    let done: Int
    let total: Int
    let configured: Bool

    static func make(from snap: Snapshot, at date: Date = Date()) -> HabitEntry {
        let today = DateKey.key(for: date)
        let week = DateKey.week(of: today)
        // Сначала то, что ещё нужно сделать сегодня, затем выполненное, затем дни отдыха.
        let order: [DayStatus: Int] = [.pending: 0, .done: 1, .off: 2]
        let items = snap.sortedHabits.map { h -> WidgetHabit in
            WidgetHabit(
                id: h.id, name: h.name,
                status: snap.status(h, today, today: today),
                value: snap.value(h.id, today), target: snap.target(h),
                isCounter: h.type == .counter,
                streak: snap.currentStreak(h, today: today),
                week: week.map { snap.status(h, $0, today: today) }
            )
        }
        .enumerated()
        .sorted { (order[$0.element.status] ?? 3, $0.offset) < (order[$1.element.status] ?? 3, $1.offset) }
        .map(\.element)
        let p = snap.todayProgress(today: today)
        return HabitEntry(date: date, today: today, items: items, done: p.done, total: p.total,
                          configured: SupabaseConfig.current != nil)
    }

    static let sample: HabitEntry = {
        let today = DateKey.today
        let w: [DayStatus] = [.done, .done, .missed, .pending, .future, .future, .future]
        let items = [
            WidgetHabit(id: "1", name: "Отжимания", status: .pending, value: 0, target: 1, isCounter: false, streak: 9, week: w),
            WidgetHabit(id: "2", name: "Крем на палец", status: .pending, value: 1, target: 3, isCounter: true, streak: 2, week: w),
            WidgetHabit(id: "3", name: "Подтягивания", status: .done, value: 1, target: 1, isCounter: false, streak: 3, week: w),
            WidgetHabit(id: "4", name: "Вис на турнике", status: .off, value: 0, target: 1, isCounter: false, streak: 0, week: w),
        ]
        return HabitEntry(date: Date(), today: today, items: items, done: 1, total: 3, configured: true)
    }()
}

// MARK: - Таймлайн

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> HabitEntry { .sample }

    func getSnapshot(in context: Context, completion: @escaping (HabitEntry) -> Void) {
        completion(context.isPreview ? .sample : .make(from: SharedStore.load()))
    }

    /// WidgetKit сам решает, когда вызывать обновление; мы просим не реже раза в 30 минут
    /// и обязательно в полночь (вчерашние неотмеченные дни становятся «не выполнено»).
    /// Мгновенного обновления Apple не гарантирует.
    func getTimeline(in context: Context, completion: @escaping (Timeline<HabitEntry>) -> Void) {
        Task {
            _ = try? await SyncEngine.sync()  // по возможности подтягиваем свежие данные из облака
            let snap = SharedStore.load()
            let now = Date()
            let midnight = DateKey.nextMidnight(after: now)
            let entries = [
                HabitEntry.make(from: snap, at: now),
                HabitEntry.make(from: snap, at: midnight.addingTimeInterval(1)),
            ]
            let refresh = min(now.addingTimeInterval(30 * 60), midnight.addingTimeInterval(1))
            completion(Timeline(entries: entries, policy: .after(refresh)))
        }
    }
}

// MARK: - Виджет

struct HabitWidget: Widget {
    let kind = "HabitWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            HabitWidgetView(entry: entry)
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Привычки")
        .description("Привычки на сегодня. Нажми на значок, чтобы отметить выполнение.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular])
    }
}

@main
struct HabitWidgetBundle: WidgetBundle {
    var body: some Widget {
        HabitWidget()
    }
}
